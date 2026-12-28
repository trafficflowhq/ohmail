/** @vitest-environment jsdom */
/**
 * The refusal of a repeat the calendar cannot keep appears with its words drawn, but a screen reader is only
 * handed them once the note has stood a frame, so it is heard as a change inside a region already there.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import { RepeatMenu } from "../../src/calendar/RepeatMenu.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { TextProvider, type Messages } from "../../src/text/index.js";

const WORDS = calendarEn as unknown as Messages;
const REFUSAL = "This calendar cannot keep this repeat rule.";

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
  vi.useRealTimers();
});

function openMenu(): { choose: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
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
  return { choose, close };
}

describe("the refusal of a repeat the calendar cannot keep", () => {
  it("holds the words from a screen reader until the note has stood a frame, and keeps them visible", () => {
    vi.useFakeTimers();
    const { choose, close } = openMenu();

    fireEvent.click(screen.getAllByRole("menuitemradio")[1]!);

    const status = screen.getByRole("status");
    expect(status.textContent).toBe(REFUSAL);
    expect(status.firstElementChild?.getAttribute("aria-hidden")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(48);
    });

    expect(status.textContent).toBe(REFUSAL);
    expect(status.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(status.getAttribute("aria-hidden")).toBeNull();
    expect(choose).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("leaves a repeat the calendar can keep to save and close at once, with no note", () => {
    const { choose, close } = openMenu();

    fireEvent.click(screen.getAllByRole("menuitemradio")[0]!);

    expect(choose).toHaveBeenCalledWith(null);
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
