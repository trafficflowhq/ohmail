/** @vitest-environment jsdom */
/**
 * PICKING ANOTHER DAY IN THE SAME MONTH DOES NOT LAY THE MONTH OUT AGAIN: the pick is projected onto a fixed
 * grid, so only a real change (a month, events, today) lays it out once more.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { monthWeeks } from "@ohmail/app-logic/calendar";
import { MonthView } from "../../src/month/index.js";
import { actLog, at, ev, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

vi.mock("@ohmail/app-logic/calendar", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/app-logic/calendar")>();
  return { ...real, monthWeeks: vi.fn(real.monthWeeks) };
});

const laid = vi.mocked(monthWeeks);

afterEach(cleanup);

describe("the month keeps its place while the pick moves", () => {
  it("another day in the same month projects the pick without laying the month out again", () => {
    const { acts } = actLog();
    const base = rangeInput({ anchor: "2026-11-17", events: [] });
    const view = render(
      <Words>
        <MonthView input={base} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    expect(screen.getByRole("button", { name: "Tuesday 17 November, selected" })).toBeTruthy();
    laid.mockClear();
    view.rerender(
      <Words>
        <MonthView input={{ ...base, anchor: "2026-11-18" }} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    expect(laid).toHaveBeenCalledTimes(0);
    expect(screen.getByRole("button", { name: "Wednesday 18 November, selected" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tuesday 17 November" })).toBeTruthy();
  });

  it("today stays plain, and new events lay the month out once", () => {
    const { acts } = actLog();
    const base = rangeInput({ anchor: "2026-11-17", events: [] });
    const view = render(
      <Words>
        <MonthView input={base} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    view.rerender(
      <Words>
        <MonthView input={{ ...base, anchor: "2026-11-16" }} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    const today = screen.getByRole("button", { name: "Monday 16 November" });
    expect(today.getAttribute("aria-current")).toBe("date");
    laid.mockClear();
    view.rerender(
      <Words>
        <MonthView
          input={{ ...base, events: [ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10))] }}
          acts={acts}
          edge={NO_EDGE}
        />
      </Words>,
    );
    expect(laid).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Clay/ })).toBeTruthy();
  });
});
