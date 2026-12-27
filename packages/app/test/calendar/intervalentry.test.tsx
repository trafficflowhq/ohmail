/** @vitest-environment jsdom */
/**
 * FOCUS INTO THE CUSTOM REPEAT: the dialog Custom… opens puts the keys on the Every field, ready to type the
 * count, and the choice that opens it says it opens a dialog.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("opening the custom repeat", () => {
  it("puts the keys on the Every field, and the choice says it opens a dialog", () => {
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const choose = vi.fn();
    const close = vi.fn();
    render(
      <TextProvider locale="en" timeZone="UTC" messages={WORDS}>
        <RepeatMenu
          draft={{ ...DRAFT, repeat: null }}
          today="2026-12-25"
          anchor={anchor}
          repeatShapes={["weekly"]}
          choose={choose}
          close={close}
        />
      </TextProvider>,
    );

    const firstChoice = screen.getAllByRole("menuitemradio")[0]!;
    expect(document.activeElement).toBe(firstChoice);

    const custom = screen.getByRole("menuitem", { name: "Custom…" });
    expect(custom.getAttribute("aria-haspopup")).toBe("dialog");

    fireEvent.click(custom);

    const every = within(screen.getByRole("dialog")).getByRole("spinbutton");
    expect(document.activeElement).toBe(every);
    expect((every as HTMLInputElement).value).toBe("1");
    expect(choose).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    anchor.remove();
  });
});
