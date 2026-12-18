import { providerEnabled, intlZones, parseRRule, plainDate, wall, zoned } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import * as dav from "../src/caldav/index.js";
import * as googleApi from "../src/google/index.js";
import * as graph from "../src/microsoft/index.js";
import type { Connection, EventChange, EventDraft, WriteAnswer, WriteTarget } from "../src/port.js";
import { fixedHostRequest, namedHostRequest, type HttpPort } from "../src/request/index.js";
import { startCalDavStandIn } from "./caldav-stand-in.js";
import { connection, google, NOW } from "./support/google-events-fake.js";
// @ts-expect-error plain module
import { startMsDouble } from "./support/ms-double.mjs";

const signal = new AbortController().signal;
const day = (d: number) => plainDate(2026, 11, d);
const at = (h: number) => zoned(wall(2026, 11, 17, h), "Europe/Zurich");
const draft: EventDraft = {
  start: at(9),
  end: at(10),
  summary: "Firing",
  description: null,
  location: null,
  url: null,
  busy: true,
  private: false,
  rule: null,
  organizer: null,
  attendees: [],
  alarms: [],
};
const guest = ["guest", "studio.example"].join("@");
const host = ["host", "studio.example"].join("@");
const way = {
  writes: true,
  policy: { kind: "own-network" as const },
  resolver: { resolve: async () => ["127.0.0.1"] },
};
const clock = { now: () => NOW };
const zones = intlZones();

function target(answer: WriteAnswer): WriteTarget {
  if (!answer.ok) throw new Error(answer.reason);
  const item = answer.items[0];
  if (item?.kind !== "upsert") throw new Error("missing event");
  return { id: item.id, version: item.version, text: item.text, occurrence: null };
}

