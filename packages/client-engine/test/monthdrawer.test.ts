import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { messageStamp } from "../src/stamp.js";

/**
 * A long English list repeats its twelve month words; the plain `en` month formatter should run
 * once per month, not once per row. The strings never move: this counts format calls and compares
 * every stamp to an independent formatter's answer, built before the spy goes in.
 */

const NOW = new Date("2026-12-27T12:00:00Z");

/** Days 2 and 15 of every 2025 month, each a row whose stamp dates last year. */
function yearRows(): Array<Pick<EngineMessage, "date">> {
  const rows: Array<Pick<EngineMessage, "date">> = [];
  for (let month = 1; month <= 12; month++) {
    for (const day of [2, 15]) rows.push({ date: new Date(Date.UTC(2025, month - 1, day)).toISOString() });
  }
  return rows;
}

/** The English word for each 2025 month, from a formatter of its own, and the stamp each row must show. */
function expectedStamps(): string[] {
  const words = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
  const out: string[] = [];
  for (let month = 1; month <= 12; month++) {
    for (const day of [2, 15]) {
      out.push(`${day} ${words.format(new Date(Date.UTC(2025, month - 1, day)))} 2025`);
    }
  }
  return out;
}

describe("English month words on a long list", () => {
  it("formats each month once across two passes of a full year", () => {
    const rows = yearRows();
    const expected = expectedStamps();
    // No implementation set: the spy falls through to the original getter, so the
    // stamps stay real while every access to `format` is counted.
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "format", "get");
    let calls = 0;
    let first: string[] = [];
    let second: string[] = [];
    try {
      first = rows.map((m) => messageStamp(m, NOW, "UTC", "en"));
      second = rows.map((m) => messageStamp(m, NOW, "UTC", "en"));
      calls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(first).toEqual(expected);
    expect(second).toEqual(expected);
    // Forty-eight stamps over twelve months: one format each on the cold pass, nothing warm.
    expect(calls).toBeLessThanOrEqual(12);
  });

  it("names the month from the reader's zone, not the reader's clock", () => {
    const lateFebruary = new Date("2025-02-28T23:30:00Z");
    const row = { date: lateFebruary.toISOString() };
    // In Zurich that instant is already the first of March; the stamp must follow the zone.
    expect(messageStamp(row, NOW, "Europe/Zurich", "en")).toBe("1 Mar 2025");
    expect(messageStamp(row, NOW, "UTC", "en")).toBe("28 Feb 2025");
  });
});