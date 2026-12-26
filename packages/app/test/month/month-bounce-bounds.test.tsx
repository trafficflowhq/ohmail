/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { UIEvent } from "react";
import { useMonthRun } from "../../src/month/use-month-run.js";

const owner = {};

type Run = NonNullable<ReturnType<typeof useMonthRun>>;

function mount() {
  const view = renderHook(() => useMonthRun("2026-12-25", 0, owner));
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: 600 });
  act(() => {
    view.result.current?.scrollRef(el);
  });
  return { view, el };
}

function scroll(view: { result: { current: Run | null } }, el: HTMLDivElement, to: number) {
  el.scrollTop = to;
  act(() => {
    view.result.current?.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>);
  });
}

/** The heading and the weeks the reader is pointed at. */
function shown(run: Run) {
  return [run.month, run.visibleFirst, run.visibleLast, run.start, run.count];
}

afterEach(cleanup);

it("overshooting above the first week shows the same heading and weeks as resting at zero", () => {
  const { view, el } = mount();
  scroll(view, el, -150);
  const above = shown(view.result.current!);
  scroll(view, el, 0);
  expect(shown(view.result.current!)).toEqual(above);
});

it("overshooting below the last week shows the same heading and weeks as resting at the end", () => {
  const { view, el } = mount();
  const height = view.result.current!.height;
  scroll(view, el, height - 450);
  const below = shown(view.result.current!);
  scroll(view, el, height - 600);
  expect(shown(view.result.current!)).toEqual(below);
});

it("a small overshoot keeps the first visible week and the partial seventh week", () => {
  const { view, el } = mount();
  scroll(view, el, 50);
  const run = view.result.current!;
  expect(run.visibleFirst).toBe("2015-01-12");
  expect(run.visibleLast).toBe("2015-03-01");
});
