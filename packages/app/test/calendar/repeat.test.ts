import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import { repeatOnDay, repeatPresets, untilForDay } from "../../src/calendar/repeat.js";
import type { Text } from "../../src/text/index.js";

describe("repeats on the event's calendar", () => {
  const day = "2027-03-31";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("follows an event to its new day, with its end, and leaves a repeat of several chosen days alone", () => {
    const moved = (rule: string) => repeatOnDay(rule, "2026-12-22", "2027-01-13");
    expect(moved("FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=22")).toBe("FREQ=YEARLY;BYMONTHDAY=13;BYMONTH=1");
    expect(moved("FREQ=WEEKLY;BYDAY=TU;COUNT=10")).toBe("FREQ=WEEKLY;COUNT=10;BYDAY=WE");
    expect(moved("FREQ=DAILY")).toBe("FREQ=DAILY");
    expect(moved("FREQ=WEEKLY;BYDAY=TU,TH")).toBe("FREQ=WEEKLY;BYDAY=TU,TH");
  });

  it("offers rules and sentences for the chosen day including its last weekday", () => {
    const presets = repeatPresets(day);
    expect(presets).toEqual([
      null,
      "FREQ=DAILY",
      "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
      "FREQ=WEEKLY;BYDAY=WE",
      "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE",
      "FREQ=MONTHLY;BYMONTHDAY=31",
      "FREQ=MONTHLY;BYDAY=-1WE",
      "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=31",
    ]);
    expect(presets.slice(1).map((rule) => repeatLine(rule!, "20270331", english, "en-GB"))).toEqual([
      "Every day",
      "Every weekday (Mon–Fri)",
      "Every week on Wednesday",
      "Every 2 weeks on Wednesday",
      "Every month on the 31st",
      "Every month on the last Wednesday",
      "Every year on 31 March",
    ]);
    expect(repeatPresets("2027-03-24")).toContain("FREQ=MONTHLY;BYDAY=4WE");
  });

  it("describes intervals, multiple days and ends in both languages", () => {
    const rule = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270331T073000Z";
    expect(repeatLine(rule, "20270301", english, "en-GB")).toBe(
      "Every 2 weeks on Monday and Thursday, until 31 Mar 2027",
    );
    expect(repeatLine(rule, "20270301", german, "de")).toContain("Montag und Donnerstag");
    expect(repeatLine("FREQ=MONTHLY;INTERVAL=3;BYDAY=2WE;COUNT=4", "20270310", english, "en")).toBe(
      "Every 3 months on the second Wednesday, 4 times",
    );
    expect(repeatLine("FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYMONTHDAY=10", "20270310", english, "en-GB")).toBe(
      "Every 2 years on 10 March",
    );
    expect(repeatLine("FREQ=DAILY;INTERVAL=5", "20270301", english, "en")).toBe("Every 5 days");
  });

  it("ends inclusively on the local event clock across a DST change and on a civil date for whole days", () => {
    expect(untilForDay(day, false, "09:30", "Europe/Zurich")).toBe("20270331T073000Z");
    expect(untilForDay(day, true, "09:30", "Europe/Zurich")).toBe("20270331");
  });
});

it.each([
  ["FREQ=DAILY;INTERVAL=3", "every_n_days/never"],
  ["FREQ=WEEKLY;BYDAY=MO,TH;COUNT=8", "weeks_on_days/count"],
  ["FREQ=MONTHLY;BYMONTHDAY=16", "monthly_by_date/never"],
  ["FREQ=MONTHLY;BYDAY=3MO", "monthly_nth_weekday/never"],
  ["FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=16;UNTIL=20301116", "yearly_by_date/until"],
])("keeps the provider week start when editing %s", async (rule, shape) => {
  const { repeatFits } = await import("../../src/calendar/repeat.js");
  expect(repeatFits(rule + ";WKST=SU", { kind: "date", value: "20261116" }, [shape])).toBe(true);
});

it.each([
  [1, false, "1 minute before", "1 Minute vorher"],
  [930, false, "15 hours and 30 minutes before", "15 Stunden und 30 Minuten vorher"],
  [1501, false, "1 day, 1 hour and 1 minute before", "1 Tag, 1 Stunde und 1 Minute vorher"],
  [900, false, "15 hours before", "15 Stunden vorher"],
  [4320, false, "3 days before", "3 Tage vorher"],
  [20160, false, "2 weeks before", "2 Wochen vorher"],
  [900, true, "The day before at 09:00", "Am Vortag um 09:00"],
  [2340, true, "2 days before at 09:00", "2 Tage vorher um 09:00"],
] as const)("describes a %i minute alert (all day %s)", async (minutes, allDay, english, german) => {
  const { reminderLine } = await import("../../src/calendar/repeat.js");
  for (const [locale, messages, words] of [
    ["en-GB", en, english],
    ["de", de, german],
  ] as const) {
    const t = createTranslator({ locale, namespace: "calendar", messages }) as Text;
    expect(reminderLine(minutes, allDay, locale, t)).toBe(words);
  }
});
