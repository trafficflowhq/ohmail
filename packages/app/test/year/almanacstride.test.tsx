/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const selectedCells = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll('[role="gridcell"][aria-selected="true"]'),
];

/** One world with the zones' question counted; only the picked day moves between renders. */
const scene = () => {
  const base = rangeInput({ anchor: "2026-11-16", today: "2026-11-16", weekStart: 0 });
  const offset = vi.fn(base.zones.offsetAt.bind(base.zones));
  const zones = { ...base.zones, offsetAt: offset };
  const acts = actLog().acts;
  const view = (anchor: string) => (
    <Words>
      <YearView input={{ ...base, zones, anchor }} acts={acts} edge={NO_EDGE} />
    </Words>
  );
  return { offset, view };
};

describe("a day step keeps the year's placement", () => {
  it("moves the pick inside November without asking the zones again", () => {
    const { offset, view } = scene();
    const { container, rerender } = render(view("2026-11-16"));
    expect(offset).toHaveBeenCalled();
    offset.mockClear();
    rerender(view("2026-11-17"));
    expect(offset).not.toHaveBeenCalled();
    const picked = selectedCells(container);
    expect(picked).toHaveLength(1);
    expect(picked[0]!.closest("[data-month]")!.getAttribute("data-month")).toBe("2026-11");
    expect(picked[0]!.querySelector("button")!.textContent).toBe("17");
  });

  it("asks again when the year changes and picks in the new year", () => {
    const { offset, view } = scene();
    const { container, rerender } = render(view("2026-11-16"));
    offset.mockClear();
    rerender(view("2027-01-01"));
    expect(offset).toHaveBeenCalled();
    const picked = selectedCells(container);
    expect(picked).toHaveLength(1);
    expect(picked[0]!.closest("[data-month]")!.getAttribute("data-month")).toBe("2027-01");
  });
});
