/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANNOUNCE_MS, useGatedWords } from "../../src/frame/connection.js";

/** The wait is measured on the clock that never steps back, so the test moves that one too. */
const CLOCKS = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] as const;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function firstSync() {
  return renderHook(({ say, done }) => useGatedWords(say, done / 100), {
    initialProps: { say: null as string | null, done: 0 },
  });
}

describe("the first sync's sentence at each fifth of the way", () => {
  it("speaks the new line the moment the eight seconds passed, in English and German", () => {
    vi.useFakeTimers({ toFake: [...CLOCKS] });
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    expect(result.current).toBe("10 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "15 percent", done: 15 });
    expect(result.current).toBe("15 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "25 percent", done: 25 });
    expect(result.current).toBe("25 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "30 percent", done: 30 });
    expect(result.current).toBe("30 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "55 percent", done: 55 });
    expect(result.current).toBe("55 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "60 percent", done: 60 });
    expect(result.current).toBe("60 percent");

    const german = firstSync();
    german.rerender({ say: "10 Prozent", done: 10 });
    expect(german.result.current).toBe("10 Prozent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    german.rerender({ say: "15 Prozent", done: 15 });
    expect(german.result.current).toBe("15 Prozent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    german.rerender({ say: "55 Prozent", done: 55 });
    expect(german.result.current).toBe("55 Prozent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    german.rerender({ say: "60 Prozent", done: 60 });
    expect(german.result.current).toBe("60 Prozent");
  });

  it("stays quiet while the import is inside the same fifth", () => {
    vi.useFakeTimers({ toFake: [...CLOCKS] });
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    expect(result.current).toBe("10 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: "14 percent", done: 14 });
    expect(result.current).toBe("10 percent");
  });

  it("lets a new fifth in after the eight seconds, not before", () => {
    vi.useFakeTimers({ toFake: [...CLOCKS] });
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    act(() => vi.advanceTimersByTime(1_000));
    rerender({ say: "15 percent", done: 15 });
    expect(result.current).toBe("10 percent");
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1_000 - 1));
    expect(result.current).toBe("10 percent");
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe("15 percent");
  });

  it("clears the gate when the line goes quiet", () => {
    vi.useFakeTimers({ toFake: [...CLOCKS] });
    const { result, rerender } = firstSync();
    rerender({ say: "10 percent", done: 10 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
    rerender({ say: null, done: 15 });
    expect(result.current).toBe(null);
    rerender({ say: "15 percent", done: 15 });
    expect(result.current).toBe("15 percent");
  });
});
