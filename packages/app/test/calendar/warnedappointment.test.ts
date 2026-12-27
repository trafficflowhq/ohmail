import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import { allDayLabel, withSaveFailure } from "../../src/calendar/chip-label.js";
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

type Item = Pick<CalendarEventView, "title" | "state" | "status">;

const lunch = (extra: Partial<Item> = {}): Item => ({ title: "Lunch", state: "plain", ...extra }) as Item;

const failed = { mark: "warn" as const, failed: true, text: "Not saved" };

describe("a failed save speaks its words into the name", () => {
  it("adds Not saved to an all-day name", () => {
    expect(allDayLabel(lunch({ status: failed }) as CalendarEventView, view, calendar)).toBe(
      "Lunch, all day, Not saved",
    );
  });

  it("adds it after a month's clock-and-day name too", () => {
    expect(withSaveFailure("10:00 Lunch, Monday", lunch({ status: failed }))).toBe(
      "10:00 Lunch, Monday, Not saved",
    );
  });

  it("keeps names whole when nothing failed", () => {
    expect(allDayLabel(lunch() as CalendarEventView, view, calendar)).toBe("Lunch, all day");
    expect(withSaveFailure(undefined, lunch({ status: null }))).toBeUndefined();
  });

  it("does not say the same words twice", () => {
    const item = lunch({ status: { ...failed, text: "Lunch, Not saved" } });
    expect(withSaveFailure("Lunch, all day", item)).toBe("Lunch, all day, Lunch, Not saved");
    expect(withSaveFailure("Lunch, Not saved", item)).toBe("Lunch, Not saved");
  });
});
