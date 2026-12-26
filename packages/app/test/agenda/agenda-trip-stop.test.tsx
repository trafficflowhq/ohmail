/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const trip = ev("trip", "Trip", date(2026, 11, 15), date(2026, 11, 18));

const view = (from: string) => (
  <Words>
    <AgendaView
      input={rangeInput({ events: [trip], open: "trip" })}
      acts={actLog().acts}
      edge={NO_EDGE}
      from={from}
      {...FIRST_REACH}
    />
  </Words>
);

/** The Trip row buttons in the order the list shows them, as they stand or fall. */
const states = () =>
  screen.getAllByRole("button", { name: /Trip/ }).map((b) => b.getAttribute("aria-expanded"));

describe("the open trip that starts before the list does", () => {
  it("the first visible day of an opened trip still reads as open", () => {
    render(view("2026-11-16"));
    expect(states()).toEqual(["true", "false"]);
  });
  it("the real start stays the only open row when it is in range", () => {
    const { rerender } = render(view("2026-11-16"));
    rerender(view("2026-11-15"));
    expect(states()).toEqual(["true", "false", "false"]);
  });
});
