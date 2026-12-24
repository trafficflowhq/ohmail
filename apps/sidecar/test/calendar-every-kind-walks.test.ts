import { randomBytes, randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopWindowThrough } from "../../../test/support/desktop-window-bridge.js";
import { createApp } from "@trafficflow/api";
import {
  fencedAccountWrite, recordCalendarChanges, sweepMailboxData, CALENDAR_RECORD_KINDS, type CalendarChange, type LedgerTx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  accounts, calAlarms, calAttendees, calCalendars, calConnections, calEvents, calSettings, calSuggestions, calWrites, changeLog,
  mailboxes,
} from "@trafficflow/db/mail";
import { SyncService, dbFor } from "@trafficflow/services/mail";
import { calendarFeed, setCalendarSettings } from "@trafficflow/services/calendar";
import { calendarRoutes } from "@trafficflow/api/calendar";
import { HttpAdapter, MemoryMirrorStore, NAMED_FEED_KINDS, OhmailEngine, SYNC_ENTITY_TYPES } from "@ohmail/client-engine";
import type { CalendarEventRecord, CalendarRecordKind, SyncChange, SyncResponse } from "@ohmail/wire";
import { syncRoutes } from "../../../packages/api/src/routes/sync.js";
import { makeDeps, seedMailbox, seedSession, FIXED_NOW } from "../../../packages/api/test/helpers.js";
import { openLocalDb, type OpenLocalDb } from "../src/db.js";
import { ensureLocalWorld } from "../src/identity.js";
import { createCloudMirror as makeCloudMirror, CLOUD_SYNC_TYPES } from "../src/cloud-mirror.js";
import { createCloudSidecar, MIRROR_OWNER_FILE, type CloudSidecar } from "../src/cloud-engine.js";
import { encodeMirrorRecord } from "../src/cloud-origin.js";
import { removeCalendarChange, storeCalendarSwitch, wipeCalendarCopy } from "../src/cloud-mirror-calendar.js";
import type { CloudAuth } from "../src/cloud-auth.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { idleSession } from "./fixtures/cloud-auth-double.js";
import { tearDown, tracked } from "./_teardown.js";

/**
 * EVERY CALENDAR KIND WALKS THE WHOLE WAY: a row on the server, its change through the one door,
 * the real `/sync` route, a device's store; the desktop's copy of the Cloud account through its
 * own pull, that copy's own feed (the local door), and a second device's store reading it. The
 * two devices must hold the same records. The two silent ways a kind used to be lost are what this
 * refuses: a kind without its builder reaches a device as a deletion, and a kind without the
 * desktop's storing case is fetched and dropped.
 */

const mirrors: ReturnType<typeof makeCloudMirror>[] = [];
const createCloudMirror = tracked(makeCloudMirror, mirrors);
const opens: OpenLocalDb[] = [];
const dirs: string[] = [];
const sidecars: CloudSidecar[] = [];
afterEach(() => tearDown({ stop: [mirrors, sidecars], close: opens, remove: dirs }));

const OWN = "me@ohmail.test";
const at = (h: number) => new Date(FIXED_NOW.getTime() + h * 3_600_000);

/**
 * A server with a calendar (the word: its port and routes), an account that switched it on through
 * the switch's own service, one row of every kind, and their changes. `word: false` is a server
 * that keeps none: the same rows, no port, no routes.
 */
async function server(events = 1, opts: { word?: boolean; marks?: boolean; logCalendarChanges?: boolean } = {}) {
  const word = opts.word ?? true;
  const { db, deps, clock } = await makeDeps();
  if (word) deps.services = { ...deps.services, calendar: calendarFeed } as never;
  const s = await seedSession(db, { now: FIXED_NOW });
  const mailboxId = await seedMailbox(db, { accountId: s.accountId });
  const ids = { connection: randomUUID(), calendar: randomUUID(), suggestion: randomUUID(), events: [] as string[] };
  const ctx = { db: dbFor(db, s.accountId), accountId: s.accountId, userId: s.userId, now: () => FIXED_NOW, requestId: "switch" } as never;
  await setCalendarSettings(ctx, { enabled: true });
  await db.insert(calConnections).values({
    id: ids.connection, accountId: s.accountId, provider: "caldav", label: "Work", serverUrl: "https://dav.example.test/cal/me/",
    principal: "/principals/me/", listToken: "never-sent", mailboxId,
  });
  await db.insert(calCalendars).values({
    id: ids.calendar, accountId: s.accountId, connectionId: ids.connection, providerId: "/cal/me/work/", name: "Work",
    color: "#336699", access: "owner", timeZone: "Europe/Zurich", syncToken: "never-sent",
  });
  await db.insert(calAlarms).values({ accountId: s.accountId, calendarId: ids.calendar, minutesBefore: 15 });
  for (let i = 0; i < events; i++) {
    const id = randomUUID();
    ids.events.push(id);
    const organizer = "boss" + String.fromCharCode(64) + "example.test";
    const stamp = (hour: number) => new Date(Date.UTC(2026, 6, 28, hour)).toISOString().replace(/[-:]|\.\d{3}/g, "");
    const original = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Calendar fixture//EN", "BEGIN:VEVENT",
      `UID:fixture-${i}`, `DTSTAMP:${stamp(12)}`, `DTSTART:${stamp(14)}`,
      `ORGANIZER;CN=Boss:mailto:${organizer}`, "X-PRIVATE:never-sent", "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    await db.insert(calEvents).values({
      id, accountId: s.accountId, calendarId: ids.calendar, providerId: `/cal/me/work/${i}.ics`, versionTag: "never-sent",
      uid: `uid-${i}@example.test`, title: `Meeting ${i}`, notes: "Agenda", place: "Room 1",
      startKind: "zoned", startLocal: "20260728T140000", startZone: "Europe/Zurich",
      endKind: "zoned", endLocal: "20260728T150000", endZone: "Europe/Zurich",
      startsAt: at(i), endsAt: at(i + 1), organizer, organizerName: "Boss", myAnswer: "accepted",
      original, ...(i === 0 ? { repeatRule: "FREQ=WEEKLY;COUNT=4", excludedDates: [{ kind: "zoned", value: "20260804T140000", zone: "Europe/Zurich" }] } : {}),
    });
    await db.insert(calAttendees).values([
      { accountId: s.accountId, eventId: id, address: "a@example.test", name: "A", role: "chair", answer: "accepted" },
      { accountId: s.accountId, eventId: id, address: "b@example.test", name: null, role: "optional", answer: "none" },
    ]);
    await db.insert(calAlarms).values({ accountId: s.accountId, eventId: id, minutesBefore: 10 });
  }
  if (opts.marks === true) {
    // A person's change owed to the provider, and an earlier one the provider refused: both ride the event's record.
    const act = (title: string) => ({ v: 1, act: { kind: "calendar_event_update", eventId: ids.events[0]!, base: FIXED_NOW.toISOString(), scope: { kind: "record" }, change: { title } }, after: null, part: null });
    await db.insert(calWrites).values([
      { accountId: s.accountId, calendarId: ids.calendar, eventId: ids.events[0]!, op: "update", payload: act("Refused"), idempotencyKey: "press-1", state: "refused", refusal: "version_stale", createdAt: at(-2) },
      { accountId: s.accountId, calendarId: ids.calendar, eventId: ids.events[0]!, op: "update", payload: act("Owed"), idempotencyKey: "press-2", state: "pending", createdAt: at(-1) },
    ]);
  }
  await db.insert(calSuggestions).values({
    id: ids.suggestion, accountId: s.accountId, messageId: randomUUID(), mailboxId, evidence: "dates",
    proposed: { title: "Lunch", start: { kind: "date", value: "20260801" }, end: null, place: null }, sourceWords: "lunch on Saturday",
  });
  const changes: CalendarChange[] = [
    { kind: "calendar_connection", id: ids.connection, op: "create" },
    { kind: "calendar", id: ids.calendar, op: "create" },
    ...ids.events.map((id): CalendarChange => ({ kind: "calendar_event", id, op: "create" })),
    { kind: "calendar_suggestion", id: ids.suggestion, op: "create" },
  ];
  if (opts.logCalendarChanges !== false) {
    for (let i = 0; i < changes.length; i += 200) {
      await fencedAccountWrite(db as never, { accountId: s.accountId }, (tx) => recordCalendarChanges(tx as never, s.accountId, changes.slice(i, i + 200)));
    }
  }
  const app = createApp(word ? [...syncRoutes, ...calendarRoutes] : syncRoutes);
  const route = (path: string, init: RequestInit = {}): Promise<Response> => app.handle(
    new Request(`http://localhost${path}`, {
      ...init, headers: { authorization: `Bearer ${s.token}`, "x-requested-with": "ohmail", "content-type": "application/json" },
    }),
    { ...deps, session: null, idempotency: null } as never,
  );
  /** The account's switch, flipped a minute later through its own route, as a person's press does. */
  const flip = async (enabled: boolean): Promise<void> => {
    clock.advance(60_000);
    const res = await route("/calendar/settings", { method: "PATCH", body: JSON.stringify({ enabled }) });
    expect(res.status).toBe(200);
  };
  return { db, s, mailboxId, ids, route, flip };
}

