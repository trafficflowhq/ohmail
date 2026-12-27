/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";

const { faces } = vi.hoisted(() => ({ faces: [] as CalendarEventFace[] }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: {} } } }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: new Map() }),
  useSettings: () => ({}),
  useFaces: () => ({ events: faces, hiddenBusy: [] }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));

const props = {
  port: "none",
  message: { id: "m" },
  invitation: { method: "REQUEST", sequence: 0, recurrenceId: "", answer: null },
  title: "New",
  start: { kind: "instant", value: "20261226T090000Z" },
  end: { kind: "instant", value: "20261226T100000Z" },
} as unknown as Parameters<typeof useLetterView>[0];

function faceAt(id: string, day: number): CalendarEventFace {
  return {
    id,
    recordId: id,
    title: "Standup",
    state: "plain",
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, day, 9) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, day, 10) },
  } as unknown as CalendarEventFace;
}

it("names the day of each clash when the invitation spans several days", () => {
  faces.splice(0, faces.length, faceAt("first", 26), faceAt("second", 27));
  const { result, unmount } = renderHook(() =>
    useLetterView({ ...props, end: { kind: "instant", value: "20261227T100000Z" } }),
  );
  expect(result.current.conflicts.map((c) => c.text)).toEqual([
    "Sat 26 Dec, 09:00–10:00 Standup",
    "Sun 27 Dec, 09:00–10:00 Standup",
  ]);
  unmount();
});

it("keeps the undated wording while the invitation stays on one day", () => {
  faces.splice(0, faces.length, faceAt("first", 26));
  const { result, unmount } = renderHook(() => useLetterView(props));
  expect(result.current.conflicts.map((c) => c.text)).toEqual(["09:00–10:00 Standup"]);
  unmount();
});
