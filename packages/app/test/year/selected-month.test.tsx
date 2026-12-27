/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const selectedCells = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll('[role="gridcell"][aria-selected="true"]'),
];

describe("the year marks the picked day in its own month only", () => {
  it("one cell is selected, in November, on the first", () => {
    const { container } = render(
      <Words>
        <YearView
          input={rangeInput({ anchor: "2026-11-01", today: "2026-11-16", weekStart: 0, events: [] })}
          acts={actLog().acts}
          edge={NO_EDGE}
        />
      </Words>,
    );
    const picked = selectedCells(container);
    expect(picked).toHaveLength(1);
    expect(picked[0]!.closest("[data-month]")!.getAttribute("data-month")).toBe("2026-11");
    expect(picked[0]!.querySelector("button")!.textContent).toBe("1");
  });

  it("rerendered on today, one cell carries today and the pick", () => {
    const { container, rerender } = render(
      <Words>
        <YearView
          input={rangeInput({ anchor: "2026-11-01", today: "2026-11-16", weekStart: 0, events: [] })}
          acts={actLog().acts}
          edge={NO_EDGE}
        />
      </Words>,
    );
    rerender(
      <Words>
        <YearView
          input={rangeInput({ anchor: "2026-11-16", today: "2026-11-16", weekStart: 0, events: [] })}
          acts={actLog().acts}
          edge={NO_EDGE}
        />
      </Words>,
    );
    const picked = selectedCells(container);
    expect(picked).toHaveLength(1);
    expect(picked[0]!.querySelector('button[aria-current="date"]')!.textContent).toBe("16");
  });
});
