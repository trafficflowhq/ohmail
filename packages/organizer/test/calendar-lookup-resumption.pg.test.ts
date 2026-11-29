import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeReader, makeWriter } from "@ohmail/cal-providers/caldav";
import { textOf, type HttpPort } from "@ohmail/cal-providers/request";
import { pinnedHttpRequest } from "@trafficflow/core/net";
import { calCalendars, calConnections, calEvents, calWrites } from "@trafficflow/db";
import { guardedRequest } from "../../cal-providers/src/request/guarded.js";
import { startCalDavStandIn, type StandIn } from "../../cal-providers/test/caldav-stand-in.js";
import { loadDueConnections } from "../src/calendar/roster.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import { calendarWriteDrain } from "../src/calendar/write-drain.js";
import { LIST_EVERY_MS, WAIT_DAY_MS } from "../src/calendar/words.js";
import {
  AVAILABLE,
  Secret,
  ZONES,
  capturedLog,
  connectionOf,
  depsFor,
  openWorld,
  providersOf,
  recordWrite,
  seedConnection,
  type World,
} from "./_calendar-world.js";

const signal = new AbortController().signal;
const network = guardedRequest({
  writes: true,
  resolver: { resolve: async () => ["127.0.0.1"] },
  policy: { kind: "own-network" },
  hosts: null,
  limits: { connectMs: 2000, totalMs: 5000, maxRedirects: 5, maxBodyBytes: 1024 * 1024 },
  request(url, options) {
    const local = new URL(url);
    const host = local.host;
    local.hostname = "127.0.0.1";
    return pinnedHttpRequest(local.href, { ...options, headers: { ...options.headers, host } });
  },
});
const encoder = new TextEncoder();
const event = (uid: string, title: string) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Calendar fixture//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20261113T120000Z",
    "DTSTART:20261118T090000Z",
    "DTEND:20261118T100000Z",
    `SUMMARY:${title}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");

describe.skipIf(!AVAILABLE)("scheduled CalDAV discovery recovery", () => {
  let w: World;
  const servers: StandIn[] = [];
  beforeAll(async () => {
    w = await openWorld();
  }, 120_000);
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });
  afterAll(async () => {
    await w?.close();
  });

  async function account() {
    const server = await startCalDavStandIn();
    servers.push(server);
    server.addCalendar("Personal", { owner: server.paths.principal });
    const shared = server.addCalendar("Shared", { owner: "/another-principal/" });
    server.addCalendar("Other");
    server.put("Shared", "saved.ics", event("shared", "Saved"));
    const seeded = await seedConnection(w, {
      provider: "caldav",
      serverUrl: `http://127.0.0.1:${server.port}/`,
      credential: { kind: "basic", user: server.options.user, password: new Secret(server.options.password) },
    });
    const answer: { mode: "good" | "short-event-hold" | "redirect" } = { mode: "good" };
    let homeLookups = 0;
    let now = Date.now();
    const clock = { now: () => now };
    const http: HttpPort = {
      async request(url, request) {
        const home =
          request.method === "PROPFIND" &&
          request.headers.depth === "1" &&
          new URL(url).pathname === server.paths.home;
        if (home) homeLookups++;
        if (home && answer.mode === "redirect") return { arrived: false, reason: "redirect_invalid" };
        const res = await network.request(url, request);
        if (!res.arrived || answer.mode !== "short-event-hold") return res;
        if (request.method === "REPORT") {
          return {
            ...res,
            status: 503,
            header: (name) => (name === "retry-after" ? "120" : res.header(name)),
          };
        }
        if (home) {
          const href = `<href>${server.paths.collection("Other")}</href>`;
          const failure = `<response>${href}<status>HTTP/1.1 503 Unavailable</status></response>`;
          const body = textOf(res.body).replace(new RegExp(`<response>${href}.*?</response>`), failure);
          return { ...res, body: encoder.encode(body) };
        }
        return res;
      },
    };
    const adapter = { clock, http, zones: ZONES };
    const deps = depsFor(
      w,
      providersOf({ caldav: { reader: makeReader(adapter), writer: makeWriter(adapter), http } }),
      {
        clock,
        drainWrites: calendarWriteDrain({ clock, zones: ZONES, log: capturedLog().log }),
      },
    );
    const turn = async () => {
      const [due] = await loadDueConnections(deps.db, new Date(now), 1, (id) => eq(id, seeded.accountId));
      return due && calendarSyncPass(deps, due, signal);
    };
    expect(await turn()).toMatchObject({ kind: "synced", calendars: 3 });
    return {
      ...seeded,
      answer,
      clock,
      shared,
      turn,
      listings: () => homeLookups,
      advance(ms: number) {
        now += ms;
      },
    };
  }

  it("sends a queued edit when the provider restores access at a short event deadline", async () => {
    const t = await account();
    t.advance(LIST_EVERY_MS);
    t.answer.mode = "short-event-hold";
    const eventDeadline = t.clock.now() + 120_000;
    expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "throttled", untilMs: eventDeadline });
    const [saved] = await w.db
      .select({ id: calEvents.id, updatedAt: calEvents.updatedAt, calendarId: calEvents.calendarId })
      .from(calEvents)
      .where(eq(calEvents.accountId, t.accountId));
    const edit = await recordWrite(w, {
      accountId: t.accountId,
      key: "edit-shared",
      act: {
        kind: "calendar_event_update",
        eventId: saved!.id,
        base: saved!.updatedAt.toISOString(),
        scope: { kind: "record" },
        change: { title: "Edited share" },
      },
    });
    const access = async () => {
      const [calendar] = await w.db
        .select({ access: calCalendars.access })
        .from(calCalendars)
        .where(eq(calCalendars.id, saved!.calendarId));
      return calendar?.access;
    };
    t.advance(65_000);
    t.answer.mode = "good";
    t.shared.privileges = ["read"];
    expect(await t.turn()).toMatchObject({ kind: "synced", calendars: 0 });
    expect(await access()).toBe("reader");

    const listed = t.listings();
    t.advance(55_000);
    t.shared.privileges = ["read", "write-content", "bind", "unbind"];
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    const [write] = await w.db
      .select({ state: calWrites.state })
      .from(calWrites)
      .where(eq(calWrites.id, edit.id));
    expect(write?.state).toBe("applied");
    expect(await access()).toBe("writer");
    expect(t.listings()).toBe(listed);
  });

  it("takes a saved pre-upgrade day hold from a calendar-home lookup redirect refusal", async () => {
    const t = await account();
    t.advance(LIST_EVERY_MS);
    t.answer.mode = "redirect";
    expect(await t.turn()).toMatchObject({
      kind: "backed_off",
      word: "redirect_invalid",
      untilMs: t.clock.now() + 60_000,
    });
    const deadline = new Date(t.clock.now() + WAIT_DAY_MS);
    // The older worker stored only the fault and its deadline.
    await w.db
      .update(calConnections)
      .set({ listToken: null, nextPollAt: deadline })
      .where(eq(calConnections.id, t.connectionId));
    expect(await connectionOf(w, t.accountId, t.connectionId)).toMatchObject({
      errorCode: "redirect_invalid",
      status: "failing",
      nextPollAt: deadline,
    });
    t.answer.mode = "good";
    t.advance(65_000);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
  });
});
