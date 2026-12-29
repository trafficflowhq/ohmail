import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("a yearly meeting on one weekday in each of two named months names both", () => {
  const start = "20270104";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("names both months of the numbered weekday in en and de", () => {
    const rule = "FREQ=YEARLY;BYMONTH=7,1;BYDAY=1MO;COUNT=4";
    expect(repeatLine(rule, start, english, "en")).toBe(
      "Every year on the first Monday of January and July, 4 times",
    );
    expect(repeatLine(rule, start, german, "de")).toBe(
      "Jedes Jahr am ersten Montag im Januar und Juli, 4 Mal",
    );
  });

  it("falls back to the whole rule when a set position picks across the year in en and de", () => {
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      const rule = "FREQ=YEARLY;BYMONTH=1,7;BYDAY=MO;BYSETPOS=1";
      expect(repeatLine(rule, start, t, locale)).toBe(t("actions.repeat.rule", { rule }));
    }
  });
});
