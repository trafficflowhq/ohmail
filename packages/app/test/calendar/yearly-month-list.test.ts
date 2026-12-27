import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("a yearly meeting in several named months reads out each date", () => {
  const start = "20270105";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("names every month with its day in en and de", () => {
    const rule = "FREQ=YEARLY;BYMONTH=7,1;BYMONTHDAY=5;COUNT=4";
    expect(repeatLine(rule, start, english, "en")).toBe("Every year on 5 January and 5 July, 4 times");
    expect(repeatLine(rule, start, german, "de")).toBe("Jedes Jahr am 5. Januar und 5. Juli, 4 Mal");
  });

  it("falls back to the whole rule when no day is named in en and de", () => {
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      const rule = "FREQ=YEARLY;BYMONTH=2,4";
      expect(repeatLine(rule, start, t, locale)).toBe(t("actions.repeat.rule", { rule }));
    }
  });
});
