/**
 * The half spoken after o'clock reaches the face: "3 o'clock pm" is three in the afternoon,
 * while "3 o'clock" alone names no time.
 */
import { describe, expect, it } from "vitest";
import type { FoundContext, FoundLetter, PlainDate, ZonedTime } from "@ohmail/cal-core";
import { readFound } from "@ohmail/cal-core/found/rules";
import { intlZones } from "@ohmail/cal-core/time/zones";
import { at } from "./support.js";

const context: FoundContext = {
  zone: "Europe/Zurich",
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

/** A zoned time as the person's clock reads it: `2026-11-21T15:00`. */
function wall(t: PlainDate | ZonedTime): string {
  const p = (n: number) => String(n).padStart(2, "0");
  if (t.kind === "date") return `${t.year}-${p(t.month)}-${p(t.day)}`;
  const w = t.wall;
  return `${w.year}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}`;
}

const readingOf = (range: string): { start: string; zoned: boolean } => {
  const r = readFound(letter(`Meeting on 21 November 2026 at ${range}.`), context);
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${range}"`);
  return { start: wall(f.event.start), zoned: f.event.start.kind === "zoned" };
};

describe("the half spoken after o'clock", () => {
  it("takes pm off a three", () => {
    expect(readingOf("3 o'clock pm")).toEqual({ start: "2026-11-21T15:00", zoned: true });
  });
  it("takes a.m. off a nine", () => {
    expect(readingOf("9 o'clock a.m.")).toEqual({ start: "2026-11-21T09:00", zoned: true });
  });
  it("finds nothing in an o'clock with no half", () => {
    const r = readFound(letter("Meeting on 21 November 2026 at 3 o'clock."), context);
    expect(r.findings).toHaveLength(0);
  });
});
