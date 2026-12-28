/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListHead } from "../../src/mail/Lists/ListHead.js";

// The viewport width the test sets, and every observation the ResizeObserver stub holds.
let width = 600;
let fires: (() => void)[] = [];

class StubResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe() {
    fires.push(this.callback);
  }
  disconnect() {}
}

beforeEach(() => {
  width = 600;
  fires = [];
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

/** A strip that scrolls, with the pressed year at 450 to 510 in the run's own coordinates. */
function mountStrip(): HTMLElement {
  const view = render(
    <ListHead
      title="History"
      below={
        <button type="button" aria-pressed="true">
          2020
        </button>
      }
    />,
  );
  const run = view.container.querySelector<HTMLElement>(".oh-listhead-run");
  if (!run) throw new Error("no run line");
  Object.defineProperty(run, "clientWidth", { get: () => width });
  Object.defineProperty(run, "scrollWidth", { get: () => 600 });
  const on = run.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (!on) throw new Error("no pressed year");
  Object.defineProperty(on, "getBoundingClientRect", {
    value: () => ({
      left: 450 - run.scrollLeft,
      right: 510 - run.scrollLeft,
      top: 0,
      bottom: 24,
      width: 60,
      height: 24,
      x: 450 - run.scrollLeft,
      y: 0,
    }),
  });
  return run;
}

function measure(): void {
  for (const fire of fires) fire();
}

describe("when the history head's year line narrows", () => {
  it("keeps the chosen year in reach when the strip narrows", () => {
    const run = mountStrip();
    act(() => {
      width = 600;
      measure();
    });
    act(() => {
      width = 300;
      measure();
    });
    expect(run.scrollLeft).toBe(234);
    expect(run.hasAttribute("data-less")).toBe(true);
  });

  it("stays put on a scroll and another callback at the same width", () => {
    const run = mountStrip();
    act(() => {
      width = 600;
      measure();
    });
    act(() => {
      width = 300;
      measure();
    });
    act(() => {
      run.scrollLeft = 0;
      run.dispatchEvent(new Event("scroll"));
      measure();
    });
    expect(run.scrollLeft).toBe(0);
    expect(run.hasAttribute("data-more")).toBe(true);
    expect(run.hasAttribute("data-less")).toBe(false);
  });
});
