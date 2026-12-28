// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useHoursScroller } from "../../src/calendar/grid/index.js";

let height = 448;
let notify: (() => void) | null = null;
beforeEach(() => {
  notify = null;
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const drawn: ({ from: number; to: number } | null)[] = [];

function Hours() {
  const hours = useHoursScroller({
    hours: { from: 420, to: 1320 },
    hourDefault: 56,
    fixedHourHeight: true,
    room: "one",
    spanKey: "day",
    focusMinute: 720,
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
        if (el !== null) Object.defineProperty(el, "clientHeight", { configurable: true, get: () => height });
      }}
    />
  );
}

it("a shorter sheet brings the focused hour back into view", () => {
  height = 448;
  const view = render(<Hours />);
  const el = view.getByTestId("hours");
  // The hours stand at their first hour; noon is inside the tall sheet already.
  expect(el.scrollTop).toBe(392);
  expect(drawn.at(-1)).toEqual({ from: 420, to: 900 });
  height = 224;
  act(() => notify!());
  // The short sheet now ends before noon, so the hours move to keep it in sight.
  expect(el.scrollTop).toBe(616);
  expect(drawn.at(-1)).toEqual({ from: 660, to: 900 });
});

it("a manual scroll that left the focused hour out of view stands", () => {
  height = 448;
  const view = render(<Hours />);
  const el = view.getByTestId("hours");
  act(() => {
    el.scrollTop = 56;
    el.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  expect(el.scrollTop).toBe(56);
  expect(drawn.at(-1)).toEqual({ from: 60, to: 540 });
  height = 224;
  act(() => notify!());
  // The person put noon out of sight on purpose; the resize does not bring it back.
  expect(el.scrollTop).toBe(56);
});

it("a sheet of one hour shows the focused hour itself", () => {
  height = 448;
  const view = render(<Hours />);
  height = 56;
  act(() => notify!());
  expect(view.getByTestId("hours").scrollTop).toBe(672);
});
