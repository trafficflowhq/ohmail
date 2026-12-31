/**
 * THE CALENDAR'S ACTS ON A DEVICE: one overlay for the device's own acts and for the writes a record
 * says the provider has not taken, a selector that tells the two waits apart, and the queue that
 * makes an act durable before it is sent and sends it under one key until our server answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { CalendarEventAct, CalendarEventRecord, CalendarWriteAnswer, CalendarWriteMark } from "@ohmail/wire";
import { applyCalendarActs, CalendarActKeys, eventsWithWrites } from "../src/calendar-acts.js";
import { HttpAdapter } from "../src/adapters/http-adapter.js";
import { CALENDAR_OUTBOX_TYPE, CalendarWriteQueue, type CalendarWriteTransport } from "../src/calendar-writes.js";
import { sqlWorld } from "./helpers/node-sql-executor.js";
import { IndexedDbMirrorStore, MemoryMirrorStore, SqlMirrorStore } from "../src/index.js";
import { MutationRejectedError } from "../src/types.js";

beforeEach(() => vi.stubGlobal("IDBKeyRange", IDBKeyRange));
afterEach(() => vi.unstubAllGlobals());

const BASE = "2026-11-15T09:00:00.000Z";

function record(id: string, over: Partial<CalendarEventRecord> = {}): CalendarEventRecord {
  return {
    id, calendarId: "cal-1", uid: `${id}@example.test`, recurrenceId: "", thisAndFuture: false, sequence: 0, status: "confirmed",
    title: "Kiln check", notes: null, place: null, callLink: null,
    start: { kind: "instant", value: "20261118T090000Z" }, end: { kind: "instant", value: "20261118T100000Z" }, duration: null,
    startsAt: "2026-11-18T09:00:00.000Z", endsAt: "2026-11-18T10:00:00.000Z", occurrenceAt: null, repeat: null, busy: true, private: false,
    organizer: null, myAnswer: null, heldBack: false, invitees: [], alarms: [], cut: false, writes: [], updatedAt: BASE, ...over,
  };
}
const update = (eventId: string, title: string): CalendarEventAct =>
  ({ kind: "calendar_event_update", eventId, base: BASE, scope: { kind: "record" }, change: { title } });
const create = (eventId: string, title = "Glaze firing"): CalendarEventAct => ({
  kind: "calendar_event_create", eventId, calendarId: "cal-1",
  event: {
    title, start: { kind: "zoned", value: "20261117T090000", zone: "Europe/Zurich" }, end: { kind: "zoned", value: "20261117T100000", zone: "Europe/Zurich" },
    notes: null, place: "Studio 2", callLink: null, busy: true, private: false, repeat: null, invitees: [], alarms: [15],
  },
});
const mark = (act: CalendarEventAct, over: Partial<CalendarWriteMark> = {}): CalendarWriteMark =>
  ({ id: "w-1", key: "k-1", state: "pending", reason: null, act, part: null, at: BASE, ...over });

it("waits for review, sends a recovered proposal under its original key, and keeps a refused draft", async () => {
  const store = new MemoryMirrorStore();
  const act = {
    kind: "calendar_event_propose" as const, recordId: "old-event", base: BASE, occurrence: "",
    start: { kind: "date" as const, value: "20261124" }, end: { kind: "date" as const, value: "20261125" },
  };
  await store.commitLocal([{ type: CALENDAR_OUTBOX_TYPE, id: "original",
    entity: { key: "original", v: 1, act, at: 0, n: 0, needsReview: true } }], []);
  const recover = vi.fn<NonNullable<CalendarWriteTransport["recoverProposal"]>>()
    .mockRejectedValueOnce(new MutationRejectedError("event changed", { status: 409 }))
    .mockResolvedValueOnce({ answer: { write: null, events: [] }, seq: null });
  const queue = new CalendarWriteQueue(store, {
    recoverProposal: recover, writeCalendar: vi.fn(), retryCalendarWrite: vi.fn(), dismissCalendarWrite: vi.fn(),
  }, { uuid: () => "new-key", now: () => 1000 });
  await queue.flush();
  expect(recover).not.toHaveBeenCalled();
  expect(await queue.reviewProposal("original", true)).toBe(true);
  await queue.flush();
  expect(queue.recoveredProposals()).toEqual([{ key: "original", act, needsReview: true, reviewRefused: true }]);
  expect(await queue.reviewProposal("original", true)).toBe(true);
  await queue.flush();
  expect(queue.recoveredProposals()).toEqual([]);
  expect(recover.mock.calls.map(([intent, key]) => [intent, key])).toEqual([[act, "original"], [act, "original"]]);
});

describe("the one overlay", () => {
  it("projects an explicit Hide without deleting the busy record or changing its RSVP", () => {
    const event = { ...record("invitation", { myAnswer: "accepted" }), hideAttendee: ["guest", "example.test"].join("@") };
    const act = { kind: "calendar_event_delete" as const, eventId: event.id, base: BASE,
      scope: { kind: "record" as const }, localOnly: true as const, hide: true as const, copy: { calendarId: event.calendarId, attendee: event.hideAttendee } };
    const [shown] = eventsWithWrites([event], [{ key: "hide", act }]);
    expect(shown?.record).toMatchObject({ id: event.id, myAnswer: "accepted", busy: true, hiddenOccurrences: [""] });
    expect(eventsWithWrites([event], [])[0]?.record).toEqual(event);
  });

  it("lays acts over records in order: a new event appears, a change is written, a removal takes it out, a move and an answer are the account's", () => {
    const shown = applyCalendarActs([record("e1"), record("e2")], [
      create("e3"), update("e1", "Kiln check, moved"), { kind: "calendar_event_delete", eventId: "e2", base: BASE, scope: { kind: "record" } },
      { kind: "calendar_event_move", eventId: "e1", base: BASE, toCalendarId: "cal-2" },
      { kind: "calendar_event_answer", eventId: "e3", base: BASE, scope: { kind: "record" }, answer: "tentative" },
    ]);
    expect(shown.map((r) => [r.id, r.title, r.calendarId, r.myAnswer])).toEqual([
      ["e1", "Kiln check, moved", "cal-2", null], ["e3", "Glaze firing", "cal-1", "tentative"],
    ]);
    // A new event in a zone is placed at its moment: 09:00 in Zurich in November is 08:00 UTC.
    expect([shown[1]!.startsAt, shown[1]!.endsAt, shown[1]!.alarms]).toEqual(["2026-11-17T08:00:00.000Z", "2026-11-17T09:00:00.000Z", [{ minutesBefore: 15, method: "notice" }]]);
  });

  it("does not lay an act on one day of a series over the record", () => {
    const act: CalendarEventAct = { kind: "calendar_event_update", eventId: "e1", base: BASE, scope: { kind: "occurrence", at: "1763456400000" }, change: { title: "x" } };
    expect(applyCalendarActs([record("e1")], [act])[0]!.title).toBe("Kiln check");
  });
  it("lays the single changed occurrence over its own day and keeps the series times while a broader edit waits", () => {
    const at = String(Date.UTC(2026, 10, 18, 9));
    const child = record("occurrence", { recurrenceId: at });
    const act = {
      kind: "calendar_event_update" as const, eventId: child.id, base: BASE,
      scope: { kind: "occurrence" as const, at }, change: { title: "One firing" },
    };
    expect(applyCalendarActs([child], [act])[0]?.title).toBe("One firing");
    const seriesEdit = { ...act, scope: { kind: "record" as const }, base: `${BASE}/${BASE}`, change: { title: "New title for the series" } };
    expect(applyCalendarActs([child], [seriesEdit])[0]).toEqual(child);
    const keys = new CalendarActKeys();
    keys.stamp(act, "first");
    expect(keys.stamp(act, "next")).toEqual(act);
    expect(keys.stamp(seriesEdit, "whole")).toEqual(seriesEdit);
  });

  it("uses the reviewed version for a copy-and-delete move after an edit", () => {
    const eventId = "event";
    const keys = new CalendarActKeys();
    keys.stamp(update(eventId, "New title"), "edit");
    const native = {
      kind: "calendar_event_move" as const, eventId, base: BASE, toCalendarId: "destination",
    };
    const move = { ...native, copyThenRemove: true as const };
    expect(keys.stamp(move, "transfer")).toEqual(move);
    expect(keys.stamp(native, "native")).toEqual({ ...native, after: "transfer" });
  });

  it("shows a queued scoped write on the changed occurrence the person acted on", () => {
    const at = String(Date.UTC(2026, 10, 18, 9));
    const master = record("master", { uid: "weekly", repeat: { rules: ["FREQ=DAILY"], added: [], excluded: [] } });
    const child = record("changed", { uid: master.uid, recurrenceId: at });
    const act = {
      kind: "calendar_event_update" as const, eventId: child.id, base: BASE,
      scope: { kind: "occurrence" as const, at }, change: { title: "One firing" },
    };
    expect(eventsWithWrites([{ ...master, writes: [mark(act)] }, child], []).at(1))
      .toMatchObject({ record: { title: "One firing" }, waiting: "provider" });
    expect(eventsWithWrites([{ ...master, writes: [mark(act, { state: "refused", reason: "version_stale" })] }, child], []).at(1))
      .toMatchObject({ record: { title: child.title }, waiting: null, refusal: "version_stale" });
  });

  const weekly = record("weekly", { uid: "weekly@studio.test", repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] } });
  const at = String(Date.UTC(2026, 10, 30, 8));
  const move = (eventId: string, over: Partial<CalendarEventAct> = {}): CalendarEventAct =>
    ({ kind: "calendar_event_move", eventId, base: BASE, toCalendarId: "cal-2", ...over });

  it("a moved series carries its changed day along, nothing else about the day changing", () => {
    const changed = record("later-day", { uid: weekly.uid, recurrenceId: at });
    const after = applyCalendarActs([weekly, changed], [move(weekly.id)]);
    expect(after.find((r) => r.id === weekly.id)?.calendarId).toBe("cal-2");
    expect(after.find((r) => r.id === changed.id)).toEqual({ ...changed, calendarId: "cal-2" });
  });

  it("two series of one uid passing through one calendar each keep their own changed day", () => {
    const day = record("later-day", { uid: weekly.uid, recurrenceId: at });
    const other = record("other", { uid: weekly.uid, repeat: weekly.repeat, calendarId: "cal-2" });
    const otherDay = record("other-day", { uid: weekly.uid, recurrenceId: at, calendarId: "cal-2" });
    const all = [weekly, day, other, otherDay];
    const where = (acts: CalendarEventAct[]) =>
      Object.fromEntries(applyCalendarActs(all, acts).map((r) => [r.id, r.calendarId]));
    expect(where([move(weekly.id), move(other.id, { toCalendarId: "cal-3" })]))
      .toEqual({ [weekly.id]: "cal-2", [day.id]: "cal-2", [other.id]: "cal-3", [otherDay.id]: "cal-3" });
    // The same series moved on takes its day along again.
    expect(where([move(weekly.id), move(weekly.id, { toCalendarId: "cal-3" })]))
      .toEqual({ [weekly.id]: "cal-3", [day.id]: "cal-3", [other.id]: "cal-2", [otherDay.id]: "cal-2" });
    const gone: CalendarEventAct = { kind: "calendar_event_delete", eventId: other.id, base: BASE, scope: { kind: "record" } };
    expect(where([move(weekly.id), gone])).toEqual({ [weekly.id]: "cal-2", [day.id]: "cal-2" });
  });

  it("a same-uid copy in a third calendar keeps its calendar when the series is moved", () => {
    const changed = record("later-day", { uid: weekly.uid, recurrenceId: at });
    const copy = record("elsewhere", { uid: weekly.uid, calendarId: "cal-3" });
    const after = applyCalendarActs([weekly, changed, copy], [move(weekly.id)]);
    expect(after.find((r) => r.id === copy.id)?.calendarId).toBe("cal-3");
  });

  it("a record without a uid keeps its calendar when a series without one is moved", () => {
    const ownless = record("no-uid", { uid: "" });
    const ownlessDay = record("no-uid-day", { uid: "", recurrenceId: at });
    const after = applyCalendarActs([ownless, ownlessDay], [move(ownless.id)]);
    expect(after.find((r) => r.id === ownless.id)?.calendarId).toBe("cal-2");
    expect(after.find((r) => r.id === ownlessDay.id)?.calendarId).toBe("cal-1");
  });

  it("a copy-and-delete move changes no record's calendar on the device", () => {
    const changed = record("later-day", { uid: weekly.uid, recurrenceId: at });
    const after = applyCalendarActs([weekly, changed], [move(weekly.id, { copyThenRemove: true })]);
    expect(after.map((r) => [r.id, r.calendarId])).toEqual([
      [weekly.id, "cal-1"], [changed.id, "cal-1"],
    ]);
  });
});

describe("an answer to one day of a series", () => {
  const at = String(Date.UTC(2026, 11, 1, 8, 30));
  const series = record("series", { uid: "monthly", myAnswer: "none", repeat: { rules: ["FREQ=MONTHLY"], added: [], excluded: [] } });
  const answer: CalendarEventAct = { kind: "calendar_event_answer", eventId: series.id, base: BASE, scope: { kind: "occurrence", at }, answer: "accepted" };

  it("sends a new answer to a reviewed occurrence without the previous answer's key", () => {
    const keys = new CalendarActKeys();
    const reviewed = { ...answer, eventId: "changed-day", base: `${BASE}/${BASE}` };
    keys.stamp(reviewed, "first-answer");
    const no = { ...reviewed, answer: "declined" as const };
    expect(keys.stamp(no, "new-answer")).toEqual(no);
  });

  it("keeps a server refusal on the requested occurrence and preserves its reason", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges([{ type: "calendar_event", op: "create", id: series.id, entity: series, seq: 3, updatedAt: BASE }]);
    const { t } = transport(async () => {
      throw new MutationRejectedError("Rejected", { status: 400, code: "validation_failed", retryable: false });
    });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "reply", now: () => Date.UTC(2026, 10, 15) });
    const { key } = await queue.press(answer);
    await queue.flush();
    expect(queue.result(key)).toEqual({ kind: "refused", word: "validation_failed" });
    expect(queue.events()).toMatchObject([{
      refusal: null,
      answers: [{ at, answer: null, refusal: "validation_failed", asked: "accepted" }],
    }]);
  });

  it("waits on that day alone: the series keeps its own answer and no wait, the day carries the answer while it waits", () => {
    const [shown] = eventsWithWrites([{ ...series, writes: [mark(answer)] }], []);
    expect(shown).toMatchObject({ record: { myAnswer: "none" }, waiting: null, refusal: null });
    expect(shown!.answers).toEqual([{ at, answer: "accepted", waiting: "provider", refusal: null, refusedWriteId: null }]);
    const [onDevice] = eventsWithWrites([series], [{ key: "k-1", act: answer }]);
    expect(onDevice).toMatchObject({ waiting: null });
    expect(onDevice!.answers).toEqual([{ at, answer: "accepted", waiting: "device", refusal: null, refusedWriteId: null }]);
  });

  it("a refused answer is that day's refusal, not every day's, and lays nothing over", () => {
    const [shown] = eventsWithWrites([{ ...series, writes: [mark(answer, { id: "w-5", state: "refused", reason: "version_stale" })] }], []);
    expect(shown).toMatchObject({ record: { myAnswer: "none" }, waiting: null, refusal: null, refusedWriteId: null });
    expect(shown!.answers).toEqual([
      { at, answer: null, waiting: null, refusal: "version_stale", refusedWriteId: "w-5", asked: "accepted" },
    ]);
  });

  it("keeps an unconfirmed answer on its day while it waits and after the checks", () => {
    const checking = mark(answer, { replyUnconfirmed: true });
    const stalled = mark(answer, { state: "refused", reason: "answer_unconfirmed" });
    const [waiting, refused] = [checking, stalled].map((write) =>
      eventsWithWrites([{ ...series, writes: [write] }], [])[0],
    );
    expect(waiting).toMatchObject({ record: { myAnswer: "none" }, answers: [{ at, answer: "accepted", replyUnconfirmed: true }] });
    expect(refused).toMatchObject({ record: { myAnswer: "none" }, answers: [{ at, answer: "accepted", refusal: "answer_unconfirmed" }] });
  });

  it("keeps a queued edit on its own day while another day's answer waits at the provider", () => {
    const editAt = String(Date.UTC(2026, 10, 18, 9));
    const edit: CalendarEventAct = {
      kind: "calendar_event_update",
      eventId: series.id,
      base: BASE,
      scope: { kind: "occurrence", at: editAt },
      change: { title: "One firing" },
    };
    const [shown] = eventsWithWrites(
      [{ ...series, writes: [mark(answer)] }],
      [{ key: "k-2", act: edit }],
    );
    expect(shown).toMatchObject({
      record: { title: series.title, myAnswer: "none" },
      waiting: null,
      refusal: null,
      answers: [{ at, answer: "accepted", waiting: "provider" }],
      occurrenceEdits: [{ at: editAt, change: { title: "One firing" }, waiting: "device" }],
    });
  });
});

describe("the selector", () => {
  it("keeps a single event's unconfirmed choice until a later answer replaces it", () => {
    const event = record("invitation", { myAnswer: "none" });
    const answer = { kind: "calendar_event_answer" as const, eventId: event.id, base: BASE, scope: { kind: "record" as const }, answer: "accepted" as const };
    const checking = mark(answer, { replyUnconfirmed: true });
    const stalled = mark(answer, { state: "refused", reason: "answer_unconfirmed" });
    expect(eventsWithWrites([{ ...event, writes: [checking] }], [])[0])
      .toMatchObject({ record: { myAnswer: "accepted" }, waiting: "provider", replyUnconfirmed: true });
    expect(eventsWithWrites([{ ...event, writes: [stalled] }], [])[0])
      .toMatchObject({ record: { myAnswer: "accepted" }, refusal: "answer_unconfirmed", refusedWriteId: stalled.id });
    const changed = mark({ ...answer, answer: "declined" }, { id: "w-2", at: "2026-11-15T10:00:00.000Z" });
    expect(eventsWithWrites([{ ...event, writes: [stalled, changed] }], [])[0])
      .toMatchObject({ record: { myAnswer: "declined" }, refusal: null, refusedWriteId: null });
  });

  it("clears an unverified Google reply when the provider sync confirms it", () => {
    const event = record("invitation", { myAnswer: "none" });
    const answer = { kind: "calendar_event_answer" as const, eventId: event.id, base: BASE, scope: { kind: "record" as const }, answer: "declined" as const };
    const write = mark(answer, { state: "refused", reason: "answer_unverified" });
    expect(eventsWithWrites([{ ...event, writes: [write] }], [])[0])
      .toMatchObject({ record: { myAnswer: "none" }, refusal: "answer_unverified" });
    expect(eventsWithWrites([{ ...event, myAnswer: "declined", writes: [write] }], [])[0])
      .toMatchObject({ record: { myAnswer: "declined" }, refusal: null, refusedWriteId: null });
  });

  it("offers recovery on the failed edit instead of its last unsent follower", () => {
    const event = record("shared");
    const first = mark(update(event.id, "First"), { state: "refused", reason: "field_unwritable" });
    const next = mark({ ...update(event.id, "Second"), after: first.key } as CalendarEventAct, {
      id: "later", key: "later", state: "refused", reason: "earlier_refused",
    });
    expect(eventsWithWrites([{ ...event, writes: [first, next] }], [])[0])
      .toMatchObject({ refusal: "field_unwritable", refusedWriteId: first.id });
  });

  it("restores an event and exposes the refusal when the provider rejects a queued edit", () => {
    const event = record("shared");
    const write = mark(update(event.id, "Changed title"));
    expect(eventsWithWrites([{ ...event, writes: [write] }], [])[0])
      .toMatchObject({ record: { title: "Changed title" }, waiting: "provider" });
    expect(eventsWithWrites([{ ...event, writes: [{ ...write, state: "refused", reason: "read_only" }] }], [])[0])
      .toMatchObject({ record: { title: event.title }, waiting: null, refusal: "read_only", refusedWriteId: write.id });
  });

  it("tells a write waiting on this device from one waiting at the provider, and shows a refused one beside the provider's copy", () => {
    const records = [
      record("at-provider", { writes: [mark(update("at-provider", "Mine"))] }),
      record("refused", { title: "Theirs", writes: [mark(update("refused", "Mine"), { id: "w-9", state: "refused", reason: "version_stale" })] }),
      record("quiet"),
    ];
    const shown = eventsWithWrites(records, [{ key: "k-2", act: update("quiet", "On the device") }, { key: "k-3", act: create("new-one") }]);
    expect(shown.map((e) => [e.record.id, e.record.title, e.waiting, e.refusal, e.refusedWriteId])).toEqual([
      ["at-provider", "Mine", "provider", null, null],
      ["refused", "Theirs", null, "version_stale", "w-9"],
      ["quiet", "On the device", "device", null, null],
      ["new-one", "Glaze firing", "device", null, null],
    ]);
  });
});

/** A transport that answers from the test's hand and records every key it was asked under. */
function transport(answer: (act: CalendarEventAct, key: string) => Promise<{ answer: CalendarWriteAnswer; seq: number | null }>) {
  const asked: { kind: string; key: string; after: string | undefined }[] = [];
  const t: CalendarWriteTransport = {
    async writeCalendar(act, key) {
      asked.push({ kind: act.kind, key, after: "after" in act ? act.after : undefined });
      return answer(act, key);
    },
    async retryCalendarWrite() { throw new Error("not asked"); },
    async dismissCalendarWrite() { throw new Error("not asked"); },
  };
  return { t, asked };
}

