/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../src/calendar/Grids/EventChip.js";

afterEach(cleanup);

const place = { top: 0, height: 80 };

describe("the detail is spoken as a whole phrase", () => {
  it("still points at the room when a longer word hides it", () => {
    render(
      <EventChip
        size="block"
        tone={null}
        title="Room 42 briefing"
        label="Room 42 briefing 12:00–13:00"
        second="Room 4"
        place={place}
      />,
    );
    const chip = screen.getByRole("button", {
      name: "Room 42 briefing 12:00–13:00",
      description: "Room 4",
    });
    expect(chip).toBeTruthy();
  });

  it("stays quiet when the name carries the detail as its own field", () => {
    const { rerender } = render(
      <EventChip
        size="block"
        tone={null}
        title="Room 42 briefing"
        label="Room 42 briefing 12:00–13:00"
        second="Room 4"
        place={place}
      />,
    );
    const chip = screen.getByRole("button", { name: "Room 42 briefing 12:00–13:00" });
    expect(chip.hasAttribute("aria-describedby")).toBe(true);
    rerender(
      <EventChip
        size="block"
        tone={null}
        title="Briefing"
        label="Briefing, Room 4, cancelled"
        second="Room 4"
        place={place}
      />,
    );
    const quiet = screen.getByRole("button", { name: "Briefing, Room 4, cancelled" });
    expect(quiet.hasAttribute("aria-describedby")).toBe(false);
    expect(
      screen.queryByRole("button", {
        name: "Briefing, Room 4, cancelled",
        description: "Room 4",
      }),
    ).toBeNull();
  });
});
