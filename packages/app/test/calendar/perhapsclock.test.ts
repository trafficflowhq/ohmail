/** Day and week hear the tentative word for the ear, as the month already does. */
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { allDayLabel, timedLabel } from "../../src/calendar/chip-label.js";
import { spokenLine } from "../../src/month/spoken-run.js";
import type { CalendarEventView } from "../../src/calendar/view.js";
import type { Text } from "../../src/text/index.js";
import dayEn from "../../messages/day.en.json" with { type: "json" };

const view = createTranslator({
  locale: "en",
  messages: dayEn as Parameters<typeof createTranslator>[0]["messages"],
  namespace: "day" as never,
}) as unknown as Text;

const saying: Record<string, string> = {
  toAnswer: "to answer",
  "edit.cancelled": "struck",
  "edit.maybe": "maybe",
  "edit.readOnlyCalendar": "View only",
  "create.toWord": "to",
};
const calendar = ((key: string) => saying[key] ?? key) as unknown as Text;

type Item = Parameters<typeof timedLabel>[0]["item"];
const lunch = (extra: Partial<CalendarEventView> = {}): Item =>
  ({ title: "Lunch", state: "to-answer", ...extra }) as Item;

const duty = { title: "Duty", state: "maybe", waits: true, viewOnly: false } as unknown as ViewEvent;

describe("day and week hear a tentative meeting", () => {
  it("says a timed chip is maybe after its hours", () => {
    expect(
      timedLabel(
        { item: lunch({ state: "maybe" }), from: 720, to: 780, before: false, after: false },
        view,
        calendar,
        "en",
      ),
    ).toBe("Lunch, 12:00 to 13:00, maybe");
  });

  it("says an all-day chip is too", () => {
    expect(allDayLabel(lunch({ state: "maybe" }), view, calendar)).toBe("Lunch, all day, maybe");
  });

  it("keeps letter, maybe and view only in order", () => {
    const letter = { id: "l", cancelled: false, text: "Changed" };
    expect(allDayLabel(lunch({ state: "maybe", viewOnly: true, letter }), view, calendar)).toBe(
      "Lunch, all day, Changed, maybe, View only",
    );
  });

  it("leaves the month's spoken line as it was", () => {
    expect(spokenLine({ item: duty, startMinute: 540 }, "2026-11-01", calendar, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November, maybe",
    );
  });
});