const echo = (r: CalendarEventRecord, key: string): { answer: CalendarWriteAnswer; seq: number } =>
  ({ answer: { write: { id: "w-1", key, state: "pending", reason: null }, events: [r] }, seq: 7 });

describe("the queue on a device", () => {
  it("sends a reply resend with its own press key and preserves a standard retry", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const asked: { key: string | null; body: unknown }[] = [];
    const adapter = new HttpAdapter({ baseUrl: "https://calendar.example.test", fetch: async (_url, init) => {
      const key = new Headers(init?.headers).get("idempotency-key");
      asked.push({ key, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
      return Response.json({ write: null, events: [] });
    } });
    let n = 0;
    const q = new CalendarWriteQueue(store, adapter, { uuid: () => `retry-${++n}`, now: () => 1 });
    await q.press({ kind: "calendar_write_retry", writeId: "w-unconfirmed", resendReply: true });
    await q.press({ kind: "calendar_write_retry", writeId: "w-refused" });
    await q.flush();
    expect(asked).toEqual([{ key: "retry-1", body: { resendReply: true } }, { key: "retry-2", body: undefined }]);
  });

  it("makes an act durable before it is sent, and sends it again after a reload under the same key", async () => {
    const factory = new IDBFactory();
    const first = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
    await first.load();
    let release: () => void = () => undefined;
    const hung = transport(() => new Promise((_, reject) => { release = () => reject(new MutationRejectedError("offline", { status: null, code: null, retryable: true })); }));
    const keys = ["key-1"];
    const q1 = new CalendarWriteQueue(first, hung.t, { uuid: () => keys.shift()!, now: () => 1 });
    await q1.press(create("e1"));
    await vi.waitFor(() => expect(hung.asked.map((a) => a.key)).toEqual(["key-1"]));
    release();
    await q1.flush();
    // Reloaded: a new store over the same database, a new queue.
    const second = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
    await second.load();
    const ok = transport(async (act, key) => echo(record("e1", { title: "Glaze firing", writes: [mark(act, { key })] }), key));
    const q2 = new CalendarWriteQueue(second, ok.t, { uuid: () => "never", now: () => 2 });
    expect(q2.owed().map((r) => r.key)).toEqual(["key-1"]);
    await q2.flush();
    expect(ok.asked.map((a) => a.key)).toEqual(["key-1"]);
    expect(second.entries(CALENDAR_OUTBOX_TYPE).filter((e) => e.entity !== null)).toEqual([]);
  });

  it("sends in the order pressed, each act under its own key, an act on an event naming this session's previous one", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
    let n = 0;
    const q = new CalendarWriteQueue(store, t, { uuid: () => `key-${++n}`, now: () => 1 });
    await q.press(update("e1", "One"));
    await q.press(update("e1", "Two"));
    await q.press(update("e2", "Other"));
    await q.flush();
    expect(asked).toEqual([
      { kind: "calendar_event_update", key: "key-1", after: undefined },
      { kind: "calendar_event_update", key: "key-2", after: "key-1" },
      { kind: "calendar_event_update", key: "key-3", after: undefined },
    ]);
  });

  it("forgets a refusal returned with the receipt even when no event came back", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t, asked } = transport(async (_, key) => ({
      answer: { write: { id: "old", key, state: "refused", reason: "version_stale" }, events: [] }, seq: null,
    }));
    let n = 0;
    const q = new CalendarWriteQueue(store, t, { uuid: () => `edit-${++n}`, now: () => 1 });
    await q.press(update("event", "First"));
    await q.flush();
    await q.press(update("event", "Corrected"));
    await q.flush();
    expect(asked.map(call => call.after)).toEqual([undefined, undefined]);
  });

  it("forgets only the matching refused predecessor even without rendering the calendar", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
    let n = 0;
    const q = new CalendarWriteQueue(store, t, { uuid: () => `edit-${++n}`, now: () => 1 });
    const first = update("event", "First");
    await q.press(first);
    await q.flush();
    const refused = mark(first, { key: "edit-1", state: "refused", reason: "version_stale" });
    await store.commitLocal([{ type: "calendar_event", id: "event", entity: record("event", { writes: [refused] }) }], []);
    await q.press(update("event", "Second"));
    await q.flush();
    await q.press(update("event", "Third"));
    await q.flush();
    expect(asked.map(call => call.after)).toEqual([undefined, undefined, "edit-2"]);
  });

  it("lays our server's answer in at once, so the view passes from the device's wait to the provider's without a gap", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges([{ type: "calendar_event", op: "create", id: "e1", entity: record("e1"), seq: 3, updatedAt: BASE }]);
    let answer: () => void = () => undefined;
    const { t } = transport((act, key) => new Promise((resolve) => {
      answer = () => resolve(echo(record("e1", { writes: [mark(act, { key })] }), key));
    }));
    const q = new CalendarWriteQueue(store, t, { uuid: () => "key-1", now: () => 1 });
    await q.press(update("e1", "Mine"));
    expect(q.events().map((e) => [e.record.title, e.waiting])).toEqual([["Mine", "device"]]);
    answer();
    await q.flush();
    expect(q.events().map((e) => [e.record.title, e.waiting])).toEqual([["Mine", "provider"]]);
  });

  it("lets an act our server refused go and says why beside its event; one it could not take now stays, and nothing behind it is sent", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.applyChanges([{ type: "calendar_event", op: "create", id: "e1", entity: record("e1"), seq: 3, updatedAt: BASE }]);
    const refusing = transport(async () => { throw new MutationRejectedError("read only", { status: 409, code: "calendar_read_only", retryable: false }); });
    const q = new CalendarWriteQueue(store, refusing.t, { uuid: () => "key-1", now: () => 1 });
    await q.press(update("e1", "Mine"));
    await q.flush();
    expect(q.owed()).toEqual([]);
    expect(q.events().map((e) => [e.record.title, e.waiting, e.refusal])).toEqual([["Kiln check", null, "calendar_read_only"]]);

    const busy = transport(async () => { throw new MutationRejectedError("busy", { status: 503, code: "db_busy", retryable: true }); });
    let n = 0;
    const q2 = new CalendarWriteQueue(store, busy.t, { uuid: () => `b-${++n}`, now: () => 2 });
    await q2.press(update("e1", "Later"));
    await q2.press(update("e1", "Later still"));
    await q2.flush();
    expect(q2.owed().map((r) => r.key)).toEqual(["b-1", "b-2"]);
    expect(busy.asked.filter((a) => a.key === "b-2")).toEqual([]);
  });
});

