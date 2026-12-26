import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("a yearly rule that names only a day is not tied to January", () => {
  const start = "20260105";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("falls back to the whole rule when a yearly day has no month", () => {
    const rule = "FREQ=YEARLY;BYMONTHDAY=5";
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      expect(repeatLine(rule, start, t, locale)).toBe(t("actions.repeat.rule", { rule }));
    }
  });

  it("keeps the January sentence when a yearly rule names its month", () => {
    const rule = "FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=5";
    expect(repeatLine(rule, start, english, "en")).toBe("Every year on 5 January");
    expect(repeatLine(rule, start, german, "de")).toBe("Jedes Jahr am 5. Januar");
  });
});
