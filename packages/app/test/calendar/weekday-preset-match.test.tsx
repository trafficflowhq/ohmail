/** @vitest-environment jsdom */
/**
 * RECOGNIZING THE SELECTED REPEAT WHEN WEEKDAYS ARRIVE IN A DIFFERENT ORDER: a repeat written with the same five
 * weekdays in any order shows the weekday choice as the taken one, while a count or a null repeat leaves the choices
 * as they are, and opening the menu alone never chooses anything.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

function open(repeat: string | null | undefined) {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const choose = vi.fn();
  const close = vi.fn();
  render(
    <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
      <RepeatMenu
        draft={{ ...DRAFT, repeat }}
        anchor={anchor}
        repeatShapes={["weekly"]}
        choose={choose}
        close={close}
      />
    </TextProvider>,
  );
  return { choose, close };
}

function choices() {
  return screen.getAllByRole("menuitemradio");
}

function taken() {
  return choices().filter((item) => item.getAttribute("aria-checked") === "true");
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("the weekday preset in another order", () => {
  it("shows the weekday choice as the taken one however the weekdays are written", () => {
    for (const rule of ["FREQ=WEEKLY;BYDAY=FR,TH,WE,TU,MO", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]) {
      cleanup();
      document.body.innerHTML = "";
      open(rule);
      const checked = taken();
      expect(checked).toHaveLength(1);
      expect(checked[0]!.textContent).toContain("Every weekday (Mon–Fri)");
    }
  });

  it("leaves the choices as they are for a counted repeat, and takes the first for a null repeat", () => {
    open("FREQ=WEEKLY;BYDAY=FR,TH,WE,TU,MO;COUNT=3");
    expect(taken()).toHaveLength(0);
    cleanup();
    document.body.innerHTML = "";

    const { choose, close } = open(null);
    const items = choices();
    expect(items[0]!.textContent).toContain("Does not repeat");
    expect(items[0]!.getAttribute("aria-checked")).toBe("true");
    expect(items.slice(1).every((item) => item.getAttribute("aria-checked") === "false")).toBe(true);
    expect(choose).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});