describe("independent calendar changes", () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  const remove = (eventId: string) =>
    ({ kind: "calendar_event_delete", eventId, base: BASE, scope: { kind: "record" } } as const);

  async function setup() {
    const store = new MemoryMirrorStore();
    const events = [
      record("first", { uid: "weekly" }), record("exception", { uid: "weekly", recurrenceId: "day" }),
      record("other"), record("destination", { calendarId: "second" }), record("outside", { calendarId: "third" }),
    ];
    await store.applyChanges(events.map((entity) =>
      ({ type: "calendar_event", op: "create", id: entity.id, entity, seq: 1, updatedAt: BASE } as const)));
    const sent: [string, number][] = [];
    const failures: Error[] = [];
    const { t, asked } = transport(async (act) => {
      sent.push([act.eventId, Date.now()]);
      const failure = act.eventId === "first" || act.eventId === "local" ? failures.shift() : undefined;
      if (failure) throw failure;
      return { answer: { events: [], write: null }, seq: null };
    });
    let count = 0;
    const queue = new CalendarWriteQueue(store, t, { uuid: () => String(++count), now: Date.now });
    return { queue, sent, failures, asked, store };
  }

  it.each([false, true])("sends another edit during Undo and respects the deadline (undo %s)", async (undo) => {
    const { queue, sent } = await setup();
    const held = await queue.holdDelete(remove("first"), 8000);
    await vi.advanceTimersByTimeAsync(100);
    await queue.press(update("other", "New title"));
    await vi.advanceTimersByTimeAsync(400);
    if (undo) expect(await held.undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(7500);
    expect(sent).toEqual(undo ? [["other", 100]] : [["other", 100], ["first", 8000]]);
    expect(queue.owed()).toEqual([]);
  });

  it("keeps the event, its series and both sides of a dependent move in order", async () => {
    const { queue, sent } = await setup();
    await queue.holdDelete(remove("first"), 8000);
    await queue.press(update("first", "Same event"));
    await queue.press(update("exception", "One day"));
    await queue.press({ kind: "calendar_event_move", eventId: "other", base: BASE, toCalendarId: "second" });
    await queue.press(update("destination", "After move"));
    await queue.press(update("outside", "Independent"));
    await vi.advanceTimersByTimeAsync(8000);
    expect(sent).toEqual([
      ["outside", 0], ["first", 8000], ["first", 8000], ["exception", 8000], ["other", 8000], ["destination", 8000],
    ]);
  });

  it.each([1, 3])("stops at an unknown change without trapping earlier edits (version %i)", async (v) => {
    const { queue, sent, store } = await setup();
    await store.commitLocal([
      { type: CALENDAR_OUTBOX_TYPE, id: "prior", entity: { v: 1, key: "prior", at: 0, n: 0, act: update("first", "Before") } },
      { type: CALENDAR_OUTBOX_TYPE, id: "new", entity: { v, key: "new", at: 0, n: 1, act: { kind: "future", eventId: "other" } } },
      { type: CALENDAR_OUTBOX_TYPE, id: "later", entity: { v: 1, key: "later", at: 0, n: 2, act: update("outside", "After") } },
    ], []);
    await queue.flush();
    expect(sent).toEqual([["first", 0]]);
    expect(store.entries(CALENDAR_OUTBOX_TYPE).map(({ id }) => id)).toEqual(["new", "later"]);
  });

  it.each(["retry", "dismiss", "unresolved"])("stops at the %s barrier behind Undo", async (kind) => {
    const { queue, sent } = await setup();
    await queue.holdDelete(remove("first"), 8000);
    await queue.press(update("other", "Independent"));
    if (kind === "unresolved") await queue.press(update("missing", "Missing from mirror"));
    else await queue.press({ kind: kind === "retry" ? "calendar_write_retry" : "calendar_write_dismiss", writeId: "pending" });
    await queue.press(update("outside", "Later"));
    await queue.flush();
    expect(sent).toEqual([["other", 0]]);
    expect(queue.owed().map(({ act }) => act.kind)).toEqual([
      "calendar_event_delete", kind === "unresolved" ? "calendar_event_update" : `calendar_write_${kind}`, "calendar_event_update",
    ]);
    queue.suspend();
  });

  const busy = () => new MutationRejectedError("temporary refusal", { status: 503, retryable: true });

  it("keeps the retry clock on the failed event while another edit goes through", async () => {
    const { queue, sent, failures } = await setup();
    failures.push(busy(), busy());
    await queue.press(update("first", "New title"));
    await vi.advanceTimersByTimeAsync(100);
    await queue.press(update("first", "Same event"));
    await queue.press(update("other", "Independent"));
    await vi.advanceTimersByTimeAsync(2900);
    expect(sent).toEqual([["first", 0], ["other", 100], ["first", 1000], ["first", 3000], ["first", 3000]]);
  });

  it.each([
    new Error("offline"),
    new MutationRejectedError("signed out", { code: "not_signed_in", status: 401, retryable: true }),
    new MutationRejectedError("locked", { code: "subscription_required", status: 402 }),
    new MutationRejectedError("rate limited", { status: 429, retryable: true }),
  ])("keeps a connection-wide wait until the next response ($message)", async (error) => {
    const { queue, sent, failures } = await setup();
    failures.push(error, busy());
    await queue.press(update("first", "New title"));
    await vi.advanceTimersByTimeAsync(100);
    await queue.press(update("other", "Independent"));
    await vi.advanceTimersByTimeAsync(2900);
    expect(sent).toEqual([["first", 0], ["first", 1000], ["other", 1000], ["first", 3000]]);
  });

  it("keeps a provisional create, edit and deletion together across a retry", async () => {
    const { queue, sent, failures, asked } = await setup();
    failures.push(busy());
    const base = new Date(0).toISOString();
    const first = await queue.press(create("local"));
    await queue.press({ ...update("local", "Renamed"), base });
    await queue.press({ ...remove("local"), base });
    await queue.press(update("outside", "Independent"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([["local", 0], ["outside", 0], ["local", 1000], ["local", 1000], ["local", 1000]]);
    expect(asked.slice(2).map(({ after }) => after)).toEqual([undefined, first.key, asked[3]!.key]);
  });
});

it("keeps the delete durable and offline until the Undo window closes", async () => {
  vi.useFakeTimers();
  try {
    const store = new MemoryMirrorStore();
    await store.load();
    const event = record("e1");
    await store.applyChanges([{ type: "calendar_event", op: "create", id: event.id, entity: event, seq: 1, updatedAt: BASE }]);
    const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
    let count = 0;
    const queue = new CalendarWriteQueue(store, t, { uuid: () => `key-${++count}`, now: Date.now });
    const act = { kind: "calendar_event_delete", eventId: event.id, base: BASE, scope: { kind: "record" } } as const;
    const first = await queue.holdDelete(act, 8000);
    expect(queue.owed()).toHaveLength(1);
    expect(queue.events()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(7999);
    expect(asked).toHaveLength(0);
    expect(await first.undo()).toBe(true);
    expect(queue.events().map(({ record }) => record.id)).toEqual([event.id]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(0);

    const second = await queue.holdDelete(act, 8000);
    await vi.advanceTimersByTimeAsync(8000);
    await queue.flush();
    expect(asked.map(({ key }) => key)).toEqual([second.key]);
    expect(await second.undo()).toBe(false);
    expect(queue.owed()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});


it("keeps explicit Hide in the mirror when the first held write reply is lost", async () => {
  vi.useFakeTimers();
  try {
    const store = new MemoryMirrorStore();
    await store.load();
    const event = record("invitation", { hideAttendee: ["guest", "example.test"].join("@"), myAnswer: "tentative" });
    await store.applyChanges([{ type: "calendar_event", op: "create", id: event.id, entity: event, seq: 1, updatedAt: BASE }]);
    const hidden = { ...event, hiddenOccurrences: [""] };
    let persisted = false;
    const { t, asked } = transport(async (_act, key) => {
      if (!persisted) {
        persisted = true;
        throw new MutationRejectedError("offline", { status: null, code: "network", retryable: true });
      }
      const replay = echo(hidden, key);
      return { ...replay, answer: { ...replay.answer, write: { ...replay.answer.write!, state: "applied" } } };
    });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "hide-held", now: Date.now });
    const act = { kind: "calendar_event_delete", eventId: event.id, base: BASE,
      scope: { kind: "record" }, localOnly: true, hide: true, copy: { calendarId: event.calendarId, attendee: event.hideAttendee! } } as const;
    const stop = queue.activate();
    const held = await queue.holdDelete(act, 8000);
    expect(queue.events()[0]?.record).toEqual(hidden);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(8000);
    await queue.flush();
    expect(asked).toHaveLength(1);
    expect(persisted).toBe(true);
    expect(queue.events()[0]?.record).toEqual(hidden);
    expect(store.get("calendar_event", event.id)).toEqual(event);
    await vi.advanceTimersByTimeAsync(1000);
    await queue.flush();
    expect(asked.map(({ key }) => key)).toEqual([held.key, held.key]);
    expect(queue.owed()).toEqual([]);
    stop();
    expect(queue.events()[0]?.record).toEqual(hidden);
  } finally {
    vi.useRealTimers();
  }
});

it("honors Undo on disk even when another tab already loaded the deletion", async () => {
  const factory = new IDBFactory();
  const first = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
  const second = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
  const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
  let now = 1;
  const opts = { uuid: () => "key-1", now: () => now };
  await first.load();
  const left = new CalendarWriteQueue(first, t, opts);
  const stopLeft = left.activate();
  const right = new CalendarWriteQueue(second, t, opts);
  try {
    const act = { kind: "calendar_event_delete", eventId: "e1", base: BASE, scope: { kind: "record" } } as const;
    const held = await left.holdDelete(act, 8000);
    await second.load();
    expect(right.owed().map(({ key }) => key)).toEqual([held.key]);
    await right.flush();
    now += 2000;
    expect(held.remainingMs()).toBe(6000);
    expect(await held.undo()).toBe(true);
    now += 8000;
    await right.flush();
    expect(asked).toEqual([]);
    expect(right.owed()).toEqual([]);
  } finally {
    stopLeft();
  }
});

it("wakes an offline calendar change on reconnect and sends it once under its original key", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const online = new EventTarget();
  let connected = false;
  const accepted = vi.fn();
  const { t } = transport(async (act, key) => {
    if (!connected)
      throw new MutationRejectedError("offline", { status: null, code: "network", retryable: true });
    accepted(act, key);
    return echo(record(act.eventId), key);
  });
  const opts = { uuid: () => "key-1", now: Date.now, online };
  const queue = new CalendarWriteQueue(store, t, opts);
  const stop = queue.activate();
  try {
    const act: CalendarEventAct = {
      kind: "calendar_event_delete", eventId: "e1", base: BASE, scope: { kind: "record" },
      audience: { organizer: null, guests: [record("guest").uid] },
    };
    const { key } = await queue.press(act);
    await queue.flush();
    expect(queue.deviceActs()).toEqual([{ key, act }]);
    connected = true;
    online.dispatchEvent(new Event("online"));
    online.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(queue.owed()).toEqual([]), { timeout: 250 });
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveBeenCalledWith(act, key);
  } finally {
    stop();
  }
});


describe("a network that comes and goes", () => {
  afterEach(() => vi.useRealTimers());
  const network = () => new MutationRejectedError("offline", { status: null, code: "network", retryable: true });

  /** One owed change on a device whose every send fails as the network does, and the reconnects it hears in ten seconds. */
  async function tenSeconds(reconnects: number) {
    const store = new MemoryMirrorStore();
    await store.load();
    const online = new EventTarget();
    const began = Date.now();
    const sent: number[] = [];
    const { t } = transport(async () => {
      sent.push(Date.now() - began);
      throw network();
    });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "flapping", now: Date.now, online });
    const stop = queue.activate();
    try {
      await queue.press(update("e1", "Later"));
      await vi.advanceTimersByTimeAsync(0);
      for (let n = 0; n < 20; n++) {
        if (n < reconnects) online.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(500);
      }
      return { sent, owed: queue.owed().length };
    } finally {
      stop();
    }
  }

  it("twenty reconnects in ten seconds send an owed change once more than no reconnect at all", async () => {
    vi.useFakeTimers();
    const quiet = await tenSeconds(0);
    const flapping = await tenSeconds(20);
    // By its own clock the change is tried after one, two and four seconds: the press, then three more in ten seconds.
    expect(quiet.sent).toEqual([0, 1000, 3000, 7000]);
    // The first reconnect sends it at once; the nineteen that follow in those ten seconds send nothing.
    expect(flapping.sent.length).toBeLessThanOrEqual(quiet.sent.length + 1);
    expect(flapping.sent.slice(0, 2)).toEqual([0, 0]);
    expect(flapping.owed).toBe(1);
  });

  it("a reconnect never sends early a change its server asked to wait, and the change goes once when its time comes", async () => {
    vi.useFakeTimers();
    const store = new MemoryMirrorStore();
    await store.load();
    const online = new EventTarget();
    const began = Date.now();
    const sent: number[] = [];
    let busy = true;
    const { t } = transport(async (act, key) => {
      sent.push(Date.now() - began);
      if (busy) throw new MutationRejectedError("later", { status: 503, retryable: true, code: "temporary" });
      return echo(record(act.eventId), key);
    });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "asked-to-wait", now: Date.now, online });
    const stop = queue.activate();
    try {
      await queue.press(update("e1", "Later"));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([0]);
      busy = false;
      for (let n = 0; n < 9; n++) {
        online.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(100);
      }
      // Nine reconnects inside the second the server asked for: nothing was sent.
      expect(sent).toEqual([0]);
      await vi.advanceTimersByTimeAsync(200);
      expect(sent).toEqual([0, 1000]);
      expect(queue.owed()).toEqual([]);
    } finally {
      stop();
    }
  });

  it("a change pressed while the network is away goes at the first reconnect, though another was sent on one a moment ago", async () => {
    vi.useFakeTimers();
    const store = new MemoryMirrorStore();
    await store.load();
    // Two events the device holds: a change of one does not wait behind a change of the other.
    await store.commitLocal(
      ["e1", "e2"].map((id) => ({ type: "calendar_event", id, entity: record(id) })),
      [],
    );
    const online = new EventTarget();
    const sent: string[] = [];
    let connected = false;
    const { t } = transport(async (act, key) => {
      sent.push(key);
      if (!connected) throw network();
      return echo(record(act.eventId), key);
    });
    let n = 0;
    const queue = new CalendarWriteQueue(store, t, { uuid: () => `press-${++n}`, now: Date.now, online });
    const stop = queue.activate();
    try {
      await queue.press(update("e1", "First"));
      await vi.advanceTimersByTimeAsync(0);
      online.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(1);
      expect(sent).toEqual(["press-1", "press-1"]);
      await queue.press(update("e2", "Second"));
      await vi.advanceTimersByTimeAsync(1);
      connected = true;
      online.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(1);
      // The second change had never been sent on a reconnect: it goes now. The first keeps the time its own clock gave it.
      expect(sent.filter((key) => key === "press-2").length).toBeGreaterThanOrEqual(1);
      expect(sent.filter((key) => key === "press-1")).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(4000);
      expect(queue.owed()).toEqual([]);
      expect(sent.filter((key) => key === "press-1")).toHaveLength(3);
    } finally {
      stop();
    }
  });

  it("a change that first goes out on a reconnect is not sent again by the reconnects that follow", async () => {
    vi.useFakeTimers();
    const store = new MemoryMirrorStore();
    await store.load();
    await store.commitLocal(
      ["e1", "e2"].map((id) => ({ type: "calendar_event", id, entity: record(id) })),
      [],
    );
    const online = new EventTarget();
    const began = Date.now();
    const sent: { key: string; at: number }[] = [];
    const { t } = transport(async (_act, key) => {
      sent.push({ key, at: Date.now() - began });
      throw network();
    });
    let n = 0;
    const queue = new CalendarWriteQueue(store, t, { uuid: () => `press-${++n}`, now: Date.now, online });
    const stop = queue.activate();
    try {
      await queue.press(update("e1", "First"));
      await vi.advanceTimersByTimeAsync(0);
      await queue.press(update("e2", "Second"));
      for (let turn = 0; turn < 20; turn++) {
        online.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(500);
      }
      const of = (key: string) => sent.filter((row) => row.key === key).map((row) => row.at);
      // The first: its press, the first reconnect, then its own clock.
      expect(of("press-1")).toEqual([0, 0, 2000, 6000]);
      // The second went out for the first time on the second reconnect; no later reconnect sent it, its own clock did.
      expect(of("press-2")).toEqual([500, 1500, 3500, 7500]);
    } finally {
      stop();
    }
  });
});

