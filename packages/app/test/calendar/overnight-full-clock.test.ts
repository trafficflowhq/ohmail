import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/day.en.json";
import type { Text } from "../../src/text/index.js";
import type { EventDraft } from "../../src/calendar/event-draft.js";
import { pickerChoices } from "../../src/calendar/time-picker-options.js";

const t = createTranslator({ locale: "en", namespace: "day", messages: en }) as Text;

const draft: EventDraft = {
  title: "A",
  day: "2026-12-25",
  endDay: "2026-12-26",
  from: "09:00",
  to: "10:00",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

describe("a chosen next end day keeps a full twenty-four hours", () => {
  it("offers every minute with the full day as one labelled choice", () => {
    const choices = pickerChoices(draft, "UTC", true, "en", t, "Tomorrow");
    expect(choices).toHaveLength(96);
    expect(new Set(choices.map((choice) => choice.minutes)).size).toBe(96);
    const fullDay = choices.filter((choice) => choice.minutes === 9 * 60);
    expect(fullDay).toHaveLength(1);
    expect(fullDay[0]!.note).toBe("Tomorrow · 24 h");
  });

  it("keeps the implicit rollover free of the same minute and start choices whole", () => {
    const rollover = pickerChoices({ ...draft, endDay: null }, "UTC", true, "en", t, "Tomorrow");
    expect(rollover).toHaveLength(95);
    expect(rollover.some((choice) => choice.minutes === 9 * 60)).toBe(false);
    expect(rollover.find((choice) => choice.minutes === 0)!.note).toBe("Tomorrow · 15 h");
    const starts = pickerChoices(draft, "UTC", false, "en", t, "Tomorrow");
    expect(starts).toHaveLength(96);
  });
});
