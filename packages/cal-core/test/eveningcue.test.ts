/**
 * The word for this evening names its day and the night half at once: a clock beside it reads that evening,
 * an hour the night cannot place stays a guess with no finding.
 */
import { describe, expect, it } from "vitest";
import type { FoundContext, FoundLetter, ZonedTime } from "@ohmail/cal-core";
import { readFound } from "@ohmail/cal-core/found/rules";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { at } from "./support.js";

const context: FoundContext = {
  zone: "UTC",
  now: { kind: "instant", epochMs: at("2026-11-10T12:00Z") },
  zones: intlZones(),
};

const letter = (body: string): FoundLetter => ({
  subject: "Meeting",
  body,
  sentAt: { kind: "instant", epochMs: at("2026-11-10T12:00Z") },
  language: "en",
  place: "ohbox",
});

/** A time as the person's clock reads it: `2026-11-10T20:00`. */
function wall(t: ZonedTime): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const w = t.wall;
  return `${w.year}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}`;
}

const readingOf = (body: string): { kind: string; start: string } | null => {
  const r = readFound(letter(body), context);
  if (r.findings.length === 0) return null;
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${body}"`);
  return { kind: f.event.start.kind, start: wall(f.event.start as ZonedTime) };
};

const EVENING = ["to", "night"].join("");

describe("the word for this evening before a clock", () => {
  it("reads an eight o'clock evening with the pm marker", () => {
    expect(readingOf(`Meeting ${EVENING} at 8pm.`)).toEqual({
      kind: "zoned",
      start: "2026-11-10T20:00",
    });
  });
  it("moves an eight thirty evening into the night", () => {
    expect(readingOf(`Meeting ${EVENING} at 8:30.`)).toEqual({
      kind: "zoned",
      start: "2026-11-10T20:30",
    });
  });
  it("leaves a one thirty with no night reading", () => {
    expect(readingOf(`Meeting ${EVENING} at 1:30.`)).toBeNull();
  });
});
