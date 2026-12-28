/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CalendarRail, type CalendarRailProps } from "../../src/calendar/Shell/CalendarRail.js";

afterEach(cleanup);

const accounts: CalendarRailProps["calendars"]["accounts"] = [
  { name: "Work", warning: "Offline", action: <button>Options</button>, calendars: [] },
];

const rail = (
  <CalendarRail
    label="Places"
    mini={null}
    places={null}
    calendars={{ label: "Calendars", open: true, accounts }}
  />
);

describe("the open account's name is read once on entering its group", () => {
  it("marks the caption's plain text hidden so the group's label is the only name read", () => {
    render(rail);
    const group = screen.getByRole("group", { name: "Work" });
    const caption = within(group).getByText("Work");
    expect(caption.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the warning image and the action button exposed, each once", () => {
    render(rail);
    const group = screen.getByRole("group", { name: "Work" });
    expect(within(group).getAllByRole("img", { name: "Offline" })).toHaveLength(1);
    expect(within(group).getAllByRole("button", { name: "Options" })).toHaveLength(1);
  });
});
