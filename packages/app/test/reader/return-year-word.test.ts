/** @vitest-environment jsdom */
/**
 * What the line after a press says when a letter comes back: the night of New Year's Eve in Zurich must name the
 * new year in both languages, and while the letter still comes back in this year the day-and-clock form stays.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useWhenLabel } from "../../src/reader/actions/use-verbs.js";

vi.mock("../../src/text/index.js", async (load) => {
  const real = await load<typeof import("../../src/text/index.js")>();
  return { ...real, useTimeZone: () => "Europe/Zurich" };
});

const NIGHT_OF_THE_YEAR = "2026-12-31T23:15:00.000Z";
const DECEMBER_EVENING = "2026-12-31T22:15:00.000Z";

function labelFor(locale: "en" | "de", iso: string): string {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-26T12:00:00.000Z"));
    const { result } = renderHook(() => useWhenLabel(locale));
    return result.current(iso);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
}

it("names the new year when the letter comes back in it, in both languages", () => {
  for (const locale of ["en", "de"] as const) {
    const label = labelFor(locale, NIGHT_OF_THE_YEAR);
    expect(label).toContain("2027");
    expect(label).toContain("00:15");
  }
});

it("keeps the day-and-clock form while the letter comes back in the same year", () => {
  expect(labelFor("en", DECEMBER_EVENING)).toBe("Thu 31 Dec, 23:15");
  const german = labelFor("de", DECEMBER_EVENING);
  expect(german).toContain("23:15");
  expect(german).not.toContain("2026");
});
