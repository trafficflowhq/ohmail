/**
 * The half a range end names is the half of its unmarked start: "3:30-4:30am" begins in the morning
 * before its end, not in the afternoon after it.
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

/** A time as the person's clock reads it: `2026-11-21T03:30`. */
function wall(t: PlainDate | ZonedTime): string {
  const p = (n: number) => String(n).padStart(2, "0");
  if (t.kind === "date") return `${t.year}-${p(t.month)}-${p(t.day)}`;
  const w = t.wall;
  return `${w.year}-${p(w.month)}-${p(w.day)}T${p(w.hour)}:${p(w.minute)}`;
}

const readingOf = (range: string): { start: string; end: string | null; endGiven: boolean } => {
  const r = readFound(letter(`Meeting on 21 November 2026 at ${range}.`), context);
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${range}"`);
  return {
    start: wall(f.event.start),
    end: f.event.end === null ? null : wall(f.event.end),
    endGiven: f.event.endGiven,
  };
};

describe("the half named at the end of a range", () => {
  it("puts an unmarked morning colon start before the am end", () => {
    expect(readingOf("3:30-4:30am")).toEqual({
      start: "2026-11-21T03:30",
      end: "2026-11-21T04:30",
      endGiven: true,
    });
  });
  it("puts an unmarked evening colon start before the pm end", () => {
    expect(readingOf("9:30-10:30pm")).toEqual({
      start: "2026-11-21T21:30",
      end: "2026-11-21T22:30",
      endGiven: true,
    });
  });
  it("keeps a two-digit start as written before the pm end", () => {
    expect(readingOf("11:30-1:30pm")).toEqual({
      start: "2026-11-21T11:30",
      end: "2026-11-21T13:30",
      endGiven: true,
    });
  });
});
