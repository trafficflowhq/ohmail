/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PickedDay } from "../../src/month/MonthDayAgenda.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** Renders the picked day with two events and returns everything the acts were asked for. */
function shown() {
  const { acts, said } = actLog();
  const clay = ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10));
  const tea = ev("tea", "Tea", at(2026, 11, 16, 11), at(2026, 11, 16, 12));
  render(
    <Words lang="en">
      <PickedDay input={rangeInput({ device: "phone", events: [clay, tea] })} acts={acts} />
    </Words>,
  );
  return said;
}

describe("the appointments under a picked day as list items", () => {
  it("each appointment is a list item holding its button", () => {
    shown();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByRole("button").textContent).toMatch(/Clay/);
    expect(within(items[1]).getByRole("button").textContent).toMatch(/Tea/);
  });

  it("opening an appointment names it once", () => {
    const said = shown();
    fireEvent.click(screen.getByRole("button", { name: (name) => name.includes("Tea") }));
    expect(said).toEqual(["event tea"]);
  });
});
