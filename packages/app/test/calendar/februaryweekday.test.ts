import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("a yearly rule starting in January names February correctly", () => {
  const start = "20260131";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;

  it("names February for the first Monday of February", () => {
    const rule = "FREQ=YEARLY;BYMONTH=2;BYDAY=1MO";
    expect(repeatLine(rule, start, english, "en")).toBe("Every year on the first Monday of February");
    expect(repeatLine(rule, start, german, "de")).toBe("Jedes Jahr am ersten Montag im Februar");
  });

  it("names the 29th for the 29th day of February", () => {
    const rule = "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29";
    expect(repeatLine(rule, start, english, "en")).toBe("Every year on 29 February");
    expect(repeatLine(rule, start, german, "de")).toBe("Jedes Jahr am 29. Februar");
  });
});
