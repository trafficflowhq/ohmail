import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeReader, makeWriter } from "@ohmail/cal-providers/caldav";
import { textOf, type HttpPort } from "@ohmail/cal-providers/request";
import { pinnedHttpRequest } from "@trafficflow/core/net";
import { calCalendars, calConnections, calCredentials, calEvents, calWrites } from "@trafficflow/db";
import { guardedRequest } from "../../cal-providers/src/request/guarded.js";
import { startCalDavStandIn, type StandIn } from "../../cal-providers/test/caldav-stand-in.js";
import { newCalendarSyncMemory } from "../src/calendar/memory.js";
import { loadDueConnections } from "../src/calendar/roster.js";
import { calendarSyncPass } from "../src/calendar/sync-pass.js";
import { calendarWriteDrain } from "../src/calendar/write-drain.js";
import { LIST_EVERY_MS, SIGN_IN_ASKED_AGAIN_MS, TOKEN_POLL_MS, WAIT_DAY_MS } from "../src/calendar/words.js";
import {
  AVAILABLE,
  Secret,
  ZONES,
  capturedLog,
  connectionOf,
  depsFor,
  eventsOf,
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

  async function account(guessedHost = false, seededCalendars = true) {
    const server = await startCalDavStandIn(
      guessedHost
        ? {
            homeHref: (port) => `http://p01-caldav.example.test:${port}/dav/calendars/mila/`,
          }
        : {},
    );
    servers.push(server);
    for (const name of ["Personal", "Shared", "Other"]) {
      server.addCalendar(name, { owner: name === "Shared" ? "/another-principal/" : server.paths.principal });
      server.put(name, "saved.ics", event(name, name));
    }
    const seeded = await seedConnection(w, {
      provider: "caldav",
      serverUrl: `http://${guessedHost ? "caldav.example.test" : "127.0.0.1"}:${server.port}/`,
      credential: { kind: "basic", user: server.options.user, password: new Secret(server.options.password) },
    });
    let now = Date.now();
    let reports = 0;
    const clock = { now: () => now };
    const answer: {
      renamed?: boolean;
      secondHome?: "empty" | "incomplete" | "calendar";
      retryAfter?: string;
      identityWait?: "complete" | "incomplete";
      homesRefused?: boolean;
      reportRefusal?: "redirect" | "sign_in";
      /** The one calendar the refusal of its events is for; every calendar otherwise. */
      refusedCalendar?: string;
      mode:
        | "good"
        | "mixed"
        | "mixed-personal"
        | "short"
        | "short-personal"
        | "missing-href"
        | "outside-failure"
        | "partial-homes"
        | "empty"
        | "no_service"
        | "refused"
        | "busy"
        | "redirect"
        | "report-redirect"
        | "forbidden";
    } = { mode: "good" };
    const http: HttpPort = {
      async request(url, request) {
        if (request.method === "REPORT") {
          reports++;
          if (answer.reportRefusal === "redirect") return { arrived: false, reason: "redirect_invalid" };
        }
        const home =
          request.method === "PROPFIND" &&
          request.headers.depth === "1" &&
          new URL(url).pathname === server.paths.home;
        if (home && answer.mode === "redirect") return { arrived: false, reason: "redirect_invalid" };
        if (request.method === "REPORT" && answer.mode === "report-redirect")
          return { arrived: false, reason: "redirect_invalid" };
        const res = await network.request(url, request);
        if (!res.arrived) return res;
        if (
          request.method === "REPORT" &&
          answer.reportRefusal === "sign_in" &&
          url.includes(answer.refusedCalendar ?? "/")
        )
          return { ...res, status: 401 };
        if (request.body?.includes("current-user-principal") && answer.identityWait) {
          const failure =
            "<response><href>/another-principal/</href><status>HTTP/1.1 503 Unavailable</status></response>";
          return {
            ...res,
            header: (name) => (name === "retry-after" ? "180" : res.header(name)),
            body:
              answer.identityWait === "complete"
                ? res.body
                : encoder.encode(textOf(res.body).replace("</multistatus>", failure + "</multistatus>")),
          };
        }
        if (request.body?.includes("calendar-home-set") && answer.homesRefused)
          return { ...res, status: 403 };
        if (answer.secondHome && request.body?.includes("calendar-home-set")) {
          return {
            ...res,
            body: encoder.encode(
              textOf(res.body).replace(
                "</C:calendar-home-set>",
                "<href>/second-home/</href></C:calendar-home-set>",
              ),
            ),
          };
        }
        if (
          answer.secondHome &&
          request.method === "PROPFIND" &&
          request.headers.depth === "1" &&
          new URL(url).pathname === "/second-home/"
        ) {
          const member =
            answer.secondHome === "calendar"
              ? "<response><href>/second-home/Detached/</href><propstat><prop><resourcetype><collection/><C:calendar/></resourcetype><displayname>Detached</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response>"
              : "";
          const self =
            answer.secondHome === "incomplete"
              ? "<response><href>/second-home/</href><status>HTTP/1.1 503 Unavailable</status></response>"
              : "<response><href>/second-home/</href><propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>";
          return {
            ...res,
            status: 207,
            body: encoder.encode(
              `<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${self}${member}</multistatus>`,
            ),
          };
        }
        if (request.body?.includes("calendar-home-set") && answer.mode === "partial-homes") {
          const invalid =
            "<response><propstat><prop><resourcetype/></prop><status>HTTP/1.1 503 Unavailable</status></propstat></response>";
          return {
            ...res,
            body: encoder.encode(textOf(res.body).replace("</multistatus>", invalid + "</multistatus>")),
          };
        }
        if (request.body?.includes("calendar-home-set") && answer.mode === "no_service")
          return { ...res, body: encoder.encode('<multistatus xmlns="DAV:"/>') };
        if (request.body?.includes("current-user-principal") && answer.mode === "refused")
          return { ...res, status: 401 };
        if (home && answer.mode === "busy")
          return {
            ...res,
            status: 503,
            header: (name) => (name === "retry-after" ? "90000" : res.header(name)),
          };
        if (home && answer.mode === "forbidden")
          return {
            ...res,
            status: 403,
            header: (name) => (name === "retry-after" ? (answer.retryAfter ?? null) : res.header(name)),
          };
        if (home && answer.mode === "empty")
          return { ...res, body: encoder.encode('<multistatus xmlns="DAV:"/>') };
        if (!home) return res;
        const original = textOf(res.body);
        const body = answer.renamed
          ? original.replace("<displayname>Personal</displayname>", "<displayname>Renamed</displayname>")
          : original;
        if (
          [
            "mixed",
            "mixed-personal",
            "short",
            "short-personal",
            "missing-href",
            "outside-failure",
            "partial-homes",
          ].includes(answer.mode)
        ) {
          const omitted =
            answer.mode === "short-personal" || answer.mode === "mixed-personal" ? "Personal" : "Shared";
          const href = `<href>${server.paths.collection(omitted)}</href>`;
          const start = body.indexOf(`<response>${href}`);
          if (start < 0) throw new Error("the fixture omitted the shared calendar");
          const end = body.indexOf("</response>", start) + "</response>".length;
          const responseHref =
            answer.mode === "missing-href"
              ? ""
              : answer.mode === "outside-failure"
                ? "<href>/another-home/Shared/</href>"
                : href;
          const failed = `<response>${responseHref}<propstat><prop><resourcetype/></prop><status>HTTP/1.1 503 Unavailable</status></propstat></response>`;
          return {
            ...res,
            header: (name) =>
              name === "retry-after" && answer.retryAfter !== undefined
                ? answer.retryAfter
                : res.header(name),
            body: encoder.encode(
              body.slice(0, start) +
                (["mixed", "mixed-personal", "missing-href", "outside-failure"].includes(answer.mode)
                  ? failed
                  : "") +
                body.slice(end),
            ),
          };
        }
        return answer.renamed ? { ...res, body: encoder.encode(body) } : res;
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
    const due = async () =>
      (await loadDueConnections(deps.db, new Date(now), 1, (id) => eq(id, seeded.accountId)))[0];
    let budget: { pages: number; ms: number } | undefined;
    const turn = async () => {
      const row = await due();
      return row && calendarSyncPass({ ...deps, ...(budget && { turn: budget }) }, row, signal);
    };
    const events = () => eventsOf(w, seeded.accountId);
    const eventRows = () =>
      w.db
        .select({ id: calEvents.id, title: calEvents.title })
        .from(calEvents)
        .where(eq(calEvents.accountId, seeded.accountId))
        .orderBy(calEvents.id);
    const calendars = () =>
      w.db
        .select({ id: calCalendars.id, name: calCalendars.name, access: calCalendars.access })
        .from(calCalendars)
        .where(eq(calCalendars.accountId, seeded.accountId))
        .orderBy(calCalendars.name);
    const connection = () => connectionOf(w, seeded.accountId, seeded.connectionId);
    const queueEdit = async () => {
      const [shared] = await w.db
        .select({ id: calEvents.id, updatedAt: calEvents.updatedAt })
        .from(calEvents)
        .where(eq(calEvents.calendarId, (await calendars()).find(({ name }) => name === "Shared")!.id));
      return recordWrite(w, {
        accountId: seeded.accountId,
        key: "edit-shared",
        act: {
          kind: "calendar_event_update",
          eventId: shared!.id,
          base: shared!.updatedAt.toISOString(),
          scope: { kind: "record" },
          change: { title: "Edited share" },
        },
      });
    };
    const writeState = async (id: string) =>
      (await w.db.select({ state: calWrites.state }).from(calWrites).where(eq(calWrites.id, id)))[0]?.state;
    if (seededCalendars) expect(await turn()).toMatchObject({ kind: "synced", calendars: 3 });
    return {
      ...seeded,
      answer,
      server,
      deps,
      clock,
      turn,
      due,
      events,
      eventRows,
      calendars,
      connection,
      queueEdit,
      writeState,
      /** At most this many pages a turn. */
      pages: (pages: number) => {
        budget = { pages, ms: 60_000 };
      },
      reports: () => reports,
      listings: () =>
        server.seen.filter(({ method, depth }) => method === "PROPFIND" && depth === "1").length,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  /** A press of Refresh: the connection is due now. */
  const press = (t: Awaited<ReturnType<typeof account>>) =>
    w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.id, t.connectionId));

  /** The person types the sign-in again, after the last reading. */
  const typedAnew = (t: Awaited<ReturnType<typeof account>>) =>
    w.db
      .update(calCredentials)
      .set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(calCredentials.connectionId, t.connectionId));

  it.each([
    ["scheduled", LIST_EVERY_MS],
    ["ordinary", TOKEN_POLL_MS],
  ] as const)(
    "checks again within a minute after no service during the %s check and keeps edits available",
    async (check, delay) => {
      const t = await account(check === "ordinary");
      const before = await t.calendars();
      expect(before.map(({ access }) => access)).toEqual(
        check === "ordinary" ? ["writer", "writer", "writer"] : ["owner", "owner", "writer"],
      );
      t.answer.mode = "no_service";
      t.advance(delay);
      expect
        .soft(await t.turn())
        .toMatchObject({ kind: "backed_off", word: "no_service", untilMs: t.clock.now() + 60_000 });
      expect(await t.calendars()).toEqual(before);
      // No service is a temporary answer: the word is kept and retried, and the connection does not read failing at once.
      expect.soft(await t.connection()).toMatchObject({ status: "active", errorCode: "no_service" });
      const edit = await t.queueEdit();
      expect(await t.writeState(edit.id)).toBe("pending");
      t.answer.mode = "good";
      t.advance(65_000);
      expect.soft(await t.turn()).toMatchObject({ kind: "synced" });
      expect.soft(await t.connection()).toMatchObject({ status: "active", errorCode: null });
      expect.soft(await t.writeState(edit.id)).toBe("applied");
      expect(await t.calendars()).toEqual(before);
    },
  );

  it("picks up an established connection with a stored one-day discovery hold", async () => {
    const t = await account();
    await w.db
      .update(calConnections)
      .set({
        status: "failing",
        errorCode: "no_service",
        nextPollAt: new Date(t.clock.now() + WAIT_DAY_MS - TOKEN_POLL_MS),
      })
      .where(eq(calConnections.id, t.connectionId));
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.connection()).toMatchObject({ status: "active", errorCode: null });
  });

  it("keeps calendar and event IDs through two mixed replies and syncs a healthy read and shared edit in the first", async () => {
    const t = await account();
    const calendars = await t.calendars();
    const eventIds = (await t.eventRows()).map(({ id }) => id);
    expect(eventIds).toHaveLength(3);
    const edit = await t.queueEdit();
    t.server.put("Personal", "incoming.ics", event("incoming", "Incoming"));
    t.answer.mode = "mixed";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 60_000);
    expect((await t.events()).map(({ title }) => title)).toEqual(
      expect.arrayContaining(["Incoming", "Edited share"]),
    );
    expect(await t.writeState(edit.id)).toBe("applied");

    t.advance(65_000);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 120_000);
    expect(await t.calendars()).toEqual(calendars);
    expect((await t.eventRows()).map(({ id }) => id)).toEqual(expect.arrayContaining(eventIds));

    t.answer.mode = "good";
    t.advance(120_000);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(calendars);
    expect((await t.eventRows()).map(({ id }) => id)).toEqual(expect.arrayContaining(eventIds));
  });

  it("does not count a mixed listing as the second complete omission", async () => {
    const t = await account();
    const calendars = await t.calendars();
    t.answer.mode = "short";
    t.advance(LIST_EVERY_MS);
    await t.turn();
    t.answer.mode = "mixed";
    t.advance(LIST_EVERY_MS);
    await t.turn();
    expect(await t.calendars()).toEqual(calendars);
  });

  it("still removes a calendar omitted by two complete listings", async () => {
    const t = await account();
    t.answer.mode = "short";
    t.advance(LIST_EVERY_MS);
    await t.turn();
    expect(await t.calendars()).toHaveLength(3);
    t.advance(LIST_EVERY_MS);
    await t.turn();
    expect((await t.calendars()).map(({ name }) => name)).toEqual(["Other", "Personal"]);
  });

  it.each(["empty", "redirect"] as const)(
    "backs off for a minute after a listing with a %s failure",
    async (mode) => {
      const t = await account();
      const calendars = await t.calendars();
      t.answer.mode = mode;
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: mode === "empty" ? "synced" : "backed_off" });
      expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 60_000);
      expect(await t.calendars()).toEqual(calendars);
    },
  );

  it("does not pick up a new wait longer than both one hour and one day", async () => {
    const t = await account();
    t.answer.mode = "busy";
    t.advance(LIST_EVERY_MS);
    expect.soft(await t.turn()).toMatchObject({ kind: "backed_off", untilMs: t.clock.now() + 90_000_000 });
    t.advance(WAIT_DAY_MS + 1);
    expect(await t.due()).toBeUndefined();
  });

  it("clears an omission when a mixed list positively names the calendar", async () => {
    const t = await account();
    const calendars = await t.calendars();
    const events = await t.eventRows();
    for (const mode of ["short-personal", "mixed", "short-personal"] as const) {
      t.answer.mode = mode;
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
    }
    expect(await t.calendars()).toEqual(calendars);
    expect(await t.eventRows()).toEqual(events);
  });

  it("keeps the omission in a malformed response from counting against saved rows", async () => {
    const t = await account();
    const calendars = await t.calendars();
    const events = await t.eventRows();
    t.answer.mode = "missing-href";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect.soft((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 60_000);
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(calendars);
    expect(await t.eventRows()).toEqual(events);
  });

  it.each(["outside-failure", "partial-homes"] as const)(
    "does not count %s as a clean omission",
    async (mode) => {
      const t = await account();
      const calendars = await t.calendars();
      const events = await t.eventRows();
      t.answer.mode = mode;
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      expect.soft((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 60_000);
      t.answer.mode = "short";
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      expect(await t.calendars()).toEqual(calendars);
      expect(await t.eventRows()).toEqual(events);
    },
  );

  it.each(["mixed", "redirect"] as const)(
    "requires consecutive complete omissions after %s",
    async (incomplete) => {
      const t = await account();
      const calendars = await t.calendars();
      const events = await t.eventRows();
      for (const mode of ["short", incomplete, "short"] as const) {
        t.answer.mode = mode;
        t.advance(LIST_EVERY_MS);
        expect(await t.turn()).toMatchObject({ kind: mode === "redirect" ? "backed_off" : "synced" });
      }
      expect(await t.calendars()).toEqual(calendars);
      expect(await t.eventRows()).toEqual(events);
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      expect((await t.calendars()).map(({ name }) => name)).toEqual(["Other", "Personal"]);
    },
  );

  it("continues overdue reads immediately while the mixed list waits", async () => {
    const t = await account();
    t.server.put("Shared", "incoming.ics", event("incoming", "Incoming on the share"));
    t.answer.mode = "mixed";
    Object.assign(t.deps, { turn: { pages: 1, ms: 10_000 } });
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced", more: true });
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now());
    const listings = () =>
      t.server.seen.filter(
        ({ method, path, depth }) => method === "PROPFIND" && path === t.server.paths.home && depth === "1",
      ).length;
    const firstListing = listings();
    expect(await t.turn()).toMatchObject({ kind: "synced", more: true });
    expect(await t.turn()).toMatchObject({ kind: "synced", more: false });
    expect(listings()).toBe(firstListing);
    expect((await t.events()).map(({ title }) => title)).toContain("Incoming on the share");
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 60_000);
  });

  it.each([true, false])(
    "checks the saved rows for an unstamped inherited hold (calendars: %s)",
    async (known) => {
      const t = await account(false, known);
      const oldHold = new Date(t.clock.now() + WAIT_DAY_MS - TOKEN_POLL_MS);
      await w.db
        .update(calConnections)
        .set({
          status: "failing",
          errorCode: "no_service",
          lastSyncedAt: null,
          nextPollAt: oldHold,
        })
        .where(eq(calConnections.id, t.connectionId));
      expect(Boolean(await t.due())).toBe(known);
      if (known) expect(await t.turn()).toMatchObject({ kind: "synced" });
      else expect((await t.connection()).nextPollAt).toEqual(oldHold);
    },
  );

  it("keeps the first-time connection schedule before calendars have been saved", async () => {
    const t = await account(false, false);
    t.answer.mode = "busy";
    expect(await t.calendars()).toHaveLength(0);
    expect(await t.turn()).toMatchObject({ kind: "backed_off", untilMs: t.clock.now() + WAIT_DAY_MS });
  });

  it("applies a renamed calendar only after the lookup becomes complete", async () => {
    const t = await account();
    const before = await t.calendars();
    t.answer.renamed = true;
    t.answer.mode = "mixed";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(before);
    t.answer.mode = "good";
    t.advance(60_000);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(
      before.map((cal) => (cal.name === "Personal" ? { ...cal, name: "Renamed" } : cal)),
    );
  });

  it("counts a successful empty second home toward a complete listing", async () => {
    const t = await account();
    t.answer.secondHome = "empty";
    t.answer.mode = "short";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toHaveLength(3);
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(
      t.server.seen.filter(
        ({ method, path, depth }) => method === "PROPFIND" && path === "/second-home/" && depth === "1",
      ),
    ).toHaveLength(2);
    expect((await t.calendars()).map(({ name }) => name)).toEqual(["Other", "Personal"]);
  });

  it("keeps an omitted calendar until its home can answer", async () => {
    const t = await account();
    const before = await t.calendars();
    const shared = before.find(({ name }) => name === "Shared")!;
    await w.db
      .update(calCalendars)
      .set({
        providerId: `http://127.0.0.1:${t.server.port}/second-home/Shared/`,
        nextPollAt: new Date(t.clock.now() + WAIT_DAY_MS),
      })
      .where(eq(calCalendars.id, shared.id));
    t.answer.mode = "short";
    t.answer.secondHome = "incomplete";
    for (let i = 0; i < 2; i++) {
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
      expect(await t.calendars()).toEqual(before);
    }
    t.answer.secondHome = "empty";
    for (let i = 0; i < 2; i++) {
      t.advance(LIST_EVERY_MS);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
    }
    expect(await t.calendars()).toEqual(before.filter(({ id }) => id !== shared.id));
  });

  it("retries an inherited discovery hold in its final hour", async () => {
    const t = await account();
    await w.db
      .update(calConnections)
      .set({
        status: "failing",
        errorCode: "no_service",
        nextPollAt: new Date(t.clock.now() + 45 * 60_000),
        updatedAt: new Date(t.clock.now() + 45 * 60_000 - WAIT_DAY_MS),
      })
      .where(eq(calConnections.id, t.connectionId));
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.connection()).toMatchObject({ status: "active", errorCode: null });
  });

  it("removes a calendar when two complete principal answers no longer advertise its home", async () => {
    const t = await account(false, false);
    t.answer.secondHome = "calendar";
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    const before = await t.calendars();
    const removed = before.find(({ name }) => name === "Detached")!;
    expect(removed).toBeDefined();
    delete t.answer.secondHome;
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(before);
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.calendars()).toEqual(before.filter(({ id }) => id !== removed.id));
  });

  it("refreshes a responding share's stale read-only grant before draining its edit", async () => {
    const t = await account();
    const shared = (await t.calendars()).find(({ name }) => name === "Shared")!;
    const edit = await t.queueEdit();
    await w.db.update(calCalendars).set({ access: "reader" }).where(eq(calCalendars.id, shared.id));
    // Leave the share in the answer and put the failed entry on a different collection.
    t.answer.mode = "mixed-personal";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.writeState(edit.id)).toBe("applied");
    expect((await t.calendars()).find(({ id }) => id === shared.id)?.access).toBe("writer");
  });

  it("wakes for a new edit during the lookup wait", async () => {
    const t = await account();
    t.answer.mode = "mixed";
    t.answer.retryAfter = "180";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    const listed = t.listings();
    const edit = await t.queueEdit();
    expect(await t.connection()).toMatchObject({ status: "active", errorCode: null });
    // The write wake makes the connection due once it is active and has no fault.
    await w.db
      .update(calConnections)
      .set({ nextPollAt: new Date(t.clock.now()) })
      .where(eq(calConnections.id, t.connectionId));
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.writeState(edit.id)).toBe("applied");
    expect(t.listings()).toBe(listed);
  });

  it("retries an incomplete lookup on time while an event refusal keeps its normal hold", async () => {
    const t = await account();
    t.answer.mode = "mixed";
    t.answer.reportRefusal = "redirect";
    t.advance(LIST_EVERY_MS);
    const eventHold = t.clock.now() + WAIT_DAY_MS;
    expect(await t.turn()).toMatchObject({
      kind: "backed_off",
      word: "redirect_invalid",
      untilMs: eventHold,
    });
    expect((await t.connection()).nextPollAt).toEqual(new Date(eventHold));
    const listed = t.listings();
    const reports = t.reports();
    const edit = await t.queueEdit();
    t.answer.mode = "short-personal";
    delete t.answer.reportRefusal;
    t.advance(65_000);
    Object.assign(t.deps, { memory: newCalendarSyncMemory() });
    expect(await t.turn()).toMatchObject({ kind: "synced", calendars: 0 });
    expect(t.listings()).toBe(listed + 1);
    expect(t.reports()).toBe(reports);
    expect(await t.writeState(edit.id)).toBe("pending");
    expect(await t.calendars()).toHaveLength(3);
    expect(await t.connection()).toMatchObject({
      errorCode: "redirect_invalid",
      nextPollAt: new Date(eventHold),
    });
    t.advance(WAIT_DAY_MS - 65_000);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(await t.writeState(edit.id)).toBe("applied");
    expect((await t.calendars()).map(({ name }) => name)).toEqual(["Other", "Shared"]);
  });

  it.each(["incomplete", "complete"] as const)(
    "honors Retry-After from a %s identity answer when the homes request fails",
    async (identityWait) => {
      const t = await account();
      t.answer.identityWait = identityWait;
      t.answer.homesRefused = true;
      t.advance(LIST_EVERY_MS);
      const untilMs = t.clock.now() + 180_000;
      expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "forbidden", untilMs });
      expect((await t.connection()).nextPollAt).toEqual(new Date(untilMs));
    },
  );

  it("drains an edit after sign-in repair without bringing an hourly listing forward", async () => {
    const t = await account();
    const listed = t.listings();
    t.answer.reportRefusal = "sign_in";
    t.advance(TOKEN_POLL_MS);
    await typedAnew(t);
    expect(await t.turn()).toEqual({ kind: "stopped", word: "sign_in_refused" });
    // A repaired sign-in opens the connection and clears organizer addresses for verification.
    await w.db
      .update(calConnections)
      .set({ status: "active", errorCode: null, organizerAddresses: null, nextPollAt: null })
      .where(eq(calConnections.id, t.connectionId));
    const edit = await t.queueEdit();
    delete t.answer.reportRefusal;
    t.answer.mode = "forbidden";
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(t.listings()).toBe(listed);
    expect(await t.writeState(edit.id)).toBe("applied");
  });

  it("waits the ordinary day after a redirect refusal from an event report", async () => {
    const t = await account();
    const before = t.server.seen.filter(({ depth }) => depth === "1").length;
    t.answer.mode = "report-redirect";
    t.advance(TOKEN_POLL_MS);
    expect(await t.turn()).toMatchObject({
      kind: "backed_off",
      word: "redirect_invalid",
      untilMs: t.clock.now() + WAIT_DAY_MS,
    });
    expect(t.server.seen.filter(({ depth }) => depth === "1")).toHaveLength(before);
    t.advance(WAIT_DAY_MS - 45 * 60_000);
    expect(await t.due()).toBeUndefined();
  });

  it("continues event reads immediately while discovery honors Retry-After", async () => {
    const t = await account();
    t.server.put("Shared", "incoming.ics", event("incoming", "Incoming on the share"));
    t.answer.mode = "mixed";
    t.answer.retryAfter = "180";
    Object.assign(t.deps, { turn: { pages: 1, ms: 10_000 } });
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "synced", more: true });
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now());
    const listings = () =>
      t.server.seen.filter(
        ({ method, path, depth }) => method === "PROPFIND" && path === t.server.paths.home && depth === "1",
      ).length;
    const first = listings();
    expect(await t.turn()).toMatchObject({ kind: "synced", more: true });
    expect(await t.turn()).toMatchObject({ kind: "synced", more: false });
    expect((await t.events()).map(({ title }) => title)).toContain("Incoming on the share");
    expect(listings()).toBe(first);
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 180_000);
    Object.assign(t.deps, { memory: newCalendarSyncMemory() });
    await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.id, t.connectionId));
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(listings()).toBe(first);
    expect((await t.connection()).nextPollAt?.getTime()).toBe(t.clock.now() + 180_000);
  });

  it.each([
    ["no_service", null, 60_000],
    ["forbidden", "120", 120_000],
  ] as const)("keeps the %s discovery fault while changing its retry time", async (mode, header, delay) => {
    const t = await account();
    t.answer.mode = mode;
    if (header !== null) t.answer.retryAfter = header;
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "backed_off", word: mode, untilMs: t.clock.now() + delay });
    // Forbidden fails the connection at once; no service is retried without reading failing.
    expect(await t.connection()).toMatchObject({
      status: mode === "forbidden" ? "failing" : "active",
      errorCode: mode,
    });
    const edit = await t.queueEdit();
    expect(await t.writeState(edit.id)).toBe("pending");
  });

  /** The refusals before the last one: nothing is said to the person, and an edit made meanwhile waits. */
  async function askedAgain(t: Awaited<ReturnType<typeof account>>) {
    for (const wait of SIGN_IN_ASKED_AGAIN_MS) {
      const untilMs = t.clock.now() + wait;
      expect(await t.turn()).toEqual({ kind: "backed_off", word: "unavailable", untilMs, wakes: true });
      expect(await t.connection()).toMatchObject({ status: "active", nextPollAt: new Date(untilMs) });
      t.advance(wait);
    }
  }

  it.each(["listing", "events"] as const)(
    "reads on after one refused sign-in at the %s, and counts from the start the next time",
    async (at) => {
      const t = await account();
      for (let round = 0; round < 2; round++) {
        if (at === "listing") t.answer.mode = "refused";
        else t.answer.reportRefusal = "sign_in";
        t.advance(LIST_EVERY_MS);
        await askedAgain(t);
        t.answer.mode = "good";
        delete t.answer.reportRefusal;
        t.server.put("Personal", `${round}.ics`, event(`new-${round}`, `New ${round}`));
        expect(await t.turn()).toMatchObject({ kind: "synced" });
        expect(await t.connection()).toMatchObject({ status: "active", errorCode: null });
        expect((await t.events()).map(({ title }) => title)).toContain(`New ${round}`);
      }
    },
  );

  it("says at once that a password typed anew is refused, though the one before it had worked", async () => {
    const t = await account();
    await typedAnew(t);
    t.answer.mode = "refused";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toEqual({ kind: "stopped", word: "sign_in_refused" });
    expect(await t.connection()).toMatchObject({ status: "reconnect", errorCode: "sign_in_refused" });
  });

  it("does not forget a refused listing because the events could still be read", async () => {
    const t = await account();
    const [first, second] = SIGN_IN_ASKED_AGAIN_MS;
    t.answer.mode = "refused";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "unavailable" });
    t.advance(first!);
    expect(await t.turn()).toMatchObject({ kind: "backed_off", word: "unavailable" });
    // The listing waits for its hour. A press meanwhile reads the events alone.
    t.advance(first!);
    await press(t);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    t.advance(second! - first!);
    await press(t);
    expect(await t.turn()).toEqual({ kind: "stopped", word: "sign_in_refused" });
  });

  it("asks nothing for a press within the first wait, keeps the time, and asks for one after it", async () => {
    const t = await account();
    t.answer.reportRefusal = "sign_in";
    t.advance(TOKEN_POLL_MS);
    await press(t);
    const untilMs = t.clock.now() + SIGN_IN_ASKED_AGAIN_MS[0]!;
    expect(await t.turn()).toEqual({ kind: "backed_off", word: "unavailable", untilMs, wakes: true });
    const asked = t.server.seen.length;
    for (let n = 0; n < 3; n++) {
      t.advance(70_000);
      await press(t);
      expect(await t.turn()).toEqual({ kind: "backed_off", word: "unavailable", untilMs, wakes: true });
    }
    expect(t.server.seen).toHaveLength(asked);
    expect(await t.connection()).toMatchObject({ status: "active", nextPollAt: new Date(untilMs) });
    delete t.answer.reportRefusal;
    t.advance(90_000);
    await press(t);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
  });

  it.each([1, 2])(
    "wakes for nothing while a sign-in refused %i times waits, although the listing came incomplete",
    async (times) => {
      const t = await account();
      t.answer.mode = "mixed";
      t.answer.reportRefusal = "sign_in";
      t.advance(LIST_EVERY_MS);
      for (let n = 1; n < times; n++) {
        expect(await t.turn()).toMatchObject({ kind: "backed_off", wakes: true });
        t.advance(SIGN_IN_ASKED_AGAIN_MS[n - 1]!);
      }
      expect(await t.turn()).toMatchObject({ kind: "backed_off", wakes: true });
      for (let minute = 0; minute < 4; minute++) {
        t.advance(65_000);
        expect(await t.turn()).toBeUndefined();
      }
      t.answer.mode = "good";
      delete t.answer.reportRefusal;
      t.advance(SIGN_IN_ASKED_AGAIN_MS[times - 1]! - 4 * 65_000);
      expect(await t.turn()).toMatchObject({ kind: "synced" });
    },
  );

  it.each([1, 2])("lists the calendars at once with a password typed after %i refusals", async (times) => {
    const t = await account();
    t.answer.mode = "refused";
    t.advance(LIST_EVERY_MS);
    for (let n = 1; n < times; n++) {
      expect(await t.turn()).toMatchObject({ kind: "backed_off", wakes: true });
      t.advance(SIGN_IN_ASKED_AGAIN_MS[n - 1]!);
    }
    expect(await t.turn()).toMatchObject({ kind: "backed_off", wakes: true });
    await typedAnew(t);
    t.answer.mode = "good";
    const listed = t.listings();
    t.advance(30_000);
    await press(t);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(t.listings()).toBeGreaterThan(listed);
  });

  it("keeps the wait the server itself asked for the listing, also with a password typed anew", async () => {
    const t = await account();
    const HOURS = 3 * 60 * 60_000;
    t.answer.mode = "mixed";
    t.answer.retryAfter = String(HOURS / 1000);
    t.answer.reportRefusal = "sign_in";
    t.advance(LIST_EVERY_MS);
    expect(await t.turn()).toMatchObject({ kind: "backed_off", wakes: true });
    await typedAnew(t);
    t.answer.mode = "good";
    delete t.answer.reportRefusal;
    const listed = t.listings();
    t.advance(60_000);
    await press(t);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(t.listings()).toBe(listed);
    t.advance(HOURS);
    await press(t);
    expect(await t.turn()).toMatchObject({ kind: "synced" });
    expect(t.listings()).toBeGreaterThan(listed);
  });

  it("counts a calendar's refusals although the others are read in turns of their own", async () => {
    const t = await account();
    t.answer.reportRefusal = "sign_in";
    t.answer.refusedCalendar = "Shared";
    t.pages(1);
    const outcomes: string[] = [];
    while (outcomes.length < 4 && outcomes.at(-1) !== "stopped") {
      t.advance(outcomes.length < 2 ? SIGN_IN_ASKED_AGAIN_MS[0]! : SIGN_IN_ASKED_AGAIN_MS[1]!);
      for (let turns = 0; turns < 6; turns++) {
        await press(t);
        const outcome = await t.turn();
        if (outcome!.kind === "synced") continue;
        outcomes.push(outcome!.kind);
        break;
      }
    }
    expect(outcomes).toEqual(["backed_off", "backed_off", "stopped"]);
  });

  it("keeps a refused sign-in stopped even after the old one-day deadline", async () => {
    const t = await account();
    const calendars = await t.calendars();
    t.answer.mode = "refused";
    t.advance(LIST_EVERY_MS);
    await askedAgain(t);
    expect(await t.turn()).toEqual({ kind: "stopped", word: "sign_in_refused" });
    expect(await t.connection()).toMatchObject({
      status: "reconnect",
      errorCode: "sign_in_refused",
      nextPollAt: new Date(t.clock.now() + WAIT_DAY_MS),
    });
    t.advance(WAIT_DAY_MS + 1);
    expect(await t.due()).toBeUndefined();
    expect(await t.calendars()).toEqual(calendars);
  });
});