const TYPES = `types=${CLOUD_SYNC_TYPES.join(",")}`;

/** Every page of the route from `since`, applied to a device's store as the engine applies them. */
async function drain(route: (p: string) => Promise<Response>, limit = 500): Promise<{ store: MemoryMirrorStore; pages: SyncResponse[] }> {
  const store = new MemoryMirrorStore();
  await store.load();
  const pages: SyncResponse[] = [];
  let since = "0";
  for (let n = 0; n < 50; n++) {
    const res = await route(`/sync?since=${since}&limit=${limit}&${TYPES}`);
    expect(res.status).toBe(200);
    const page = await res.json() as SyncResponse;
    pages.push(page);
    await store.applyResponse(page as never);
    since = page.cursor;
    if (!page.hasMore) break;
  }
  return { store, pages };
}

const held = (store: MemoryMirrorStore, kind: CalendarRecordKind) =>
  store.entries(kind).filter((r) => r.entity !== null).map((r) => r.entity as Record<string, unknown>)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

/** The desktop's copy of the Cloud account: its own pull against the real route. */
async function desktopCopy(route: (p: string) => Promise<Response>, mailboxId: string, snapshot?: (path: string) => Promise<Response>, calendarFacts = false) {
  const dataDir = await freshDataDir("ohmail-cal-walk-");
  dirs.push(dataDir);
  const opened = await openLocalDb(dataDir);
  opens.push(opened);
  const world = await ensureLocalWorld(opened.db, { address: OWN, now: new Date() });
  const auth: CloudAuth = {
    authedFetch: async (path: string) => {
      if (path.startsWith("/mailboxes")) return new Response(JSON.stringify(mailboxList([hostedMailbox(mailboxId, OWN)])), { status: 200 });
      // No first load of the calendar here: the whole log is read from the start.
      if (path.startsWith("/sync/snapshot")) {
        if (snapshot && new URL(path, "http://localhost").searchParams.get("phase") === "calendar") return snapshot(path);
        return new Response(JSON.stringify({ asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 500 } }), { status: 200 });
      }
      if (path.startsWith("/sync")) return route(path);
      if (path.startsWith("/messages/bodies")) return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
      return new Response("not found", { status: 404 });
    },
    currentTokens: () => ({ accessToken: "a", refreshToken: "r" }),
    sealState: () => ({ sealed: true, reason: null }),
    ...idleSession,
  } as unknown as CloudAuth;
  const cursorPath = join(dataDir, "cloud-cursor.json");
  /** A mirror over this copy, as a launch makes one: it reads its cursor file afresh. */
  const launch = () => createCloudMirror({ db: opened.db, world, cursorPath, now: () => new Date(), auth });
  const mirror = launch();
  await mirror.pullOnce();
  await mirror.pullOnce();
  // The account's switch came with the settings record, which the copy's settings arm stores.
  expect((await opened.db.select({ at: calSettings.enabledAt }).from(calSettings))[0]?.at).toEqual(FIXED_NOW);
  // THE LOCAL DOOR: the copy's own feed, which the desktop's window reads.
  const local = await new SyncService().getChanges(
    { db: dbFor(opened.db, world.accountId), accountId: world.accountId, userId: null, now: () => new Date(), requestId: "local", storeGeneration: undefined } as never,
    { since: "0", limit: 2000, types: [...CALENDAR_RECORD_KINDS, "settings"], calendar: calendarFeed, ...(calendarFacts && { calendarFacts }) },
  );
  const second = new MemoryMirrorStore();
  await second.load();
  await second.applyResponse(local as never);
  return { db: opened.db, world, second, mirror, launch, cursorPath };
}

