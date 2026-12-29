/**
 * A summary opened during an overnight shift: a start from the night before is named with its own
 * date, so the evening before never reads as the coming one; a start from this morning stays a plain time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import { noticeWordingOf } from "../app/shell/notice-emitter";
import EN from "../messages/en.json";
import DE from "../messages/de.json";

const MESSAGES = { en: EN, de: DE } as const;

function wordingIn(locale: "en" | "de") {
  const t = createTranslator({ locale, messages: MESSAGES[locale] as Record<string, unknown>, namespace: "frame.systemNotice" });
  return noticeWordingOf((key, values) => (t as (k: string, v?: Record<string, string | number>) => string)(key, values));
}

// The morning after the night shift: what began the evening before is already behind the reader.
const NOW = Date.UTC(2026, 10, 16, 6);

const AGENDA: Parameters<NonNullable<ReturnType<typeof noticeWordingOf>["summary"]>>[0]["agenda"] = [
  { label: { as: "title", text: "Shift" }, startMs: Date.UTC(2026, 10, 15, 22), allDay: false },
  { label: { as: "title", text: "Desk" }, startMs: Date.UTC(2026, 10, 16, 8), allDay: false },
];

afterEach(() => { vi.restoreAllMocks(); });

describe("the summary at the turn of a shift", () => {
  it("names a start from the night before with its date, in English and in German", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const lines = (locale: "en" | "de") =>
      wordingIn(locale).summary?.({ zone: "Europe/Zurich", agenda: AGENDA }, 2)?.body.split("\n") ?? [];
    expect(lines("en")[0]).toBe("Sun 15 Nov, 23:00 · Shift");
    expect(lines("de")[0]).toBe("So., 15. Nov., 23:00 · Shift");
  });

  it("keeps a start from this morning as the plain time, in English and in German", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const lines = (locale: "en" | "de") =>
      wordingIn(locale).summary?.({ zone: "Europe/Zurich", agenda: AGENDA }, 2)?.body.split("\n") ?? [];
    expect(lines("en")[1]).toBe("09:00 · Desk");
    expect(lines("de")[1]).toBe("09:00 · Desk");
  });
});