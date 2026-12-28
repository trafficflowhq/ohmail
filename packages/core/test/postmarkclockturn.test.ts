import { describe, it, expect } from "vitest";
import { parseIcsDate } from "../src/ics.js";

/** A clock change on the reader's wall time: the instant, not the guess, is what the card shows. */
describe("postmark clock turn: a wall time over a DST change resolves to the right instant", () => {
  it("reads a wall time in Zurich's repeated hour at the first of the two instants", () => {
    const t = parseIcsDate("20261025T023000", "Europe/Zurich", null);
    // Autumn change at three: two-thirty shows twice; the earlier instant is winter time.
    expect(t?.epochMs).toBe(Date.parse("2026-10-25T00:30:00Z"));
  });

  it("reads a wall time in New York's skipped hour with the offset before the gap", () => {
    const t = parseIcsDate("20260308T023000", "America/New_York", null);
    // Spring change at two: two-thirty never shows; the pre-gap offset stands.
    expect(t?.epochMs).toBe(Date.parse("2026-03-08T07:30:00Z"));
  });

  it("keeps an ordinary wall time clear of any change on its instant", () => {
    const t = parseIcsDate("20261025T033000", "Europe/Zurich", null);
    expect(t?.epochMs).toBe(Date.parse("2026-10-25T02:30:00Z"));
  });
});