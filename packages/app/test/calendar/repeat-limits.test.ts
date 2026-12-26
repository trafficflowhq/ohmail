import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("limits keep a daily or weekly repeat saying the whole rule", () => {
  const start = "20260105";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it.each([
    "FREQ=DAILY;BYMONTH=1",
    "FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;BYMONTH=1",
    "FREQ=WEEKLY;BYDAY=MO,WE;BYSETPOS=1",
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
    expect(repeatLine("FREQ=DAILY", start, german, "de")).toBe("Jeden Tag");
    expect(repeatLine("FREQ=WEEKLY;BYDAY=MO,WE", start, english, "en")).toBe(
      "Every week on Monday and Wednesday",
    );
    expect(repeatLine("FREQ=WEEKLY;BYDAY=MO,WE", start, german, "de")).toBe(
      "Jede Woche am Montag und Mittwoch",
    );
  });
});