describe("every calendar kind walks from a row to two devices", () => {
  it("resumes a late snapshot failure, yields on a repeated cursor and restarts a rejected one", async () => {
    const srv = await server(20, { logCalendarChanges: false });
    const cursors: (string | null)[] = [];
    let feedReads = 0;
    const desk = await desktopCopy((path) => {
      feedReads++;
      return srv.route(path);
    }, srv.mailboxId, async (path) => {
      const url = new URL(path, "http://localhost");
      cursors.push(url.searchParams.get("cursor"));
      if (cursors.length === 15) return new Response(null, { status: 503 });
      if (cursors.length === 17) return new Response(null, { status: 410 });
      url.searchParams.set("limit", "1");
      const page = await srv.route(url.pathname + url.search);
      if (cursors.length !== 16) return page;
      return Response.json({ ...await page.json(), nextCursor: cursors.at(-1) });
    });
    expect(cursors).toHaveLength(15);
    expect(cursors[14]).toEqual(expect.any(String));
    expect((await desk.db.select().from(calEvents))).toHaveLength(14);
    expect(feedReads).toBeGreaterThanOrEqual(2);
    await desk.mirror.stop();
    const resumed = desk.launch();
    await resumed.pullOnce();
    expect(cursors).toHaveLength(16);
    expect(cursors[15]).toBe(cursors[14]);
    expect((await desk.db.select().from(calEvents))).toHaveLength(14);
    await resumed.stop();
    const retried = desk.launch();
    await retried.pullOnce();
    expect(cursors).toHaveLength(17);
    expect(cursors[16]).toBe(cursors[14]);
    await retried.stop();
    const restarted = desk.launch();
    await restarted.pullOnce();
    expect(cursors[17]).toBeNull();
    expect(cursors).toHaveLength(25);
    await restarted.pullOnce();
    expect(cursors).toHaveLength(33);
    await restarted.pullOnce();
    expect((await desk.db.select({ id: calEvents.id }).from(calEvents)).map(({ id }) => id).sort())
      .toEqual([...srv.ids.events].sort());
  }, 120_000);

  it("a calendar's reminders for timed events and for whole days stay apart on a device and through the desktop's copy", async () => {
    for (const [timed, day, shared] of [[[15], [900], []], [[15], [], []], [[], [900], []], [[15, 60], [60, 900], [60]]] as const) {
      const srv = await server();
      // As the worker stores what a CalDAV calendar names: each kind under its own word.
      await srv.db.delete(calAlarms).where(and(eq(calAlarms.accountId, srv.s.accountId), eq(calAlarms.calendarId, srv.ids.calendar)));
      await srv.db.insert(calAlarms).values([
        ...timed.map((minutesBefore) => ({ accountId: srv.s.accountId, calendarId: srv.ids.calendar, minutesBefore, method: "notice-timed" })),
        ...day.map((minutesBefore) => ({ accountId: srv.s.accountId, calendarId: srv.ids.calendar, minutesBefore, method: "notice-day" })),
      ]);
      const notices = (minutes: readonly number[]) => minutes.map((minutesBefore) => ({ minutesBefore, method: "notice" }));
      const { store } = await drain(srv.route);
      const [device] = held(store, "calendar");
      // The one list a build before the two kinds reads holds only what both share.
      expect([device!.defaultAlarms, device!.defaultTimedAlarms, device!.defaultDayAlarms]).toEqual([notices(shared), notices(timed), notices(day)]);
      const desk = await desktopCopy(srv.route, srv.mailboxId);
      expect(held(desk.second, "calendar")).toEqual(held(store, "calendar"));
    }
  }, 240_000);

  it("a device and the desktop's copy hold the same four records, and nothing the record never carries", async () => {
    const srv = await server();
    const { store } = await drain(srv.route);
    for (const kind of CALENDAR_RECORD_KINDS) expect(held(store, kind), kind).toHaveLength(1);
    const [event] = held(store, "calendar_event");
    expect(event).toMatchObject({
      title: "Meeting 0", start: { kind: "zoned", value: "20260728T140000", zone: "Europe/Zurich" },
      repeat: { rules: ["FREQ=WEEKLY;COUNT=4"] }, organizer: { address: "boss@example.test", name: "Boss" },
      invitees: [{ address: "a@example.test", role: "chair" }, { address: "b@example.test", role: "optional" }],
      alarms: [{ minutesBefore: 10, method: "notice" }], cut: false,
    });
    expect(held(store, "calendar")[0]).toMatchObject({ defaultAlarms: [{ minutesBefore: 15, method: "notice" }], access: "owner" });
    expect(held(store, "calendar_connection")[0]).toMatchObject({ serverHost: "dav.example.test", grantMailboxId: srv.mailboxId });
    const wire = JSON.stringify([...CALENDAR_RECORD_KINDS].flatMap((k) => held(store, k)));
    for (const secret of ["never-sent", "/principals/", "/cal/me/", "BEGIN:VEVENT"]) expect(wire).not.toContain(secret);

    const desk = await desktopCopy(srv.route, srv.mailboxId);
    expect(held(desk.second, "calendar_connection")[0]).toMatchObject({
      serverHost: "dav.example.test", repeatShapes: expect.arrayContaining(["weekly/never"]),
    });
    for (const kind of CALENDAR_RECORD_KINDS) {
      expect(held(desk.second, kind), `${kind} through the desktop's copy`).toEqual(held(store, kind));
    }
  }, 120_000);

  it.each(["google", "microsoft", "caldav"] as const)(
    "serves the organizer's %s cancellation choices on the first read, the feed and the desktop copy",
    async (provider) => {
      const srv = await server();
      const id = srv.ids.events[0]!;
      const address = (name: string) => name + String.fromCharCode(64) + "example.test";
      const organizer = address("host");
      const guest = address("guest");
      const rule = "FREQ=WEEKLY;COUNT=4";
      await srv.db.update(calConnections).set({ provider, principal: organizer })
        .where(eq(calConnections.id, srv.ids.connection));
      const stamp = FIXED_NOW.toISOString().replace(/[-:]|\.\d{3}/g, "");
      const original = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Calendar fixture//EN", "BEGIN:VEVENT",
        "UID:workshop", `DTSTAMP:${stamp}`, "DTSTART;VALUE=DATE:20260728", "DTEND;VALUE=DATE:20260729",
        `RRULE:${rule}`, `ORGANIZER:mailto:${organizer}`, `ATTENDEE:mailto:${guest}`,
        "END:VEVENT", "END:VCALENDAR", "",
      ].join("\r\n");
      await srv.db.update(calEvents).set({
        uid: "workshop", organizer, myAnswer: null, repeatRule: rule, excludedDates: null,
        startKind: "date", startLocal: "20260728", startZone: null,
        endKind: "date", endLocal: "20260729", endZone: null,
        startsAt: new Date(Date.UTC(2026, 6, 28)), endsAt: new Date(Date.UTC(2026, 7, 19)),
        original: provider === "caldav" ? original : null,
      }).where(eq(calEvents.id, id));
      await srv.db.delete(calAttendees).where(eq(calAttendees.eventId, id));
      await srv.db.insert(calAttendees).values({ accountId: srv.s.accountId, eventId: id, address: guest });
      const capabilities = {
        ownOrganizer: true, personalSeries: true, invitees: [{ address: guest, answer: "none" }],
        deleteScopes: ["record", "occurrence", "following"],
        deleteMembers: [{ at: null, range: false, organizer, guests: [{ address: guest }] }],
      };
      const page = await srv.route(`/sync/snapshot?phase=calendar&${TYPES}`);
      expect(page.status).toBe(200);
      const first = await page.json() as { changes: SyncChange[] };
      expect(first.changes.find((change) => change.id === id)?.entity, "first read").toMatchObject(capabilities);
      const { store } = await drain(srv.route);
      const [fresh] = held(store, "calendar_event");
      expect(fresh, "hosted feed").toMatchObject(capabilities);
      const desk = await desktopCopy(srv.route, srv.mailboxId);
      const [cached] = held(desk.second, "calendar_event");
      expect(cached, "desktop feed").toMatchObject(capabilities);
      expect(cached?.deleteMembers).toEqual(fresh?.deleteMembers);
    },
    120_000,
  );

  it("keeps a shared calendar's delete choices without granting organizer rights", async () => {
    const srv = await server();
    const id = srv.ids.events[0]!;
    await srv.db.update(calCalendars).set({ access: "writer" }).where(eq(calCalendars.id, srv.ids.calendar));
    const stamp = FIXED_NOW.toISOString().replace(/[-:]|\.\d{3}/g, "");
    const original = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Calendar fixture//EN", "BEGIN:VEVENT",
      "UID:birthday", `DTSTAMP:${stamp}`, "DTSTART;VALUE=DATE:20260728", "DTEND;VALUE=DATE:20260729",
      "RRULE:FREQ=YEARLY", "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    await srv.db.update(calEvents).set({
      uid: "birthday", organizer: null, organizerName: null, myAnswer: null, repeatRule: "FREQ=YEARLY",
      excludedDates: null, startKind: "date", startLocal: "20260728", startZone: null,
      endKind: "date", endLocal: "20260729", endZone: null,
      startsAt: new Date(Date.UTC(2026, 6, 28)), endsAt: null, original,
    }).where(eq(calEvents.id, id));
    await srv.db.delete(calAttendees).where(eq(calAttendees.eventId, id));
    const { store } = await drain(srv.route);
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    for (const copy of [store, desk.second]) {
      const [event] = held(copy, "calendar_event");
      expect(event).toMatchObject({
        deleteScopes: ["record", "occurrence", "following"],
        deleteMembers: [{ at: null, range: false, organizer: null, guests: [] }],
      });
      expect(event).not.toHaveProperty("ownOrganizer");
    }
  }, 120_000);

  it("keeps a CalDAV calendar's native move capability through the desktop copy", async () => {
    const srv = await server();
    await srv.db.update(calCalendars).set({ nativeMove: true }).where(eq(calCalendars.id, srv.ids.calendar));
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    expect(held(desk.second, "calendar")[0]).toMatchObject({ nativeMove: true });
  }, 120_000);

  it("keeps Google event type and shared organizer evidence in the feed and desktop copy", async () => {
    const srv = await server(2);
    const [ordinary, restricted] = srv.ids.events;
    await srv.db.update(calConnections).set({ provider: "google" }).where(eq(calConnections.id, srv.ids.connection));
    await srv.db.update(calCalendars).set({ access: "writer" }).where(eq(calCalendars.id, srv.ids.calendar));
    await srv.db.update(calEvents).set({ googleDefaultEvent: true, calendarOrganizer: true }).where(eq(calEvents.id, ordinary!));
    const { store } = await drain(srv.route);
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    for (const copy of [store, desk.second]) {
      const events = held(copy, "calendar_event");
      expect(events.find(({ id }) => id === ordinary)).toMatchObject({ googleDefaultEvent: true, sharedOrganizer: true });
      const restrictedEvent = events.find(({ id }) => id === restricted);
      expect(restrictedEvent).toBeDefined();
      expect(restrictedEvent).not.toHaveProperty("googleDefaultEvent");
      expect(restrictedEvent).not.toHaveProperty("sharedOrganizer");
    }
  }, 120_000);

  it("carries retry clocks and positive settlement evidence through a desktop copy", async () => {
    const srv = await server(1, { marks: true });
    const at = new Date();
    await srv.db.update(calEvents).set({ updatedAt: at }).where(eq(calEvents.id, srv.ids.events[0]!));
    await srv.db
      .update(calWrites)
      .set({ attempts: 3, nextAttemptAt: at })
      .where(eq(calWrites.accountId, srv.s.accountId));
    await srv.db
      .insert(calWrites)
      .values({
        accountId: srv.s.accountId,
        calendarId: srv.ids.calendar,
        eventId: srv.ids.events[0]!,
        op: "update",
        idempotencyKey: "previous",
        attempts: 1,
        state: "applied",
        payload: { fingerprint: "previous" },
        updatedAt: at,
      });
    // The facts travel only where each door is asked for them (`calendarFacts=1`): the hosted feed by the copy's pull,
    // the copy's own feed by the window. No shipped client asks yet, so the plain copy below is what every desktop holds.
    const desk = await desktopCopy((path) => srv.route(`${path}&calendarFacts=1`), srv.mailboxId, undefined, true);
    const [event] = held(desk.second, "calendar_event") as unknown as CalendarEventRecord[];
    expect(event?.lastApplied).toEqual({ key: "previous", at: at.toISOString() });
    expect(event?.writes.find((m) => m.state === "pending")).toMatchObject({
      attempts: 3,
      nextAttemptAt: at.toISOString(),
    });
    const plain = await desktopCopy(srv.route, srv.mailboxId);
    const [unasked] = held(plain.second, "calendar_event") as unknown as CalendarEventRecord[];
    expect(unasked).not.toHaveProperty("lastApplied");
    expect(unasked?.writes.find((m) => m.state === "pending")).toBeDefined();
    expect(unasked?.writes.find((m) => m.state === "pending")).not.toHaveProperty("attempts");
    expect(unasked?.writes.find((m) => m.state === "pending")).not.toHaveProperty("nextAttemptAt");
  }, 120000);
  it("an event's writes, owed and refused, ride its record through the desktop's copy and are served again as they left", async () => {
    const srv = await server(1, { marks: true });
    const { store } = await drain(srv.route);
    const [event] = held(store, "calendar_event") as unknown as CalendarEventRecord[];
    expect(event!.writes.map((w) => [w.key, w.state, w.reason, w.act?.kind])).toEqual([
      ["press-1", "refused", "version_stale", "calendar_event_update"], ["press-2", "pending", null, "calendar_event_update"],
    ]);
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    expect(held(desk.second, "calendar_event")).toEqual(held(store, "calendar_event"));
  }, 120_000);

  it("many rows arrive in pages and converge under a repeated and a reordered page", async () => {
    const srv = await server(30);
    const { store, pages } = await drain(srv.route, 10);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(held(store, "calendar_event")).toHaveLength(30);
    const again = new MemoryMirrorStore();
    await again.load();
    for (const p of [...pages].reverse()) await again.applyResponse(p as never);
    for (const p of pages) await again.applyResponse(p as never);
    for (const kind of CALENDAR_RECORD_KINDS) expect(held(again, kind)).toEqual(held(store, kind));
  }, 120_000);

  it("a removed calendar reaches both devices as deletions, children first, and the copy keeps no orphan", async () => {
    const srv = await server(2);
    await fencedAccountWrite(srv.db as never, { accountId: srv.s.accountId }, async (tx) => {
      const t = tx as never as typeof srv.db;
      await t.delete(calAttendees);
      await t.delete(calAlarms);
      await t.delete(calEvents);
      await t.delete(calCalendars);
      return recordCalendarChanges(tx as never, srv.s.accountId, [
        ...srv.ids.events.map((id): CalendarChange => ({ kind: "calendar_event", id, op: "delete" })),
        { kind: "calendar", id: srv.ids.calendar, op: "delete" },
      ]);
    });
    const { store } = await drain(srv.route);
    expect(held(store, "calendar_event")).toEqual([]);
    expect(held(store, "calendar")).toEqual([]);
    expect(held(store, "calendar_connection")).toHaveLength(1);
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    expect(await desk.db.select().from(calEvents)).toEqual([]);
    expect(await desk.db.select().from(calCalendars)).toEqual([]);
    expect(held(desk.second, "calendar_connection")).toHaveLength(1);
    void dialect;
  }, 120_000);

  it("a re-bootstrap's sweep takes the calendar's records the replay never named, each as its own deletion", async () => {
    const srv = await server(2);
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    // An event the account no longer holds, its deletion compacted away while this copy was gone.
    const ghost = randomUUID();
    await desk.db.insert(calEvents).values({
      id: ghost, accountId: desk.world.accountId, calendarId: srv.ids.calendar, providerId: ghost, uid: `${ghost}@example.test`,
      startKind: "instant", startLocal: "20260728T140000Z", startsAt: at(5), endsAt: at(6),
    });
    await desk.db.insert(calAttendees).values({ accountId: desk.world.accountId, eventId: ghost, address: "x@example.test", role: "required", answer: "none" });
    // The cursor gone, the next launch replays the account from the start and sweeps what it never named.
    await desk.mirror.stop();
    unlinkSync(desk.cursorPath);
    const relaunched = desk.launch();
    await relaunched.pullOnce();
    await relaunched.pullOnce();
    expect((await desk.db.select({ id: calEvents.id }).from(calEvents)).map((r) => r.id).sort()).toEqual([...srv.ids.events].sort());
    expect(await desk.db.select().from(calAttendees).where(eq(calAttendees.eventId, ghost))).toEqual([]);
    expect((await desk.db.select({ id: calConnections.id }).from(calConnections)).map((r) => r.id)).toEqual([srv.ids.connection]);
    const gone = await desk.db.select({ id: changeLog.entityId }).from(changeLog)
      .where(and(eq(changeLog.entityType, "calendar_event"), eq(changeLog.op, "delete")));
    expect(gone.map((r) => r.id)).toEqual([ghost]);
  }, 120_000);

  it.each(["calendar", "calendar_connection"] as const)("applies a %s deletion within a fixed bind budget", async (type) => {
    const srv = await server(12, { marks: true });
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    const [eventId] = srv.ids.events;
    await desk.db.update(calSuggestions).set({ eventId }).where(eq(calSuggestions.id, srv.ids.suggestion));
    const other = randomUUID();
    const otherAccount = randomUUID();
    await desk.db.insert(accounts).values({ id: otherAccount, name: "Other account" });
    await desk.db.insert(calConnections).values({ id: other, accountId: otherAccount, provider: "ics", label: "Other calendar" });
    const otherCalendar = randomUUID();
    await desk.db.insert(calCalendars).values({ id: otherCalendar, accountId: otherAccount, connectionId: other, providerId: "holidays" });
    const otherEvent = randomUUID();
    await desk.db.insert(calEvents).values({
      id: otherEvent, accountId: otherAccount, calendarId: otherCalendar, providerId: "holiday", uid: "holiday",
      startKind: "instant", startLocal: "20260728T140000Z", startsAt: at(5), endsAt: at(6),
    });
    await desk.db.transaction(async (tx) => {
      const deleteRows = tx.delete.bind(tx);
      const limited = Object.create(tx) as typeof tx;
      limited.delete = ((table: Parameters<typeof deleteRows>[0]) => {
        const query = deleteRows(table);
        const where = query.where.bind(query);
        query.where = ((condition: Parameters<typeof where>[0]) => {
          const statement = where(condition);
          if (statement.toSQL().params.length > 8) throw new Error("bind budget exceeded");
          return statement;
        }) as typeof query.where;
        return query;
      }) as typeof tx.delete;
      expect(await removeCalendarChange(limited, desk.world, {
        type, op: "delete", id: type === "calendar" ? srv.ids.calendar : srv.ids.connection,
        seq: 0, updatedAt: FIXED_NOW.toISOString(),
      })).toBe(true);
    });
    expect((await desk.db.select({ id: calEvents.id }).from(calEvents)).map(({ id }) => id)).toEqual([otherEvent]);
    expect(await desk.db.select().from(calAttendees)).toEqual([]);
    expect(await desk.db.select().from(calAlarms)).toEqual([]);
    expect(await desk.db.select().from(calWrites)).toEqual([]);
    expect((await desk.db.select().from(calSuggestions))[0]?.eventId).toBeNull();
  }, 120_000);

  it("signing out takes the whole calendar copy, and the local feed serves none of it again", async () => {
    const srv = await server(2, { marks: true });
    const desk = await desktopCopy(srv.route, srv.mailboxId);
    const before = await new SyncService().getChanges(
      { db: desk.db, accountId: desk.world.accountId, userId: null, now: () => new Date(), requestId: "local" } as never,
      { since: "0", limit: 2000, types: [...CALENDAR_RECORD_KINDS, "settings"], calendar: calendarFeed },
    );
    // A device that names the calendar's kinds and not the settings record is sent none to keep.
    const deafBefore = (await new SyncService().getChanges(
      { db: desk.db, accountId: desk.world.accountId, userId: null, now: () => new Date(), requestId: "local" } as never,
      { since: "0", limit: 2000, types: [...SYNC_ENTITY_TYPES], calendar: calendarFeed },
    )).changes.creates.filter((c) => c.type.startsWith("calendar"));
    await desk.db.transaction((tx) => wipeCalendarCopy(tx, desk.world.accountId));
    for (const table of [calConnections, calCalendars, calEvents, calAttendees, calAlarms, calSuggestions, calSettings, calWrites]) {
      expect(await desk.db.select().from(table)).toEqual([]);
    }
    // Past the cursor it had, a device is told the settings moved (its switch is gone with the
    // copy) and is sent no calendar change at all: what it held, it lets go on that word.
    const after = await new SyncService().getChanges(
      { db: desk.db, accountId: desk.world.accountId, userId: null, now: () => new Date(), requestId: "local" } as never,
      { since: before.cursor, limit: 2000, types: [...CALENDAR_RECORD_KINDS, "settings"], calendar: calendarFeed },
    );
    const told = [...after.changes.creates, ...after.changes.updates, ...after.changes.deletes];
    expect(told.map((c) => c.type)).toEqual(["settings"]);
    // The word a device lets the calendar go on: the switch, off.
    expect(told[0]?.entity).toMatchObject({ calendarEnabledAt: null });
    expect(deafBefore).toEqual([]);
  }, 120_000);
});

