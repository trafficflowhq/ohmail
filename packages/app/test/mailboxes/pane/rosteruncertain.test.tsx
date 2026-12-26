/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_MS } from "@ohmail/app-logic/mailboxes/pane/rows";
import { M, NOW, drawPane, fakePane, ok, refusal } from "./support.js";

/**
 * A failed refresh over an empty list is not "none yet": the refusal says why, and when the next read answers
 * the empty note comes back.
 */
const settle = (): Promise<void> => act(async () => {});
const tick = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const ALLOWED = ok({ emailVerified: true, access: null });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a failed read over an empty list", () => {
  it("says the refusal instead of 'none yet', then returns to it when a read answers", async () => {
    const down = {
      ok: false as const,
      refusal: refusal("unavailable", {}, 503, "Read failed"),
    };
    const pane = fakePane({ list: [ok([]), down, ok([])], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    expect(screen.getByText(M.noneYet)).toBeTruthy();

    await tick(TICK_MS);
    expect(screen.getByText("Read failed")).toBeTruthy();
    expect(screen.queryByText(M.noneYet)).toBeNull();

    await tick(TICK_MS);
    expect(screen.getByText(M.noneYet)).toBeTruthy();
    expect(screen.queryByText("Read failed")).toBeNull();
  });
});
