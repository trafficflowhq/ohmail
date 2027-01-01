import { describe, expect, it, vi } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/day.en.json";
import de from "../../messages/day.de.json";
import type { Text } from "../../src/text/index.js";
import { elapsedShortWords } from "../../src/calendar/event-words.js";
import { clockValue, endTimeOptions, parseTimeInput } from "../../src/calendar/time-picker-options.js";
import { timePickerHandlers } from "../../src/calendar/time-picker-handlers.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";

const afternoon: EventDraft = {
  title: "A",
  day: "2026-12-25",
  endDay: null,
  from: "14:00",
  to: "14:30",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

/** Type a start with the list of times closed, as the field does on every change. */
function typeStart(draft: EventDraft, text: string): EventDraft {
  const change = vi.fn<(edit: Partial<EventDraft>) => void>();
  timePickerHandlers(draft, "UTC", null, vi.fn(), change).changeStart(text);
  return { ...draft, ...change.mock.calls[0]![0] };
}

describe("calendar time picker input", () => {
  it.each([
    ["9", 9 * 60],
    ["930", 9 * 60 + 30],
    ["9:30", 9 * 60 + 30],
    ["21", 21 * 60],
    ["9p", 21 * 60],
    ["9pm", 21 * 60],
    ["9:30 pm", 21 * 60 + 30],
  ])("reads %s as a clock time", (value, minutes) => {
    expect(parseTimeInput(value)).toBe(minutes);
  });

  it("rejects impossible typed times and keeps picker values canonical", () => {
    expect(parseTimeInput("25:00")).toBeNull();
    expect(parseTimeInput("9:75")).toBeNull();
    expect(clockValue(24 * 60 + 15)).toBe("00:15");
  });

  it.each([
    [15, "en", "15 min"],
    [30, "en", "30 min"],
    [60, "en", "1 h"],
    [75, "en", "1 h 15 min"],
    [15, "de", "15 Min."],
    [60, "de", "1 Std."],
    [75, "de", "1 Std. 15 Min."],
  ] as const)("labels %s minutes in %s", (minutes, locale, words) => {
    const t = createTranslator({ locale, namespace: "day", messages: locale === "de" ? de : en }) as Text;
    expect(elapsedShortWords(minutes, locale, t)).toBe(words);
  });

  it("starts end choices after the start and marks the next day after midnight", () => {
    expect(endTimeOptions(19 * 60 + 15).slice(0, 6)).toEqual([
      { minutes: 19 * 60 + 30, dayOffset: 0 },
      { minutes: 19 * 60 + 45, dayOffset: 0 },
      { minutes: 20 * 60, dayOffset: 0 },
      { minutes: 20 * 60 + 15, dayOffset: 0 },
      { minutes: 20 * 60 + 30, dayOffset: 0 },
      { minutes: 20 * 60 + 45, dayOffset: 0 },
    ]);
    expect(endTimeOptions(19 * 60 + 15).find((option) => option.minutes === 0)).toEqual({
      minutes: 0,
      dayOffset: 1,
    });
  });
});

describe("typing a start with the list closed keeps the meeting's length", () => {
  it("moves the end along to the same length on the same day", () => {
    const moved = typeStart(afternoon, "15:00");
    expect(moved.from).toBe("15:00");
    expect(moved.to).toBe("15:30");
    expect(moved.endDay).toBeNull();
  });

  it("keeps the length through every character of a typed time", () => {
    const moved = ["1", "15", "15:", "15:0", "15:00"].reduce(
      (draft, text) => typeStart(draft, text),
      afternoon,
    );
    expect(moved.from).toBe("15:00");
    expect(moved.to).toBe("15:30");
    expect(moved.endDay).toBeNull();
  });

  it("moves the end back when an earlier start is typed", () => {
    const moved = typeStart(afternoon, "09:00");
    expect(moved.to).toBe("09:30");
    expect(moved.endDay).toBeNull();
  });

  it("carries the end into the next day past midnight", () => {
    const moved = typeStart({ ...afternoon, from: "23:00", to: "23:45" }, "23:30");
    expect(moved.to).toBe("00:15");
    expect(moved.endDay).toBe("2026-12-26");
  });

  it("measures the next typed start from a length typed as the end", () => {
    const typedStart = typeStart(afternoon, "16:00");
    expect(typedStart.to).toBe("16:30");
    const typedEnd: EventDraft = {
      ...typedStart,
      to: "17:00",
      moveLength: undefined,
      laterEnd: undefined,
    };
    const moved = typeStart(typedEnd, "18:00");
    expect(moved.from).toBe("18:00");
    expect(moved.to).toBe("19:00");
    expect(moved.endDay).toBeNull();
  });
});
