import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("clock positions make a placed monthly weekday fall back to the whole rule", () => {
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("says the whole rule when one position carries several clock times, in en and de", () => {
    const rule = "FREQ=MONTHLY;BYDAY=MO;BYHOUR=9,17;BYSETPOS=2";
    const start = "20260105T170000";
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      expect(repeatLine(rule, start, t, locale)).toBe(t("actions.repeat.rule", { rule }));
    }
  });

  it("keeps the short line for a single clock time", () => {
    const rule = "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=2";
    expect(repeatLine(rule, "20260112T170000", english, "en")).toBe("Every month on the second Monday");
  });
});
