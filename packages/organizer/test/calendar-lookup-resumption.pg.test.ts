import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { makeReader, makeWriter } from "@ohmail/cal-providers/caldav";
import { textOf, type HttpPort } from "@ohmail/cal-providers/request";
import { pinnedHttpRequest } from "@trafficflow/core/net";
import { calCalendars, calConnections, calEvents, calWrites } from "@trafficflow/db";
import { guardedRequest } from "../../cal-providers/src/request/guarded.js";
import { startCalDavStandIn, type StandIn } from "../../cal-providers/test/caldav-stand-in.js";
import { loadDueConnections } from "../src/calendar/roster.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import { calendarWriteDrain } from "../src/calendar/write-drain.js";
import { LIST_EVERY_MS, TOKEN_POLL_MS, WAIT_DAY_MS } from "../src/calendar/words.js";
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
  sealCredential,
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

  async function account(withMove = false) {
    const server = await startCalDavStandIn({ nativeMove: true });
    servers.push(server);
    const personal = server.addCalendar("Personal", { owner: server.paths.principal });
    const shared = server.addCalendar("Shared", { owner: "/another-principal/" });
    server.addCalendar("Other", { owner: server.paths.principal });
    if (withMove) server.put("Other", "move.ics", event("movable", "Movable"));
    server.put("Shared", "saved.ics", event("shared", "Saved"));
    const seeded = await seedConnection(w, {
      provider: "caldav",
      serverUrl: `http://127.0.0.1:${server.port}/`,
      credential: { kind: "basic", user: server.options.user, password: new Secret(server.options.password) },
    });
    const answer: {
      mode: "good" | "short-event-hold" | "redirect" | "forbidden-report";
      failAccessOn?: number;
    } = { mode: "good" };
    let homeLookups = 0;
    let now = Date.now();
    const clock = { now: () => now };
    const http: HttpPort = {
      async request(url, request) {
        const access =
          request.method === "PROPFIND" &&
          request.headers.depth === "0" &&
          request.body?.includes("current-user-privilege-set");
        if (access && Number(new URL(url).port) === answer.failAccessOn)
          return { arrived: false, reason: "timeout" };
        const home =
          request.method === "PROPFIND" &&
          request.headers.depth === "1" &&
          new URL(url).pathname === server.paths.home;
        if (home) homeLookups++;
        if (home && answer.mode === "redirect") return { arrived: false, reason: "redirect_invalid" };
        const res = await network.request(url, request);
        if (
          res.arrived &&
          answer.mode === "forbidden-report" &&
          request.method === "REPORT" &&
          new URL(url).pathname === server.paths.collection("Other")
        )
          return { ...res, status: 403 };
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
    const turn = async (connectionId = seeded.connectionId) => {
      const due = (
        await loadDueConnections(deps.db, new Date(now), 2, (id) => eq(id, seeded.accountId))
      ).find(({ id }) => id === connectionId);
      return due && calendarSyncPass(deps, due, signal);
    };
    expect(await turn()).toMatchObject({ kind: "synced", calendars: 3 });
    return {
      ...seeded,
      answer,
      clock,
      shared,
      personal,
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

  it.each(["create", "move"] as const)(
    "sends a queued %s once calendar write access returns",
    async (action) => {
      const t = await account(action === "move");
      t.advance(LIST_EVERY_MS);
      t.answer.mode = "short-event-hold";
      expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "throttled" });
      const calendars = await w.db
        .select()
        .from(calCalendars)
        .where(eq(calCalendars.connectionId, t.connectionId));
      const destination = calendars.find(
        ({ name }) => name === (action === "create" ? "Shared" : "Personal"),
      )!;
      const source = calendars.find(({ name }) => name === "Other")!;
      const [saved] = await w.db.select().from(calEvents).where(eq(calEvents.calendarId, source.id));
      const queued = await recordWrite(w, {
        accountId: t.accountId,
        key: action,
        act:
          action === "create"
            ? {
                kind: "calendar_event_create",
                eventId: randomUUID(),
                calendarId: destination.id,
                event: {
                  title: "New event",
                  start: { kind: "instant", value: "20261118T110000Z" },
                  end: { kind: "instant", value: "20261118T120000Z" },
                  notes: null,
                  place: null,
                  callLink: null,
                  busy: true,
                  private: false,
                  repeat: null,
                  invitees: [],
                  alarms: [],
                },
              }
            : {
                kind: "calendar_event_move",
                eventId: saved!.id,
                base: saved!.updatedAt.toISOString(),
                toCalendarId: destination.id,
              },
      });

      const target = action === "create" ? t.shared : t.personal;
      t.advance(65_000);
      t.answer.mode = "good";
      target.privileges = ["read"];
      expect(await t.turn()).toMatchObject({ kind: "synced", calendars: 0 });
      const [held] = await w.db
        .select({ access: calCalendars.access })
        .from(calCalendars)
        .where(eq(calCalendars.id, destination.id));
      expect(held?.access).toBe("reader");
      t.advance(55_000);
      target.privileges = ["read", "write-content", "bind", "unbind"];
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      const [write] = await w.db
        .select({ state: calWrites.state, refusal: calWrites.refusal })
        .from(calWrites)
        .where(eq(calWrites.id, queued.id));
      expect(write).toMatchObject({ state: "applied", refusal: null });
    },
  );

  it("keeps a move queued if the other connection cannot confirm destination access", async () => {
    const t = await account(true);
    const destinationServer = await startCalDavStandIn({ user: "destination-fixture" });
    servers.push(destinationServer);
    const target = destinationServer.addCalendar("Destination", { owner: destinationServer.paths.principal });
    const url = `http://127.0.0.1:${destinationServer.port}/`;
    const [connection] = await w.db
      .insert(calConnections)
      .values({
        accountId: t.accountId,
        provider: "caldav",
        label: "Other connection",
        status: "active",
        serverUrl: url,
      })
      .returning({ id: calConnections.id });
    await sealCredential(
      w,
      t.accountId,
      connection!.id,
      {
        kind: "basic",
        server: url,
        user: destinationServer.options.user,
        password: new Secret(destinationServer.options.password),
      },
      null,
    );
    expect(await t.turn(connection!.id)).toMatchObject({ kind: "synced", calendars: 1 });
    const [destination] = await w.db
      .select()
      .from(calCalendars)
      .where(eq(calCalendars.connectionId, connection!.id));
    const [source] = await w.db
      .select()
      .from(calEvents)
      .where(and(eq(calEvents.accountId, t.accountId), eq(calEvents.title, "Movable")));
    // This is the copy-and-remove payload the write door records for a move between connections.
    const queued = await recordWrite(w, {
      accountId: t.accountId,
      key: "move-between-connections",
      act: {
        kind: "calendar_event_move",
        eventId: source!.id,
        base: source!.updatedAt.toISOString(),
        toCalendarId: destination!.id,
        copyThenRemove: true,
      },
    });
    await w.db
      .update(calWrites)
      .set({
        payload: sql`${calWrites.payload} || ${JSON.stringify({
          transfer: {
            source: source!.providerId,
            fields: {
              title: "Movable",
              start: { kind: "instant", value: "20261118T090000Z" },
              end: { kind: "instant", value: "20261118T100000Z" },
              notes: null,
              place: null,
              callLink: null,
              busy: true,
              private: false,
              repeat: null,
              invitees: [],
              alarms: [],
            },
          },
        })}::jsonb`,
      })
      .where(eq(calWrites.id, queued.id));

    await w.db.update(calCalendars).set({ access: "reader" }).where(eq(calCalendars.id, destination!.id));
    t.advance(TOKEN_POLL_MS);
    t.answer.failAccessOn = destinationServer.port;
    await t.turn();
    const write = async () => (await w.db.select().from(calWrites).where(eq(calWrites.id, queued.id)))[0];
    expect(await write()).toMatchObject({ state: "pending", nextAttemptAt: expect.any(Date) });
    expect(target.members.size).toBe(0);
    delete t.answer.failAccessOn;
    await w.db
      .update(calWrites)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(calWrites.id, queued.id));
    t.advance(TOKEN_POLL_MS);
    await t.turn();
    expect(await write()).toMatchObject({ state: "applied" });
    expect(target.members.size).toBe(1);
  });

  it.each([false, true])(
    "retries a pre-upgrade lookup hold with an earlier event refusal: %s",
    async (earlierRefusal) => {
      const t = await account(earlierRefusal);
      if (earlierRefusal) {
        t.advance(TOKEN_POLL_MS);
        t.answer.mode = "forbidden-report";
        expect(await t.turn()).toMatchObject({ kind: "synced" });
        const calendars = await w.db
          .select()
          .from(calCalendars)
          .where(eq(calCalendars.connectionId, t.connectionId));
        expect(calendars.find(({ name }) => name === "Other")).toMatchObject({
          errorCode: "forbidden",
          readOwner: expect.any(String),
        });
      }
      t.advance(earlierRefusal ? LIST_EVERY_MS - TOKEN_POLL_MS : LIST_EVERY_MS);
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
    },
  );
});
