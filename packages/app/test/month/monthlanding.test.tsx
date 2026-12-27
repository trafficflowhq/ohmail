/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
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
/** Three rows of room with a tall row: a short window into the month. */
const HEIGHT = 354;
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

/** Jump the way a rail or date menu does, then let the route settle on the new day. */
function pick(view: { rerender: (props: { anchor: string }) => void }, day: string) {
  act(() => {
    view.result.current?.jump(day);
  });
  act(() => {
    view.rerender({ anchor: day });
  });
}

afterEach(cleanup);

it("a short window brings the picked day of a far month into view", () => {
  const { view } = mount();
  pick(view, "2026-11-30");
  const run = view.result.current!;
  expect(run.visibleFirst).toBe("2026-11-16");
  expect(run.visibleLast).toBe("2026-12-06");
});

it("a date that fits the month keeps the month start in view", () => {
  const { view } = mount();
  pick(view, "2026-11-01");
  const run = view.result.current!;
  expect(run.visibleFirst).toBe("2026-10-26");
  expect(run.visibleLast).toBe("2026-11-15");
});
