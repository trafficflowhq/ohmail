import { eq } from "drizzle-orm";
import { BENCH_CALDAV_PLACE, BENCH_PROVEN_REPEATS } from "../../cal-providers/test/support/bench-proven-repeats.js";
import { beforeAll, expect, it } from "vitest";
import { accounts, calAttendees, calCalendars, calConnections, calEvents, calSettings, mailboxes } from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { proofPlaceOf } from "@ohmail/cal-providers";
import type { CalendarEventAct } from "@ohmail/wire";
import { buildEvents } from "../src/calendar/feed.js";
import { recordCalendarWrite } from "../src/calendar/writes.js";
import { dbFor, type ServiceContext } from "../src/context.js";

const organizer = "organizer@example.invalid";
const guest = "guest@example.invalid";
const dav = "https://calendar.example.invalid/";
const proven = { [proofPlaceOf("caldav", dav)!]: BENCH_PROVEN_REPEATS[BENCH_CALDAV_PLACE] };
const now = new Date("2026-11-15T00:00:00Z");
const at = String(Date.UTC(2026, 10, 18));
let db: Awaited<ReturnType<typeof makeTestDb>>;

beforeAll(async () => { db = await makeTestDb(); }, 40_000);

function original(guests: boolean) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN",
    "BEGIN:VEVENT", "UID:kiln", "DTSTAMP:20261101T000000Z",
    "DTSTART;VALUE=DATE:20261116", "DTEND;VALUE=DATE:20261117",
    "RRULE:FREQ=DAILY;COUNT=4", "END:VEVENT",
    ...(guests ? [
      "BEGIN:VEVENT", "UID:kiln", "DTSTAMP:20261101T000000Z",
      "RECURRENCE-ID;VALUE=DATE:20261118", "DTSTART;VALUE=DATE:20261118",
      "DTEND;VALUE=DATE:20261119", `ORGANIZER:mailto:${organizer}`, `ATTENDEE:mailto:${guest}`,
      "END:VEVENT",
    ] : []),
    "END:VCALENDAR", "",
  ].join("\r\n");
}

async function mounted(
  text: string | null,
  repeating = true,
  cloud?: { provider: "google" | "microsoft"; guests: string[]; partial?: boolean },
  series?: { rule: string; extra?: boolean; shared?: boolean; implicit?: boolean },
) {
  const [account] = await db.insert(accounts).values({ name: "Calendar tests" }).returning();
  const accountId = account!.id;
  await db.insert(calSettings).values({ accountId, enabledAt: now });
  await db.insert(mailboxes).values({ accountId, provider: "imap", address: organizer });
  const [connection] = await db.insert(calConnections).values({
    accountId, provider: cloud?.provider ?? "caldav", label: "Study", status: "active", serverUrl: dav,
  }).returning();
  const [calendar] = await db.insert(calCalendars).values({
    accountId, connectionId: connection!.id, providerId: dav, name: "Study", access: series?.shared ? "writer" : "owner",
  }).returning();
  const [event] = await db.insert(calEvents).values({
    accountId, calendarId: calendar!.id, providerId: dav + "kiln.ics", versionTag: '"one"', uid: "kiln",
    title: "Kiln", original: text, organizer: cloud ? organizer : null, partial: cloud?.partial, repeatRule: series?.rule ?? (repeating ? "FREQ=DAILY;COUNT=4" : null),
    addedDates: series?.extra ? [{ kind: "date", value: "20270201" }] : null,
    startKind: "date", startLocal: "20261116", endKind: series?.implicit ? null : "date", endLocal: series?.implicit ? null : "20261117",
    startsAt: new Date("2026-11-16T00:00:00Z"), endsAt: new Date("2026-11-20T00:00:00Z"),
  }).returning();
  if (cloud?.guests.length) {
    await db.insert(calAttendees).values(cloud.guests.map((address) => ({ accountId, eventId: event!.id, address })));
  }
  const ctx: ServiceContext = { db: dbFor(db, accountId), accountId, userId: null, now: () => now, requestId: "test" };
  const act = { kind: "calendar_event_delete", eventId: event!.id, base: event!.updatedAt.toISOString() } as const;
  const remove = (key: string, scope: Extract<CalendarEventAct, {kind: "calendar_event_delete"}>["scope"], audience?: { organizer: string; guests: string[] }, base = act.base) =>
    recordCalendarWrite(ctx, key, { ...act, base, scope, ...(audience && { audience }) }, { proven });
  return Object.assign(remove, { ctx, event: event! });
}

