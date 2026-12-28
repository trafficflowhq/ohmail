/**
 * An alert that rings seconds after the start names the start, not "now": a fraction of a minute past
 * the start rounds to zero minutes, and zero minutes must not read as "starts now".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import type { NoticeFacts } from "@ohmail/client-engine";
import { noticeWordingOf } from "../app/shell/notice-emitter";
import EN from "../messages/en.json";
import DE from "../messages/de.json";

const MESSAGES = { en: EN, de: DE } as const;

/** The meeting's start, and the tab wakes at this instant. */
const START_MS = Date.parse("2026-12-28T09:00:00Z");

function wordingIn(locale: "en" | "de") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] as Record<string, unknown>, namespace: "frame.systemNotice" });
  return noticeWordingOf((key, values) => (t as (k: string, v?: Record<string, string | number>) => string)(key, values));
}

function alertFacts(startMs: number, leadMin: number): NoticeFacts {
  return {
    kind: "cal_alert", eventId: "e1",
    at: { hour: 9, minute: 0, day: "today" }, allDay: false, leadMin, acts: [], startMs,
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("an alert of a tab that woke seconds after the start", () => {
  it("names the start when the tab woke just past it, and says 'now' nowhere in the last minute", () => {
    vi.spyOn(Date, "now").mockReturnValue(START_MS + 59_000);
    const late = alertFacts(START_MS, 10);
    expect(wordingIn("en").body(late)).toContain("today, 09:00");
    expect(wordingIn("de").body(late)).toContain("heute, 09:00");
  });

  it("still says 'now' at the start itself", () => {
    vi.spyOn(Date, "now").mockReturnValue(START_MS);
    const exact = alertFacts(START_MS, 10);
    expect(wordingIn("en").body(exact)).toBe("Starts now.");
    expect(wordingIn("de").body(exact)).toBe("Beginnt jetzt.");
  });
});