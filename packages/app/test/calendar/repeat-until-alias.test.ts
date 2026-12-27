import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import { repeatLine } from "../../src/calendar/EventActionQuestion.js";
import type { Text } from "../../src/text/index.js";

describe("a repeating invitation's end in a Windows zone", () => {
  const start = "20260131T090000";
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const rule = "FREQ=WEEKLY;UNTIL=20270102T013000Z";

  it("reads an Eastern Standard Time end on its IANA zone", () => {
    const line = repeatLine(rule, start, english, "en", "Eastern Standard Time");
    expect(line).toBe(repeatLine(rule, start, english, "en", "America/New_York"));
    expect(line).toContain("1 Jan 2027");
  });

  it("keeps the same end on UTC in UTC", () => {
    expect(repeatLine(rule, start, english, "en", "UTC")).toContain("2 Jan 2027");
  });

  it("keeps a floating end on its own date", () => {
    expect(repeatLine("FREQ=WEEKLY;UNTIL=20270102", start, english, "en", "Eastern Standard Time")).toContain(
      "2 Jan 2027",
    );
  });

  it("says the whole rule when the platform cannot know the zone", () => {
    expect(repeatLine(rule, start, english, "en", "Lost/Clock")).toBe(
      english("actions.repeat.rule", { rule }),
    );
  });
});
