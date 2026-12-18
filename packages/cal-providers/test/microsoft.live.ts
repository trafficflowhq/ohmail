import { instant, intlZones } from "@ohmail/cal-core";
import { expect } from "vitest";
import { nodeHostResolver } from "@trafficflow/core/net";
import { fixedHostRequest, type HttpPort } from "../src/request/index.js";
import type { ChangeItem, ChangePage, Connection } from "../src/port.js";
import { recorded } from "./support/recorded-http.ts";
import {
  makeReader,
  makeWriter,
  microsoftHosts,
  MS_GRAPH_BASE,
  MS_SIGN_IN_HOST,
} from "../src/microsoft/index.js";
import { suite, type Night } from "./support/night.ts";

type Reply = Record<string, any>;
export type Graph = (guest: boolean, path: string, method?: string, body?: Reply) => Promise<Reply>;

async function connect(n: Night, tokens: string[]): Promise<Graph> {
  const a = n.accounts;

  for (const refresh of [a.MICROSOFT_TEST_REFRESH_TOKEN, a.MICROSOFT_GUEST_REFRESH_TOKEN]) {
    const r = await n.stop.fetch("https://" + MS_SIGN_IN_HOST + "/common/oauth2/v2.0/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: a.MICROSOFT_OAUTH_CLIENT_ID.reveal(),
        client_secret: a.MICROSOFT_OAUTH_CLIENT_SECRET.reveal(),
        grant_type: "refresh_token",
        refresh_token: refresh.reveal(),
      }),
    });
    if (!r.ok) {
      n.stop.reason = "refused";
      throw Error();
    }
    const token = (await r.json()).access_token;
    if (typeof token !== "string" || !token) throw Error();
    tokens.push(token);
  }
  return async (guest, path, method = "GET", body) => {
    const response = await n.stop.fetch(MS_GRAPH_BASE + path, {
      method,
      headers: {
        authorization: "Bearer " + tokens[Number(guest)],
        "content-type": "application/json",
        prefer: 'outlook.timezone="UTC"',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const expected =
      method === "DELETE" ? 204 : method === "POST" ? (path === "/me/events" ? 201 : 202) : 200;
    if (response.status !== expected) {
      if (method !== "GET") n.stop.reason = "unknown";
      throw Error("unexpected Graph status");
    }
    if (expected === 204 || expected === 202) return {};
    try {
      return await response.json();
    } catch {
      if (method !== "GET") n.stop.reason = "unknown";
      throw Error();
    }
  };
}

function id(event: Reply) {
  if (typeof event?.id !== "string" || !event.id || /^\.{1,2}$/.test(event.id)) throw Error("unusable event");
  return "/me/events/" + encodeURIComponent(event.id);
}

export const microsoft = suite("microsoft", (n) => {
  const a = n.accounts;
  const host = n.fixture ? ["pottery", "studio.example"].join("@") : a.MICROSOFT_TEST_ACCOUNT.reveal();
  const guest = n.fixture ? ["glaze", "studio.example"].join("@") : a.MICROSOFT_GUEST_ACCOUNT.reveal();
  const equal = (x: unknown, y: string) => typeof x === "string" && x.toLowerCase() === y.toLowerCase();
  const day = 86_400_000;
  const start = Math.floor(Date.now() / day) * day + 21 * day + 9 * 3_600_000;
  const at = (offset: number, hour = 0) => new Date(start + offset * day + hour * 3_600_000).toISOString();
  const time = (offset: number, hour = 0) => ({ dateTime: at(offset, hour).slice(0, 19), timeZone: "UTC" });
  let graph: Graph;
  const tokens: string[] = [];
  const connection = (other: boolean): Connection => ({
    provider: "microsoft",
    start: null,
    credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: tokens[Number(other)]! }) },
  });
  const signal = AbortSignal.timeout(240_000);
  const transport = n.fixture
    ? undefined
    : fixedHostRequest(microsoftHosts(MS_GRAPH_BASE), {
        resolver: nodeHostResolver,
        policy: { kind: "cloud" },
        writes: true,
      });
  let allowedReply: string | undefined;
  const http: HttpPort = n.stop.port({
    async request(url, req) {
      if (!url.startsWith(MS_GRAPH_BASE + "/me/")) throw Error("unexpected adapter destination");
      const credential = req.auth?.credential;
      if (credential?.kind !== "bearer" || !tokens.includes(credential.token))
        throw Error("missing identity");
      const other = credential.token === tokens[1];
      const path = url.slice(MS_GRAPH_BASE.length);
      if (req.method !== "GET") {
        if (
          req.method !== "POST" ||
          !other ||
          path !== allowedReply ||
          req.body !== JSON.stringify({ sendResponse: true })
        )
          throw Error("unexpected reply");
        allowedReply = undefined;
      }
      if (transport) return transport.request(url, req);
      await req.beforeDispatch?.();
      const answer = await graph(other, path, req.method, req.body ? JSON.parse(req.body) : undefined);
      return { ...recorded(url, answer), status: req.method === "POST" ? 202 : 200 };
    },
  });
  const deps = { http, graphBase: MS_GRAPH_BASE, zones: intlZones(), clock: { now: () => Date.now() } };
  type Upsert = Extract<ChangeItem, { kind: "upsert" }>;
  const calendars: string[] = [];
  let reader: ReturnType<typeof makeReader>;
  let master: Reply, invitation: Upsert;
  const title = (mark: string) => "Pottery classes " + mark;
  const safe = (e: Reply) =>
    equal(e.organizer?.emailAddress?.address, host) &&
    e.attendees?.length === 1 &&
    equal(e.attendees[0].emailAddress?.address, guest);
  const search = async (other: boolean, subject: string): Promise<Reply[]> => {
    const r = await graph(
      other,
      "/me/events?" + new URLSearchParams({ $filter: "subject eq '" + subject + "'" }),
    );
    if (!Array.isArray(r.value) || r["@odata.nextLink"]) throw Error();
    return r.value;
  };
  const clean = async (mark: string) => {
    const found = await search(false, title(mark));
    for (const e of found) {
      if (!safe(e) || e.transactionId !== mark || e.subject !== title(mark) || e.type !== "seriesMaster")
        throw Error();
      await graph(false, id(e), "DELETE");
    }
    if ((await search(false, title(mark))).length) throw Error();
    // A cancellation may leave an attendee copy. Never remove an unrelated invitation.
    const copies = await poll(
      () => search(true, title(mark)),
      (rows) => rows.every((e) => e.isCancelled === true),
    );
    for (const copy of copies) {
      if (
        !safe(copy) ||
        copy.isCancelled !== true ||
        !found.some((e) => !!e.iCalUId && e.iCalUId === copy.iCalUId)
      )
        throw Error();
      await graph(true, id(copy), "DELETE");
    }
    if ((await search(true, title(mark))).length) throw Error();
  };
  const poll = async <T>(read: () => Promise<T>, confirmed: (value: T) => boolean) => {
    for (let i = 0; i < 12; i++) {
      if (!n.fixture) await new Promise((resolve) => setTimeout(resolve, 1500));
      const value = await read();
      if (confirmed(value)) return value;
    }
    throw Error("confirmation missing");
  };
  // Read the complete window. A series can appear on several pages, while ordinary
  // occurrences have only an expanded identity and changed days have an upsert too.
  const view = async (other = false, from = -1, to = 22) => {
    const window = { start: instant(start + from * day), end: instant(start + to * day) };
    const scope = {};
    const series = new Map<string, Upsert>();
    const changed = new Map<string, Upsert>();
    const seen: NonNullable<ChangePage["expanded"]>["seen"][number][] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
      if (page >= 40) throw Error("incomplete calendar view");
      const result = await reader.readChanges(
        connection(other),
        { id: calendars[Number(other)]! },
        null,
        { limit: 12, window, scope, cursor },
        signal,
      );
      if (!result.ok) throw Error("calendar view refused");
      const { items, left, expanded, mode, cursor: next } = result.value;
      if (mode !== "whole" || left.length || !expanded) throw Error("incomplete calendar view");
      for (const item of items) {
        if (item.kind !== "upsert" || item.event.uid !== master.iCalUId) continue;
        const { event } = item;
        if (
          event.summary !== master.subject ||
          item.audienceIncomplete ||
          !equal(event.organizer?.email, host) ||
          event.attendees.length !== 1 ||
          !equal(event.attendees[0]?.email, guest) ||
          event.status === "CANCELLED"
        )
          throw Error("unexpected meeting");
        if (event.recurrenceId === null) {
          if (
            event.rules.length !== 1 ||
            event.rules[0]?.rule?.count !== 4 ||
            (!other && item.id !== master.id)
          )
            throw Error("unexpected series");
          series.set(item.id, item);
        } else changed.set(item.id, item);
      }
      for (const instance of expanded.seen) if (instance.uid === master.iCalUId) seen.push(instance);
      if (next.kind === "end") {
        if (next.token?.provider !== "microsoft") throw Error("missing calendar token");
        break;
      }
      cursor = next.value;
    }
    if (series.size > 1 || (seen.length > 0 && !series.size)) throw Error("ambiguous series");
    const meeting = series.values().next().value;
    const days = seen
      .map(({ providerId, originalStart, uid }) => {
        if (!providerId || originalStart.kind !== "instant") throw Error("unreadable instance");
        const event = changed.get(providerId)?.event;
        if (
          event &&
          (event.recurrenceId?.kind !== "instant" || event.recurrenceId.epochMs !== originalStart.epochMs)
        )
          throw Error("misplaced exception");
        return { id: providerId, originalStart, uid, event };
      })
      .sort((a, b) => a.originalStart.epochMs - b.originalStart.epochMs);
    if (
      new Set(days.map((d) => d.id)).size !== days.length ||
      new Set(days.map((d) => d.originalStart.epochMs)).size !== days.length ||
      days.filter((d) => d.event).length !== changed.size
    )
      throw Error("inconsistent instance list");
    return { meeting, days };
  };
  type Day = Awaited<ReturnType<typeof view>>["days"][number];
  let original: Day, exception: Day;
  const seriesReply = async () => (await view()).meeting?.event.attendees[0]?.partstat;
  const answer = async (occurrence?: Day) => {
    const { meeting: current, days } = await view(true);
    if (
      !current ||
      !current.version ||
      current.id !== invitation.id ||
      (occurrence &&
        !days.some(
          (d) => d.id === occurrence.id && d.originalStart.epochMs === occurrence.originalStart.epochMs,
        ))
    )
      throw Error("unexpected invitation");
    allowedReply = occurrence ? id(occurrence) + "/tentativelyAccept" : id(current) + "/accept";
    const wrote = await makeWriter(deps).answer(
      connection(true),
      { id: calendars[1]! },
      {
        id: current.id,
        version: current.version,
        text: null,
        recurringSeries: true,
        audience: { organizer: host, guests: [guest] },
        occurrence: occurrence?.originalStart ?? null,
      },
      { as: guest, reply: occurrence ? "TENTATIVE" : "ACCEPTED" },
      signal,
    );
    if (!wrote.ok || wrote.answerChanged || allowedReply !== undefined)
      throw Error("reply was not confirmed");
  };
  return {
    "delegated calendar rights": async () => {
      if (equal(host, guest) || ![host, guest].every((x) => /^[^@\s]+@[^@\s]+$/.test(x))) throw Error();
      if (n.fixture) tokens.push("host", "guest");
      graph = n.fixture
        ? (await import("./support/graph-replay.ts")).graphReplay(host, guest, at)
        : await connect(n, tokens);
      reader = makeReader(deps);
      for (const other of [false, true]) {
        const signed = await reader.checkSignIn(connection(other), signal);
        expect(signed.ok && equal(signed.value.principal, other ? guest : host)).toBe(true);
        const listed = await reader.listCalendars(connection(other), signal);
        const own = await graph(other, "/me/calendar");
        expect(listed.ok && listed.value.some((c) => c.id === own.id && c.owned && c.writable)).toBe(true);
        calendars.push(own.id);
        expect(equal(own.owner?.address, other ? guest : host)).toBe(true);
      }
      const delegated = await graph(true, "/users/" + encodeURIComponent(host) + "/calendar");
      expect(equal(delegated.owner?.address, host) && delegated.canEdit === true).toBe(true);
    },
    "recurring invitation": async () => {
      const mark = await n.ledger.begin(clean);
      master = await graph(false, "/me/events", "POST", {
        subject: title(mark),
        transactionId: mark,
        start: time(0),
        end: time(0, 1),
        allowNewTimeProposals: false,
        recurrence: {
          pattern: {
            type: "weekly",
            interval: 1,
            daysOfWeek: [
              ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][
                new Date(start).getUTCDay()
              ],
            ],
          },
          range: { type: "numbered", startDate: at(0).slice(0, 10), numberOfOccurrences: 4 },
        },
        attendees: [{ emailAddress: { address: guest }, type: "required" }],
      });
      if (!master?.id || !master.iCalUId || master.subject !== title(mark)) {
        n.stop.reason = "unknown";
        throw Error();
      }
      expect(
        master.type === "seriesMaster" &&
          master.attendees.length === 1 &&
          equal(master.attendees[0].emailAddress.address, guest),
      ).toBe(true);
      // Independent existence control. All subsequent meeting assertions use the reader.
      const control = await graph(false, id(master));
      expect(safe(control) && control.id === master.id && control.iCalUId === master.iCalUId).toBe(true);
      const initial = await poll(
        () => view(),
        (r) => !!r.meeting && r.days.length === 4,
      );
      expect(initial.days.map((d) => d.originalStart.epochMs)).toEqual(
        [0, 7, 14, 21].map((i) => start + i * day),
      );
    },
    "delayed delivery": async () => {
      const copy = await poll(
        () => view(true),
        (r) => !!r.meeting && r.days.length === 4,
      );
      invitation = copy.meeting!;
      expect(invitation.event.uid === master.iCalUId && invitation.event.rules.length === 1).toBe(true);
    },
    "series reply": async () => {
      await answer();
      expect(await poll(seriesReply, (r) => r === "ACCEPTED")).toBe("ACCEPTED");
    },
    "occurrence reply": async () => {
      const { days } = await view(true);
      expect(days.length).toBe(4);
      await answer(days[0]);
      const read = await poll(
        () => view(),
        (r) => r.days.length === 4 && r.days[0]?.event?.attendees[0]?.partstat === "TENTATIVE",
      );
      expect([read.days[0]?.event?.attendees[0]?.partstat, await seriesReply()]).toEqual([
        "TENTATIVE",
        "ACCEPTED",
      ]);
      original = read.days[3]!;
    },
    "cancelled day": async () => {
      const { days } = await view();
      expect(days.map((d) => d.originalStart.epochMs)).toEqual([0, 7, 14, 21].map((i) => start + i * day));
      await graph(false, id(days[1]!), "DELETE");
      const kept = await poll(
        () => view(),
        (r) => r.days.length === 3,
      );
      expect(kept.days.map((d) => d.originalStart.epochMs)).toEqual([0, 14, 21].map((i) => start + i * day));
    },
    "moved exception outside window": async () => {
      await graph(false, id(original), "PATCH", { start: time(25), end: time(25, 1) });
      const moved = await poll(
        () => view(false, 24, 26),
        (r) => r.days.length === 1 && !!r.days[0]?.event,
      );
      exception = moved.days[0]!;
      expect(
        exception.event?.start?.kind === "instant" && exception.event.start.epochMs === start + 25 * day,
      ).toBe(true);
      expect((await view()).days.map((d) => d.originalStart.epochMs)).toEqual([start, start + 14 * day]);
    },
    "rotated provider id": async () => {
      expect(
        original.id !== exception.id &&
          original.uid === exception.uid &&
          original.originalStart.epochMs === exception.originalStart.epochMs &&
          original.originalStart.epochMs === start + 21 * day,
      ).toBe(true);
    },
  };
});
