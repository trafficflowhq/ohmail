/**
 * A whole-day alert names the reader's own day, not the lead it promised: today's all-day event says
 * "Today, all day." whatever the lead, and a dated start (a Monday across a clock change) says its
 * date in the summary's shape, never "tomorrow".
 */
import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import type { NoticeFacts } from "@ohmail/client-engine";
import { noticeWordingOf } from "../app/shell/notice-emitter";
import EN from "../messages/en.json";
import DE from "../messages/de.json";

const MESSAGES = { en: EN, de: DE } as const;

function wordingIn(locale: "en" | "de") {
  const t = createTranslator({
    locale,
    messages: MESSAGES[locale] as Record<string, unknown>,
    namespace: "frame.systemNotice",
  });
  return noticeWordingOf(
    (key, values) => (t as (k: string, v?: Record<string, string | number>) => string)(key, values),
  );
}

function allDayFacts(day: "today" | "tomorrow" | { month: number; dom: number; dow: number }, leadMin: number): NoticeFacts {
  return {
    kind: "cal_alert", eventId: "e1",
    at: { hour: 0, minute: 0, day }, allDay: true, leadMin, acts: [],
  };
}

describe("a whole-day browser alert names the reader's day", () => {
  it("says today for an all-day event starting today, whatever the lead", () => {
    const facts = allDayFacts("today", 1);
    expect(wordingIn("en").body(facts)).toBe("Today, all day.");
    expect(wordingIn("de").body(facts)).toBe("Heute, ganztägig.");
  });

  it("names the dated start for a start further out, across the clock change", () => {
    const facts = allDayFacts({ month: 3, dom: 30, dow: 1 }, 1440);
    expect(wordingIn("en").body(facts)).toBe("Mon 30 Mar · All day");
    expect(wordingIn("de").body(facts)).toBe("Mo., 30. März · Ganztägig");
  });

  it("keeps tomorrow for an all-day event starting tomorrow", () => {
    const facts = allDayFacts("tomorrow", 1440);
    expect(wordingIn("en").body(facts)).toBe("Tomorrow, all day.");
    expect(wordingIn("de").body(facts)).toBe("Morgen, ganztägig.");
  });
});