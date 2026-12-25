import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("complex repeats say the whole rule instead of a shorter line", () => {
  const start = "20260105";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it.each([
    "FREQ=DAILY;BYDAY=MO,WE",
    "FREQ=MONTHLY;BYMONTHDAY=5,15;COUNT=6",
    "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1",
    "FREQ=MONTHLY;BYDAY=MO,WE",
    "FREQ=MONTHLY;BYDAY=MO",
    "FREQ=MONTHLY;BYDAY=1MO,3MO",
    "FREQ=MONTHLY;BYMONTH=2,4",
    "FREQ=YEARLY;BYMONTH=2,4",
    "FREQ=YEARLY;BYDAY=1MO",
  ])("falls back to the whole rule for %s in en and de", (rule) => {
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      expect(repeatLine(rule, start, t, locale)).toBe(t("actions.repeat.rule", { rule }));
    }
  });

  it("keeps the short lines for the plain rules", () => {
    expect(repeatLine("FREQ=DAILY", start, english, "en")).toBe("Every day");
    expect(repeatLine("FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR", start, english, "en")).toBe(
      "Every weekday (Mon–Fri)",
    );
    expect(repeatLine("FREQ=MONTHLY;BYMONTHDAY=5", start, english, "en")).toBe("Every month on the 5th");
  });
});
