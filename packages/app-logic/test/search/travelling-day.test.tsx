/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NONE_PRESSED } from "../../src/search/facets.js";
import { NO_NARROWING, useQuestion, type SearchNarrowing } from "../../src/search/question.js";

const sim = vi.hoisted(() => ({ zone: "Europe/Zurich" }));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, platformZone: () => sim.zone };
});

vi.mock("../../src/search/dates.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/search/dates.js")>();
  return {
    ...actual,
    dayBounds: (day: string) =>
      day !== "2026-07-01"
        ? null
        : sim.zone === "Europe/Zurich"
          ? { first: "2026-06-30T22:00:00.000Z", last: "2026-07-01T21:59:59.999Z" }
          : { first: "2026-07-01T04:00:00.000Z", last: "2026-07-02T03:59:59.999Z" },
  };
});

const initial = (): SearchNarrowing => ({
  ...NO_NARROWING,
  unread: true,
  date: { from: "2026-07-01", to: "2026-07-01" },
});

it("keeps the chosen local day after the window wakes in a new zone", () => {
  sim.zone = "Europe/Zurich";
  const { result, unmount } = renderHook(() => useQuestion("people", NONE_PRESSED, initial));
  expect(result.current.storeFilters).toEqual({
    dateFrom: "2026-06-30T22:00:00.000Z",
    dateTo: "2026-07-01T21:59:59.999Z",
    unread: true,
  });
  const kept = result.current.narrowing;
  const day = result.current.model.date;
  sim.zone = "America/New_York";
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current.narrowing).not.toBe(kept);
  expect(result.current.model.date).toBe(day);
  expect(result.current.storeFilters).toEqual({
    dateFrom: "2026-07-01T04:00:00.000Z",
    dateTo: "2026-07-02T03:59:59.999Z",
    unread: true,
  });
  unmount();
});

it("holds the same filters when the window wakes in an unchanged zone", () => {
  sim.zone = "America/New_York";
  const { result, unmount } = renderHook(() => useQuestion("people", NONE_PRESSED, initial));
  const held = result.current.storeFilters;
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current.storeFilters).toBe(held);
  unmount();
});
