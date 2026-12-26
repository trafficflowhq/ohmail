/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

describe("the two first-week buttons at the year's ends", () => {
  it("each says which day it opens on", () => {
    render(
      <Words>
        <YearView input={rangeInput({ weekNumbers: true })} acts={actLog().acts} edge={NO_EDGE} />
      </Words>,
    );
    const weeks = screen.getAllByRole("button", { name: "Week 1, Week" });
    expect(weeks).toHaveLength(2);
    expect(weeks[0]!.getAttribute("aria-description")).toBe("Monday, 29 December 2025");
    expect(weeks[1]!.getAttribute("aria-description")).toBe("Monday, 4 January 2027");
  });
  it("each opens its own week", () => {
    const { acts, said } = actLog();
    render(
      <Words>
        <YearView input={rangeInput({ weekNumbers: true })} acts={acts} edge={NO_EDGE} />
      </Words>,
    );
    const weeks = screen.getAllByRole("button", { name: "Week 1, Week" });
    fireEvent.click(weeks[0]!);
    fireEvent.click(weeks[1]!);
    expect(said).toEqual(["view week 2025-12-29", "view week 2027-01-04"]);
  });
});
