/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";
const { events, reads } = vi.hoisted(() => ({ events: [] as unknown[], reads: { count: 0 } }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: { get: () => undefined, entries: () => [] } } } }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "Europe/Zurich",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({
    events,
    calendars: [{ id: "c", shown: true, access: "owner" }],
    connections: new Map(),
  }),
  useSettings: () => ({}),
  useFaces: () => ({ events: [], hiddenBusy: [] }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));
const stamp = "20261102T000000";
const invitation = { recurrenceId: stamp, organizer: "org", invitedAddress: "me", uid: "target" };
const start = { kind: "zoned", zone: "Europe/Zurich", value: stamp };
const end = { kind: "zoned", zone: "Europe/Zurich", value: "20261102T010000" };
const base = { start, end, sequence: 0, organizer: { address: "org" }, invitees: [{ address: "me" }] };
function viewProps(over: { calendarEventId?: string } = {}) {
  const view = { port: "none", message: { id: "m" }, invitation: { ...invitation, ...over }, start, end };
  return view as unknown as Parameters<typeof useLetterView>[0];
}
function asRecord(over: Record<string, unknown>) {
  return { ...base, recurrenceId: invitation.recurrenceId, ...over } as unknown as CalendarEventRecord;
}
function countRead() {
  reads.count += 1;
  return "c";
}
function fillEightUnrelated() {
  events.length = 0;
  reads.count = 0;
  for (let i = 0; i < 8; i++) {
    const rec = asRecord({ id: `other-${i}`, uid: `elsewhere-${i}` });
    Object.defineProperty(rec, "calendarId", { get: countRead });
    events.push({ record: rec });
  }
}

it("opens the invitation without consulting the calendar of unrelated events", () => {
  fillEightUnrelated();
  const { result, unmount } = renderHook(() => useLetterView(viewProps()));
  expect(result.current.record).toBeUndefined();
  expect(result.current.hidden).toBe(false);
  expect(reads.count).toBe(0);
  unmount();
});

it("takes the linked copy by id, or drops it when held back", () => {
  fillEightUnrelated();
  for (const heldBack of [false, true]) {
    const copy = { ...asRecord({ id: "linked", uid: "another-series", calendarId: "c" }), heldBack };
    events.push({ record: copy });
    const view = renderHook(() => useLetterView(viewProps({ calendarEventId: "linked" })));
    expect(view.result.current.record).toBe(heldBack ? undefined : copy);
    expect(view.result.current.hidden).toBe(false);
    expect(reads.count).toBe(0);
    view.unmount();
    events.pop();
  }
});

it("finds a hidden weekly series by its uid alone, with no calendarEventId", () => {
  fillEightUnrelated();
  events.push({
    record: asRecord({
      id: "series-master",
      uid: "target",
      calendarId: "c",
      recurrenceId: "",
      repeat: "FREQ=WEEKLY",
      myAnswer: null,
      hideAttendee: "me",
      hiddenOccurrences: [stamp],
    }),
  });
  const { result, unmount } = renderHook(() => useLetterView(viewProps()));
  expect(result.current.record).toBeUndefined();
  expect(result.current.hidden).toBe(true);
  expect(reads.count).toBe(0);
  unmount();
});
