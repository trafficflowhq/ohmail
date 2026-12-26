import { describe, expect, it } from "vitest";
import { agoStamp } from "../../src/text/format.js";
import { setFormatWords } from "../../src/text/format-words.js";
import type { AppLocale } from "../../src/text/locale.js";

/**
 * THE DAY ARM ACROSS A MIDNIGHT CROSSING.
 *
 * At 01:00 UTC on 25 December the last check at 23:00 on the 23rd is 26 hours old: the
 * rounded duration is one day, and `numeric: "auto"` would say "yesterday" — but yesterday
 * was the 24th. When the rounded elapsed days and the civil day difference disagree, the
 * stamp says the rounded count plainly instead of naming a wrong day.
 */

const NOW = Date.parse("2026-12-25T01:00:00Z");

/** Hand the rows' words the given locale in a pinned zone; the register rests again after. */
function withWords<T>(locale: AppLocale, run: () => T): T {
  setFormatWords({ locale: () => locale, zone: () => "UTC", translatorOf: () => null });
  try {
    return run();
  } finally {
    setFormatWords(null);
  }
}

describe("elapsed days across a midnight crossing", () => {
  it("a rounded one-day gap that spans two civil days says the count, not a named day", () => {
    expect(withWords("en", () => agoStamp("2026-12-23T23:00:00Z", NOW).rel)).toBe("1 day ago");
    expect(withWords("de", () => agoStamp("2026-12-23T23:00:00Z", NOW).rel)).toBe("vor 1 Tag");
  });

  it("an exact one-day gap keeps the named day in both languages", () => {
    expect(withWords("en", () => agoStamp("2026-12-24T01:00:00Z", NOW).rel)).toBe("yesterday");
    expect(withWords("de", () => agoStamp("2026-12-24T01:00:00Z", NOW).rel)).toBe("gestern");
  });
});