it.each([{ kind: "record" }, { kind: "occurrence", at }, { kind: "following", at }] as const)(
  "refuses missing and incomplete audiences at enqueue for a guest on a changed date under $kind",
  async (scope) => {
    const remove = await mounted(original(true));
    for (const [i, audience] of [undefined, { organizer, guests: [] }].entries()) {
      const { answer } = await remove(`refused-${i}`, scope, audience);
      expect([answer.write?.state, answer.write?.reason]).toEqual(["refused", "version_stale"]);
    }
    expect((await remove("confirmed", scope, { organizer, guests: [guest] })).answer.write?.state).toBe("pending");
  },
);

it("keeps a legacy delete eligible for a known guest-free scope and refuses an unverifiable object", async () => {
  const known = await mounted(original(false));
  expect((await known("known", { kind: "record" })).answer.write?.state).toBe("pending");
  const unknown = await mounted(null);
  const { answer } = await unknown("unknown", { kind: "record" });
  expect([answer.write?.state, answer.write?.reason]).toEqual(["refused", "version_stale"]);
});

function single(guests: boolean) {
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:kiln",
    "DTSTAMP:20261101T000000Z", "DTSTART;VALUE=DATE:20261116", "DTEND;VALUE=DATE:20261117",
    ...(guests ? [`ORGANIZER:mailto:${organizer}`, `ATTENDEE:mailto:${guest}`] : []), "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

it("refuses enqueue of a one-off cancellation without its guest confirmation", async () => {
  const remove = await mounted(single(true), false);
  const { answer } = await remove("unconfirmed-single", { kind: "record" });
  expect(answer.write?.state).toBe("refused");
});

it("checks one-off confirmation against the stored event version and audience", async () => {
  const remove = await mounted(single(true), false);
  const scope = { kind: "record" } as const;
  const confirmed = { organizer, guests: [guest] };
  const mismatch = await remove("mismatch", scope, { organizer, guests: [] });
  expect([mismatch.answer.write?.state, mismatch.answer.write?.reason]).toEqual(["refused", "version_stale"]);
  const stale = await remove("stale", scope, confirmed, now.toISOString());
  expect([stale.answer.write?.state, stale.answer.write?.reason]).toEqual(["refused", "version_stale"]);
  expect((await remove("match", scope, confirmed)).answer.write?.state).toBe("pending");
});

it("accepts a verified guest-free one-off event and refuses an unverifiable one", async () => {
  const scope = { kind: "record" } as const;
  const known = await mounted(single(false), false);
  expect((await known("known-single", scope)).answer.write?.state).toBe("pending");
  const unknown = await mounted(null, false);
  const { answer } = await unknown("unknown-single", scope);
  expect([answer.write?.state, answer.write?.reason]).toEqual(["refused", "version_stale"]);
});

it.each(["google", "microsoft"] as const)("checks the stored %s guest list before enqueue", async (provider) => {
  const scope = { kind: "record" } as const;
  const remove = await mounted(null, false, { provider, guests: [guest] });
  for (const [i, audience] of [undefined, { organizer, guests: [] }].entries()) {
    const { answer } = await remove(`unverified-${i}`, scope, audience);
    expect([answer.write?.state, answer.write?.reason]).toEqual(["refused", "version_stale"]);
  }
  expect((await remove("confirmed", scope, { organizer, guests: [guest] })).answer.write?.state).toBe("pending");
  const empty = await mounted(null, false, { provider, guests: [organizer] });
  expect((await empty("no-guests", scope)).answer.write?.state).toBe("pending");
  const partial = await mounted(null, false, { provider, guests: [], partial: true });
  const { answer } = await partial("partial", scope);
  expect([answer.write?.state, answer.write?.reason]).toEqual(["refused", "version_stale"]);
});

it.each([
  ["FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=16;WKST=SU", false],
  ["FREQ=YEARLY;X-CUSTOM=KEEP", false],
  ["FREQ=WEEKLY;COUNT=6", true],
] as const)("records a metadata edit without replacing %s", async (rule, extra) => {
  const text = original(false).replace("FREQ=DAILY;COUNT=4", rule + (extra ? "\r\nRDATE;VALUE=DATE:20270201" : ""));
  const { ctx, event } = await mounted(text, true, undefined, { rule, extra, shared: true });
  const record = (await buildEvents(db, ctx.accountId, [event.id])).get(event.id)!;
  const { answer } = await recordCalendarWrite(ctx, "rename", {
    kind: "calendar_event_update", eventId: record.id, base: record.updatedAt, scope: { kind: "record" },
    change: { title: "Annual review", alarms: [900] }, audience: { organizer: null, guests: [] },
  });
  expect(answer.write?.state).toBe("pending");
  expect(record.repeat?.rules).toEqual([rule]);
  expect(record.deleteScopes).toContain("record");
});

it("offers all three scopes for a reviewed weekly CalDAV series on a writable calendar", async () => {
  const rule = "FREQ=WEEKLY;COUNT=6";
  const text = original(false).replace("FREQ=DAILY;COUNT=4", rule);
  const { ctx, event } = await mounted(text, true, undefined, { rule, shared: true });
  const record = (await buildEvents(db, ctx.accountId, [event.id])).get(event.id)!;
  expect(record.deleteScopes).toEqual(["record", "occurrence", "following"]);
  const { answer } = await recordCalendarWrite(ctx, "remove", {
    kind: "calendar_event_delete", eventId: record.id, base: record.updatedAt,
    scope: { kind: "following", at: String(Date.UTC(2026, 10, 30)) }, audience: { organizer: null, guests: [] },
  });
  expect(answer.write?.state).toBe("pending");
});

it.each(["google", "microsoft"] as const)("offers deletion for a %s organizer verified by the mailbox", async (provider) => {
  const { ctx, event } = await mounted(null, true, { provider, guests: [] });
  const record = (await buildEvents(db, ctx.accountId, [event.id])).get(event.id)!;
  expect(record.ownOrganizer).toBe(true);
  expect(record.deleteScopes).toEqual(["record", "occurrence", "following"]);
});

it("records a move of a personal annual event to another writable calendar", async () => {
  const rule = "FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=16";
  const { ctx, event } = await mounted(original(false).replace("FREQ=DAILY;COUNT=4", rule), true, undefined, { rule });
  const [other] = await db.insert(calConnections).values({
    accountId: ctx.accountId, provider: "google", label: "Other", status: "active",
  }).returning();
  const [target] = await db.insert(calCalendars).values({
    accountId: ctx.accountId, connectionId: other!.id, providerId: "other", name: "Other", access: "owner",
  }).returning();
  const { answer } = await recordCalendarWrite(ctx, "move", {
    kind: "calendar_event_move", eventId: event.id, base: event.updatedAt.toISOString(),
    toCalendarId: target!.id, copyThenRemove: true, audience: { organizer: null, guests: [] },
  });
  expect(answer.write?.state).toBe("pending");
});

it("splits a yearly all-day event with an implicit one-day duration", async () => {
  const rule = "FREQ=YEARLY";
  const text = original(false).replace("FREQ=DAILY;COUNT=4", rule).replace("DTEND;VALUE=DATE:20261117\r\n", "");
  const { ctx, event } = await mounted(text, true, undefined, { rule, implicit: true });
  const { answer } = await recordCalendarWrite(ctx, "split", {
    kind: "calendar_event_update", eventId: event.id, base: event.updatedAt.toISOString(),
    scope: { kind: "following", at: String(Date.UTC(2027, 10, 16)), newEventId: crypto.randomUUID() },
    audience: { organizer: null, guests: [] }, change: { title: "Birthday" },
  });
  expect(answer.write?.state).toBe("pending");
});

it.each(["google", "microsoft"] as const)("can cancel another %s meeting after excluding one date", async (provider) => {
  const remove = await mounted(null, true, { provider, guests: [guest] }, { rule: "FREQ=WEEKLY;COUNT=4" });
  const [event] = await db.update(calEvents).set({ excludedDates: [{ kind: "date", value: "20261123" }] })
    .where(eq(calEvents.id, remove.event.id)).returning();
  const record = (await buildEvents(db, remove.ctx.accountId, [event!.id])).get(event!.id)!;
  expect(record.deleteScopes).toContain("occurrence");
  const scope = { kind: "occurrence", at: String(Date.UTC(2026, 10, 30)) } as const;
  expect((await remove("missing", scope, { organizer, guests: [] })).answer.write?.state).toBe("refused");
  expect((await remove("another", scope, { organizer, guests: [guest] })).answer.write?.state).toBe("pending");
});

it.each(["google", "microsoft"] as const)("checks the selected %s date independently of a changed meeting", async (provider) => {
  const remove = await mounted(null, true, { provider, guests: [guest] }, { rule: "FREQ=WEEKLY;BYDAY=MO" });
  const { ctx, event } = remove;
  const date = Date.UTC(2026, 10, 23);
  const [child] = await db.insert(calEvents).values({
    accountId: ctx.accountId, calendarId: event.calendarId, uid: event.uid, providerId: "second",
    versionTag: '"second"', recurrenceId: String(date), occurrenceAt: new Date(date),
    organizer, title: event.title, startKind: "date", startLocal: "20261123", endKind: "date",
    endLocal: "20261124", startsAt: new Date(date), endsAt: new Date(date + 86400000),
  }).returning();
  await db.insert(calAttendees).values({ accountId: ctx.accountId, eventId: child!.id, address: guest });
  const audience = { organizer, guests: [guest] };
  const later = { kind: "occurrence", at: String(Date.UTC(2026, 10, 30)) } as const;
  await expect(remove("legacy", later)).rejects.toMatchObject({ details: { reason: "repeat_unsupported" } });
  expect((await remove("later", later, audience)).answer.write?.state).toBe("pending");
  const change = (kind: "occurrence" | "following", base = child!.updatedAt.toISOString()) =>
    recordCalendarWrite(ctx, kind + base.slice(0, 4), {
      kind: "calendar_event_delete", eventId: child!.id, base: base + "/" + event.updatedAt.toISOString(),
      scope: { kind, at: String(date) }, audience,
    });
  expect((await change("occurrence", new Date(0).toISOString())).answer.write?.reason).toBe("version_stale");
  expect((await change("occurrence")).answer.write?.state).toBe("pending");
  expect((await change("following")).answer.write?.state).toBe("pending");
  await db.delete(calAttendees).where(eq(calAttendees.eventId, child!.id));
  const one = (key: string, guests: string[]) => recordCalendarWrite(ctx, key, {
    kind: "calendar_event_delete", eventId: child!.id,
    base: child!.updatedAt.toISOString() + "/" + event.updatedAt.toISOString(),
    scope: { kind: "occurrence", at: String(date) }, audience: { organizer, guests },
  });
  expect((await one("wrong-list", [guest])).answer.write?.reason).toBe("version_stale");
  expect((await one("quiet-date", [])).answer.write?.state).toBe("pending");
});

it("includes the Outlook item identity for a Microsoft attendee copy only", async () => {
  const { ctx, event } = await mounted(null, false, {provider: "microsoft", guests: [organizer]});
  const outlookItemId = "workshopcalendaritem";
  await db.update(calEvents).set({ providerId: outlookItemId, organizer: guest, myAnswer: "none" }).where(eq(calEvents.id, event.id));
  const read = async () => (await buildEvents(db, ctx.accountId, [event.id])).get(event.id)!;
  expect((await read()).outlookItemId).toBe(outlookItemId);
  await db.update(calCalendars).set({access: "busy"}).where(eq(calCalendars.id, event.calendarId));
  expect((await read())?.outlookItemId).toBeUndefined();
});
