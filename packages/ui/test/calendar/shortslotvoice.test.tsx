/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../../src/calendar/Grids/EventChip.js";

afterEach(cleanup);

const place = { top: 0, height: 22 };

describe("a fifteen-minute block still speaks its detail", () => {
  it("names the room, then the store's word, with no visible second line", () => {
    const { rerender } = render(
      <EventChip
        size="block"
        tone={null}
        title="Lunch"
        label="Lunch 12:00–12:15"
        second="Room 4"
        place={place}
      />,
    );
    expect(screen.getByRole("button", { name: "Lunch 12:00–12:15", description: "Room 4" })).toBeTruthy();
    expect(document.querySelector(".oh-ev-p")).toBeNull();
    rerender(
      <EventChip
        size="block"
        tone={null}
        title="Lunch"
        label="Lunch 12:00–12:15"
        second="Room 4"
        status={{ text: "Not saved", failed: true }}
        place={place}
      />,
    );
    expect(screen.getByRole("button", { name: "Lunch 12:00–12:15", description: "Not saved" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lunch 12:00–12:15", description: "Room 4" })).toBeNull();
    expect(document.querySelector(".oh-ev-p")).toBeNull();
  });

  it("stays quiet when the name already says the detail", () => {
    render(
      <EventChip
        size="block"
        tone={null}
        title="Lunch"
        label="Lunch, Room 4"
        second="Room 4"
        place={place}
      />,
    );
    const chip = screen.getByRole("button", { name: "Lunch, Room 4" });
    expect(chip.hasAttribute("aria-describedby")).toBe(false);
  });
});