/**
 * A DEVICE KEEPS NOTHING OF THE CALENDAR THAT THE SWITCH OR AN ERASURE TOOK. Real engines over the
 * real routes: one names every kind with the settings record (the list every engine names, the
 * phone's included), one names the calendar's kinds without it (the phone's list before it heard
 * the switch). Nothing is sent while the switch is off, deletions included, so the second could
 * never let go of what it held: it is sent no calendar record at all.
 */
describe("a device keeps no calendar record the switch or an erasure took away", () => {
  function engineOver(route: (p: string, init?: RequestInit) => Promise<Response>, types: readonly string[]) {
    const store = new MemoryMirrorStore();
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return route(`${url.pathname}${url.search}`, init?.method ? { method: init.method, ...(init.body ? { body: init.body } : {}) } : {});
    }) as unknown as typeof fetch;
    const engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }), store, now: () => FIXED_NOW, types: [...types],
    });
    const calendar = (): string[] => CALENDAR_RECORD_KINDS
      .flatMap((k) => store.entries(k).filter((r) => r.entity !== null).map((r) => `${k}:${r.id}`)).sort();
    return { engine, calendar };
  }

  it("one that hears the switch lets the calendar go when it goes off; one that does not is sent none", async () => {
    const srv = await server(2);
    const hearing = engineOver(srv.route, NAMED_FEED_KINDS);
    const deaf = engineOver(srv.route, SYNC_ENTITY_TYPES);
    await hearing.engine.syncOnce();
    await deaf.engine.syncOnce();
    expect(hearing.calendar()).toHaveLength(5);
    expect(deaf.calendar()).toEqual([]);
    await srv.flip(false);
    await hearing.engine.syncOnce();
    await deaf.engine.syncOnce();
    expect(hearing.calendar()).toEqual([]);
    expect(deaf.calendar()).toEqual([]);
  }, 120_000);

  it("switched off, its mailbox erased meanwhile, and on again: the device holds only what stands", async () => {
    const srv = await server(1);
    // A connection of its own, riding no mailbox, with one event: what the erasure leaves.
    const own = { connection: randomUUID(), calendar: randomUUID(), event: randomUUID() };
    await fencedAccountWrite(srv.db as never, { accountId: srv.s.accountId }, async (tx) => {
      const t = tx as never as typeof srv.db;
      await t.insert(calConnections).values({ id: own.connection, accountId: srv.s.accountId, provider: "ics", label: "Holidays" });
      await t.insert(calCalendars).values({ id: own.calendar, accountId: srv.s.accountId, connectionId: own.connection, providerId: "holidays" });
      await t.insert(calEvents).values({
        id: own.event, accountId: srv.s.accountId, calendarId: own.calendar, providerId: "h1", uid: "h1@example.test",
        startKind: "date", startLocal: "20260801", startsAt: at(24), endsAt: at(48),
      });
      return recordCalendarChanges(tx as never, srv.s.accountId, [
        { kind: "calendar_connection", id: own.connection, op: "create" }, { kind: "calendar", id: own.calendar, op: "create" },
        { kind: "calendar_event", id: own.event, op: "create" },
      ]);
    });
    const device = engineOver(srv.route, NAMED_FEED_KINDS);
    await device.engine.syncOnce();
    expect(device.calendar()).toHaveLength(7);
    await srv.flip(false);
    await device.engine.syncOnce();
    expect(device.calendar()).toEqual([]);
    await srv.db.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, srv.mailboxId));
    await srv.db.transaction((tx) => sweepMailboxData(tx as unknown as LedgerTx, dialect(srv.db), {
      accountId: srv.s.accountId, mailboxId: srv.mailboxId, now: FIXED_NOW,
    }));
    await srv.flip(true);
    await device.engine.syncOnce();
    expect(device.calendar()).toEqual([
      `calendar:${own.calendar}`, `calendar_connection:${own.connection}`, `calendar_event:${own.event}`,
    ]);
  }, 120_000);
});

