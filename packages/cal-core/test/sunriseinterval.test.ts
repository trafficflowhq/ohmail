/**
 * A meeting range keeps the half its start names on its end too: a morning range stays in the morning
 * and an evening one in the evening, instead of the end jumping hours away or being dropped.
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
  const r = readFound(letter(`Meeting on Saturday, 21 November 2026 at ${range}.`), context);
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${range}"`);
  return {
    start: wall(f.event.start),
    end: f.event.end === null ? null : wall(f.event.end),
    endGiven: f.event.endGiven,
  };
};

describe("a named morning or evening stays named across a meeting range", () => {
  it("keeps a morning start's end in the morning it names", () => {
    expect(readingOf("6am–7:30")).toEqual({
      start: "2026-11-21T06:00",
      end: "2026-11-21T07:30",
      endGiven: true,
    });
  });
  it("keeps an evening start's end in the evening it names", () => {
    expect(readingOf("7pm–8:30")).toEqual({
      start: "2026-11-21T19:00",
      end: "2026-11-21T20:30",
      endGiven: true,
    });
  });
  it("lets a named evening go before the start's own half", () => {
    expect(readingOf("6am to 7:30 in the evening").end).toBe("2026-11-21T19:30");
  });
  it("keeps a late morning range's end where the plain range leaves it", () => {
    expect(readingOf("11 am to 1:30")).toEqual({
      start: "2026-11-21T11:00",
      end: "2026-11-21T13:30",
      endGiven: true,
    });
  });
});
