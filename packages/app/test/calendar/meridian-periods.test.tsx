/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimePicker } from "../../src/calendar/TimePicker.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };
import dayEn from "../../messages/day.en.json" with { type: "json" };

const base: EventDraft = {
  title: "Cedar lunch",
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

function anchorInPage(): HTMLElement {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function picker(input: string, onPick: (value: string) => void) {
  return (
    <TextProvider locale="en" messages={english} timeZone="UTC">
      <TimePicker
        anchor={anchorInPage()}
        value={input}
        draft={{ ...base, from: input }}
        zone="UTC"
        locale="en"
        label="From"
        onPick={onPick}
        onClose={vi.fn()}
      />
    </TextProvider>
  );
}

describe("the time picker with a dotted meridian", () => {
  it.each([
    ["1:30 p.m.", "13:30"],
    ["12 a.m.", "00:00"],
  ])("offers only %s", (input, text) => {
    const onPick = vi.fn();
    render(picker(input, onPick));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toBe(text);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(options[0]!);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(text);
  });

  it("still picks the single time for an undotted meridian", () => {
    const onPick = vi.fn();
    render(picker("1:30 PM", onPick));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]?.textContent).toBe("13:30");
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
  });
});
