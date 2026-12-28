/** @vitest-environment jsdom */
/**
 * When focus reached the action before the two frames passed, the button's description already told the
 * sentence: the status must not say the same words a second time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RefusalLine } from "../../src/base/Feedback/RefusalLine.js";

const queued = new Map<number, FrameRequestCallback>();
let nextHandle = 0;

/** Runs the one queued frame, as the browser would hand it a numeric time. */
function oneFrame(): void {
  const first = queued.keys().next();
  if (first.done) throw new Error("no frame is queued");
  const run = queued.get(first.value);
  queued.delete(first.value);
  act(() => run?.(16));
}

const retry = { label: "Retry", onPress: () => {} };

describe("focus on the retry before the words arrive", () => {
  beforeEach(() => {
    queued.clear();
    nextHandle = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      nextHandle += 1;
      queued.set(nextHandle, cb);
      return nextHandle;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      queued.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("a status whose sentence the focused action already described stays quiet", () => {
    render(<RefusalLine way={retry}>Older mail unavailable</RefusalLine>);
    const button = screen.getByRole("button", {
      name: "Retry",
      description: "Older mail unavailable",
    });
    act(() => button.focus());
    const status = () => document.querySelector<HTMLElement>('[role="status"]')!;
    const say = () => status().querySelector<HTMLElement>(".oh-refusal-say")!;

    expect(status().getAttribute("aria-live")).toBe("off");
    oneFrame();
    expect(status().getAttribute("aria-live")).toBe("off");
    expect(say().getAttribute("aria-hidden")).toBe("true");
    oneFrame();
    expect(status().getAttribute("aria-live")).toBe("off");
    expect(say().hasAttribute("aria-hidden")).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("new words after that focus are said again by the status", () => {
    const view = render(<RefusalLine way={retry}>Older mail unavailable</RefusalLine>);
    const button = document.querySelector<HTMLButtonElement>("button")!;
    act(() => button.focus());
    const status = document.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.getAttribute("aria-live")).toBe("off");
    view.rerender(<RefusalLine way={retry}>Calendar unavailable</RefusalLine>);
    expect(status.getAttribute("aria-live")).toBe(null);
    view.rerender(<RefusalLine way={retry}>Older mail unavailable</RefusalLine>);
    expect(status.getAttribute("aria-live")).toBe(null);
  });

  it("a status no one focused keeps saying its words through the frames", () => {
    render(<RefusalLine way={retry}>Older mail unavailable</RefusalLine>);
    const status = document.querySelector<HTMLElement>('[role="status"]')!;
    const say = status.querySelector<HTMLElement>(".oh-refusal-say")!;

    expect(status.getAttribute("aria-live")).toBe(null);
    oneFrame();
    expect(status.getAttribute("aria-live")).toBe(null);
    expect(say.getAttribute("aria-hidden")).toBe("true");
    oneFrame();
    expect(status.getAttribute("aria-live")).toBe(null);
    expect(say.hasAttribute("aria-hidden")).toBe(false);
  });
});
