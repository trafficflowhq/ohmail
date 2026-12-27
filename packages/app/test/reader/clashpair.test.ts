/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { GridItem } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { eventWhen } from "../../src/calendar/event-words.js";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";

const { faces, hidden } = vi.hoisted(() => ({ faces: [] as CalendarEventFace[], hidden: [] as GridItem[] }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: {} } } }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "Europe/Zurich",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: new Map() }),
  useSettings: () => ({}),
  useFaces: () => ({ events: faces, hiddenBusy: hidden }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));
vi.mock("../../src/calendar/event-words.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calendar/event-words.js")>();
  return { ...actual, eventWhen: vi.fn(actual.eventWhen) };
});

const props = {
  port: "none",
  message: { id: "m" },
  invitation: { method: "REQUEST", sequence: 0, recurrenceId: "", answer: null },
  title: "New",
  start: { kind: "zoned", zone: "Europe/Zurich", value: "20261102T000000" },
  end: { kind: "zoned", zone: "Europe/Zurich", value: "20261121T000000" },
} as unknown as Parameters<typeof useLetterView>[0];

const clock = (day: number, hour: number) => ({
  kind: "zoned" as const,
  tzid: "Europe/Zurich",
  wall: { year: 2026, month: 11, day, hour, minute: 0, second: 0 },
});

function team(i: number, off = false): CalendarEventFace {
  const day = 2 + Math.floor(i / 8) + 2 * Math.floor(i / 40);
  return {
    id: `team-${i}`,
    recordId: `team-${i}`,
    title: `Team ${i}`,
    state: off ? "off" : "plain",
    tone: null,
    start: clock(day, 7 + (i % 8)),
    end: clock(day, 8 + (i % 8)),
  } as unknown as CalendarEventFace;
}

const teams = Array.from({ length: 120 }, (_, i) => team(i));
const spy = vi.mocked(eventWhen);
const datedCalls = () => spy.mock.calls.filter((call) => call[4] === "dated").length;
const line = (text: string) => ({ tone: null, tag: "overlaps", text });

it("names the first two clashes of the long invitation, and only asks for them", () => {
  spy.mockClear();
  faces.splice(0, faces.length, ...teams);
  const { result, unmount } = renderHook(() => useLetterView(props));
  expect(result.current.conflicts).toEqual([
    line("Mon 2 Nov, 07:00–08:00 Team 0"),
    line("Mon 2 Nov, 08:00–09:00 Team 1"),
  ]);
  expect(datedCalls()).toBe(2);
  unmount();
});

const clashCases = [
  { name: "empty", faces: [] as CalendarEventFace[], shown: null },
  { name: "first only", faces: [teams[0]], shown: "Mon 2 Nov, 07:00–08:00 Team 0" },
  { name: "full", faces: teams, shown: "Mon 2 Nov, 07:00–08:00 Team 0" },
  { name: "first off", faces: [team(0, true), ...teams.slice(1)], shown: "Mon 2 Nov, 08:00–09:00 Team 1" },
];

for (const { name, faces: list, shown } of clashCases) {
  it(`puts the busy line first and one named clash after it: ${name}`, () => {
    spy.mockClear();
    faces.splice(0, faces.length, ...list);
    hidden.splice(0, hidden.length, { id: "hidden-one", start: clock(2, 7), end: clock(2, 8) });
    const { result, unmount } = renderHook(() => useLetterView(props));
    expect(result.current.conflicts).toEqual(
      shown ? [line("busyOverlap"), line(shown)] : [line("busyOverlap")],
    );
    expect(datedCalls()).toBe(shown ? 1 : 0);
    unmount();
  });
}
