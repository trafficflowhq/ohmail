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

/** Whether this element or one of its ancestors is kept from a screen reader. */
function isHeld(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.getAttribute("aria-hidden") === "true") return true;
  }
  return false;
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

describe("a list verdict that arrives on a running page", () => {
  it("holds a new verdict's words from the reader until the region has stood two frames", () => {
    const frames = queueFrames();
    const { rerender } = render(<ListLine said>Nothing matches</ListLine>);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Nothing matches");
    expect(isHeld(screen.getByText("Nothing matches"))).toBe(true);
    flush(frames);
    flush(frames);
    expect(isHeld(screen.getByText("Nothing matches"))).toBe(false);
    /* The region already stood: words that change now are the reader's from the start. */
    rerender(<ListLine said>No more</ListLine>);
    expect(isHeld(screen.getByText("No more"))).toBe(false);
  });

  it("keeps the refusal's press available at once while its words are held, and plain fine print as it is", () => {
    const frames = queueFrames();
    render(
      <ListLine warn act={{ label: "Retry", onPress: () => {} }}>
        Failed
      </ListLine>,
    );
    expect(isHeld(screen.getByRole("button", { name: "Retry" }))).toBe(false);
    expect(isHeld(screen.getByText("Failed"))).toBe(true);
    cleanup();
    render(<ListLine fine>That is everything on this list.</ListLine>);
    expect(screen.getByText("That is everything on this list.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(isHeld(screen.getByText("That is everything on this list."))).toBe(false);
  });
});