describe("the copy's switch is stored behind the account's erasure stamp", () => {
  it("an erased account's copy stores no switch, whoever asks", async () => {
    const dataDir = await freshDataDir("ohmail-cal-switch-");
    dirs.push(dataDir);
    const opened = await openLocalDb(dataDir);
    opens.push(opened);
    const world = await ensureLocalWorld(opened.db, { address: OWN, now: new Date() });
    const dia = dialect(opened.db);
    const on = FIXED_NOW.toISOString();
    // The control: a live account's copy keeps the instant its switch went on.
    await opened.db.transaction((tx) => storeCalendarSwitch(tx, dia, world.accountId, on));
    expect((await opened.db.select({ at: calSettings.enabledAt }).from(calSettings)).map((r) => r.at)).toEqual([FIXED_NOW]);
    await opened.db.delete(calSettings);
    await opened.db.update(accounts).set({ erasedAt: FIXED_NOW }).where(eq(accounts.id, world.accountId));
    await opened.db.transaction((tx) => storeCalendarSwitch(tx, dia, world.accountId, on));
    expect(await opened.db.select().from(calSettings)).toEqual([]);
  }, 60_000);
});

/**
 * THE DESKTOP'S DOOR, WHOLE: a Cloud-signed desktop pulling the real feed of a server, storing the
 * calendar in its copy, and serving the copy to its window through its own `/sync`. The window is
 * sent a calendar record only while the server keeps a calendar and the account's switch, as the
 * copy holds it, is on.
 */
