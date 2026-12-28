/**
 * An alert that rings after a sleeping tab woke late says the remaining time, not the promised lead:
 * a ten-minute alert two minutes late for a nine o'clock start says eight, and one past its start
 * names the start instead.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import type { NoticeFacts } from "@ohmail/client-engine";
import { noticeWordingOf } from "../app/shell/notice-emitter";
import EN from "../messages/en.json";
import DE from "../messages/de.json";

const MESSAGES = { en: EN, de: DE } as const;

/** Fixed instant the wording reads the clock from: the tab wakes at this minute. */
const WAKE_MS = Date.parse("2026-12-27T08:52:00Z");

function wordingIn(locale: "en" | "de") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] as Record<string, unknown>, namespace: "frame.systemNotice" });
  return noticeWordingOf((key, values) => (t as (k: string, v?: Record<string, string | number>) => string)(key, values));
}

function alertFacts(hour: number, minute: number, startMs: number, leadMin: number): NoticeFacts {
  return {
    kind: "cal_alert", eventId: "e1",
    at: { hour, minute, day: "today" }, allDay: false, leadMin, acts: [], startMs,
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("an alert of a tab that slept past its minute", () => {
  it("says the remaining whole minutes, not the original lead, when it wakes two minutes late", () => {
    vi.spyOn(Date, "now").mockReturnValue(WAKE_MS);
    const facts = alertFacts(9, 0, Date.parse("2026-12-27T09:00:00Z"), 10);
    expect(wordingIn("en").body(facts)).toBe("Starts in 8 minutes.");
    expect(wordingIn("de").body(facts)).toBe("Beginnt in 8 Minuten.");
  });

  it("names the start when the alert wakes past it, and keeps the lead while time remains", () => {
    vi.spyOn(Date, "now").mockReturnValue(WAKE_MS);
    const late = alertFacts(8, 51, Date.parse("2026-12-27T08:51:00Z"), 1);
    expect(wordingIn("en").body(late)).toContain("today, 08:51");
    expect(wordingIn("de").body(late)).toContain("heute, 08:51");
    const control = alertFacts(9, 2, Date.parse("2026-12-27T09:02:00Z"), 10);
    expect(wordingIn("en").body(control)).toBe("Starts in 10 minutes.");
    expect(wordingIn("de").body(control)).toBe("Beginnt in 10 Minuten.");
  });
});