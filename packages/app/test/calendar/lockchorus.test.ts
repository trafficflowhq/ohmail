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

const words: Record<string, string> = { "edit.cancelled": "Cancelled", "edit.readOnlyCalendar": "View only" };
const calendar = ((key: string) => words[key] ?? key) as unknown as Text;

type SegmentFixture = Parameters<typeof timedLabel>[0];
type Item = SegmentFixture["item"];

const lunch = (extra: Partial<CalendarEventView> = {}): Item =>
  ({ title: "Lunch", state: "plain", ...extra }) as Item;

describe("the read-only lock is heard on day and week chips", () => {
  it("adds the lock word to a plain timed name", () => {
    expect(
      timedLabel(
        { item: lunch({ viewOnly: true }), from: 720, to: 780, before: false, after: false },
        view,
        calendar,
        "en",
      ),
    ).toBe("Lunch, 12:00 to 13:00, View only");
  });

  it("adds it after the struck word of a cancelled whole day too", () => {
    expect(allDayLabel(lunch({ state: "off", viewOnly: true }), view, calendar)).toBe(
      "Lunch, all day, Cancelled, View only",
    );
  });

  it("leaves a plain timed name alone when the item is editable", () => {
    expect(
      timedLabel(
        { item: lunch({ viewOnly: false }), from: 720, to: 780, before: false, after: false },
        view,
        calendar,
        "en",
      ),
    ).toBe("Lunch, 12:00 to 13:00");
  });
});
