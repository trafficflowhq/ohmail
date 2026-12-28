/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { UIEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useMonthRun } from "../../src/month/use-month-run.js";

vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return { ...actual, motionReduced: () => true };
});

const owner = {};
/** Monday first, so the first week of a month can start in the month before it. */
const WEEK_START = 0;
const FIRST_ANCHOR = "2026-10-01";
/** Barely more than one tall row of room: a very short window into the month. */
const HEIGHT = 160;
const ROW_MIN = "118px";

type Run = NonNullable<ReturnType<typeof useMonthRun>>;

function mount() {
  const view = renderHook(({ anchor }: { anchor: string }) => useMonthRun(anchor, WEEK_START, owner), {
    initialProps: { anchor: FIRST_ANCHOR },
  });
  const el = document.createElement("div");
  Object.defineProperty(el, "clientHeight", { value: HEIGHT });
  el.style.setProperty("--cal-month-week-min", ROW_MIN);
  act(() => {
    view.result.current?.scrollRef(el);
  });
  return { view, el };
}

afterEach(cleanup);

it("a jump to the next month reports that month once the landing settles", () => {
  const { view } = mount();
  act(() => {
    view.result.current?.jump("2026-11-01");
  });
  act(() => {
    view.rerender({ anchor: "2026-11-01" });
  });
  const run = view.result.current as Run;
  expect(run.visibleFirst).toBe("2026-10-26");
  expect(run.visibleLast).toBe("2026-11-08");
  expect(run.month).toBe("2026-11");
});

it("free scrolling back out of the landing reports the month below", () => {
  const { view, el } = mount();
  act(() => {
    view.result.current?.jump("2026-11-01");
  });
  act(() => {
    view.rerender({ anchor: "2026-11-01" });
  });
  el.scrollTop -= 118;
  act(() => {
    view.result.current?.onScroll({ currentTarget: el } as unknown as UIEvent<HTMLDivElement>);
  });
  const run = view.result.current as Run;
  expect(run.visibleFirst).toBe("2026-10-19");
  expect(run.month).toBe("2026-10");
});
