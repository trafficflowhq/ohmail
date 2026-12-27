/** @vitest-environment jsdom */
/**
 * THE NARROW RAIL WARNS ABOUT A LOST CONNECTION: the swatches button describes itself with every
 * distinct account warning, so hearing it alone says which accounts are offline; when the warnings
 * clear, the description and its node go with them and the menu still opens as before.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarRailProps } from "@ohmail/ui/calendar";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { CalendarSwatches } from "../../src/calendar/CalendarSwatches.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

type Rows = CalendarRailProps["calendars"]["accounts"];

const WORDS = calendarEn as unknown as Messages;
const onToggle = vi.fn();

const teamRow = {
  id: "c",
  name: "Team",
  tone: "neutral" as const,
  shown: true,
  switchLabel: "Show Team",
  onToggle,
};

/** Team holds one calendar; Travel holds none. The given warnings mark the accounts offline. */
function rows(teamWarning?: string, travelWarning?: string): Rows {
  return [
    { id: "t", name: "Team", warning: teamWarning, calendars: [teamRow] },
    { id: "v", name: "Travel", warning: travelWarning, calendars: [] },
  ];
}

function tree(data: Rows) {
  return (
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <CalendarSwatches short={false} rows={data} />
    </TextProvider>
  );
}

function trigger() {
  return screen.getByRole("button", { name: "Calendars" });
}

afterEach(() => {
  onToggle.mockClear();
  cleanup();
});

describe("the swatches trigger hears connection warnings", () => {
  it("describes itself with the warnings of every account, joined and told once each", () => {
    render(tree(rows("Team offline", "Travel offline")));
    const describedBy = trigger().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toBe("Team offline Travel offline");
  });

  it("tells each distinct warning once, an account without calendars included", () => {
    render(tree(rows(undefined, "Travel offline")));
    const describedBy = trigger().getAttribute("aria-describedby");
    expect(document.getElementById(describedBy as string)?.textContent).toBe("Travel offline");
  });

  it("drops the description on recovery and the menu still opens", () => {
    const { rerender } = render(tree(rows("Team offline", "Travel offline")));
    const id = trigger().getAttribute("aria-describedby") as string;
    expect(document.getElementById(id)).toBeTruthy();
    rerender(tree(rows()));
    expect(trigger().getAttribute("aria-describedby")).toBeNull();
    expect(document.getElementById(id)).toBeNull();
    fireEvent.click(trigger());
    expect(screen.getByRole("menuitemcheckbox", { name: "Show Team" })).toBeTruthy();
  });
});