it("lets one tab dispatch an expired deletion even when both tabs wake at once", async () => {
  const factory = new IDBFactory();
  const first = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
  const second = new IndexedDbMirrorStore({ owner: "acct-cal", factory });
  const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
  let now = 1;
  const opts = { uuid: () => "key-1", now: () => now };
  const left = new CalendarWriteQueue(first, t, opts);
  const right = new CalendarWriteQueue(second, t, opts);
  const stopLeft = left.activate();
  const stopRight = right.activate();
  try {
    await first.load();
    const act = { kind: "calendar_event_delete", eventId: "e1", base: BASE, scope: { kind: "record" } } as const;
    const held = await left.holdDelete(act, 8000);
    await second.load();
    now += 8000;
    await Promise.all([left.flush(), right.flush()]);
    expect(asked.map(({ key }) => key)).toEqual([held.key]);
    expect(await held.undo()).toBe(false);
  } finally {
    stopLeft();
    stopRight();
  }
});

it("aborts an in-flight calendar request when its account leaves and keeps the original act owed", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const send = vi.fn<CalendarWriteTransport["writeCalendar"]>((_act, _key, signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    }));
  const t = { ...transport(async () => { throw new Error("not asked"); }).t, writeCalendar: send };
  const queue = new CalendarWriteQueue(store, t, { uuid: () => "key-1", now: Date.now });
  const stop = queue.activate();
  const act = update("e1", "Rescheduled");
  const { key } = await queue.press(act);
  const inFlight = queue.flush();
  expect(send).toHaveBeenCalledTimes(1);
  const signal = send.mock.calls[0]?.[2];
  stop();
  await inFlight;
  expect(signal?.aborted).toBe(true);
  expect(queue.deviceActs()).toEqual([{ key, act }]);
});


