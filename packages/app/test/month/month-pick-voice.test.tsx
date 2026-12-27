/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MonthView } from "../../src/month/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

describe("the picked day in the month, heard", () => {
  it("the picked day says it is selected, in both languages", () => {
    const { acts } = actLog();
    render(
      <Words>
        <MonthView input={rangeInput({ anchor: "2026-11-17", events: [] })} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    const picked = screen.getByRole("button", { name: "Tuesday 17 November, selected" });
    expect(picked.textContent).toBe("17");
    cleanup();
    render(
      <Words lang="de">
        <MonthView input={rangeInput({ anchor: "2026-11-17", events: [] })} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    expect(screen.getByRole("button", { name: "Dienstag, 17. November, ausgewählt" })).toBeTruthy();
  });
  it("today keeps its plain name and stays marked as the date", () => {
    const { acts } = actLog();
    render(
      <Words>
        <MonthView input={rangeInput({ anchor: "2026-11-17", events: [] })} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    const today = screen.getByRole("button", { name: "Monday 16 November" });
    expect(today.getAttribute("aria-current")).toBe("date");
  });
});
