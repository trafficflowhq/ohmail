/** @vitest-environment jsdom */
/**
 * A refusal that appears on a running page: its words are kept from a screen reader until the line has stood
 * for two frames, while the action stays reachable; an alert says its words at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { RefusalLine } from "../src/base/Feedback/RefusalLine.js";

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

describe("a refusal line that arrives", () => {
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

  it("holds a status's words for two frames, the action reachable all the while, and says new words at once", () => {
    const press = vi.fn();
    const view = render(<RefusalLine way={{ label: "Close", onPress: press }}>Offline</RefusalLine>);
    const status = view.container.querySelector<HTMLElement>('[role="status"]')!;
    const say = () => status.querySelector<HTMLElement>(".oh-refusal-say")!;

    expect(say().getAttribute("aria-hidden")).toBe("true");
    expect(view.getByRole("button", { name: "Close" }).tagName).toBe("BUTTON");

    oneFrame();
    expect(say().getAttribute("aria-hidden")).toBe("true");

    oneFrame();
    expect(say().hasAttribute("aria-hidden")).toBe(false);
    expect(view.getByRole("button", { name: "Close" }).tagName).toBe("BUTTON");

    view.rerender(<RefusalLine way={{ label: "Close", onPress: press }}>Unavailable</RefusalLine>);
    expect(say().textContent).toBe("Unavailable");
    expect(say().hasAttribute("aria-hidden")).toBe(false);
  });

  it("keeps an alert's words and focus target from the first moment", () => {
    const view = render(<RefusalLine alert>Offline</RefusalLine>);
    const alert = view.container.querySelector<HTMLElement>('[role="alert"]')!;
    const say = alert.querySelector<HTMLElement>(".oh-refusal-say")!;

    expect(alert.getAttribute("tabindex")).toBe("-1");
    expect(say.hasAttribute("aria-hidden")).toBe(false);
    expect(say.textContent).toBe("Offline");
  });
});
