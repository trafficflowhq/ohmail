/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CalendarRail, type CalendarRailProps } from "../../src/calendar/Shell/CalendarRail.js";

afterEach(cleanup);

const accounts: CalendarRailProps["calendars"]["accounts"] = [
  { name: "Work", warning: "Work offline", calendars: [] },
  { name: "Home", calendars: [] },
];

const rail = (
  <CalendarRail
    label="Places"
    mini={null}
    places={null}
    calendars={{ label: "Calendars", open: true, accounts }}
  />
);

describe("the account group's name while the calendars are open", () => {
  it("names the group by the account alone, the warning living only on its image", () => {
    render(rail);
    const group = screen.getByRole("group", { name: "Work" });
    expect(within(group).getAllByRole("img", { name: "Work offline" })).toHaveLength(1);
  });

  it("leaves an account without a warning as a plain group with no image", () => {
    render(rail);
    const group = screen.getByRole("group", { name: "Home" });
    expect(within(group).queryAllByRole("img")).toHaveLength(0);
  });
});
