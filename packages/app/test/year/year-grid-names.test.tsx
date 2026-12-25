/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

describe("the year grids' names", () => {
  it("each of the twelve grids is named with its month and year", () => {
    const { container } = render(
      <Words>
        <YearView input={rangeInput()} acts={actLog().acts} edge={NO_EDGE} />
      </Words>,
    );
    const grids = [...container.querySelectorAll('[role="grid"]')];
    expect(grids).toHaveLength(12);
    const names = grids.map((grid) => grid.getAttribute("aria-label"));
    expect(names).toEqual([
      "January 2026",
      "February 2026",
      "March 2026",
      "April 2026",
      "May 2026",
      "June 2026",
      "July 2026",
      "August 2026",
      "September 2026",
      "October 2026",
      "November 2026",
      "December 2026",
    ]);
    expect(new Set(names).size).toBe(12);
  });

  it("the month name button keeps its own wording", () => {
    render(
      <Words>
        <YearView input={rangeInput()} acts={actLog().acts} edge={NO_EDGE} />
      </Words>,
    );
    expect(screen.getByRole("button", { name: "November 2026, Month" })).toBeTruthy();
  });
});
