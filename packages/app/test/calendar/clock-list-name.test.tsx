/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import dayDe from "../../messages/day.de.json" with { type: "json" };
import dayEn from "../../messages/day.en.json" with { type: "json" };

const draft: EventDraft = {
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

const english = { ...dayEn, ...calendarEn } as Messages;
const german = { ...dayDe, ...calendarDe } as Messages;

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the clock list of the time picker", () => {
  it("names its list with the label of the field being edited", () => {
    const anchor = anchorInPage();
    render(
      <TextProvider locale="en" messages={english} timeZone="UTC">
        <TimePicker
          anchor={anchor}
          value="09:00"
          draft={draft}
          zone="UTC"
          locale="en"
          label="From"
          onPick={vi.fn()}
          onClose={vi.fn()}
        />
      </TextProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "From" });
    const list = dialog.querySelector('[role="listbox"]') as HTMLElement;
    expect(list.getAttribute("aria-label")).toBe("From");
    const selected = screen
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.getAttribute("data-time")).toBe("540");
  });

  it("carries a new label and language into the list when the field changes", () => {
    const anchor = anchorInPage();
    const onPick = vi.fn();
    const world = (locale: "en" | "de", label: string, end: boolean, value: string) => (
      <TextProvider locale={locale} messages={locale === "de" ? german : english} timeZone="UTC">
        <TimePicker
          anchor={anchor}
          value={value}
          end={end}
          draft={draft}
          zone="UTC"
          locale={locale}
          label={label}
          onPick={onPick}
          onClose={vi.fn()}
        />
      </TextProvider>
    );
    const { rerender } = render(world("en", "From", false, "09:00"));
    rerender(world("de", "Bis", true, "10:00"));
    expect(screen.queryByRole("listbox", { name: "From" })).toBeNull();
    const list = screen.getByRole("listbox", { name: "Bis" });
    const selected = screen
      .getAllByRole("option")
      .filter((option) => option.getAttribute("aria-selected") === "true");
    expect(selected).toHaveLength(1);
    expect(selected[0]?.getAttribute("data-time")).toBe("600");
    const quarter = list.querySelector<HTMLElement>('[data-time="615"]');
    expect(quarter).toBeTruthy();
    fireEvent.click(quarter!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("10:15");
    anchor.remove();
  });
});
