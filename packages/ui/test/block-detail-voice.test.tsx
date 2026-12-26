/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../src/calendar/Grids/EventChip.js";

afterEach(cleanup);

const place = { top: 0, height: 80 };

describe("a block speaks its detail", () => {
  it("reads the room, then the store's word in its place", () => {
    const { rerender } = render(
      <EventChip
        size="block"
        tone={null}
        title="Lunch"
        label="Lunch 12:00–13:00"
        second="Room 4"
        place={place}
      />,
    );
    const chip = screen.getByRole("button", { name: "Lunch 12:00–13:00", description: "Room 4" });
    expect(chip).toBeTruthy();
    rerender(
      <EventChip
        size="block"
        tone={null}
        title="Lunch"
        label="Lunch 12:00–13:00"
        second="Room 4"
        status={{ text: "Not saved", failed: true }}
        place={place}
      />,
    );
    const failed = screen.getByRole("button", { name: "Lunch 12:00–13:00", description: "Not saved" });
    expect(failed).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lunch 12:00–13:00", description: "Room 4" })).toBeNull();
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
