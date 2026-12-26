/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useJunkStamp } from "../../src/screener/list/Junk.js";

vi.mock("@ohmail/app-logic/reader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/reader")>();
  return { ...actual, readerZone: () => "UTC" };
});
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (key: string, params?: { time?: string }) =>
    key === "place.yesterday" ? `Yesterday ${params?.time ?? ""}` : "",
}));

type Item = Parameters<ReturnType<typeof useJunkStamp>>[0];
const item = (date: string | null): Item => ({ date }) as Item;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T23:59:40Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("a row left past midnight says Yesterday without another redraw", () => {
  const { result } = renderHook(() => useJunkStamp()(item("2026-01-01T16:30:00Z")));
  expect(result.current.short).toBe("16:30");
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(result.current.short).toBe("Yesterday 16:30");
  expect(result.current.when).toBe("Yesterday 16:30");
});

it("a letter without a date stays empty across the day change", () => {
  const { result } = renderHook(() => useJunkStamp()(item(null)));
  expect(result.current.short).toBe("");
  expect(result.current.when).toBe("");
  act(() => {
    vi.advanceTimersByTime(60000);
  });
  expect(result.current.short).toBe("");
  expect(result.current.when).toBe("");
});
