/** @vitest-environment jsdom */
/**
 * THE NARROW RAIL WARNS IN HEARABLE WORDS: the described node behind the swatches button is truly
 * hidden from browse navigation, and on recovery it leaves with the description.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

function tree(warning?: string) {
  const data: Rows = [{ id: "t", name: "Team", warning, calendars: [teamRow] }];
  return (
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <CalendarSwatches short={false} rows={data} />
    </TextProvider>
  );
}

afterEach(() => {
  onToggle.mockClear();
  cleanup();
});

describe("the swatches warning node is hidden words for readers", () => {
  it("keeps the button findable by its description while the described node is truly hidden", () => {
    render(tree("Team offline"));
    const button = screen.getByRole("button", { name: "Calendars", description: "Team offline" });
    const target = document.getElementById(button.getAttribute("aria-describedby") as string);
    expect(target).toBeTruthy();
    expect(target.hidden).toBe(true);
  });

  it("drops node and description together on recovery and keeps the button named", () => {
    const { rerender } = render(tree("Team offline"));
    const id = screen.getByRole("button", { name: "Calendars" }).getAttribute("aria-describedby") as string;
    rerender(tree());
    const button = screen.getByRole("button", { name: "Calendars" });
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(document.getElementById(id)).toBeNull();
  });
});
