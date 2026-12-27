import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("several clock times keep the whole rule in the explanation", () => {
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;

  it("says the whole rule when a daily rule carries several hours", () => {
    const rule = "FREQ=DAILY;BYHOUR=9,17";
    const start = "20261116T090000";
    expect(repeatLine(rule, start, english, "en")).toBe(english("actions.repeat.rule", { rule }));
  });

  it("says the whole rule when a weekly weekday rule carries several minutes", () => {
    const rule = "FREQ=WEEKLY;BYDAY=MO;BYMINUTE=0,30";
    const start = "20261116T090000";
    expect(repeatLine(rule, start, english, "en")).toBe(english("actions.repeat.rule", { rule }));
  });

  it("keeps the short line for a single clock time", () => {
    const rule = "FREQ=DAILY;BYHOUR=9";
    expect(repeatLine(rule, "20261116T090000", english, "en")).toBe("Every day");
  });
});
