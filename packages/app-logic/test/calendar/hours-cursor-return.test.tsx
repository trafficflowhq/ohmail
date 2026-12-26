// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useHoursScroller } from "../../src/calendar/grid/index.js";

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Hours({ from, focusMinute }: { from: number; focusMinute: number | null }) {
  const hours = useHoursScroller({
    hours: { from, to: 1320 },
    hourDefault: 60,
    fixedHourHeight: true,
    room: "one",
    spanKey: "day",
    focusMinute,
    openId: null,
    openTop: () => null,
  });
  return (
    <div
      data-testid="hours"
      onScroll={hours.onScroll}
      ref={(el) => {
        hours.ref.current = el;
        if (el !== null) Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 240 });
      }}
    />
  );
}

it("a later starting hour keeps the focused minute in view", () => {
  const view = render(<Hours from={420} focusMinute={540} />);
  const el = view.getByTestId("hours");
  expect(el.scrollTop).toBe(420);
  view.rerender(<Hours from={720} focusMinute={540} />);
  expect(el.scrollTop).toBe(480);
  // The person's own scroll stands when nothing about the placement changed.
  act(() => {
    el.scrollTop = 630;
  });
  view.rerender(<Hours from={720} focusMinute={540} />);
  expect(el.scrollTop).toBe(630);
});

it("without a focused minute a later starting hour still stands on its first hour", () => {
  const view = render(<Hours from={420} focusMinute={null} />);
  const el = view.getByTestId("hours");
  expect(el.scrollTop).toBe(420);
  view.rerender(<Hours from={720} focusMinute={null} />);
  expect(el.scrollTop).toBe(720);
});
