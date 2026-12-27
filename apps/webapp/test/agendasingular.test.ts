/**
 * The browser summary's overflow line agrees with Termin in German: one event beyond the agenda
 * limit reads "+1 weiterer Termin", not the plural, and both German catalogues hold the same key.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { noticeWordingOf } from "../app/shell/notice-emitter";
import EN from "../messages/en.json";
import DE from "../messages/de.json";

const MESSAGES = { en: EN, de: DE } as const;

function wordingIn(locale: "en" | "de") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] as Record<string, unknown>, namespace: "frame.systemNotice" });
  return noticeWordingOf((key, values) => (t as (k: string, v?: Record<string, string | number>) => string)(key, values));
}

/** One all-day event on the far side of December, so the summary shows one line. */
const AGENDA = [{ label: { as: "event" } as const, allDay: true, startMs: Date.UTC(2026, 11, 27) }];

function lastLine(locale: "en" | "de", count: number): string {
  const body = wordingIn(locale).summary!({ zone: "UTC", agenda: AGENDA }, count).body;
  const lines = body.split("\n");
  return lines[lines.length - 1]!;
}

describe("the summary's overflow line", () => {
  it("in German, one event beyond the limit is a singular further appointment", () => {
    expect(lastLine("de", 2)).toBe("+1 weiterer Termin");
  });

  it("in German, two or more beyond the limit keep the plural", () => {
    expect(lastLine("de", 3)).toBe("+2 weitere");
  });

  it("in English, one beyond stays as it was", () => {
    expect(lastLine("en", 2)).toBe("+1 more");
  });

  it("the German frame catalogue and the web catalogue hold the same sentence", () => {
    const frame = resolve(process.cwd(), "packages/app/messages/frame.de.json");
    const frameDe = JSON.parse(readFileSync(frame, "utf8")) as { frame: { systemNotice: Record<string, string> } };
    expect(frameDe.frame.systemNotice.summaryMore).toBe(DE.frame.systemNotice.summaryMore);
  });
});