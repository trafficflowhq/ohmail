/** @vitest-environment jsdom */
/**
 * THE MARGIN STOPS AT THE SPAN: the expansion runs a day past the last day for the reader's zone, so the list
 * may carry a start beyond it. The card's list shows only days inside the span; when nothing crosses, the very
 * same list comes back unchanged.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useOccurrencesAhead } from "../src/calmail/use-occurrences.js";
import { NONE } from "../src/host/index.js";

const world = vi.hoisted(() => ({
  shown: [{ day: "2027-03-02" }, { day: "2027-03-03" }] as unknown[],
}));

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  return {
    ...real,
    occurrencesIn: vi.fn(() => ({
      shown: world.shown,
      hiddenBusy: [],
      capped: false,
    })),
  };
});

const mockPort = { subscribe: () => () => undefined, version: () => 0, events: () => [] };
const mockEngine = { store: { entries: () => [] } };

vi.mock("../src/frame/commands.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: () => ({ host: { wires: { calendar: mockPort }, engine: mockEngine } }),
  };
});

vi.mock("../src/frame/minute-clock.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/frame/minute-clock.js")>();
  return { ...real, useNow: () => Date.UTC(2027, 0, 1, 9) };
});

vi.mock("../src/text/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/text/index.js")>();
  return { ...real, useTimeZone: () => "Europe/Zurich" };
});

afterEach(() => cleanup());

it("keeps only the starts within the days the span covers", () => {
  const { result } = renderHook(() => useOccurrencesAhead(60));
  expect(result.current?.shown.map((o) => o.day)).toEqual(["2027-03-02"]);
});

it("hands back the very same list when nothing crosses the last day", () => {
  const { result, rerender } = renderHook(({ span }: { span: number }) => useOccurrencesAhead(span), {
    initialProps: { span: 60 },
  });
  expect(result.current?.shown.map((o) => o.day)).toEqual(["2027-03-02"]);
  rerender({ span: 61 });
  expect(result.current?.shown).toBe(world.shown);
});