it("backs off temporary calendar refusals and keeps retrying the same press", async () => {
  vi.useFakeTimers();
  const store = new MemoryMirrorStore();
  await store.load();
  let tries = 0;
  const { t, asked } = transport(async (act, key) => {
    if (++tries < 3) throw new MutationRejectedError("temporarily unavailable", { status: 503, retryable: true });
    return echo(record(act.eventId), key);
  });
  const queue = new CalendarWriteQueue(store, t, { uuid: () => "key-1", now: Date.now });
  const stop = queue.activate();
  try {
    const { key } = await queue.press(update("e1", "Rescheduled"));
    await queue.flush();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked.map((request) => request.key)).toEqual([key, key, key]);
    expect(queue.owed()).toEqual([]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});


it("sends a closed tab's offline change once when the surviving tab reconnects", async () => {
  const factory = new IDBFactory();
  const writerStore = new IndexedDbMirrorStore({ owner: "acct-cal", factory, notices: () => null });
  const survivorStore = new IndexedDbMirrorStore({ owner: "acct-cal", factory, notices: () => null });
  await writerStore.load();
  await survivorStore.load();
  const online = new EventTarget();
  const offline = transport(async () => {
    throw new MutationRejectedError("offline", { code: "network", retryable: true });
  });
  const accepted = vi.fn(async (act: CalendarEventAct, key: string) => echo(record(act.eventId), key));
  const surviving = new CalendarWriteQueue(survivorStore, transport(accepted).t, {
    uuid: () => "survivor", now: Date.now, online,
  });
  const writing = new CalendarWriteQueue(writerStore, offline.t, { uuid: () => "original", now: Date.now });
  const stopSurviving = surviving.activate();
  const stopWriting = writing.activate();
  try {
    const act: CalendarEventAct = {
      kind: "calendar_event_delete", eventId: "e1", base: BASE, scope: { kind: "record" },
      audience: { organizer: null, guests: [record("guest").uid] },
    };
    const { key } = await writing.press(act);
    await vi.waitFor(() => expect(offline.asked.map((row) => row.key)).toEqual([key]));
    await writing.flush();
    stopWriting();
    writerStore.close();
    expect(surviving.owed()).toEqual([]);
    online.dispatchEvent(new Event("online"));
    online.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(accepted).toHaveBeenCalledTimes(1));
    await surviving.flush();
    expect(accepted).toHaveBeenCalledWith(act, key);
    expect(surviving.owed()).toEqual([]);
  } finally {
    stopWriting();
    stopSurviving();
    survivorStore.close();
  }
});


it("follows another tab's queue change, preserving its in-flight claim and clearing the waiting row", async () => {
  const factory = new IDBFactory();
  const writerStore = new IndexedDbMirrorStore({ owner: "acct-cal-notice", factory });
  const readerStore = new IndexedDbMirrorStore({ owner: "acct-cal-notice", factory });
  await writerStore.load();
  await readerStore.load();
  let finish = () => {};
  const { t, asked } = transport((act, key) => new Promise((resolve) => {
    finish = () => resolve(echo(record(act.eventId), key));
  }));
  const opts = { uuid: () => "shared", now: Date.now };
  const writer = new CalendarWriteQueue(writerStore, t, opts);
  const reader = new CalendarWriteQueue(readerStore, t, opts);
  const stopWriter = writer.activate();
  const stopReader = reader.activate();
  try {
    const { key } = await writer.press(update("e1", "Rescheduled"));
    await vi.waitFor(() => {
      expect(asked).toHaveLength(1);
      expect(reader.owed().map((row) => row.key)).toEqual([key]);
    });
    await reader.flush();
    expect(asked).toHaveLength(1);
    finish();
    await vi.waitFor(() => expect(reader.owed()).toEqual([]));
    expect(asked.map((a) => a.key)).toEqual([key]);
  } finally {
    finish();
    stopWriter();
    stopReader();
    await Promise.all([writer.flush(), reader.flush()]);
    writerStore.close();
    readerStore.close();
  }
});


