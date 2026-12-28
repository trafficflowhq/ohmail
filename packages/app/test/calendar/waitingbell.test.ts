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

describe("a waiting save speaks its words into the name", () => {
  it("adds the device mark's words to an all-day name", () => {
    const item = lunch({
      status: { mark: "device", failed: false, text: "On this device · offline" },
    });
    expect(allDayLabel(item as CalendarEventView, view, calendar)).toBe(
      "Lunch, all day, On this device · offline",
    );
  });

  it("adds the server mark's words after a month's clock-and-day name", () => {
    const item = lunch({
      status: { mark: "server", failed: false, text: "At ohmail · waiting for Outlook" },
    });
    expect(withSaveFailure("10:00 Lunch, Monday", item)).toBe(
      "10:00 Lunch, Monday, At ohmail · waiting for Outlook",
    );
  });

  it("keeps an unmarked confirmation silent", () => {
    const item = lunch({ status: { confirmed: true, failed: false, text: "Saved" } });
    expect(allDayLabel(item as CalendarEventView, view, calendar)).toBe("Lunch, all day");
  });
});
