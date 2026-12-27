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

function Hours({ blockTop }: { blockTop: number | null }) {
  const hours = useHoursScroller({
    hours: { from: 480, to: 1080 },
    hourDefault: 60,
    fixedHourHeight: true,
    room: "one",
    spanKey: "day",
    openId: "late",
    openTop: () => blockTop,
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

it("an open block measured only after load brings the hours to it once", () => {
  const view = render(<Hours blockTop={null} />);
  const el = view.getByTestId("hours");
  expect(el.scrollTop).toBe(480);
  view.rerender(<Hours blockTop={1200} />);
  expect(el.scrollTop).toBe(1140);
  act(() => {
    el.scrollTop = 760;
  });
  view.rerender(<Hours blockTop={1210} />);
  expect(el.scrollTop).toBe(760);
});

it("a scroll made while the block stands unmeasured is kept", () => {
  const view = render(<Hours blockTop={null} />);
  const el = view.getByTestId("hours");
  act(() => {
    el.scrollTop = 650;
  });
  view.rerender(<Hours blockTop={1200} />);
  expect(el.scrollTop).toBe(650);
});
