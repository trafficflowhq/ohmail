import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import { timedLabel } from "../../src/calendar/chip-label.js";
import type { Text } from "../../src/text/index.js";
import dayEn from "../../messages/day.en.json" with { type: "json" };

const view = createTranslator({
  locale: "en",
  messages: dayEn as Parameters<typeof createTranslator>[0]["messages"],
  namespace: "day" as never,
}) as unknown as Text;
// A plain event is not cancelled, so the calendar words are never asked for.
const calendar = (() => "") as unknown as Text;

type SegmentFixture = Parameters<typeof timedLabel>[0];

const lunch = (
  from: number,
  to: number,
  extra: Partial<Pick<SegmentFixture, "fold">> = {},
): SegmentFixture => ({
  item: { title: "Lunch" } as SegmentFixture["item"],
  from,
  to,
  before: false,
  after: false,
  ...extra,
});

describe("the spoken minute of a floating meeting", () => {
  it("says the minute on the clock, not the rounded one", () => {
    // The grid keeps the seconds: 11:59:45 stands at minute 719.75 and 12:29:45 at 749.75.
    expect(timedLabel(lunch(719.75, 749.75), view, calendar, "en")).toBe("Lunch, 11:59 to 12:29");
  });

  it("still ends the day at 24:00", () => {
    expect(timedLabel(lunch(1380, 1440), view, calendar, "en")).toBe("Lunch, 23:00 to 24:00");
  });
});
