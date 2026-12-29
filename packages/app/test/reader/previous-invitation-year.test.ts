/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";

const { faces, locale } = vi.hoisted(() => ({
  faces: [] as CalendarEventFace[],
  locale: { value: "en" },
}));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: {} } } }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => locale.value,
  useTimeZone: () => "Europe/Zurich",
  useText: () => (key: string, args?: { day?: string; time?: string }) =>
    key === "atTime" ? `${args?.day}, ${args?.time}` : key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: new Map() }),
  useSettings: () => ({}),
  useFaces: () => ({ events: faces, hiddenBusy: [] }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("../../src/reader/use-today.js", () => ({ useToday: () => "2026-12-28" }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));

type Props = Parameters<typeof useLetterView>[0];

function propsWith(previous: unknown): Props {
  return {
    port: "none",
    message: { id: "m" },
    invitation: { method: "REQUEST", sequence: 1, recurrenceId: "", answer: null, previous },
    title: "New",
    start: { kind: "instant", value: "20270112T090000Z" },
    end: { kind: "instant", value: "20270112T100000Z" },
  } as unknown as Props;
}

it.each(["en", "de"])("shows the year of the crossed-out start in %s", (language) => {
  locale.value = language;
  const { result, unmount } = renderHook(() =>
    useLetterView(propsWith({ start: "20270111T090000Z", startsAt: "2027-01-11T09:00:00Z" })),
  );
  expect(result.current.previous).toContain("2027");
  expect(result.current.previous).toContain("10:00");
  expect(result.current.when).toContain("2027");
  unmount();
});

it("stays silent when the previous start is the new one", () => {
  const { result, unmount } = renderHook(() =>
    useLetterView(propsWith({ start: "20270112T090000Z", startsAt: "2027-01-12T09:00:00Z" })),
  );
  expect(result.current.previous).toBeNull();
  expect(result.current.when).toContain("2027");
  unmount();
});
