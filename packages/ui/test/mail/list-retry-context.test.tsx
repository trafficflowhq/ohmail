/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListLine } from "../../src/mail/Lists/ListLine.js";

type Frame = (time: number) => void;

/** Queue animation frames instead of drawing them, so a test decides when each frame happens. */
function queueFrames(): Frame[] {
  const queue: Frame[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: Frame) => {
    queue.push(cb);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return queue;
}

/** Draw the queued frames once; a frame that queued the next leaves it for the next flush. */
function flush(queue: Frame[]) {
  const batch = [...queue];
  queue.length = 0;
  act(() => {
    for (const frame of batch) frame(0);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a list verdict with a press says what it retries", () => {
  it("describes the try-again button with the line's own sentence once the region has stood", () => {
    const retry = vi.fn();
    const frames = queueFrames();
    render(
      <ListLine said act={{ label: "Try again", onPress: retry }}>
        Your server did not answer — showing the recent mail this device holds.
      </ListLine>,
    );
    const button = screen.getByRole("button", { name: "Try again" });
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    flush(frames);
    flush(frames);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(
      screen.getByRole("button", {
        name: "Try again",
        description: "Your server did not answer — showing the recent mail this device holds.",
      }),
    ).toBe(button);
  });

  it("leaves no description when the words only repeat the label", () => {
    const frames = queueFrames();
    const { rerender } = render(
      <ListLine said act={{ label: "Try again", onPress: () => {} }}>
        Failed
      </ListLine>,
    );
    flush(frames);
    flush(frames);
    rerender(
      <ListLine said act={{ label: "Try again", onPress: () => {} }}>
        Try again
      </ListLine>,
    );
    const button = screen.getByRole("button", { name: "Try again" });
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });
});
