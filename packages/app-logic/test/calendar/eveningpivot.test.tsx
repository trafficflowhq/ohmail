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

function Hours({
  from,
  focusMinute,
  spanKey,
}: {
  from: number;
  focusMinute: number | null;
  spanKey: string;
}) {
  const hours = useHoursScroller({
    hours: { from, to: 1320 },
    hourDefault: 56,
    fixedHourHeight: true,
    room: "one",
    spanKey,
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
        if (el !== null) Object.defineProperty(el, "clientHeight", { configurable: true, get: () => 224 });
      }}
    />
  );
}

it("narrowing to one day keeps the focused hour in sight", () => {
  const view = render(<Hours from={420} focusMinute={1140} spanKey="2026-12-14" />);
  const el = view.getByTestId("hours");
  expect(el.scrollTop).toBe(1008);
  view.rerender(<Hours from={420} focusMinute={1140} spanKey="2026-12-16" />);
  expect(el.scrollTop).toBe(1008);
});

it("the person's own scroll stands while the span stays", () => {
  const view = render(<Hours from={420} focusMinute={1140} spanKey="2026-12-14" />);
  const el = view.getByTestId("hours");
  act(() => {
    el.scrollTop = 560;
  });
  view.rerender(<Hours from={420} focusMinute={1140} spanKey="2026-12-14" />);
  expect(el.scrollTop).toBe(560);
});