it("retries storing a terminal Calendar refusal without sending the write again", async () => {
  vi.useFakeTimers();
  const store = new MemoryMirrorStore();
  await store.load();
  const commit = store.commitLocal.bind(store);
  let refuseCommit = true;
  const persist = vi.spyOn(store, "commitLocal").mockImplementation(async (puts, deletes) => {
    if (deletes.length > 0 && refuseCommit) {
      refuseCommit = false;
      throw new Error("storage temporarily unavailable");
    }
    await commit(puts, deletes);
  });
  const { t, asked } = transport(async () => {
    throw new MutationRejectedError("read only", { code: "calendar_read_only", retryable: false });
  });
  const queue = new CalendarWriteQueue(store, t, { uuid: () => "original", now: Date.now });
  const stop = queue.activate();
  try {
    const { key } = await queue.press(update("ev", "A new time"));
    await queue.flush();
    expect(queue.owed().map((row) => row.key)).toEqual([key]);
    expect(queue.result(key)).toBeNull();
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(queue.owed()).toEqual([]);
    expect(queue.result(key)).toEqual({ kind: "refused", word: "calendar_read_only" });
    expect(asked).toHaveLength(1);
  } finally {
    stop();
    persist.mockRestore();
    vi.useRealTimers();
  }
});


it("dispatches an expired deletion at the stored deadline even when its commit shortened the Undo window", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const factory = new IDBFactory();
  const writerStore = new IndexedDbMirrorStore({ owner: "acct-cal", factory, notices: () => null });
  const otherStore = new IndexedDbMirrorStore({ owner: "acct-cal", factory, notices: () => null });
  await writerStore.load();
  await otherStore.load();
  const commit = writerStore.commitLocal.bind(writerStore);
  const delayed = vi.spyOn(writerStore, "commitLocal").mockImplementation(async (puts, deletes) => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    await commit(puts, deletes);
  });
  const sentAt: number[] = [];
  const writerWire = transport(async (act, key) => echo(record(act.eventId), key));
  const { t, asked } = transport(async (act, key) => {
    sentAt.push(Date.now());
    return echo(record(act.eventId), key);
  });
  const opts = { uuid: () => "deletion", now: Date.now };
  const writer = new CalendarWriteQueue(writerStore, writerWire.t, opts);
  const other = new CalendarWriteQueue(otherStore, t, opts);
  const stopWriter = writer.activate();
  const stopOther = other.activate();
  try {
    const pressedAt = Date.now();
    const waiting = writer.holdDelete({ kind: "calendar_event_delete", eventId: "ev", base: BASE, scope: { kind: "record" } }, 8000);
    await vi.advanceTimersByTimeAsync(4000);
    const held = await waiting;
    expect(held.deadline).toBe(pressedAt + 8000);
    expect(held.remainingMs()).toBe(4000);
    await writer.flush();
    writer.suspend();
    await other.flush();
    await vi.advanceTimersByTimeAsync(3999);
    expect(sentAt).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await held.undo()).toBe(false);
    await other.flush();
    await writer.flush();
    expect(writerWire.asked).toEqual([]);
    expect(sentAt).toEqual([held.deadline]);
    expect(asked.map(({ key }) => key)).toEqual([held.key]);
  } finally {
    stopWriter();
    stopOther();
    delayed.mockRestore();
    writerStore.close();
    otherStore.close();
    vi.useRealTimers();
  }
});

it("holds a proposal for Undo and sends it without overlaying or writing the event", async () => {
  vi.useFakeTimers();
  try {
    const store = new MemoryMirrorStore();
    await store.load();
    const event = record("meeting");
    await store.applyChanges([{ type: "calendar_event", op: "create", id: event.id, entity: event, seq: 1, updatedAt: BASE }]);
    const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
    const mailProposal = vi.fn(async () => ({ answer: { write: null, events: [] }, seq: null }));
    let count = 0;
    const queue = new CalendarWriteQueue(store, { ...t, mailProposal }, { uuid: () => `proposal-${++count}`, now: Date.now });
    const act = {
      kind: "calendar_event_propose", recordId: event.id, base: BASE, occurrence: "",
      start: { kind: "instant", value: "20261118T120000Z" },
      end: { kind: "instant", value: "20261118T130000Z" },
    } as const;

    const cancelled = await queue.hold(act, 8000);
    expect(queue.events()[0]?.record).toEqual(event);
    await vi.advanceTimersByTimeAsync(7999);
    expect(mailProposal).not.toHaveBeenCalled();
    expect(await cancelled.undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(mailProposal).not.toHaveBeenCalled();

    const sent = await queue.hold(act, 8000);
    await vi.advanceTimersByTimeAsync(8000);
    await queue.flush();
    expect(mailProposal).toHaveBeenCalledWith(act, sent.key, expect.any(AbortSignal));
    expect(mailProposal).toHaveBeenCalledTimes(1);
    expect(await sent.undo()).toBe(false);
    expect(asked).toEqual([]);
    expect(queue.events()[0]?.record).toEqual(event);
  } finally {
    vi.useRealTimers();
  }
});

it("shows a pressed event while the local write is still being saved and rolls it back if saving fails", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  let rejectWrite!: (reason: Error) => void;
  vi.spyOn(store, "commitLocal").mockImplementationOnce(
    () => new Promise((_, reject) => { rejectWrite = reject; }),
  );
  const { t, asked } = transport(async (act, key) => echo(record(act.eventId), key));
  const q = new CalendarWriteQueue(store, t, { uuid: () => "write-key", now: () => 1 });
  const act = create("instant");
  if (act.kind !== "calendar_event_create") throw new Error("Expected creation");
  const saving = q.press({ ...act, event: { ...act.event, repeat: "FREQ=DAILY;COUNT=3" } });
  try {
    expect(q.events()).toMatchObject([{
      record: { id: "instant", repeat: { rules: ["FREQ=DAILY;COUNT=3"] } },
      waiting: "device",
    }]);
    expect(asked).toEqual([]);
  } finally {
    rejectWrite(new Error("The local write was refused"));
    await expect(saving).rejects.toThrow("The local write was refused");
  }
  expect(q.events()).toEqual([]);
});

