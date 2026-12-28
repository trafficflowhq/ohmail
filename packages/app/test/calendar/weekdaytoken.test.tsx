/** @vitest-environment jsdom */
/**
 * MARKING THE CURRENT REPEAT WHEN A CALENDAR WRITES LAST FRIDAY IN TWO PARTS: a saved rule written with a set
 * position still ticks the matching preset, and the custom monthly buttons press the matching choice; a counted
 * rule ticks nothing, and opening the menu alone never chooses.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { RepeatMenu } from "../../src/calendar/RepeatMenu.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;

const DRAFT: EventDraft = {
  title: "A",
  day: "2026-12-25",
  endDay: null,
  from: "09:00",
  to: "10:00",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

function open(repeat: string | null) {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <RepeatMenu
        draft={{ ...DRAFT, repeat }}
        today="2026-12-25"
        anchor={anchor}
        repeatShapes={["weekly"]}
        choose={choose}
        close={close}
      />
    </TextProvider>,
  );
  return { choose, close };
}

function ticks() {
  return screen.getAllByRole("menuitemradio").filter((item) => item.getAttribute("aria-checked") === "true");
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("a repeat saved with a written-out position", () => {
  it("ticks the last-weekday preset, and presses only the last monthly choice in Custom", async () => {
    const { choose } = open("FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1;WKST=SU");
    const items = screen.getAllByRole("menuitemradio");
    expect(items).toHaveLength(8);
    expect(items[6]!.getAttribute("aria-checked")).toBe("true");
    expect(
      items.filter((_, index) => index !== 6).every((item) => item.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(choose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("menuitem", { name: "Custom…" }));
    await waitFor(() => expect(document.querySelector(".cal-repeat-month")).not.toBeNull());
    const monthButtons = [...document.querySelectorAll<HTMLButtonElement>(".cal-repeat-month button")];
    expect(monthButtons.length).toBeGreaterThan(1);
    const pressed = monthButtons.filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toBe(monthButtons[monthButtons.length - 1]);
  });

  it("ticks the plain weekday preset, and nothing once a count is added", () => {
    const { choose } = open("FREQ=WEEKLY;BYDAY=FR;WKST=SU");
    const items = screen.getAllByRole("menuitemradio");
    expect(items[3]!.getAttribute("aria-checked")).toBe("true");
    expect(
      items.filter((_, index) => index !== 3).every((item) => item.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(choose).not.toHaveBeenCalled();

    cleanup();
    document.body.innerHTML = "";
    open("FREQ=WEEKLY;BYDAY=FR;WKST=SU;COUNT=3");
    expect(ticks()).toHaveLength(0);
  });
});
