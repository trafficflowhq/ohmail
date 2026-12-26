import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { messageStamp } from "../src/stamp.js";

/**
 * A long German list repeats its twelve month words; the formatter behind them should run once
 * per month, not once per row. The strings themselves never move: this counts format calls and
 * compares every stamp to an independent formatter's answer, built before the spy goes in.
 */

const NOW = new Date("2026-12-26T12:00:00Z");

/** Days 2 and 15 of every 2025 month, each a row whose stamp dates last year. */
function yearRows(): Array<Pick<EngineMessage, "time" | "date">> {
  const rows: Array<Pick<EngineMessage, "time" | "date">> = [];
  for (let month = 1; month <= 12; month++) {
    for (const day of [2, 15]) rows.push({ date: new Date(Date.UTC(2025, month - 1, day)).toISOString() });
  }
  return rows;
}

/** The German word for each 2025 month, from a formatter of its own, and the stamp each row must show. */
function expectedStamps(): string[] {
  const words = new Intl.DateTimeFormat("de", { day: "numeric", month: "short", timeZone: "UTC" });
  const out: string[] = [];
  for (let month = 1; month <= 12; month++) {
    for (const day of [2, 15]) {
      const parts = words.formatToParts(new Date(Date.UTC(2025, month - 1, day)));
      const word = parts.find((p) => p.type === "month")!.value;
      out.push(`${day} ${word} 2025`);
    }
  }
  return out;
}

describe("German month words on a long list", () => {
  it("formats each month once across two passes of a full year", () => {
    const rows = yearRows();
    const expected = expectedStamps();
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      const first = rows.map((m) => messageStamp(m, NOW, "UTC", "de"));
      const second = rows.map((m) => messageStamp(m, NOW, "UTC", "de"));
      expect(first).toEqual(expected);
      expect(second).toEqual(expected);
      // Twelve months: one format each on the cold pass, nothing on the warm one.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(12);
    } finally {
      spy.mockRestore();
    }
  });

  it("names the month from the reader's zone, not the reader's clock", () => {
    const lateFebruary = new Date("2025-02-28T23:30:00Z");
    const words = new Intl.DateTimeFormat("de", { day: "numeric", month: "short", timeZone: "Europe/Zurich" });
    const marchParts = words.formatToParts(new Date("2025-03-01T12:00:00Z"));
    const marchDay = marchParts.find((p) => p.type === "day")!.value;
    const marchWord = marchParts.find((p) => p.type === "month")!.value;
    // In Zurich that instant is already the first of March; the stamp must follow the zone.
    expect(messageStamp({ date: lateFebruary.toISOString() }, NOW, "Europe/Zurich", "de"))
      .toBe(`${marchDay} ${marchWord} 2025`);
    expect(messageStamp({ date: lateFebruary.toISOString() }, NOW, "UTC", "en")).toBe("28 Feb 2025");
  });
});