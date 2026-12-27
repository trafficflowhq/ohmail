// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHoursScroller } from "../../src/calendar/grid/index.js";

let height = 420;
let heightOf: ((hourPx: number) => number) | null = null;
let notify: (() => void) | null = null;
class Observer {
  constructor(callback: () => void) {
    notify = callback;
  }
  observe() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", Observer);
  height = 420;
  heightOf = null;
  notify = null;
  drawn.length = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const drawn: ({ from: number; to: number } | null)[] = [];

function Hours({ fixed }: { readonly fixed?: boolean }) {
  const hours = useHoursScroller({
    hours: { from: 0, to: 1440 },
    hourDefault: 28,
    fixedHourHeight: fixed,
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
          Object.defineProperty(el, "clientHeight", {
            configurable: true,
            get: () => heightOf?.(hours.hourPx) ?? height,
          });
      }}
    />
  );
}

it("settles where the grid's own height follows its hours", () => {
  // The browser's layout: taller hours make a shorter room, and the shorter room asks for lower hours.
  heightOf = (hourPx) => (hourPx > 38 ? 900 : 1000);
  const el = render(<Hours />).getByTestId("hours");
  expect(el.isConnected, "the grid drew without end and was taken down").toBe(true);
  const settled = drawn.length;
  act(() => notify?.());
  act(() => notify?.());
  expect(drawn.length - settled, "one measurement, at most one new height").toBeLessThanOrEqual(2);
});

it("an unchanged measurement adds no draw for a fixed grid", () => {
  const el = render(<Hours fixed />).getByTestId("hours");
  expect(drawn.at(-1)).toEqual({ from: 0, to: 900 });
  const before = drawn.length;
  expect(notify, "nothing observes the grid").not.toBeNull();
  act(() => notify!());
  expect(drawn).toHaveLength(before);
  expect(el.scrollTop).toBe(0);
});
