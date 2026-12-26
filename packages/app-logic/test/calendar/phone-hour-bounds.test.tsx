// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { outOfSight, useHoursScroller } from "../../src/calendar/grid/index.js";

let height = 448;
let notify: (() => void) | null = null;
vi.stubGlobal(
  "ResizeObserver",
  class {
    constructor(callback: () => void) {
      notify = callback;
    }
    observe() {}
    disconnect() {}
  },
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("a taller grid counts the hours below into view without a scroll", () => {
  const drawn: ({ from: number; to: number } | null)[] = [];
  function Hours() {
    const hours = useHoursScroller({
      hours: { from: 0, to: 1440 },
      hourDefault: 56,
      fixedHourHeight: true,
      room: "one",
      spanKey: "day",
      openId: null,
      openTop: () => null,
    });
    drawn.push(hours.inView);
    return (
      <div
        data-testid="hours"
        onScroll={hours.onScroll}
        ref={(el) => {
          hours.ref.current = el;
          if (el !== null)
            Object.defineProperty(el, "clientHeight", { configurable: true, get: () => height });
        }}
      />
    );
  }
  const el = render(<Hours />).getByTestId("hours");
  // Mount reads the room the same way a scroll does: eight hours at the fixed height.
  expect(drawn.at(-1)).toEqual({ from: 0, to: 480 });
  act(() => {
    el.scrollTop = 56;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(drawn.at(-1)).toEqual({ from: 60, to: 540 });
  height = 616;
  act(() => notify?.());
  expect(drawn.at(-1)).toEqual({ from: 60, to: 720 });
  expect(el.scrollTop).toBe(56);
  // A meeting from a quarter past nine now stands within the counted hours.
  const meeting = [{ from: 540, to: 600 }] as unknown as Parameters<typeof outOfSight>[0];
  expect(outOfSight(meeting, { from: 60, to: 540 }, 15).below).toHaveLength(1);
  expect(outOfSight(meeting, drawn.at(-1)!, 15).below).toHaveLength(0);
});
