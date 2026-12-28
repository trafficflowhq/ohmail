/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";

const { faces, record } = vi.hoisted(() => ({
  faces: [] as CalendarEventFace[],
  record: {
    id: "r",
    uid: "meeting",
    calendarId: "c",
    recurrenceId: "",
    sequence: 1,
    start: { kind: "instant", value: "20261226T110000Z" },
    end: { kind: "instant", value: "20261226T120000Z" },
  },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      engine: {
        store: {
          get: (_kind: string, id: string) => (id === record.id ? record : undefined),
          entries: () => [],
        },
      },
    },
  }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => "UTC",
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({
    events: [{ record }],
    calendars: [{ id: "c", shown: true, access: "owner" }],
    connections: new Map(),
  }),
  useSettings: () => ({}),
  useFaces: () => ({ events: faces, hiddenBusy: [] }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));

const base = {
  port: "none",
  message: { id: "m" },
  invitation: {
    method: "REQUEST",
    calendarEventId: "r",
    uid: "meeting",
    recurrenceId: "",
    sequence: 2,
    answer: null,
  },
  title: "Moved",
  start: { kind: "instant", value: "20261226T090000Z" },
  end: null,
  when: "09:00",
} as unknown as Parameters<typeof useLetterView>[0];

function busyFace(): CalendarEventFace {
  return {
    id: "busy-one",
    recordId: "busy-one",
    title: "Standup",
    state: "plain",
    tone: null,
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 10) },
    end: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 11) },
  } as unknown as CalendarEventFace;
}

it("gives a start-only revision a moment, not the old end time", () => {
  faces.splice(0, faces.length, busyFace());
  const { result, unmount } = renderHook(() => useLetterView(base));
  expect(result.current.when).toBe("09:00");
  expect(result.current.face.end).toEqual(result.current.face.start);
  expect(result.current.conflicts).toEqual([]);
  unmount();
});

it("still keeps a new end time and finds the clash it causes", () => {
  faces.splice(0, faces.length, busyFace());
  const { result, unmount } = renderHook(() =>
    useLetterView({ ...base, end: { kind: "instant", value: "20261226T103000Z" } }),
  );
  expect(result.current.face.end.epochMs).toBe(Date.UTC(2026, 11, 26, 10, 30));
  expect(result.current.conflicts).toHaveLength(1);
  unmount();
});
