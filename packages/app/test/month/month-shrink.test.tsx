/** @vitest-environment jsdom */
import type { UIEvent } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMonthRun } from "../../src/month/use-month-run.js";

vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return { ...actual, motionReduced: () => true };
});

const owner = {};
/** Monday first, so the first week of a month can start in the month before it. */
const WEEK_START = 0;
const ANCHOR = "2026-11-30";
const ROW_MIN = "118px";
const FULL_HEIGHT = 708;
const SHORT_HEIGHT = 354;
const SEVEN_ROWS = 7 * 118;

let height = FULL_HEIGHT;
let resize: (() => void) | undefined;

beforeEach(() => {
  height = FULL_HEIGHT;
  resize = undefined;
  class Stub {
    constructor(callback: () => void) {
      resize = callback;
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Stub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const view = renderHook(() => useMonthRun(ANCHOR, WEEK_START, owner));
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { get: () => height });
  el.style.setProperty("--cal-month-week-min", ROW_MIN);
  act(() => {
    view.result.current?.scrollRef(el);
  });
  return { view, el };
}

/** The window loses half its rows, the way a collapsed or resized pane does. */
function shrink() {
  height = SHORT_HEIGHT;
  act(() => {
    resize?.();
  });
}

it("a shorter window still shows the week holding the picked day", () => {
  const { view, el } = mount();
  shrink();
  const run = view.result.current!;
  expect(run.visibleFirst).toBe("2026-11-16");
  expect(run.visibleLast).toBe("2026-12-06");
});

it("a deliberate scroll away stays where the reader put it", () => {
  const { view, el } = mount();
  act(() => {
    el.scrollTop -= SEVEN_ROWS;
    view.result.current?.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>);
  });
  const weekBefore = view.result.current!.visibleFirst;
  expect(weekBefore).toBe("2026-09-07");
  shrink();
  expect(view.result.current!.visibleFirst).toBe(weekBefore);
});

/* A long name takes a second line in a phone's head with larger text, and the weeks below give up that room. */
it("the month on screen keeps its name when the name itself makes the weeks lower", () => {
  const { view, el } = mount();
  const from = el.scrollTop;
  const names = new Set<string>();
  for (let moved = 0; moved <= SEVEN_ROWS; moved += 6) {
    act(() => {
      el.scrollTop = from + moved;
      view.result.current?.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>);
    });
    const { month } = view.result.current!;
    names.add(month);
    for (const room of [FULL_HEIGHT - 57, FULL_HEIGHT]) {
      height = room;
      act(() => resize?.());
      expect(view.result.current!.month, `${moved} px on, ${room} px high`).toBe(month);
    }
  }
  expect([...names]).toEqual(["2026-11", "2026-12", "2027-01"]);
});

it("a turned phone names the month most of the days left on screen belong to", () => {
  const { view, el } = mount();
  const from = el.scrollTop;
  act(() => {
    el.scrollTop = from + 7.6 * 118;
    view.result.current?.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>);
  });
  const upright = view.result.current!;
  expect(upright.visibleFirst).toBe("2026-12-14");
  expect(upright.month).toBe("2027-01");
  for (const [room, month] of [
    [2.2 * 118, "2026-12"],
    [FULL_HEIGHT, "2027-01"],
  ] as const) {
    height = room;
    act(() => resize?.());
    expect(view.result.current!.month, `${room} px high`).toBe(month);
  }
});
