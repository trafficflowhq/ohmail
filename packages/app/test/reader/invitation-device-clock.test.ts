/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { useLetterView } from "../../src/reader/invitation-letter-view.js";

const { device } = vi.hoisted(() => ({ device: { zone: "UTC" } }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { engine: { store: {} } } }),
  useCalendarInvitation: () => ({ destination: {} }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => device.zone,
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/where.js", () => ({
  useSources: () => ({ events: [], calendars: [], connections: new Map() }),
  useSettings: () => ({}),
  useFaces: () => ({ events: [], hiddenBusy: [] }),
}));
vi.mock("../../src/reader/invitation-standing.js", () => ({ useStanding: () => ({ cancelled: false }) }));
vi.mock("../../src/reader/use-today.js", () => ({ useToday: () => "2026-12-28" }));
vi.mock("../../src/calendar/event-draft.js", () => ({ draftCalendars: () => [] }));
vi.mock("@ohmail/app-logic/screener", () => ({ senderCheckFact: () => null }));
vi.mock("../../src/invitations/AnswerChoices.js", () => ({ isAnswer: () => false }));

const props = {
  port: "none",
  message: { id: "m" },
  invitation: { method: "REQUEST", sequence: 0, recurrenceId: "", answer: null },
  title: "Meet",
  start: { kind: "instant", value: "20261228T201500Z" },
  end: { kind: "instant", value: "20261228T211500Z" },
} as unknown as Parameters<typeof useLetterView>[0];

const realZoneOptions = new Intl.DateTimeFormat().resolvedOptions();

it("shows the day and clock of the invitation, and follows the device to a fixed offset zone", () => {
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockImplementation(
      () => ({ ...realZoneOptions, timeZone: device.zone }) as Intl.ResolvedDateTimeFormatOptions,
    );
  try {
    const { result, rerender, unmount } = renderHook(() => useLetterView(props));
    expect(result.current.face?.ref.day).toBe("2026-12-28");
    expect(result.current.compactWhen).toBe("20:15");

    device.zone = "+05:30";
    rerender();
    expect(result.current.face?.ref.day).toBe("2026-12-29");
    expect(result.current.compactWhen).toBe("01:45");
    unmount();
  } finally {
    spy.mockRestore();
    readerZones();
  }
});
