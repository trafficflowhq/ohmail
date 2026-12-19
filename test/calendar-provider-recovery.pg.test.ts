import { ServiceError } from "@trafficflow/services";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { instant } from "@ohmail/cal-core";
import { type CalendarReader, type CalendarWriter, type ChangeItem, type Connection, type EventDraft, type HttpPort, type WriteAnswer } from "@ohmail/cal-providers";
import { makeReader as makeDavReader, makeWriter as makeDavWriter } from "@ohmail/cal-providers/caldav";
import { makeWriter as makeGoogleWriter } from "@ohmail/cal-providers/google";
import { makeReader, makeWriter } from "@ohmail/cal-providers/microsoft";
import { namedHostRequest } from "@ohmail/cal-providers/request";
import { IndexedDbMirrorStore, MemoryMirrorStore, MutationRejectedError } from "@ohmail/client-engine";
import { eventUpdate } from "../packages/app/src/calendar/guest-update.js";
import { CalendarWriteQueue, type CalendarWriteTransport } from "@ohmail/client-engine/calendar-writes";
import type { CalendarEventAct, CalendarEventRecord } from "@ohmail/wire";
import { calCalendars, calConnections, calEvents, calWrites } from "@trafficflow/db";
import { dbFor, type ServiceContext } from "@trafficflow/services";
import { CALENDAR_BUILDERS, recordCalendarWrite } from "@trafficflow/services/calendar";
import { startCalDavStandIn } from "../packages/cal-providers/test/caldav-stand-in.js";
import { google } from "../packages/cal-providers/test/support/google-events-fake.js";
import { applyChunks, chunksOf, objectWrite } from "../packages/organizer/src/calendar/apply.js";
import { calendarPool, passDb, rowsOfObject } from "../packages/organizer/src/calendar/index.js";
import { calendarWriteDrain } from "../packages/organizer/src/calendar/write-drain.js";
import { AVAILABLE, ZONES, and, capturedLog, eq, openWorld, seedConnection, sql, type World } from "../packages/organizer/test/_calendar-world.js";

import { closePublishedCalendar, loadPublishedCalendar, mountPublishedCalendar, warmPublishedCalendar } from "./calendar-published-frame.js";

afterEach(closePublishedCalendar);

const never = new AbortController().signal;

function graphFixture() {
  const base = "https://graph.example.invalid/v1.0";
  const eventsPath = "/v1.0/me/calendars/cal-studio/events";
  const deltaPath = "/v1.0/me/calendars/cal-studio/calendarView/delta";
  const events = new Map<string, Record<string, unknown>>();
  const principal = ["studio", "calendar.example"].join("@");
  let made = 0;
  let revision = 0;
  function tagged(event: Record<string, unknown>) {
    const next = ++revision;
    return { ...event, "@odata.etag": `W/"revision-${next}"`, changeKey: `revision-${next}`,
      lastModifiedDateTime: new Date(Date.UTC(2026, 10, 15, 9, 0, next)).toISOString(),
    };
  }
  const http: HttpPort = {
    async request(url, request) {
      const path = new URL(url).pathname;
      const method = request.method ?? "GET";
      const reply = (status: number, data: unknown = null) => ({
        arrived: true as const, status, url, location: null, hops: 0, header: () => null,
        body: new TextEncoder().encode(JSON.stringify(data)),
      });
      if (path === deltaPath && method === "GET") {
        return reply(200, { value: [...events.values()], "@odata.deltaLink": base + deltaPath.slice(5) + "?$deltatoken=end" });
      }
      if (path === eventsPath && method === "GET") return reply(200, { value: [...events.values()] });
      if (path === eventsPath && method === "POST") {
        const body: Record<string, unknown> = JSON.parse(request.body ?? "{}");
        const duplicate = [...events.values()].find(({ transactionId }) => transactionId === body.transactionId);
        if (duplicate) return reply(200, duplicate);
        const id = `created-${++made}`;
        const event = tagged({
          ...body, id, type: "singleInstance", organizer: { emailAddress: { address: principal } },
          isOrganizer: true, attendees: [], createdDateTime: new Date(Date.UTC(2026, 10, 15, 9)).toISOString(),
        });
        events.set(id, event);
        return reply(201, event);
      }
      const id = /\/events\/([^/]+)$/.exec(path)?.[1];
      const event = id === undefined ? undefined : events.get(id);
      if (!event || !id) return reply(404);
      if (method === "GET") return reply(200, event);
      if (request.precondition?.kind !== "unchanged" || request.precondition.tag !== event["@odata.etag"]) return reply(412);
      if (method === "DELETE") {
        events.delete(id);
        return reply(204);
      }
      if (method === "PATCH") {
        const changed = tagged({ ...event, ...JSON.parse(request.body ?? "{}") });
        events.set(id, changed);
        return reply(200, changed);
      }
      throw new Error("unexpected Graph method");
    },
  };
  return { base, http, principal };
}

