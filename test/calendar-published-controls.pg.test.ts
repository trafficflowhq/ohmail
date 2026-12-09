import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { makeCalendarProviders, Secret, type HttpPort } from "@ohmail/cal-providers";
import { makeReader as googleReader } from "@ohmail/cal-providers/google";
import { makeReader as graphReader } from "@ohmail/cal-providers/microsoft";
import { calCalendars, calConnections, calEvents, calWrites, mailboxes } from "@trafficflow/db";
import type { CalendarAct } from "@ohmail/wire";
import { dbFor } from "@trafficflow/services";
import { recordCalendarWrite } from "@trafficflow/services/calendar";
import { startCalDavStandIn, type StandIn } from "../packages/cal-providers/test/caldav-stand-in.js";
import { google } from "../packages/cal-providers/test/support/google-events-fake.js";
import { calendarSyncPass } from "../packages/organizer/src/calendar/sync-pass.js";
import { calendarWriteDrain } from "../packages/organizer/src/calendar/write-drain.js";
import {
  AVAILABLE, ZONES, capturedLog, depsFor, eq, openWorld, providersOf, seedConnection, type World,
} from "../packages/organizer/test/_calendar-world.js";
import { closePublishedCalendar, loadPublishedCalendar, mountPublishedCalendar, warmPublishedCalendar } from "./calendar-published-frame.js";

const signal = new AbortController().signal;
const clock = { now: () => Date.UTC(2026, 10, 16, 8) };
const rsvp = /^(Yes|Maybe|No)$/;
const address = (name: string) => [name, "calendar.example"].join("@");
const date = (hour: number) => new Date(Date.UTC(2026, 10, 16, hour));
const compact = (hour: number) => date(hour).toISOString().replace(/[-:]/g, "").replace(".000", "");
const calendarId = "studio";
const graphBase = "https://graph.example.invalid/v1.0";
const oauth = {
  google: { clientId: "calendar-fixture", clientSecret: "fixture-registration" },
  microsoft: async () => ({
    clientId: "calendar-fixture", clientSecret: "fixture-registration", defaultTenant: "common", kind: "confidential" as const,
  }),
};

function json(url: string, body: unknown) {
  return {
    arrived: true as const, status: 200, url, location: null, hops: 0, header: () => null,
    body: new TextEncoder().encode(JSON.stringify(body)),
  };
}

