/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Dock, type DockPlace } from "../../src/mail/Shell/Dock.js";

afterEach(() => {
  cleanup();
});

const view = (id: string, label: string, icon: DockPlace["icon"], current: boolean): DockPlace => ({
  id,
  label,
  icon,
  words: true,
  current,
});

const weekKeeps: DockPlace[] = [
  view("agenda", "Agenda", "agenda", false),
  view("day", "Day", "day", false),
  view("week", "Week", "week", true),
  view("month", "Month", "month", false),
];
const dayTakes: DockPlace[] = [
  view("agenda", "Agenda", "agenda", false),
  view("day", "Day", "day", true),
  view("month", "Month", "month", false),
];

describe("Dock keeps the keyboard when a smaller calendar drops the week tab", () => {
  it("hands the keyboard to the current day tab when the week tab leaves", () => {
    const view4 = render(
      <Dock
        label="Views"
        floor={weekKeeps.length}
        places={weekKeeps}
        more={{ label: "More", drawer: true }}
      />,
    );
    screen.getByRole("button", { name: "Week" }).focus();
    view4.rerender(
      <Dock label="Views" floor={dayTakes.length} places={dayTakes} more={{ label: "More", drawer: true }} />,
    );
    expect(screen.getByRole("button", { name: "Day" })).toBe(document.activeElement);
  });

  it("leaves the keyboard on a sibling that stays when the week tab leaves", () => {
    const view4 = render(
      <Dock
        label="Views"
        floor={weekKeeps.length}
        places={weekKeeps}
        more={{ label: "More", drawer: true }}
      />,
    );
    screen.getByRole("button", { name: "Month" }).focus();
    view4.rerender(
      <Dock label="Views" floor={dayTakes.length} places={dayTakes} more={{ label: "More", drawer: true }} />,
    );
    expect(screen.getByRole("button", { name: "Month" })).toBe(document.activeElement);
  });
});