async function setup(provider: "google" | "microsoft" | "caldav", log: string[], fixes: boolean) {
  const capture = (port: HttpPort): HttpPort => ({
    request(url, o) {
      const u = new URL(url);
      const condition = o.precondition;
      const tag = condition?.kind === "unchanged" ? condition.tag : condition?.kind === "new" ? "*" : null;
      log.push(JSON.stringify([o.method, u.pathname + u.search, tag, o.headers.prefer ?? null, o.body]));
      return port.request(url, o);
    },
  });
  const common = { clock, zones, fixes };
  if (provider === "google") {
    const g = google();
    const invite = g.plant("invite", {
      organizer: { email: host },
      attendees: [{ email: guest, self: true, responseStatus: "needsAction" }],
    });
    const deps = { ...common, http: capture(g.http) };
    return {
      writer: googleApi.makeWriter(deps),
      c: connection,
      cal: { id: "cal-1" },
      invite: { ...invite, occurrence: null, text: null },
      close: async () => {},
      list: async () => {},
      g,
    };
  }
  if (provider === "microsoft") {
    const server = await startMsDouble({
      port: 0,
      deterministic: true,
      prepare(seed: { events: unknown[]; user: { address: string } }) {
        seed.user.address = guest;
        const when = (h: number) => ({
          dateTime: new Date(Date.UTC(2026, 10, 17, h)).toISOString(),
          timeZone: "UTC",
        });
        seed.events = [
          {
            id: "invite",
            calendarId: "cal-studio",
            start: when(9),
            end: when(10),
            isOrganizer: false,
            organizer: { emailAddress: { address: host } },
            attendees: [{ emailAddress: { address: guest }, type: "required" }],
          },
        ];
      },
    });
    const c: Connection = {
      provider,
      start: null,
      credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: server.token }) },
    };
    const http = capture(fixedHostRequest(graph.microsoftHosts(server.base), way));
    const deps = { ...common, http, graphBase: server.base };
    return {
      writer: graph.makeWriter(deps),
      c,
      cal: { id: "cal-studio" },
      invite: { id: "invite", version: 'W/"revision-2"', text: null, occurrence: null },
      close: server.close,
      list: async () => {},
    };
  }
  const server = await startCalDavStandIn({ autoSchedule: true });
  server.addCalendar("studio");
  const base = `http://127.0.0.1:${server.port}`;
  const c: Connection = {
    provider,
    start: base + server.paths.start,
    credential: { kind: "basic", user: server.options.user, password: () => server.options.password },
  };
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Example//EN",
    "BEGIN:VEVENT",
    "UID:invite",
    "DTSTAMP:" + new Date(NOW).toISOString().replace(/[-:]/g, "").replace(".000", ""),
    "DTSTART;VALUE=DATE:20261117",
    "DTEND;VALUE=DATE:20261118",
    "SUMMARY:Lunch",
    `ORGANIZER:mailto:${host}`,
    `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${guest}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  server.put("studio", "invite.ics", text, '"meeting"');
  const deps = { ...common, http: capture(namedHostRequest(way)) };
  return {
    writer: dav.makeWriter(deps),
    c,
    cal: { id: base + server.paths.collection("studio") },
    invite: {
      id: base + server.paths.member("studio", "invite.ics"),
      version: '"meeting"',
      text,
      occurrence: null,
    },
    close: () => server.close(),
    list: async () => expect((await dav.makeReader(deps).listCalendars(c, signal)).ok).toBe(true),
  };
}

async function script(provider: "google" | "microsoft" | "caldav", fixes = false) {
  const log: string[] = [];
  const { writer, c, cal, invite, g, list, close } = await setup(provider, log, fixes);
  try {
    const create = async (hex: string, event: EventDraft) =>
      target(await writer.create(c, cal, { key: { hex: hex.repeat(32) }, event }, signal));
    const series = { ...draft, start: day(17), end: day(18), rule: parseRRule("FREQ=DAILY;COUNT=5")! };
    const audience = { organizer: provider === "microsoft" ? guest : null, guests: [] };
    const one = {
      ...(await create("b", series)),
      audience,
      recurringSeries: true as const,
      personalSeries: true as const,
      occurrence: day(18),
    };
    const rest = {
      ...(await create("c", series)),
      audience,
      recurringSeries: true as const,
      personalSeries: true as const,
      occurrence: day(19),
    };
    if (g)
      g.generated.set(one.id, {
        ...g.records.get(one.id),
        id: "instance",
        recurringEventId: one.id,
        originalStartTime: { date: "2026-11-18" },
        start: { date: "2026-11-18" },
        end: { date: "2026-11-19" },
      });
    // The two independent series and invitation are in place before the twelve acts.
    log.length = 0;
    await list();
    let current = await create("a", draft);
    const changes: EventChange[] = [
      { summary: "Glaze", private: false, busy: true },
      { description: "Notes" },
      { start: at(11), end: at(12) },
      { start: day(17), end: day(18) },
      { start: at(11), end: at(12) },
      { alarms: [15] },
      { private: true },
    ];
    for (const change of changes)
      current = target(
        await writer.change(
          c,
          cal,
          // The drain hands Outlook the notes the store holds with a change of the notes (this event has none
          // yet), and the event's own clock where a timed event becomes whole days (the draft's, Zurich).
          provider === "microsoft"
            ? {
                ...current,
                audience,
                ...(change.description !== undefined && { storedNotes: null }),
                ...(change.start?.kind === "date" && { originalZone: "Europe/Zurich" }),
              }
            : current,
          change,
          signal,
        ),
      );
    expect(await writer.remove(c, cal, one, signal)).toMatchObject({ ok: true });
    expect(
      await writer.endSeries(c, cal, rest, { deleteFollowing: true, then: null, mayBeDone: false }, signal),
    ).toMatchObject({ ok: true });
    expect(await writer.answer(c, cal, invite, { as: guest, reply: "ACCEPTED" }, signal)).toMatchObject({
      ok: true,
    });
    expect(await writer.remove(c, cal, current, signal)).toMatchObject({ ok: true });
    return (
      log
        .join("\n")
        .replace(/[A-Z](?=\d)|@/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")) + "\n"
    );
  } finally {
    await close();
  }
}
/**
 * What the fixes change of a log, by the original's line numbers: `n line` is a request sent instead of
 * line n, `n+ line` one sent after line n that the original does not send. Every other line is the same
 * request in the same place, and a request the original sends is never left out.
 */
function differences(before: readonly string[], after: readonly string[]): string[] {
  // The longest run of requests both logs share, by the table of its lengths.
  const shared = before.map(() => after.map(() => 0));
  const at = (i: number, j: number): number => shared[i]?.[j] ?? 0;
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      shared[i]![j] = before[i] === after[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: string[] = [];
  let [i, j] = [0, 0];
  while (j < after.length) {
    if (i < before.length && before[i] === after[j]) [i, j] = [i + 1, j + 1];
    else if (i < before.length && at(i + 1, j + 1) >= at(i, j + 1) && at(i + 1, j + 1) >= at(i + 1, j))
      out.push(`${++i} ${after[j++]}`);
    else if (i < before.length && at(i + 1, j) > at(i, j + 1))
      throw new Error("the fixes left out request " + ++i);
    else out.push(`${i}+ ${after[j++]}`);
  }
  if (i < before.length) throw new Error("the fixes left out request " + (i + 1));
  return out;
}

it.each(["google", "microsoft", "caldav"] as const)("pins twelve %s acts", async (provider) => {
  const original = await script(provider);
  const enabled = (await script(provider, true)).split("\n");
  const lines = original.split("\n");
  const changes = differences(lines, enabled);
  if (provider === "microsoft" || provider === "caldav")
    await expect(changes.join("\n") + "\n").toMatchFileSnapshot(`./requests/${provider}-enabled.snap`);
  else expect(changes).toEqual([]);
  await expect(original).toMatchFileSnapshot(`./requests/${provider}.snap`);
});

it.each(["google", "caldav:caldav.icloud.com", "caldav:dav.example.test"] as const)(
  "leaves every request to %s untouched with Microsoft alone enabled",
  async (place) => {
    const provider = place === "google" ? "google" : "caldav";
    const enabled = providerEnabled(["microsoft"], place);
    expect(enabled).toBe(false);
    expect(await script(provider, enabled)).toEqual(await script(provider));
  },
);
