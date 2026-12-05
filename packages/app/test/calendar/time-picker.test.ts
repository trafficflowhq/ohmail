import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/day.en.json";
import de from "../../messages/day.de.json";
import type { Text } from "../../src/text/index.js";
import { elapsedShortWords } from "../../src/calendar/event-words.js";
import { clockValue, endTimeOptions, parseTimeInput } from "../../src/calendar/time-picker-options.js";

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
