import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import { allDayLabel, timedLabel } from "../../src/calendar/chip-label.js";
import type { CalendarEventView } from "../../src/calendar/view.js";
import type { Text } from "../../src/text/index.js";
import dayEn from "../../messages/day.en.json" with { type: "json" };

const view = createTranslator({
  locale: "en",
  messages: dayEn as Parameters<typeof createTranslator>[0]["messages"],
  namespace: "day" as never,
}) as unknown as Text;

const words: Record<string, string> = { toAnswer: "to answer", "edit.cancelled": "struck" };
const calendar = ((key: string) => words[key] ?? key) as unknown as Text;

type SegmentFixture = Parameters<typeof timedLabel>[0];
type Item = SegmentFixture["item"];

const lunch = (extra: Partial<CalendarEventView> = {}): Item =>
  ({ title: "Lunch", state: "to-answer", ...extra }) as Item;

describe("which invitations still wait for an answer", () => {
  it("names the unanswered question after a timed name", () => {
    expect(
      timedLabel({ item: lunch(), from: 720, to: 780, before: false, after: false }, view, calendar, "en"),
    ).toBe("Lunch, 12:00 to 13:00, to answer");
  });

  it("says it after an all-day name too", () => {
    expect(allDayLabel(lunch(), view, calendar)).toBe("Lunch, all day, to answer");
  });

  it("lets a change letter speak its own words instead", () => {
    const letter = { id: "l", cancelled: false, text: "Changed" };
    expect(allDayLabel(lunch({ letter }), view, calendar)).toBe("Lunch, all day, Changed");
  });
});
