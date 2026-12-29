/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { BootStatus } from "../src/BootStatus.js";

/* Frames are queued, not run: one batch is flushed per act, so the test decides how long the region stands. */
type Frame = (time: number) => void;
let frames: Frame[] = [];

async function flushFrames(): Promise<void> {
  await act(async () => {
    const batch = frames;
    frames = [];
    for (const cb of batch) cb(0);
  });
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: Frame) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the first opening sentence", () => {
  it("stands in the DOM at once and stays hidden from a reader until two frames have passed", async () => {
    const { container } = render(<BootStatus sentence="Opening" />);
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent, "the sentence is not in the DOM at mount").toBe("Opening");
    const say = status?.querySelector("b");
    expect(say?.getAttribute("aria-hidden"), "no hold on mount").toBe("true");

    await flushFrames();
    expect(say?.getAttribute("aria-hidden"), "released after one frame").toBe("true");

    await flushFrames();
    expect(say?.getAttribute("aria-hidden"), "still held after two frames").toBeNull();
    expect(status?.textContent, "the sentence left with the hold").toBe("Opening");
  });

  it("says a later sentence by the change itself — no further hold", async () => {
    const { container, rerender } = render(<BootStatus sentence="Opening" />);
    await flushFrames();
    await flushFrames();
    const status = container.querySelector('[role="status"]');

    rerender(<BootStatus sentence="Checking" />);
    expect(status?.textContent, "the new sentence is not there").toBe("Checking");
    expect(status?.querySelector("b")?.getAttribute("aria-hidden"), "a held new sentence").toBeNull();
  });
});