function invite(uid: string, organizer: string, guest: string, options: {
  readonly answer?: string; readonly sequence?: number; readonly start?: number; readonly cancelled?: boolean;
} = {}) {
  const { answer = "NEEDS-ACTION", sequence = 0, start = 9, cancelled = false } = options;
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Apple Inc.//iCloud//EN", "BEGIN:VEVENT",
    `UID:${uid}`, `SUMMARY:${uid}`, `DTSTAMP:${compact(8)}`, `DTSTART:${compact(start)}`,
    `DTEND:${compact(start + 1)}`, `SEQUENCE:${sequence}`,
    `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    `ORGANIZER;EMAIL=${organizer};SCHEDULE-AGENT=SERVER:urn:uuid:75d1d44a-282b-4be8-9013-abf4f9afc688`,
    `ATTENDEE;CN=Guest;PARTSTAT=${answer};RSVP=TRUE:mailto:${guest}`,
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

describe.skipIf(!AVAILABLE)("shared calendar controls from published provider records", () => {
  let w: World;
  const servers: StandIn[] = [];
  beforeAll(async () => {
    w = await openWorld();
    await warmPublishedCalendar();
  }, 120_000);
  afterEach(async () => {
    await closePublishedCalendar();
    await Promise.all(servers.splice(0).map((dav) => dav.close()));
  });
  afterAll(async () => { await w?.close(); });

  async function due(accountId: string) {
    await w.db.update(calCalendars).set({ nextPollAt: null }).where(eq(calCalendars.accountId, accountId));
    await w.db.update(calConnections).set({ nextPollAt: null }).where(eq(calConnections.accountId, accountId));
  }

  async function davConnection(principal: string, mailbox = principal) {
    const dav = await startCalDavStandIn({ autoSchedule: true, schedulingAddresses: [principal] });
    servers.push(dav);
    dav.addCalendar(calendarId, { owner: dav.paths.principal });
    const base = `http://127.0.0.1:${dav.port}`;
    const serverUrl = base + dav.paths.start;
    const t = await seedConnection(w, {
      provider: "caldav", serverUrl, mailboxAddress: mailbox,
      credential: { kind: "basic", user: dav.options.user, password: new Secret(dav.options.password) },
    });
    const provider = makeCalendarProviders({
      clock, zones: ZONES, resolver: { resolve: async () => [] }, policy: { kind: "own-network" },
      enabled: new Set(["caldav"]), microsoft: null, writes: true,
    }).get("caldav")!;
    const deps = depsFor(w, providersOf({ caldav: provider }), { clock });
    return {
      dav, t, provider,
      calendar: { id: base + dav.paths.collection(calendarId) },
      connection: {
        provider: "caldav" as const, start: serverUrl,
        credential: { kind: "basic" as const, user: dav.options.user, password: () => dav.options.password },
      },
      put(name: string, text: string) { dav.put(calendarId, name + ".ics", text); },
      async turn() {
        await due(t.accountId);
        expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({ kind: "synced" });
        return loadPublishedCalendar(w, t.accountId);
      },
    };
  }

  it.each(["without guests", "with the delegate as a guest", "with an attendee copy"] as const)(
    "shows the controls allowed on a delegate's Google calendar %s",
    async (meeting) => {
    const delegate = address("delegate");
    const host = address("host");
    const attendees = meeting === "without guests" ? [] : [
      ...(meeting === "with the delegate as a guest" ? [{ email: delegate, responseStatus: "accepted" }] : []),
      { email: address("guest"), responseStatus: "tentative" },
    ];
    const g = google({
      calendarId, accessRole: "writer",
      refuse: ({ url }) => new URL(url).pathname.endsWith("/calendarList")
        ? { status: 200, body: { items: [
          { id: delegate, primary: true, accessRole: "freeBusyReader" },
          { id: calendarId, summary: "Shared studio", accessRole: "writer" },
        ] } } : null,
    });
    const initial = g.plant("workshop", {
      summary: "Shared workshop", organizer: { email: host, self: meeting !== "with an attendee copy" }, attendees,
      start: { dateTime: date(9).toISOString() }, end: { dateTime: date(10).toISOString() },
    });
    const t = await seedConnection(w, {
      provider: "google", mailboxAddress: delegate,
      credential: { kind: "oauth", provider: "google", refreshToken: new Secret("fixture-grant") },
    });
    const http: HttpPort = { request: (url, req) => new URL(url).pathname.endsWith("/token")
      ? Promise.resolve(json(url, { access_token: "fixture-bearer", expires_in: 3600 }))
      : g.http.request(url, req) };
    const provider = { reader: g.reader, writer: g.writer, http };
    const deps = depsFor(w, providersOf({ google: provider }), {
      clock, oauth, drainWrites: calendarWriteDrain({ clock, zones: ZONES, log: capturedLog().log }),
    });
    expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({ kind: "synced" });
    if (meeting === "with the delegate as a guest") {
      await w.db.update(calEvents).set({ calendarOrganizer: false }).where(eq(calEvents.accountId, t.accountId));
      await w.db.update(calCalendars).set({ readerRevision: 2 }).where(eq(calCalendars.accountId, t.accountId));
      await due(t.accountId);
      expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({ kind: "synced" });
    }
    const published = await loadPublishedCalendar(w, t.accountId);
    const [event] = published.events;
    if (!event) throw new Error("Shared event was not published");
    expect(event.sharedOrganizer === true).toBe(meeting !== "with an attendee copy");
    const press = vi.fn(async (act: CalendarAct) => {
      const recorded = await recordCalendarWrite({
        db: dbFor(w.db, t.accountId), accountId: t.accountId, now: () => new Date(),
        userId: null, requestId: "delegate-calendar",
      }, "delegate-change", act);
      expect(recorded.answer.write).toMatchObject({ state: "pending" });
      return { key: "delegate-change" };
    });
    const { screen, within, fireEvent, waitFor } = await mountPublishedCalendar(published, { opened: event.id, own: [delegate], press });
    const card = within(await screen.findByRole("dialog", { name: "Shared workshop" }));
    if (meeting === "with an attendee copy") {
      expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
      await expect(recordCalendarWrite({
        db: dbFor(w.db, t.accountId), accountId: t.accountId, now: () => new Date(),
        userId: null, requestId: "delegate-calendar",
      }, "delegate-change", {
        kind: "calendar_event_update", eventId: event.id, base: event.updatedAt, scope: { kind: "record" },
        change: { title: "Updated workshop" }, audience: { organizer: host, guests: [address("guest")] },
      })).rejects.toMatchObject({ code: "calendar_read_only" });
      expect(press).not.toHaveBeenCalled();
      expect(g.sent.some(({ method }) => method === "PATCH")).toBe(false);
      return;
    }
    fireEvent.click(await card.findByRole("button", { name: "Edit" }));
    const editor = within(await screen.findByRole("dialog", { name: "Edit event" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Event title" }), { target: { value: "Updated workshop" } });
    fireEvent.click(editor.getByRole("button", { name: "Save" }));
    // Updating a meeting with guests can ask whether to notify them.
    if (meeting !== "without guests") {
      fireEvent.click(await screen.findByRole("button", { name: "Send update" }));
    }
    await waitFor(() => expect(press).toHaveBeenCalledTimes(1));
    await expect(press.mock.results[0]?.value).resolves.toEqual({ key: "delegate-change" });
    await due(t.accountId);
    expect(await calendarSyncPass(deps, t.due, signal)).toMatchObject({ kind: "synced" });
    const writes = await w.db.select({ state: calWrites.state, refusal: calWrites.refusal, attempts: calWrites.attempts })
      .from(calWrites).where(eq(calWrites.accountId, t.accountId));
    expect(writes).toMatchObject([{ state: "applied", refusal: null }]);
    const patches = g.sent.filter(({ method }) => method === "PATCH");
    const path = `/calendar/v3/calendars/${calendarId}/events/${initial.id}`;
    const updates = meeting === "without guests" ? "none" : "all";
    expect(patches.map(({ url, ifMatch, body }) => [new URL(url).pathname + new URL(url).search, ifMatch, body]))
      .toEqual([[`${path}?sendUpdates=${updates}`, initial.version, { summary: "Updated workshop" }]]);
    const saved = g.records.get(initial.id);
    expect(saved?.summary).toBe("Updated workshop");
    expect(JSON.stringify(saved?.organizer) === JSON.stringify({ email: host, self: true })).toBe(true);
    expect(saved?.attendees).toEqual(attendees);
  });

  it("shows the changed iCloud reply to the organizer and removes RSVP after the invitee syncs the cancellation", async () => {
    const host = address("host");
    const guest = address("guest");
    const title = "Glaze review";
    const organizer = await davConnection(host);
    const invitee = await davConnection(guest);
    const accepted = invite(title, host, guest, { answer: "ACCEPTED" });
    organizer.put("review", accepted);
    invitee.put("review", accepted);

    const openOrganizer = async (records: Awaited<ReturnType<typeof organizer.turn>>) => {
      const view = await mountPublishedCalendar(records, { opened: records.events[0]!.id, own: [host] });
      const card = view.within(view.screen.getByRole("dialog", { name: title }));
      view.fireEvent.click(card.getByRole("button", { name: "Invitees" }));
      return { view, card };
    };
    let shown = await openOrganizer(await organizer.turn());
    expect(shown.view.within(shown.card.getByText("Guest").closest("li")!).getByText("yes")).toBeTruthy();
    shown.view.unmount();

    const page = await invitee.provider.reader.readChanges(invitee.connection, invitee.calendar, null, {
      limit: 25, cursor: null, window: null,
    }, signal);
    const original = page.ok && page.value.items.find((item) => item.kind === "upsert");
    if (!original || original.kind !== "upsert") throw new Error("Invitation copy was not read");
    const changed = await invitee.provider.writer!.answer!(
      invitee.connection, invitee.calendar,
      { id: original.id, version: original.version, text: original.text, occurrence: null },
      { as: guest, reply: "DECLINED" }, signal,
    );
    const delivered = changed.ok && changed.items.find((item) => item.kind === "upsert");
    if (!delivered || delivered.kind !== "upsert" || !delivered.text) throw new Error("Reply copy was not returned");
    organizer.put("review", delivered.text);
    shown = await openOrganizer(await organizer.turn());
    expect(shown.view.within(shown.card.getByText("Guest").closest("li")!).getByText("no")).toBeTruthy();
    shown.view.unmount();

    invitee.put("review", invite(title, host, guest, { sequence: 1, start: 10 }));
    const waiting = await invitee.turn();
    const view = await mountPublishedCalendar(waiting, { opened: waiting.events[0]!.id, own: [guest] });
    const card = view.within(await view.screen.findByRole("dialog", { name: title }));
    expect(await card.findAllByRole("button", { name: rsvp })).toHaveLength(3);
    invitee.put("review", invite(title, host, guest, { sequence: 2, start: 10, cancelled: true }));
    const cancelled = await invitee.turn();
    view.act(() => view.receive(cancelled.events[0]!));
    expect(card.getByText("cancelled")).toBeTruthy();
    expect(card.queryAllByRole("button", { name: rsvp })).toEqual([]);
  });

  it.each(["google", "microsoft", "caldav"] as const)(
    "publishes primary, alternate and external %s organizers and draws their RSVP controls",
    async (provider) => {
      const primary = address("primary");
      const alias = address("alternate");
      const outside = address("external");
      const cases = [
        { title: "Primary organizer", email: primary, own: true },
        { title: "Alternate organizer", email: alias, own: true },
        { title: "External organizer", email: outside, own: false },
      ];
      let accountId: string;
      if (provider === "caldav") {
        const f = await davConnection(primary);
        accountId = f.t.accountId;
        await w.db.insert(mailboxes).values({ accountId, address: alias, provider: "imap", status: "connected" });
        cases.forEach(({ email, title }, i) => f.put(`case-${i}`, invite(title, email, primary)));
        await f.turn();
      } else {
        const t = await seedConnection(w, {
          provider, mailboxAddress: primary,
          credential: { kind: "oauth", provider, refreshToken: new Secret("fixture-grant") },
        });
        accountId = t.accountId;
        await w.db.insert(mailboxes).values({ accountId, address: alias, provider: "imap", status: "connected" });
        const http: HttpPort = { async request(url) {
          const path = new URL(url).pathname;
          if (path.endsWith("/token")) return json(url, { access_token: "fixture-bearer", expires_in: 3600 });
          if (provider === "google") {
            if (path.endsWith("/calendarList")) return json(url, { items: [{ id: primary, primary: true, accessRole: "owner" }] });
            return json(url, {
              items: cases.map(({ email, title }, i) => ({
                id: `case-${i}`, summary: title, start: { dateTime: date(9).toISOString() },
                end: { dateTime: date(10).toISOString() }, organizer: { email },
                attendees: [{ email: primary, self: true, responseStatus: "needsAction" }],
              })), nextSyncToken: "inventory",
            });
          }
          if (path.endsWith("/calendars")) return json(url, {
            value: [{ id: calendarId, isDefaultCalendar: true, canEdit: true, owner: { address: primary } }],
          });
          return json(url, {
            value: cases.map(({ email, title }, i) => ({
              id: `case-${i}`, type: "singleInstance", subject: title, isOrganizer: email === primary,
              start: { dateTime: date(9).toISOString().slice(0, -1), timeZone: "UTC" },
              end: { dateTime: date(10).toISOString().slice(0, -1), timeZone: "UTC" },
              organizer: { emailAddress: { address: email } },
              responseStatus: { response: "notResponded" },
              attendees: [{ emailAddress: { address: primary }, type: "required", status: { response: "none" } }],
            })),
            "@odata.deltaLink": `${graphBase}/me/calendars/${calendarId}/calendarView/delta?$deltatoken=end`,
          });
        } };
        const composition = { http, zones: ZONES, clock };
        const reader = provider === "google" ? googleReader(composition) : graphReader({ ...composition, graphBase });
        expect(await calendarSyncPass(depsFor(w, providersOf({ [provider]: { reader, http } }), { clock, oauth }),
          t.due, signal)).toMatchObject({ kind: "synced" });
      }
      const stored = await w.db.select({ title: calEvents.title, organizer: calEvents.organizer })
        .from(calEvents).where(eq(calEvents.accountId, accountId));
      const published = await loadPublishedCalendar(w, accountId);
      for (const one of cases) {
        expect(stored.find(({ title }) => title === one.title)?.organizer === one.email).toBe(true);
        const event = published.events.find(({ title }) => title === one.title);
        if (!event) throw new Error("Invitation was not published");
        expect(event.organizer?.address === one.email).toBe(true);
        const view = await mountPublishedCalendar(published, { opened: event.id, own: [primary, alias] });
        try {
          const card = view.within(await view.screen.findByRole("dialog", { name: one.title }));
          if (one.own) {
            expect(await card.findByRole("button", { name: "Edit" })).toBeTruthy();
            expect(card.queryAllByRole("button", { name: rsvp })).toEqual([]);
          } else {
            expect(await card.findAllByRole("button", { name: rsvp })).toHaveLength(3);
          }
        } finally {
          view.unmount();
        }
      }
    },
  );
});
