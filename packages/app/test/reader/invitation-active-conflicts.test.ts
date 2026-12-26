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
vi.mock("../../src/calendar/event-words.js", () => ({ calendarInterval: () => "", eventWhen: () => "" }));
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

function faceAt(id: string, title: string, letter?: unknown): CalendarEventFace {
  return {
    id,
    recordId: id,
    title,
    state: "plain",
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 10) },
    ...(letter && { letter }),
  } as unknown as CalendarEventFace;
}

it("lists live meetings as conflicts when the organizer's letter cancels an older one", () => {
  faces.push(
    faceAt("old", "old", { id: "x", cancelled: true, text: "Cancelled" }),
    faceAt("live", "live"),
    faceAt("other", "other"),
  );
  const { result } = renderHook(() => useLetterView(props));
  expect(result.current.conflicts.map((c) => c.text)).toEqual(["live", "other"]);
});

it("lists a merely changed meeting as a conflict alongside live ones", () => {
  faces.splice(
    0,
    faces.length,
    faceAt("old", "old", { id: "x", cancelled: false, text: "Changed" }),
    faceAt("live", "live"),
    faceAt("other", "other"),
  );
  const { result, unmount } = renderHook(() => useLetterView(props));
  expect(result.current.conflicts.map((c) => c.text)).toEqual(["old", "live"]);
  unmount();
});