describe.skipIf(!AVAILABLE)("calendar recovery from the device through writable providers", () => {
  let w: World;
  beforeAll(async () => {
    w = await openWorld();
    await warmPublishedCalendar();
  }, 120_000);
  afterAll(async () => { await w?.close(); });

  type WritableProvider = "google" | "microsoft" | "caldav";
  const writableProviders: readonly WritableProvider[] = ["google", "microsoft", "caldav"];
  type FixtureEvent = Extract<ChangeItem, { kind: "upsert" }>;

  async function account(word: WritableProvider) {
    const seeded = await seedConnection(w, {
      provider: word, credential: null, serverUrl: word === "caldav" ? "https://dav.studio.example.test/" : null,
    });
    const [calendar] = await w.db.insert(calCalendars).values({
      accountId: seeded.accountId, connectionId: seeded.connectionId,
      providerId: "cal-studio", name: "Studio", access: "owner",
    }).returning({ id: calCalendars.id });
    return {
      ...seeded, calendarId: calendar!.id, key: { accountId: seeded.accountId, id: seeded.connectionId },
    };
  }

  type Account = Awaited<ReturnType<typeof account>>;

  const create = (a: Account, title: string): CalendarEventAct => ({
    kind: "calendar_event_create", calendarId: a.calendarId, eventId: randomUUID(),
    event: {
      title, start: { kind: "instant", value: "20261117T090000Z" },
      end: { kind: "instant", value: "20261117T100000Z" },
      notes: null, place: null, callLink: null, busy: true, private: false,
      repeat: null, invitees: [], alarms: [],
    },
  });

  const update = (event: { eventId: string; base: string }, title: string): CalendarEventAct => ({
    kind: "calendar_event_update", eventId: event.eventId, base: event.base, scope: { kind: "record" }, change: { title },
  });

  const rows = (a: Account) => w.db.select({
    key: calWrites.idempotencyKey, state: calWrites.state, refusal: calWrites.refusal,
  }).from(calWrites).where(eq(calWrites.accountId, a.accountId));

  const dueNow = (a: Account) => w.db.update(calWrites).set({ nextAttemptAt: sql`now() - interval '1 second'` })
    .where(and(eq(calWrites.accountId, a.accountId), eq(calWrites.state, "pending")));

  const run = (a: Account, writer: CalendarWriter, f: { reader: CalendarReader; signedIn: Connection; http: HttpPort }) =>
    calendarWriteDrain({ clock: { now: Date.now }, zones: ZONES, log: capturedLog().log })({
      db: passDb(calendarPool(w.db), a.accountId), key: a.key,
      provider: { reader: f.reader, writer, notices: null, http: f.http },
      connection: f.signedIn, signal: never,
    });

  async function adapterFixture(word: WritableProvider) {
    const a = await account(word);
    const time = Date.UTC(2026, 10, 15, 9);
    let reader: CalendarReader;
    let writer: CalendarWriter;
    let signedIn: Connection = {
      provider: word, start: null,
      credential: { kind: "bearer", accessToken: async () => ({ ok: true, token: "short-fixture" }) },
    };
    let calendar = { id: "cal-studio" };
    let close: () => Promise<void> = async () => {};
    let http: HttpPort;
    const writes: { method: string; status: number }[] = [];
    const through = (http: HttpPort): HttpPort => ({
      async request(url, request) {
        const answer = await http.request(url, request);
        if (request.method && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && answer.arrived) {
          writes.push({ method: request.method, status: answer.status });
        }
        return answer;
      },
    });
    if (word === "google") {
      const g = google({ calendarId: calendar.id });
      http = through(g.http);
      reader = g.reader;
      writer = makeGoogleWriter({ http, clock: { now: () => time }, zones: ZONES });
    } else if (word === "microsoft") {
      const graph = graphFixture();
      await w.db.update(calConnections).set({ principal: graph.principal })
        .where(eq(calConnections.id, a.connectionId));
      http = through(graph.http);
      const options = { http, clock: { now: () => time }, zones: ZONES, graphBase: graph.base };
      reader = makeReader(options);
      writer = makeWriter(options);
    } else {
      const dav = await startCalDavStandIn();
      close = dav.close;
      dav.addCalendar("studio");
      const base = `http://127.0.0.1:${dav.port}`;
      calendar = { id: base + dav.paths.collection("studio") };
      signedIn = {
        provider: "caldav", start: base + dav.paths.start,
        credential: { kind: "basic", user: dav.options.user, password: () => dav.options.password },
      };
      http = through(namedHostRequest({
        writes: true, resolver: { resolve: async () => ["127.0.0.1"] }, policy: { kind: "own-network" },
      }));
      const options = { http, clock: { now: () => time }, zones: ZONES };
      reader = makeDavReader(options);
      writer = makeDavWriter(options);
    }
    const read = async () => {
      const items: FixtureEvent[] = [];
      const window = { start: instant(Date.UTC(2026, 10, 17, 8)), end: instant(Date.UTC(2026, 10, 17, 12)) };
      let cursor: string | null = null;
      do {
        const page = await reader.readChanges(
          signedIn,
          calendar,
          null,
          { limit: 100, cursor, window },
          never,
        );
        if (!page.ok) throw new Error(page.reason);
        items.push(
          ...page.value.items.filter(
            (item): item is FixtureEvent => item.kind === "upsert" && item.event.status !== "CANCELLED",
          ),
        );
        cursor = page.value.cursor.kind === "more" ? page.value.cursor.value : null;
      } while (cursor !== null);
      return items;
    };
    const apply = async (item: FixtureEvent) => {
      const mapped = rowsOfObject([item], { zones: ZONES, ownAddresses: new Set() });
      if (!mapped.ok || mapped.rows.length !== 1) throw new Error("provider event could not be imported");
      const result = await applyChunks(
        {
          db: passDb(calendarPool(w.db), a.accountId),
          key: a.key,
          calendar: { id: a.calendarId, providerId: calendar.id },
          zones: ZONES,
          unite: word === "caldav",
          shown: null,
          halted: () => false,
        },
        chunksOf([objectWrite(item.id, mapped.rows, [], word === "caldav")]),
      );
      expect(result).toEqual({ ok: true, changed: 1, refused: 0 });
      const [row] = await w.db
        .select({ id: calEvents.id, title: calEvents.title, updatedAt: calEvents.updatedAt })
        .from(calEvents)
        .where(and(eq(calEvents.accountId, a.accountId), eq(calEvents.providerId, item.id)));
      if (!row) throw new Error("missing stored event");
      return row;
    };
    const importEvent = async (title: string, key: string) => {
      const draft: EventDraft = {
        start: instant(Date.UTC(2026, 10, 17, 9)),
        end: instant(Date.UTC(2026, 10, 17, 10)),
        summary: title,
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
      const made = await writer.create(signedIn, calendar, { key: { hex: key }, event: draft }, never);
      if (!made.ok) throw new Error(made.reason);
      const item = (await read()).find((item) => item.event.summary === title);
      if (item === undefined) throw new Error("created event missing from provider read");
      if (word === "microsoft") {
        const principal = item.event.organizer?.email;
        if (!principal) throw new Error("Outlook did not name the organizer");
        await w.db.update(calConnections).set({ principal }).where(eq(calConnections.id, a.connectionId));
      }
      const row = await apply(item);
      return { item, row, account: { ...a, eventId: row.id, base: row.updatedAt.toISOString() } };
    };
    try {
      await w.db
        .update(calCalendars)
        .set({ providerId: calendar.id })
        .where(eq(calCalendars.id, a.calendarId));
    } catch (error) {
      await close();
      throw error;
    }
    const service: ServiceContext = {
      db: dbFor(w.db, a.accountId),
      accountId: a.accountId,
      userId: null,
      now: () => new Date(),
      requestId: "calendar-test",
    };
    return { a, signedIn, calendar, reader, writer, http, read, apply, importEvent, writes, close, service };
  }

  it.each([1, 2])("deletes a CalDAV event from its create revision after %i applied edits", async (count) => {
    const f = await adapterFixture("caldav");
    try {
      const made = create(f.a, "First title");
      const eventId = made.eventId;
      const copy = async () => (await CALENDAR_BUILDERS.calendar_event(f.service.db, f.a.accountId, [eventId])).get(eventId)!;
      await recordCalendarWrite(f.service, "create-event", made);
      await run(f.a, f.writer, f);
      const base = (await copy()).updatedAt;
      for (let i = 1; i <= count; i++) {
        await recordCalendarWrite(f.service, `edit-${i}`, update({ eventId, base: (await copy()).updatedAt }, `Title ${i}`));
        await run(f.a, f.writer, f);
      }
      expect((await copy()).updatedAt).not.toBe(base);
      expect((await f.read())[0]?.event.summary).toBe(`Title ${count}`);
      if (count > 1) {
        const stale = await recordCalendarWrite(f.service, "old-edit", update({ eventId, base }, "Old title"));
        expect(stale.answer.write?.reason).toBe("version_stale");
      }
      const removed = await recordCalendarWrite(f.service, "remove-event", {
        kind: "calendar_event_delete", eventId, base, scope: { kind: "record" },
      });
      expect(removed.answer.write).toMatchObject({ state: "pending", reason: null });
      await run(f.a, f.writer, f);
      expect(f.writes.at(-1)?.method).toBe("DELETE");
      expect(await f.read()).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("preserves an intervening CalDAV change even after a later applied edit", async () => {
    const f = await adapterFixture("caldav");
    try {
      const { item, account } = await f.importEvent("Original", "10000000000000000000000000000000");
      const deletion = { kind: "calendar_event_delete", eventId: account.eventId, base: account.base, scope: { kind: "record" } };
      const remote = await f.writer.change(f.signedIn, f.calendar, { ...item, occurrence: null }, { summary: "Remote" }, never);
      expect(remote.ok).toBe(true);
      const changed = await f.apply((await f.read())[0]!);
      const first = await recordCalendarWrite(f.service, "before-edit", deletion);
      expect(first.answer.write?.reason).toBe("version_stale");
      await recordCalendarWrite(f.service, "own-edit", update({ ...account, base: changed.updatedAt.toISOString() }, "Edited"));
      await run(f.a, f.writer, f);
      expect((await f.read())[0]?.event.summary).toBe("Edited");
      const second = await recordCalendarWrite(f.service, "after-edit", deletion);
      expect(second.answer.write?.reason).toBe("version_stale");
      expect(f.writes.some(write => write.method === "DELETE")).toBe(false);
    } finally {
      await f.close();
    }
  });

  it.each(writableProviders)(
    "replays a create, edit and delete once through the %s writer after losing the create acknowledgement",
    async (word) => {
      const f = await adapterFixture(word);
      try {
        const editing = await f.importEvent("Before edit", "10000000000000000000000000000000");
        const deleting = await f.importEvent("To delete", "20000000000000000000000000000000");
        f.writes.length = 0;
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        const disk = { owner: f.a.accountId, factory: new IDBFactory(), notices: () => null };
        const first = new IndexedDbMirrorStore(disk);
        await first.load();
        const keys = ["create", "edit", "remove"];
        const requested: string[] = [];
        let connected = false;
        let loseReceipt = true;
        let now = 1;
        const online = new EventTarget();
        const offline = new MutationRejectedError("offline", {
          status: null,
          code: "network",
          retryable: true,
        });
        const transport: CalendarWriteTransport = {
          async writeCalendar(act, key) {
            if (!connected) throw offline;
            requested.push(key);
            const receipt = await recordCalendarWrite(f.service, key, act);
            if (key === "edit" && loseReceipt) {
              loseReceipt = false;
              throw offline;
            }
            return { answer: receipt.answer, seq: receipt.seq === null ? null : Number(receipt.seq) };
          },
          async retryCalendarWrite() {
            throw new Error("unexpected retry route");
          },
          async dismissCalendarWrite() {
            throw new Error("unexpected dismiss route");
          },
        };
        const opts = { uuid: () => keys.shift()!, now: () => now, online };
        const offlineQueue = new CalendarWriteQueue(first, transport, opts);
        const acts = [
          create(f.a, "Created offline"),
          update(editing.account, "Edited offline"),
          {
            kind: "calendar_event_delete",
            eventId: deleting.row.id,
            base: deleting.account.base,
            scope: { kind: "record" },
          },
        ] as const;
        for (const act of acts) await offlineQueue.press(act);
        await offlineQueue.flush();
        offlineQueue.suspend();
        expect(await rows(f.a)).toEqual([]);

        const second = new IndexedDbMirrorStore(disk);
        await second.load();
        const reloaded = new CalendarWriteQueue(second, transport, opts);
        expect(reloaded.owed().map(({ key }) => key)).toEqual(["create", "edit", "remove"]);
        const stop = reloaded.activate();
        try {
          connected = true;
          now += 1000;
          online.dispatchEvent(new Event("online"));
          await reloaded.flush();
          expect(reloaded.owed().map(({ key }) => key)).toEqual(["edit", "remove"]);
          now += 1000;
          online.dispatchEvent(new Event("online"));
          await reloaded.flush();
          expect(requested).toEqual(["create", "edit", "edit", "remove"]);
          expect(reloaded.owed()).toEqual([]);
          expect(await rows(f.a)).toHaveLength(3);
        } finally {
          stop();
        }
        let firstCreateId: string | null = null;
        const attemptKeys: string[] = [];
        const writer = {
          ...f.writer,
          async create(...args: Parameters<CalendarWriter["create"]>): Promise<WriteAnswer> {
            attemptKeys.push(args[2].key.hex);
            const reply = await f.writer.create(...args);
            if (!reply.ok || firstCreateId !== null) return reply;
            const created = reply.items[0];
            if (created?.kind !== "upsert") throw new Error("the acknowledged create had no event");
            firstCreateId = created.id;
            return { ok: false, reason: "connection_failed", retryAfterMs: null };
          },
        };
        await run(f.a, writer, f);
        expect((await rows(f.a)).find(({ key }) => key === "create")?.state).toBe("pending");
        await dueNow(f.a);
        await run(f.a, writer, f);
        expect(attemptKeys).toHaveLength(1);
        await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.id, f.a.connectionId));
        await run(f.a, writer, f);
        expect((await rows(f.a)).map(({ key, state }) => [key, state]).sort()).toEqual([
          ["create", "applied"],
          ["edit", "applied"],
          ["remove", "applied"],
        ]);
        expect(attemptKeys).toHaveLength(2);
        expect(new Set(attemptKeys).size).toBe(1);
        const stored = await f.read();
        expect(stored.map(({ event }) => event.summary).sort()).toEqual([
          "Created offline",
          "Edited offline",
        ]);
        expect(stored.find(({ event }) => event.summary === "Created offline")?.id === firstCreateId).toBe(
          true,
        );
        const effects = f.writes
          .filter(({ status }) => status >= 200 && status < 300)
          .map(({ method }) => method)
          .sort();
        if (word === "microsoft") {
          // Graph can acknowledge the same transaction twice while keeping one event.
          expect(effects.filter((method) => method !== "POST")).toEqual(["DELETE", "PATCH"]);
        } else {
          expect(effects).toEqual(word === "caldav" ? ["DELETE", "PUT", "PUT"] : ["DELETE", "PATCH", "POST"]);
        }
      } finally {
        vi.unstubAllGlobals();
        await f.close();
      }
    },
  );

  it.each([
    ...writableProviders.flatMap((word) => (["pending", "applied"] as const).map((state) => ({ word, state }))),
    { word: "google", state: "reopened before removal" },
    { word: "google", state: "another session" },
    { word: "google", state: "create from another session" },
    { word: "google", state: "new provider version" },
    { word: "google", state: "new mirrored version" },
    { word: "caldav", state: "shared writer pending" },
    { word: "caldav", state: "shared writer applied" },
    { word: "google", state: "lost provider edit reply" },
    { word: "google", state: "lost provider edit reply already mirrored" },
    { word: "google", state: "lost provider edit reply with newer version" },
  ] as const)(
    "replays an offline create, edit and Undo-window removal on $word ($state)",
    async ({ word, state }) => {
      const f = await adapterFixture(word);
      const shared = state === "shared writer pending" || state === "shared writer applied";
      const lost = state === "lost provider edit reply" || state === "lost provider edit reply already mirrored" ||
        state === "lost provider edit reply with newer version";
      try {
        if (shared) {
          await w.db.update(calCalendars).set({ access: "writer" }).where(eq(calCalendars.id, f.a.calendarId));
        }
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        const disk = { owner: f.a.accountId, factory: new IDBFactory(), notices: () => null };
        const first = new IndexedDbMirrorStore(disk);
        await first.load();
        const keys = ["create", "edit", "remove"];
        let now = 1;
        let connected = false;
        const service = { ...f.service, sessionId: randomUUID() };
        const otherSession = { ...service, sessionId: randomUUID() };
        const otherDevice = state === "another session" || state === "create from another session";
        const keep = otherDevice || state === "new mirrored version" || state === "new provider version" ||
          state === "lost provider edit reply with newer version";
        const transport: CalendarWriteTransport = {
          async writeCalendar(act, key) {
            if (!connected) {
              throw new MutationRejectedError("offline", { code: "network", retryable: true });
            }
            const foreign = (key === "remove" && state === "another session") ||
              (key === "create" && state === "create from another session");
            const caller = foreign ? otherSession : service;
            try {
              const receipt = await recordCalendarWrite(caller, key, act);
              return { answer: receipt.answer, seq: receipt.seq === null ? null : Number(receipt.seq) };
            } catch (error) {
              if (!(error instanceof ServiceError)) throw error;
              throw new MutationRejectedError("calendar write refused", { code: error.code, status: error.httpStatus });
            }
          },
          async retryCalendarWrite() {
            throw new Error("unexpected retry route");
          },
          async dismissCalendarWrite() {
            throw new Error("unexpected dismiss route");
          },
        };
        const opts = { uuid: () => keys.shift()!, now: () => now };
        let offline = new CalendarWriteQueue(first, transport, opts);
        try {
          const made = create(f.a, "Offline plan");
          await offline.press(made);
          const visible = offline.events().find(({ record }) => record.id === made.eventId)!.record;
          const on = { eventId: made.eventId, base: visible.updatedAt };
          await offline.press(eventUpdate(visible, on.base, { title: "Offline plan, edited" }, { kind: "record" }));
          if (state === "reopened before removal") {
            await offline.flush();
            offline.suspend();
            const reopened = new IndexedDbMirrorStore(disk);
            await reopened.load();
            offline = new CalendarWriteQueue(reopened, transport, opts);
            now += 1;
          }
          await offline.holdDelete({ kind: "calendar_event_delete", ...on, scope: { kind: "record" } }, 8000);
          await offline.flush();
          expect(offline.owed().map(({ key }) => key)).toEqual(["create", "edit", "remove"]);
        } finally {
          offline.suspend();
        }
        const reopened = new IndexedDbMirrorStore(disk);
        await reopened.load();
        const online = new CalendarWriteQueue(reopened, transport, opts);
        try {
          connected = true;
          await online.flush();
          expect(online.owed().map(({ key }) => key)).toEqual(["remove"]);
          if (state !== "pending" && state !== "shared writer pending" && !lost) await run(f.a, f.writer, f);
          const changeElsewhere = async () => {
            const [item] = await f.read();
            if (!item) throw new Error("offline event was not written");
            const change = state === "lost provider edit reply with newer version"
              ? { description: "Notes added elsewhere" }
              : { summary: "Changed elsewhere" };
            const changed = await f.writer.change(f.signedIn, f.calendar, { ...item, occurrence: null }, change, never);
            if (!changed.ok) throw new Error(changed.reason);
            return (await f.read())[0]!;
          };
          if (state === "new mirrored version") await f.apply(await changeElsewhere());
          now += 8000;
          await online.flush();
          expect(online.owed()).toEqual([]);
          if (state === "new provider version") await changeElsewhere();
          if (lost) {
            const writer: CalendarWriter = {
              ...f.writer,
              async change(...args) {
                const result = await f.writer.change(...args);
                if (!result.ok) return result;
                return { ok: false, reason: "connection_failed", retryAfterMs: null };
              },
            };
            await run(f.a, writer, f);
            const [saved] = await f.read();
            expect(saved?.event.summary).toBe("Offline plan, edited");
            expect((await rows(f.a)).find(({ key }) => key === "edit")?.state).toBe("pending");
            if (state === "lost provider edit reply already mirrored") await f.apply(saved!);
            if (state === "lost provider edit reply with newer version") await changeElsewhere();
            await dueNow(f.a);
          }
          await run(f.a, f.writer, f);
          expect((await rows(f.a)).sort((a, b) => a.key.localeCompare(b.key))).toEqual([
            { key: "create", state: "applied", refusal: null },
            state === "lost provider edit reply with newer version"
              ? { key: "edit", state: "refused", refusal: "version_stale" }
              : { key: "edit", state: "applied", refusal: null },
            { key: "remove", state: keep ? "refused" : "applied",
              refusal: state === "lost provider edit reply with newer version" ? "earlier_refused" : keep ? "version_stale" : null },
          ]);
          expect(f.writes.filter(({ method, status }) => method === "DELETE" && status < 300))
            .toHaveLength(keep ? 0 : 1);
          const current = await f.read();
          const title = otherDevice || state === "lost provider edit reply with newer version" ? "Offline plan, edited" : "Changed elsewhere";
          expect(current.map(({ event }) => event.summary)).toEqual(keep ? [title] : []);
          if (state === "lost provider edit reply with newer version")
            expect(current[0]?.event.description).toBe("Notes added elsewhere");
          if (lost && !keep) expect(f.writes.filter(({ method }) => method === "PATCH")).toHaveLength(1);
        } finally {
          online.suspend();
        }
      } finally {
        vi.unstubAllGlobals();
        await f.close();
      }
    },
  );

  it("drops the predecessor when a later provider refusal reaches the device through sync", async () => {
    const f = await adapterFixture("google");
    try {
      const { account } = await f.importEvent("Original", "10000000000000000000000000000000");
      const store = new MemoryMirrorStore();
      await store.load();
      const sent: CalendarEventAct[] = [];
      const queue = new CalendarWriteQueue(store, {
        async writeCalendar(act, key) {
          sent.push(act);
          const result = await recordCalendarWrite(f.service, key, act);
          return { answer: result.answer, seq: result.seq === null ? null : Number(result.seq) };
        },
        async retryCalendarWrite() { throw new Error("unexpected retry"); },
        async dismissCalendarWrite() { throw new Error("unexpected dismissal"); },
      }, { uuid: randomUUID, now: Date.now });
      await queue.press(update(account, "Refused"));
      await queue.flush();
      await run(f.a, { ...f.writer, change: async () => ({ ok: false, reason: "read_only", retryAfterMs: null }) }, f);
      const visible = await CALENDAR_BUILDERS.calendar_event(f.service.db, f.a.accountId, [account.eventId]);
      const event = visible.get(account.eventId)!;
      expect(event.writes[0]?.state).toBe("refused");
      await store.commitLocal([{ type: "calendar_event", id: event.id, entity: event }], []);
      expect(queue.events()[0]?.refusal).toBe("read_only");
      await queue.press(update({ ...account, base: event.updatedAt }, "Corrected"));
      await queue.flush();
      expect(sent[1]).not.toHaveProperty("after");
      await run(f.a, f.writer, f);
      expect((await f.read())[0]?.event.summary).toBe("Corrected");
    } finally {
      await f.close();
    }
  });

  it.each(writableProviders)(
    "keeps the %s remote edit and refuses the queued local edit against the old version",
    async (word) => {
      const f = await adapterFixture(word);
      let stop: (() => void) | undefined;
      try {
        const { item, account } = await f.importEvent("Original", "10000000000000000000000000000000");
        const local = update(account, "Local edit");
        const store = new MemoryMirrorStore();
        const put = async (record: CalendarEventRecord) => {
          await store.commitLocal([{ type: "calendar_event", id: record.id, entity: record }], []);
        };
        const original = await loadPublishedCalendar(w, f.a.accountId);
        await put(original.events[0]!);
        let connected = false;
        const offline = new MutationRejectedError("offline", { status: null, code: "network", retryable: true });
        const transport: CalendarWriteTransport = {
          async writeCalendar(act, key) {
            if (!connected) throw offline;
            const receipt = await recordCalendarWrite(f.service, key, act);
            return { answer: receipt.answer, seq: receipt.seq === null ? null : Number(receipt.seq) };
          },
          async retryCalendarWrite() { throw new Error("unexpected retry route"); },
          async dismissCalendarWrite() { throw new Error("unexpected dismiss route"); },
        };
        const online = new EventTarget();
        const device = new CalendarWriteQueue(store, transport, { uuid: () => "offline-edit", now: Date.now, online });
        stop = device.activate();
        await device.press(local);
        await device.flush();
        expect(await rows(f.a)).toEqual([]);
        expect(device.events().map(({ record, waiting }) => [record.title, waiting])).toEqual([["Local edit", "device"]]);

        const conflict = await f.writer.change(
          f.signedIn,
          f.calendar,
          { ...item, occurrence: null },
          { summary: "Remote edit" },
          never,
        );
        if (!conflict.ok) throw new Error(conflict.reason);
        connected = true;
        online.dispatchEvent(new Event("online"));
        await device.flush();
        expect(device.owed()).toEqual([]);
        await run(f.a, f.writer, f);
        expect(await rows(f.a)).toMatchObject([
          { key: "offline-edit", state: "refused", refusal: "version_stale" },
        ]);
        const [remote] = await f.read();
        expect(remote).toMatchObject({ id: item.id, event: { summary: "Remote edit" } });
        if (!remote) throw new Error("remote event disappeared");
        await f.apply(remote);
        const visible = await CALENDAR_BUILDERS.calendar_event(f.service.db, f.a.accountId, [
          account.eventId,
        ]);
        expect(visible.get(account.eventId)).toMatchObject({
          title: "Remote edit",
          writes: [{ key: "offline-edit", state: "refused", reason: "version_stale" }],
        });
        const published = await loadPublishedCalendar(w, f.a.accountId);
        await put(published.events[0]!);
        const { screen, within, fireEvent } = await mountPublishedCalendar(published, {
          day: "2026-11-17", opened: account.eventId, events: () => device.events(),
        });
        const card = within(await screen.findByRole("dialog", { name: "Remote edit" }));
        expect(card.getByText("changed elsewhere")).toBeTruthy();
        expect(card.queryByRole("button", { name: "Try again" })).toBeNull();
        fireEvent.click(card.getByRole("button", { name: "Edit" }));
        const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
        // Opening a refused offline edit keeps both copies for an explicit choice.
        expect(editor.getByDisplayValue("Local edit")).toBeTruthy();
        expect(editor.getByText("Changed elsewhere")).toBeTruthy();
        expect(editor.getByText("Mine").nextElementSibling?.textContent).toMatch(/^Local edit · /);
        expect(editor.getByText("Theirs").nextElementSibling?.textContent).toMatch(/^Remote edit · /);
        expect(editor.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
        expect(editor.getByRole("button", { name: "Keep mine" })).toBeTruthy();
        expect(editor.getByRole("button", { name: "Keep theirs" })).toBeTruthy();
      } finally {
        stop?.();
        await f.close();
      }
    },
  );

});
