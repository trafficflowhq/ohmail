/** @vitest-environment jsdom */
import { dayShort, type ShownOccurrence } from "@ohmail/app-logic/calendar";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLaterLetters } from "../../src/calendar/use-later-letters.js";

/**
 * A letter that moves the event across the new year must name the destination year, or the reader
 * reads "Sat 2 Jan" as this year's January. A move within a day says only the clock.
 */
const words = vi.hoisted(() => vi.fn());

vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({ stampOf: () => 1 }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, values?: { when?: string }) => values?.when ?? key,
  useLocale: () => "en",
  useTimeZone: () => "UTC",
}));
vi.mock("@ohmail/app-logic/calendar/invitations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/calendar/invitations")>()),
  laterWordsIn: () => words,
}));

afterEach(() => {
  cleanup();
  words.mockReset();
});

function sayMove(value: string): string | undefined {
  words.mockReturnValue({ letter: "l", cancelled: false, start: { kind: "instant", value } });
  const letter = renderHook(() => useLaterLetters(new Map())).result.current;
  const out = letter?.({
    calendar: { connectionId: "c" },
    record: {},
    key: "k",
    occurrence: { start: { kind: "instant", epochMs: Date.UTC(2026, 11, 26, 9) } },
  } as unknown as ShownOccurrence);
  return out?.text;
}

it("names the new year when a move crosses into it", () => {
  expect(sayMove("20270102T090000Z")).toBe(`${dayShort("2027-01-02", "en", "2026")}, 09:00`);
});

it("names the far year of a move a decade ahead", () => {
  expect(sayMove("20371226T090000Z")).toBe(`${dayShort("2037-12-26", "en", "2026")}, 09:00`);
});

it("says only the clock when the move stays on the day", () => {
  expect(sayMove("20261226T110000Z")).toBe("11:00");
});