it.each(["browser", "phone"])("checks for earlier changes that reached disk just before a claim on %s", async (host) => {
  const factory = new IDBFactory();
  const world = sqlWorld();
  const open = () => host === "browser" ? new IndexedDbMirrorStore({ factory, owner: "calendar" })
    : new SqlMirrorStore({ dbName: "calendar", open: world.open });
  const store = open();
  const other = open();
  await Promise.all([store.load(), other.load()]);
  const { t, asked } = transport(async () => ({ answer: { events: [], write: null }, seq: null }));
  const queue = new CalendarWriteQueue(store, t, { uuid: () => "edit", now: () => 100 });
  const type = CALENDAR_OUTBOX_TYPE;
  await store.commitLocal([{ type, id: "edit", entity: { v: 1, key: "edit", at: 100, n: 0, act: update("event", "Later") } }], []);
  const decide = store.decideCalendarRow.bind(store);
  vi.spyOn(store, "decideCalendarRow").mockImplementationOnce(async (...args) => {
    const act = { kind: "calendar_event_delete", eventId: "event", base: BASE, scope: { kind: "record" } };
    await other.commitLocal([{ type, id: "held", entity: { v: 2, key: "held", at: 0, n: 0, notBefore: 8000, act } }], []);
    return decide(...args);
  });
  try {
    await queue.flush();
    expect(asked).toEqual([]);
    expect(queue.owed().map(({ key }) => key)).toEqual(["held", "edit"]);
    await other.decideCalendarRow("held", () => null);
    await queue.flush();
    expect(asked.map(({ key }) => key)).toEqual(["edit"]);
  } finally {
    queue.suspend();
    store.close();
    other.close();
  }
});
describe("calendar change stages", () => {
  const event = "event",
    key = "pressed",
    act = update(event, "Kiln check");
  const write = { key, id: "receipt", state: "pending", reason: null } as const;
  const taken = {
    key,
    reference: { type: "event", id: event },
    expiresAt: 5000,
    result: { kind: "taken", write },
  } as const;
  const lastApplied = { key, at: BASE };
  const stage = (writes: CalendarWriteMark[], proof?: typeof lastApplied) =>
    eventsWithWrites([record(event, { writes, lastApplied: proof })], [])[0]?.stage;

  it("distinguishes receipt, retry, checking and an applied press", () => {
    expect(stage([mark(act, { key })])).toEqual({ at: "server", key, writeId: "w-1", wait: "provider" });
    expect(stage([mark(act, { key, attempts: 2, nextAttemptAt: BASE })])).toMatchObject({
      wait: "retry",
      attempts: 2,
      nextAt: BASE,
    });
    expect(stage([mark(act, { key, replyUnconfirmed: true })])).toMatchObject({ wait: "checking" });
    expect(stage([], lastApplied)).toEqual({ at: "provider", key, confirmedAt: BASE });
    for (const state of ["pending", "refused"] as const) {
      const other = record("continuation", { writes: [mark(act, { key: key + ":2", part: 2, state })] });
      expect(eventsWithWrites([record(event, { lastApplied }), other], [])[0]?.stage?.at).not.toBe(
        "provider",
      );
    }
  });

  it("never treats accepted transport, a vanished mark or matching text as proof", () => {
    for (const r of [record(event), record(event, { lastApplied: { key: "older", at: BASE } })]) {
      expect(eventsWithWrites([r], [], new Map(), [taken])[0]?.stage).toEqual({
        at: "server",
        key,
        writeId: "receipt",
        wait: "provider",
      });
    }
    expect(stage([])).toBeUndefined();
    expect(stage([mark(act, { state: "refused", key })], lastApplied)).toBeUndefined();
    expect(eventsWithWrites([record(event, { lastApplied })], [], new Map(), [taken])[0]?.stage?.at).toBe(
      "provider",
    );
  });

  /**
   * A device that pressed a change on the event, as far as our server's answer: the queue over its mirror, a clock
   * the test moves, and the server's later copies of the record laid in as its sync reads them back.
   */
  async function afterPress(answer: (r: CalendarEventRecord) => { answer: CalendarWriteAnswer; seq: number | null }, over: Partial<CalendarEventRecord> = {}) {
    const store = new MemoryMirrorStore();
    const held = record(event, over);
    await store.commitLocal([{ type: "calendar_event", id: event, entity: held }], []);
    const { t } = transport(async () => answer(held));
    const clock = { now: 1000 };
    const q = new CalendarWriteQueue(store, t, { uuid: () => key, now: () => clock.now });
    await q.press(act);
    await q.flush();
    let seq = 7;
    const readBack = (next: CalendarEventRecord) =>
      store.applyChanges([{ type: "calendar_event", op: "update", id: next.id, entity: next, seq: ++seq, updatedAt: next.updatedAt }]);
    const stageOf = (id = event) => q.events().find((e) => e.record.id === id)?.stage;
    return { q, clock, readBack, stageOf, held };
  }
  const LATER = new Date(Date.parse(BASE) + 60_000).toISOString();
  const waiting = { at: "server", key, writeId: "receipt", wait: "provider" };
  /** Our server's answer to the press: the write it recorded, and the record with that write's mark. */
  const recorded = (r: CalendarEventRecord) => ({
    answer: { write, events: [{ ...r, writes: [mark(act, { key, id: write.id })] }] },
    seq: 7,
  });

  it("a write the read-back shows done stops waiting at once, with the provider's proof or without it", async () => {
    // The provider took it and a later reading stamped the event again: the record comes back without the mark and without proof.
    const restamped = await afterPress(recorded);
    try {
      expect(restamped.stageOf()).toEqual(waiting);
      await restamped.readBack(record(event, { title: "Kiln check", updatedAt: LATER }));
      expect(restamped.stageOf()).toBeUndefined();
    } finally {
      restamped.q.suspend();
    }
    // The same with the settlement's proof on the copy read back: the provider has it.
    const proven = await afterPress(recorded);
    try {
      await proven.readBack(record(event, { updatedAt: LATER, lastApplied: { key, at: LATER } }));
      expect(proven.stageOf()).toEqual({ at: "provider", key, confirmedAt: LATER });
    } finally {
      proven.q.suspend();
    }
    // A press our server found already done answers so: nothing waits, whatever the mirror holds.
    const replayed = await afterPress((r) => ({ answer: { write: { ...write, state: "applied" }, events: [r] }, seq: 7 }));
    try {
      expect(replayed.stageOf()).toBeUndefined();
    } finally {
      replayed.q.suspend();
    }
  });

  it("a change our server let go waits for nothing, and an older change's proof still stands", async () => {
    const older = { key: "older", at: BASE };
    // Let go at the door: the answer names no write.
    const letGo = await afterPress((r) => ({ answer: { write: null, events: [r] }, seq: 7 }), { lastApplied: older });
    try {
      expect(letGo.stageOf()).toEqual({ at: "provider", key: "older", confirmedAt: BASE });
    } finally {
      letGo.q.suspend();
    }
    // Recorded, then let go before the provider had it: the mark leaves, the event was never stamped, the older proof is its own.
    const dismissed = await afterPress(recorded, { lastApplied: older });
    try {
      expect(dismissed.stageOf()).toEqual(waiting);
      await dismissed.readBack(record(event, { lastApplied: older }));
      expect(dismissed.stageOf()).toEqual({ at: "provider", key: "older", confirmedAt: BASE });
    } finally {
      dismissed.q.suspend();
    }
  });

  it("a press of two parts whose second part was let go says what its first part's record holds, and waits for nothing", async () => {
    const second = record("continuation", { writes: [mark(act, { key: key + ":2", id: "second", part: 2 })] });
    const pressed = await afterPress((r) => ({
      answer: { write, events: [{ ...r, writes: [mark(act, { key, id: write.id })] }, second] },
      seq: 7,
    }));
    try {
      // The first part settled; the second still owed: not the provider's yet.
      await pressed.readBack(record(event, { updatedAt: LATER, lastApplied: { key, at: LATER } }));
      expect(pressed.stageOf()?.at).not.toBe("provider");
      // The second part deleted: its mark is gone from its record, and the first part's proof is all there is.
      await pressed.readBack(record("continuation"));
      expect(pressed.stageOf()).toEqual({ at: "provider", key, confirmedAt: LATER });
      expect(pressed.stageOf("continuation")).toBeUndefined();
    } finally {
      pressed.q.suspend();
    }
  });

  it("an answer that brought no copy of the record waits for the read-back a bounded time, not the receipt's five minutes", async () => {
    const unseen = await afterPress(() => ({ answer: { write, events: [] }, seq: null }));
    try {
      expect(unseen.stageOf()).toEqual(waiting);
      unseen.clock.now += 29_000;
      expect(unseen.stageOf()).toEqual(waiting);
      // The read-back never came (a move took the record elsewhere, the sync is behind): the device stops saying it waits.
      unseen.clock.now += 2_000;
      expect(unseen.stageOf()).toBeUndefined();
      // The receipt itself is kept its five minutes: a replay of the press is still answered from it.
      expect(unseen.q.result(key)).toEqual({ kind: "taken" });
    } finally {
      unseen.q.suspend();
    }
    // Read back with its mark inside the bound, it is the mark that speaks from then on, and its leaving that settles.
    const seen = await afterPress(() => ({ answer: { write, events: [] }, seq: null }));
    try {
      await seen.readBack(record(event, { writes: [mark(act, { key, id: write.id, attempts: 1, nextAttemptAt: LATER })] }));
      seen.clock.now += 60_000;
      expect(seen.stageOf()).toMatchObject({ at: "server", wait: "retry", attempts: 1 });
      await seen.readBack(record(event, { updatedAt: LATER }));
      expect(seen.stageOf()).toBeUndefined();
    } finally {
      seen.q.suspend();
    }
  });

  it("a receipt whose answer brought no mark stops speaking at the first later copy of the record, done or still owed", async () => {
    /** A second send under the press's key: our server found it recorded, and answers no change's number and no copy. */
    const replayed = () => ({ answer: { write, events: [] }, seq: null });
    // Two seconds on the provider has taken it: the plain read-back shows the change done, no mark and no proof.
    const done = await afterPress(replayed);
    try {
      expect(done.stageOf()).toEqual(waiting);
      done.clock.now += 2_000;
      await done.readBack(record(event, { title: "Kiln check", updatedAt: LATER }));
      expect(done.stageOf()).toBeUndefined();
    } finally {
      done.q.suspend();
    }
    // Read back still owed, then done, both inside the receipt's 30 s: the mark speaks, then nothing does.
    const owed = await afterPress(replayed);
    try {
      await owed.readBack(record(event, { writes: [mark(act, { key, id: write.id })] }));
      expect(owed.stageOf()).toEqual(waiting);
      owed.clock.now += 2_000;
      await owed.readBack(record(event, { title: "Kiln check", updatedAt: LATER }));
      expect(owed.stageOf()).toBeUndefined();
    } finally {
      owed.q.suspend();
    }
    // An answer whose own copy of the record carries no mark (a move's): that copy is the answer's, not the read-back.
    const moved = await afterPress((r) => ({ answer: { write, events: [r] }, seq: 7 }));
    try {
      expect(moved.stageOf()).toEqual(waiting);
      moved.clock.now += 2_000;
      expect(moved.stageOf()).toEqual(waiting);
      await moved.readBack(record(event, { updatedAt: LATER }));
      expect(moved.stageOf()).toBeUndefined();
    } finally {
      moved.q.suspend();
    }
    // With the provider's proof on the copy read back, the proof speaks at once.
    const proven = await afterPress(replayed);
    try {
      proven.clock.now += 2_000;
      await proven.readBack(record(event, { updatedAt: LATER, lastApplied: { key, at: LATER } }));
      expect(proven.stageOf()).toEqual({ at: "provider", key, confirmedAt: LATER });
    } finally {
      proven.q.suspend();
    }
  });

  it("lists both refusals oldest first and keeps the old recovery choice", () => {
    const writes = [
      mark(act, { key, state: "refused", reason: "read_only" }),
      mark(act, { key: "later", id: "later", state: "refused", reason: "version_stale" }),
    ];
    const shown = eventsWithWrites([record(event, { writes })], [])[0]!;
    expect(shown.refusal).toBe("version_stale");
    expect(shown.refusals?.map((r) => r.word)).toEqual(["read_only", "version_stale"]);
  });

  it("reports insertion then storage, network loss, server retry and receipt before sync", async () => {
    const store = new MemoryMirrorStore();
    await store.commitLocal([{ type: "calendar_event", id: event, entity: record(event) }], []);
    let failure: number | null = null;
    const { t } = transport(async () => {
      if (failure !== 0)
        throw new MutationRejectedError("later", {
          status: failure,
          retryable: true,
          code: failure ? "temporary" : "network",
        });
      return { answer: { write, events: [] }, seq: null };
    });
    const q = new CalendarWriteQueue(store, t, { uuid: () => key, now: () => 1000 });
    const press = q.press(act);
    try {
      expect(q.events()[0]?.stage).toMatchObject({ at: "device", saved: false });
      await press;
      await q.flush();
      expect(q.events()[0]?.stage).toMatchObject({ at: "device", saved: true, wait: "offline" });
      failure = 503;
      q.resume();
      await q.flush();
      expect(q.events()[0]?.stage).toMatchObject({ wait: "retry", nextAt: 2000 });
      failure = 0;
      q.resume();
      await q.flush();
      expect(q.events()[0]?.stage).toMatchObject({ at: "server", wait: "provider", writeId: write.id });
    } finally {
      q.suspend();
    }
  });

  it("names undo, another window, a paused queue and pending recovery actions", async () => {
    const store = new MemoryMirrorStore();
    const { t } = transport(async () => echo(record(event), key));
    let running = true;
    const q = new CalendarWriteQueue(store, t, { uuid: () => key, now: () => 10, mayRun: () => running });
    const held = await q.holdDelete(
      { kind: "calendar_event_delete", eventId: event, base: BASE, scope: { kind: "record" } },
      1000,
    );
    try {
      expect(q.deviceActs()[0]?.wait).toBe("undo");
      await held.undo();
      const put = async (claimedUntil: number) =>
        store.commitLocal(
          [
            {
              type: "calendar_event",
              id: event,
              entity: record(event, { writes: [mark(act, { state: "refused", reason: "read_only" })] }),
            },
            {
              type: CALENDAR_OUTBOX_TYPE,
              id: key,
              entity: {
                v: 1,
                at: 0,
                n: 0,
                key,
                claimedUntil,
                act: { kind: "calendar_write_retry", writeId: "w-1" },
              },
            },
          ],
          [],
        );
      await put(500);
      expect(q.events()[0]?.stage).toMatchObject({ wait: "other_window", nextAt: 500 });
      running = false;
      await put(0);
      expect(q.events()[0]?.stage).toMatchObject({ wait: "paused" });
      expect(q.events()[0]?.waiting).toBeNull();
    } finally {
      q.suspend();
    }
  });

  it("distinguishes failure to store from a refusal and leaves a restarted view clear", async () => {
    const store = new MemoryMirrorStore();
    await store.commitLocal([{ type: "calendar_event", id: event, entity: record(event) }], []);
    const { t } = transport(async () => {
      throw new MutationRejectedError("refusal", { status: 400, code: "validation_failed" });
    });
    const queue = () => new CalendarWriteQueue(store, t, { uuid: () => key, now: () => 10 });
    const q = queue();
    vi.spyOn(store, "commitLocal").mockRejectedValueOnce(new Error("disk"));
    await expect(q.press(act)).rejects.toMatchObject({ name: "CalendarNotStoredError" });
    await q.press({
      kind: "calendar_event_answer",
      eventId: event,
      base: BASE,
      answer: "accepted",
      scope: { kind: "record" },
    });
    await q.flush();
    expect(q.events()[0]?.refusal).toBe("validation_failed");
    expect(queue().events()[0]?.refusal).toBeNull();
    expect(store.get("calendar_settlement", key)).toMatchObject({
      result: { answer: { answer: "accepted" } },
    });
  });
});

