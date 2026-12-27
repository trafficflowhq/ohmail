/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ohbox } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

beforeEach(wideWindow);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a settled Ohbox finishes its wait in the same status", () => {
  it("keeps the status node and moves the words from loading to the settled sentence", () => {
    vi.useFakeTimers();
    const world = ohbox({ settled: false });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    const spoken = screen.getByRole("status", { busy: false });
    expect(spoken.textContent?.includes("Loading your mail")).toBe(true);
    world.again({ settled: true });
    const settled = screen.getByRole("status");
    expect(settled).toBe(spoken);
    expect(settled.isConnected).toBe(true);
    expect(settled.getAttribute("aria-busy")).toBe("false");
    const text = settled.textContent ?? "";
    expect(text.split("Nothing in your Ohbox").length - 1).toBe(1);
    expect(text.includes("Loading your mail")).toBe(false);
  });

  it("before the grace passes, the status is busy and says nothing settled", () => {
    vi.useFakeTimers();
    ohbox({ settled: false });
    const waiting = screen.getByRole("status", { busy: true });
    expect(waiting.textContent?.includes("Nothing in your Ohbox")).toBe(false);
  });
});
