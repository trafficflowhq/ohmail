/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CalendarRail, type CalendarRailProps } from "../../src/calendar/Shell/CalendarRail.js";

afterEach(cleanup);

const accounts: CalendarRailProps["calendars"]["accounts"] = [
  { name: "Home", warning: "Home offline", calendars: [] },
  { name: "Work", warning: "Work offline", calendars: [] },
  { name: "Other", warning: "Home offline", calendars: [] },
];

const rail = (open: boolean) => (
  <CalendarRail label="Places" mini={null} places={null} calendars={{ label: "Calendars", open, accounts }} />
);

describe("the fold line's warning when the calendars are shut", () => {
  it("names every account's warning, once, in account order", () => {
    render(rail(false));
    const fold = screen.getByRole("button", { name: /Calendars/ });
    const describedBy = fold.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe("Home offline Work offline");
  });

  it("keeps the fold line silent while open, with the warning on each account row", () => {
    render(rail(true));
    const fold = screen.getByRole("button", { name: /Calendars/ });
    expect(fold.getAttribute("aria-describedby")).toBeNull();
    expect(screen.getAllByRole("img", { name: "Work offline" })).toHaveLength(1);
  });
});
