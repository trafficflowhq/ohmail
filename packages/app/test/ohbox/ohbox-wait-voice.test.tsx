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

describe("a slow Ohbox wait speaks in its status", () => {
  it("keeps its status node and lets the loading words land inside it", () => {
    vi.useFakeTimers();
    ohbox({ settled: false });
    const waiting = screen.getByRole("status", { busy: true });
    expect(waiting.textContent).toBe("");
    act(() => {
      vi.advanceTimersByTime(600);
    });
    const spoke = screen.getByRole("status", { busy: false });
    expect(spoke).toBe(waiting);
    expect(spoke.isConnected).toBe(true);
    expect(spoke.textContent?.split("Loading your mail").length - 1).toBe(1);
  });

  it("keeps the quiet frame quiet on a quiet pull", () => {
    vi.useFakeTimers();
    ohbox(
      { settled: false },
      { side: { mail: { mailboxes: 1, screenerCandidate: false, arrived: 0, quietPull: true } } },
    );
    const waiting = screen.getByRole("status", { busy: true });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(waiting.textContent).toBe("");
    expect(waiting.isConnected).toBe(true);
  });
});