describe("the desktop's door serves its copy's calendar by the switch it copied", () => {
  const cloudUrl = "https://cloud.test";
  const send = (v: unknown, status = 200): Response =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

  async function door(srv: Awaited<ReturnType<typeof server>>, opts: {
    beforeReplay?: (since: string | null) => Promise<Response | void>;
    calendarSnapshot?: () => Promise<Response | void> | Response | void;
    now?: () => Date;
    prepare?: (dataDir: string) => Promise<void>;
  } = {}) {
    const dataDir = await freshDataDir("ohmail-cal-door-");
    dirs.push(dataDir);
    await opts.prepare?.(dataDir);
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/mailboxes") return send(mailboxList([hostedMailbox(srv.mailboxId, OWN)]));
      if (url.pathname === "/auth/session") return send({ user: { email: OWN }, scope: "full" });
      if (url.pathname === "/auth/refresh") return send({ tokens: { accessToken: "a2", refreshToken: "r2", expiresIn: 900 } });
      if (url.pathname === "/consent") return send({ settings: {} });
      if (url.pathname === "/messages/bodies") return send({ items: [], nextCursor: null });
      // Only replay pages advance the test clock. Live-arrival peeks still use the hosted feed.
      if (url.pathname === "/sync" && url.searchParams.get("types") === CLOUD_SYNC_TYPES.join(",")) {
        const answer = await opts.beforeReplay?.(url.searchParams.get("since"));
        if (answer) return answer;
      }
      if (url.pathname === "/sync/snapshot" && url.searchParams.get("phase") === "calendar") {
        const answer = await opts.calendarSnapshot?.();
        if (answer) return answer;
      }
      // The account's feed and its switch, answered by the server's own routes.
      if (url.pathname.startsWith("/sync") || url.pathname.startsWith("/calendar")) {
        return srv.route(`${url.pathname}${url.search}`, init?.method ? { method: init.method, ...(init.body ? { body: init.body } : {}) } : {});
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    const sidecar = await createCloudSidecar({
      dataDir, cloudUrl, address: OWN, tokens: { accessToken: "a", refreshToken: "r" },
      keks: { 1: randomBytes(32) }, fetchImpl, pollIntervalMs: 40,
      now: opts.now,
    });
    sidecars.push(sidecar);
    const started = sidecar.start();
    if (!opts.beforeReplay) await started;
    /** What the window is sent from the start: every record, by kind, under the kinds an engine names. */
    const window = async (): Promise<{ kinds: string[]; settings: Record<string, unknown> | undefined }> => {
      const res = await sidecar.handle(new Request(`http://sidecar/sync?since=0&limit=2000&types=${NAMED_FEED_KINDS.join(",")}`, {
        headers: { authorization: `Bearer ${sidecar.sessionToken}` },
      }));
      expect(res.status).toBe(200);
      const page = await res.json() as SyncResponse;
      const live = new Map<string, SyncChange>();
      for (const c of [...page.changes.creates, ...page.changes.updates, ...page.changes.moves, ...page.changes.deletes]
        .sort((a, b) => a.seq - b.seq)) live.set(`${c.type}:${c.id}`, c);
      const kept = [...live.values()].filter((c) => c.op !== "delete");
      return {
        kinds: [...new Set(kept.map((c) => c.type).filter((t) => t.startsWith("calendar")))].sort(),
        settings: kept.find((c) => c.type === "settings")?.entity as Record<string, unknown> | undefined,
      };
    };
    const copyHolds = async (): Promise<number> =>
      (await sidecar.db.select({ id: calEvents.id }).from(calEvents)).length
      + (await sidecar.db.select({ id: calConnections.id }).from(calConnections)).length;
    return { sidecar, window, copyHolds, started };
  }

  async function until(what: string, test: () => Promise<boolean>, ms = 30_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await test())) {
      if (Date.now() > end) throw new Error(`never: ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  const EVERY_KIND = ["calendar", "calendar_connection", "calendar_event", "calendar_suggestion"];

  it("shows the Cloud calendar before the desktop finishes replaying mail", { timeout: 120_000 }, async () => {
    const srv = await server();
    const replay = Promise.withResolvers<void>();
    const reachedReplay = Promise.withResolvers<"replaying">();
    const d = await door(srv, { beforeReplay: () => {
      reachedReplay.resolve("replaying");
      return replay.promise;
    } });
    try {
      expect(await Promise.race([reachedReplay.promise, d.started])).toBe("replaying");
      const seen = await d.window();
      expect(seen.settings?.calendarEnabledAt).toBe(FIXED_NOW.toISOString());
      expect(seen.kinds).toEqual(EVERY_KIND);
    } finally {
      replay.resolve();
      await d.started;
    }
  });

  it.each(["refused", "missing window", "thrown"])("retries a %s calendar snapshot while mail replay is still running", { timeout: 120_000 }, async (failure) => {
    const srv = await server(1, { logCalendarChanges: false });
    const replay = Promise.withResolvers<void>();
    const reachedThirdPage = Promise.withResolvers<"replaying">();
    const page = await (await srv.route("/sync?since=0")).json() as SyncResponse;
    let elapsed = 0;
    const realNow = performance.now.bind(performance);
    const monotonic = vi.spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
    const asks: number[] = [];
    const d = await door(srv, {
      now: () => new Date(FIXED_NOW.getTime() + elapsed),
      calendarSnapshot: () => {
        asks.push(elapsed);
        if (asks.length !== 1) return;
        if (failure === "thrown") throw new Error("calendar request interrupted");
        return failure === "refused" ? send({}, 503) : send({ changes: [], nextCursor: null });
      },
      beforeReplay: async () => {
        if (elapsed < 60_000) {
          elapsed += 30_000;
          return send({ ...page, hasMore: true });
        }
        reachedThirdPage.resolve("replaying");
        await replay.promise;
      },
    });
    try {
      expect(await Promise.race([reachedThirdPage.promise, d.started])).toBe("replaying");
      expect((await d.window()).kinds).toEqual(EVERY_KIND);
      expect(asks).toEqual([0, 60_000]);
    } finally {
      replay.resolve();
      await d.started;
      monotonic.mockRestore();
    }
    expect(asks).toEqual([0, 60_000]);
  });

  it.each([
    ["calendarLoadedFor", false], ["calendarSnapshotFor", false], ["calendarSnapshotFor", true], ["calendarSnapshotFor", "shared"],
  ] as const)("reads the calendar once on a warm resume with the old %s completion key and organizer copy %s", { timeout: 120_000 }, async (completion, organizerCopy) => {
    const srv = await server(1, { logCalendarChanges: false });
    const page = await (await srv.route("/sync?since=0")).json() as SyncResponse;
    const replay = Promise.withResolvers<void>();
    const reachedReplay = Promise.withResolvers<string | null>();
    let asks = 0;
    const d = await door(srv, {
      now: () => FIXED_NOW,
      prepare: async (dataDir) => {
        const opened = await openLocalDb(dataDir);
        try {
          const world = await ensureLocalWorld(opened.db, { address: OWN, now: FIXED_NOW });
          await opened.db.transaction((tx) => storeCalendarSwitch(tx, dialect(tx), world.accountId, FIXED_NOW.toISOString()));
        } finally {
          await opened.close();
        }
        writeFileSync(join(dataDir, "cloud-cursor.json"), JSON.stringify({
          version: 2, sync: page.cursor, bootstrapping: false, window: { phase: "complete" },
          bodies: { phase: "complete" }, lastDrainAt: FIXED_NOW.toISOString(), [completion]: FIXED_NOW.toISOString(),
          ...(organizerCopy && { calendarSeriesCopied: organizerCopy }),
        }));
        writeFileSync(join(dataDir, MIRROR_OWNER_FILE), encodeMirrorRecord(OWN, cloudUrl));
      },
      calendarSnapshot: () => { asks++; },
      beforeReplay: (since) => {
        reachedReplay.resolve(since);
        return replay.promise;
      },
    });
    try {
      expect(await Promise.race([reachedReplay.promise, d.started])).toBe(page.cursor);
      expect((await d.window()).kinds).toEqual(EVERY_KIND);
    } finally {
      replay.resolve();
      await d.started;
    }
    expect(asks).toBe(1);
  });

  it("loads existing Cloud calendars and events in a fresh desktop window", { timeout: 120_000 }, async () => {
    const srv = await server(1, { logCalendarChanges: false });
    const calendarAsked = Promise.withResolvers<void>();
    const finishCalendar = Promise.withResolvers<void>();
    const d = await door(srv, {
      beforeReplay: async () => undefined,
      calendarSnapshot: () => {
        calendarAsked.resolve();
        return finishCalendar.promise;
      },
    });
    const engine = desktopWindowThrough(srv.s.accountId, (url, method) =>
      d.sidecar.handle(new Request(`http://sidecar${url}`, {
        method,
        headers: { authorization: `Bearer ${d.sidecar.sessionToken}` },
      })),
    );
    try {
      await Promise.race([calendarAsked.promise, d.started]);
      await engine.syncOnce();
      expect(engine.calendarReady(FIXED_NOW.toISOString())).toBe(false);
      expect(engine.store.list("calendar_event")).toEqual([]);

      finishCalendar.resolve();
      await d.started;
      expect((await d.window()).kinds).toEqual(EVERY_KIND);
      await engine.syncOnce();
      expect(engine.store.list("calendar")).toMatchObject([{ name: "Work" }]);
      expect(engine.store.list("calendar_event")).toMatchObject([{ title: "Meeting 0" }]);
      expect(engine.calendarReady(FIXED_NOW.toISOString())).toBe(true);
    } finally {
      finishCalendar.resolve();
      await d.started;
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it("reads existing Cloud calendars even when the mail replay has no calendar changes", { timeout: 120_000 }, async () => {
    const srv = await server(1, { logCalendarChanges: false });
    const d = await door(srv);
    const seen = await d.window();
    expect(seen.settings?.calendarEnabledAt).toBe(FIXED_NOW.toISOString());
    expect(seen.kinds).toEqual(EVERY_KIND);
  });

  it("a server that keeps a calendar, the switch on: the window is sent every kind and the switch", { timeout: 120_000 }, async () => {
    const srv = await server(2);
    const d = await door(srv);
    await until("the calendar in the window", async () => (await d.window()).kinds.length === 4);
    const seen = await d.window();
    expect(seen.kinds).toEqual(EVERY_KIND);
    expect(seen.settings?.calendarEnabledAt).toBe(FIXED_NOW.toISOString());
  });

  it("a server that keeps none: the copy holds nothing of the calendar and the window is sent none", { timeout: 120_000 }, async () => {
    const srv = await server(2, { word: false });
    const d = await door(srv);
    await until("a settled pull", async () => (await d.window()).settings !== undefined);
    expect((await d.window()).kinds).toEqual([]);
    expect(await d.copyHolds()).toBe(0);
  });

  it("switched off upstream, the copy lets its calendar go and the window is sent none of it", { timeout: 120_000 }, async () => {
    const srv = await server(2);
    const d = await door(srv);
    await until("the calendar in the window", async () => (await d.window()).kinds.length === 4);
    await srv.flip(false);
    await until("the copy emptied", async () => (await d.copyHolds()) === 0);
    const seen = await d.window();
    expect(seen.kinds).toEqual([]);
    expect(seen.settings?.calendarEnabledAt).toBeNull();
  });

  it("switched on again, the copy reads the calendar whole: the events nobody changed come back", { timeout: 120_000 }, async () => {
    const srv = await server(2);
    const d = await door(srv);
    await until("the calendar in the window", async () => (await d.window()).kinds.length === 4);
    await srv.flip(false);
    await until("the copy emptied", async () => (await d.copyHolds()) === 0);
    await srv.flip(true);
    await until("the copy read again", async () => (await d.copyHolds()) === 3);
    await until("the window sent it", async () => (await d.window()).kinds.length === 4);
    expect((await d.window()).settings?.calendarEnabledAt).toBe(new Date(FIXED_NOW.getTime() + 120_000).toISOString());
  });
});
