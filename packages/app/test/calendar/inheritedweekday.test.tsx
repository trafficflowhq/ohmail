/** @vitest-environment jsdom */
/**
 * MARKING THE PRESET A REPEAT INHERITS FROM THE FIRST MEETING: a saved weekly, fortnightly, monthly or yearly rule
 * written without its weekday or day number ticks the preset that holds the position it inherits; a counted rule
 * still ticks nothing.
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
  day: "2026-12-11",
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
        today="2026-12-11"
        anchor={anchor}
        repeatShapes={["weekly"]}
        choose={choose}
        close={close}
      />
    </TextProvider>,
  );
  return { choose };
}

function ticks() {
  return screen.getAllByRole("menuitemradio").filter((item) => item.getAttribute("aria-checked") === "true");
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("a repeat a calendar inherits from its first meeting", () => {
  const cases: [string, string, number][] = [
    ["weekly", "FREQ=WEEKLY", 3],
    ["fortnightly", "FREQ=WEEKLY;INTERVAL=2", 4],
    ["monthly", "FREQ=MONTHLY", 5],
    ["yearly", "FREQ=YEARLY", 7],
  ];
  for (const [word, rule, at] of cases) {
    it(`ticks only the ${word} preset`, () => {
      const { choose } = open(rule);
      const items = screen.getAllByRole("menuitemradio");
      expect(items).toHaveLength(8);
      expect(items[at]!.getAttribute("aria-checked")).toBe("true");
      expect(
        items
          .filter((_, index) => index !== at)
          .every((item) => item.getAttribute("aria-checked") === "false"),
      ).toBe(true);
      expect(choose).not.toHaveBeenCalled();
    });
  }

  it("presses the first monthly choice in Custom for a plain monthly rule", async () => {
    open("FREQ=MONTHLY");
    fireEvent.click(screen.getByRole("menuitem", { name: "Custom…" }));
    await waitFor(() => expect(document.querySelector(".cal-repeat-month")).not.toBeNull());
    const monthButtons = [...document.querySelectorAll<HTMLButtonElement>(".cal-repeat-month button")];
    expect(monthButtons.length).toBeGreaterThan(1);
    const pressed = monthButtons.filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toBe(monthButtons[0]);
    // Another choice moves the mark with it: what stands pressed is what Save writes.
    fireEvent.click(monthButtons[1]!);
    expect(monthButtons.map((button) => button.getAttribute("aria-pressed") === "true").slice(0, 2)).toEqual([
      false,
      true,
    ]);
  });

  it("ticks nothing once a count is added", () => {
    open("FREQ=WEEKLY;COUNT=3");
    expect(ticks()).toHaveLength(0);
  });
});