it("calendar change stages keep the previous wire reader", async () => {
  const event = record("event", {
    lastApplied: { key: "first", at: BASE },
    writes: [mark(update("event", "Later"), { attempts: 2, nextAttemptAt: BASE })],
  });
  const adapter = new HttpAdapter({
    baseUrl: "https://calendar.example.test",
    fetch: async () => Response.json({ write: null, events: [event] }),
  });
  const result = await adapter.writeCalendar(update("event", "Later"), "press");
  expect(result.answer.events).toEqual([event]);
  expect(eventsWithWrites(result.answer.events, [])[0]?.stage).toMatchObject({ wait: "retry" });
});

it.each(["expiry", "dismissal", "limit", "off"])("keeps only settled server refusals across restart under %s", async (mode) => {
  const store = new MemoryMirrorStore();
  let now = Date.now();
  let serial = 0;
  const open = () => new CalendarWriteQueue(store, {
    writeCalendar: vi.fn().mockRejectedValue(new MutationRejectedError("refused", {status:403, code:"calendar_read_only"})),
    retryCalendarWrite: vi.fn(), dismissCalendarWrite: vi.fn(),
  }, {now:()=>now, uuid:()=>String(++serial), keepRefusals: mode !== "off"});
  const queue = open();
  const count = mode === "limit" ? 65 : 1;
  if (mode === "limit") {
    await store.commitLocal([{type: "calendar_event", id: "held", entity: record("held", {calendarId: "another", uid: "held"})}], []);
  }
  const owed = mode === "limit" ? await queue.holdDelete({ kind: "calendar_event_delete", eventId: "held", base: BASE, scope: { kind: "record" } }, 60_000) : undefined;
  for (let i=0; i<count; i++) {
    const id = String(i);
    await store.commitLocal([{type:"calendar_event",id,entity:record(id)}],[]);
    await queue.press(update(id,"Changed"));
    await queue.flush();
    now++;
  }
  const resumed = open();
  const failed = () => resumed.events().filter(item=>item.refusal !== null);
  expect(failed()).toHaveLength(mode === "off" ? 0 : Math.min(64,count));
  if (owed) {
    expect(failed()[0]?.record.id).toBe("1");
    expect(resumed.owed().map(row => row.key)).toEqual([owed.key]);
    await owed.undo();
  }
  if(mode==="dismissal") {
    await resumed.letGo("1");
    expect(open().events()[0]?.refusal).toBeNull();
  }
  if(mode==="expiry") {
    now += 86_400_000;
    expect(failed()).toHaveLength(0);
  }
});

describe("a new event our server refused", () => {
  const at = Date.UTC(2026, 10, 16, 9);
  const guest = ["clay", "example.test"].join("@");
  const keptOne = (): CalendarEventAct => ({
    kind: "calendar_event_create", eventId: "kept-one", calendarId: "cal-1",
    event: {
      title: "Clay day", start: { kind: "zoned", value: "20261117T090000", zone: "Europe/Zurich" },
      end: { kind: "zoned", value: "20261117T100000", zone: "Europe/Zurich" },
      notes: null, place: "Studio 2", callLink: null, busy: true, private: false, repeat: null,
      invitees: [{ address: guest, name: null, role: "required" }], alarms: [],
    },
  });
  const read_only = () => new MutationRejectedError("read only", { status: 403, code: "calendar_read_only" });
  const whole = [{
    record: expect.objectContaining({
      id: "kept-one", title: "Clay day", place: "Studio 2",
      startsAt: "2026-11-17T08:00:00.000Z", endsAt: "2026-11-17T09:00:00.000Z",
      invitees: [{ address: guest, name: null, role: "required", answer: "none" }],
    }),
    waiting: null, refusal: "calendar_read_only", refusedWriteId: null, neverSent: true,
  }];

  it("keeps the whole new event, and a queue opened after the restart reads the same back", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t } = transport(async () => { throw read_only(); });
    const open = (key: string) => new CalendarWriteQueue(store, t, { uuid: () => key, now: () => at });
    const first = open("first");
    await first.press(keptOne());
    await first.flush();
    expect(first.refusedCreates()).toEqual(whole);
    expect(open("second").refusedCreates()).toEqual(whole);
  });

  it("keeps nothing for a refused change, or for a create the provider recorded", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    await store.commitLocal([{ type: "calendar_event", id: "kept-one", entity: record("kept-one") }], []);
    const { t } = transport(async () => { throw read_only(); });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "change", now: () => at });
    await queue.press(update("kept-one", "Changed"));
    await queue.flush();
    expect(store.get<{ readonly made?: unknown }>("calendar_settlement", "change")?.made).toBeUndefined();
    expect(queue.refusedCreates()).toEqual([]);

    const other = new MemoryMirrorStore();
    await other.load();
    const { t: taken } = transport(async (_act, key) => ({
      answer: { write: { id: "w-1", key, state: "refused" as const, reason: "read_only" }, events: [] },
      seq: null,
    }));
    const refused = new CalendarWriteQueue(other, taken, { uuid: () => "written", now: () => at });
    await refused.press(keptOne());
    await refused.flush();
    expect(other.get<{ readonly made?: unknown }>("calendar_settlement", "written")?.made).toBeUndefined();
    expect(refused.refusedCreates()).toEqual([]);
  });

  it("keeps nothing for a meeting out of an invitation: its letter has the words and offers to save it again", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t } = transport(async () => { throw read_only(); });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "invited", now: () => at });
    await queue.press({ ...keptOne(), invitationMessageId: "letter-1" } as CalendarEventAct);
    await queue.flush();
    expect(queue.result("invited")?.kind).toBe("refused");
    expect(queue.refusedCreates()).toEqual([]);
  });

  it("lets go of it once the week is over or the mirror holds the event", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    let now = at;
    const { t } = transport(async () => { throw read_only(); });
    const open = () => new CalendarWriteQueue(store, t, { uuid: () => "kept", now: () => now });
    const first = open();
    await first.press(keptOne());
    await first.flush();
    expect(first.refusedCreates()).toHaveLength(1);
    now += 8 * 86_400_000;
    expect(open().refusedCreates()).toEqual([]);

    const fresh = new MemoryMirrorStore();
    await fresh.load();
    const second = new CalendarWriteQueue(fresh, t, { uuid: () => "kept", now: () => at });
    await second.press(keptOne());
    await second.flush();
    await fresh.commitLocal([{ type: "calendar_event", id: "kept-one", entity: record("kept-one") }], []);
    expect(second.refusedCreates()).toEqual([]);
  });

  it("stands on another shown calendar once its own is gone, the writable one first", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const cal = (id: string, access: string, shown = true) =>
      ({ type: "calendar", id, entity: { id, access, shown, connectionId: "c", name: id } });
    await store.commitLocal([cal("cal-1", "owner"), cal("cal-2", "reader"), cal("cal-3", "owner", false), cal("cal-4", "writer")], []);
    const { t } = transport(async () => { throw new MutationRejectedError("gone", { status: 404, code: "not_found" }); });
    const queue = new CalendarWriteQueue(store, t, { uuid: () => "first", now: () => at });
    await queue.press(keptOne());
    await queue.flush();
    const on = () => queue.refusedCreates().map(({ record: kept }) => kept.calendarId);
    expect(on()).toEqual(["cal-1"]);
    await store.commitLocal([], [{ type: "calendar", id: "cal-1" }]);
    expect(on()).toEqual(["cal-4"]);
    await store.commitLocal([], [{ type: "calendar", id: "cal-4" }]);
    expect(on()).toEqual(["cal-2"]);
  });

  it("let go in one window, it leaves the other window too", async () => {
    const factory = new IDBFactory();
    const stores = [0, 1].map(() => new IndexedDbMirrorStore({ owner: "acct-kept", factory }));
    await Promise.all(stores.map((store) => store.load()));
    const { t } = transport(async () => { throw read_only(); });
    const [here, there] = stores.map((store) => new CalendarWriteQueue(store, t, { uuid: () => "kept", now: Date.now }));
    const stops = [here!.activate(), there!.activate()];
    try {
      await here!.press(keptOne());
      await here!.flush();
      await vi.waitFor(() => expect(there!.refusedCreates()).toHaveLength(1));
      await here!.forgetRefusedCreate("kept-one");
      await vi.waitFor(() => expect(there!.refusedCreates()).toEqual([]));
    } finally {
      for (const stop of stops) stop();
      await Promise.all([here!.flush(), there!.flush()]);
      for (const store of stores) store.close();
    }
  });

  it("sends nothing for it after the restart", async () => {
    const store = new MemoryMirrorStore();
    await store.load();
    const { t, asked } = transport(async () => { throw read_only(); });
    const first = new CalendarWriteQueue(store, t, { uuid: () => "first", now: () => at });
    await first.press(keptOne());
    await first.flush();
    const resumed = new CalendarWriteQueue(store, t, { uuid: () => "second", now: () => at });
    await resumed.flush();
    expect(asked.filter((row) => row.kind === "calendar_event_create")).toHaveLength(1);
    expect(resumed.refusedCreates()).toHaveLength(1);
  });
});
