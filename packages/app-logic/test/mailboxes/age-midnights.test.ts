import { describe, expect, it } from "vitest";
import { stampsOf } from "../../src/mailboxes/pane/stamps.js";

/**
 * WHY THE AGE OF A LETTER IS COUNTED IN LOCAL MIDNIGHTS, NOT IN FULL DAYS. A check at 23:00 before midnight is
 * "yesterday" even though the full days in between are more than one: the date changed twice across the gap.
 * Counting seconds instead says "two days ago" for something the reader saw only hours ago.
 */
describe("stampsOf ago, across a midnight", () => {
  it("counts local days in the reader's zone, not whole days", () => {
    const stamps = stampsOf("en", "UTC", "just now");
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-03T00:00Z")).rel).toBe("2 days ago");
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-02T23:00Z")).rel).toBe("yesterday");
  });

  it("says the same words in the other language", () => {
    const stamps = stampsOf("de", "UTC", "gerade eben");
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-03T00:00Z")).rel).toBe("vorgestern");
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-02T23:00Z")).rel).toBe("gestern");
  });

  it("keeps yesterday for a zone where the check already crossed midnight", () => {
    const stamps = stampsOf("en", "Europe/Zurich", "just now");
    // In Zurich the letter arrived at midnight of the 2nd and the check stands on the 3rd, an hour in.
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-03T00:00Z")).rel).toBe("yesterday");
    // The check itself is already past Zurich midnight too.
    expect(stamps.ago("2026-12-01T23:00Z", Date.parse("2026-12-02T23:00Z")).rel).toBe("yesterday");
  });

  it("leaves the hour and minute bands alone", () => {
    const stamps = stampsOf("en", "UTC", "just now");
    expect(stamps.ago("2026-12-02T23:00Z", Date.parse("2026-12-03T00:00Z")).rel).toBe("1 hour ago");
    expect(stamps.ago("2026-12-02T23:58Z", Date.parse("2026-12-03T00:00Z")).rel).toBe("2 minutes ago");
  });
});
