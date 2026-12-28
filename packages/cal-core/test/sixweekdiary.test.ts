/**
 * A meeting "in six weeks" (or "sechs Wochen") names a date far away, not the coming Friday: the
 * grammar must count six weeks off like any other number word before it holds a weekday.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundContext, FoundLetter } from "@ohmail/cal-core";
import { intlZones } from "@ohmail/cal-core/time/zones";

const zones = intlZones();
const sentAt = { kind: "instant", epochMs: Date.parse("2026-11-10T09:00Z") } as const;

const context: FoundContext = {
  zone: "Europe/Zurich",
  now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00Z") },
  zones,
};

const read = (body: string, language: "en" | "de"): ReturnType<typeof readFound> =>
  readFound({ subject: "", body, sentAt, language, place: "ohbox" } as FoundLetter, context);

describe("a weekday weeks off", () => {
  it("holds nothing for an English meeting six weeks off", () => {
    const r = read("Meeting Friday in six weeks at 14:00", "en");
    expect(r.findings).toEqual([]);
    expect(r.notOffered.map((n) => n.why)).toEqual(["ambiguous_day"]);
    expect(r.askable.length).toBe(1);
  });

  it("asks the same for an English meeting six weeks off as with the digit 6", () => {
    const word = read("Meeting Friday in six weeks at 14:00", "en");
    const digit = read("Meeting Friday in 6 weeks at 14:00", "en");
    expect(digit.findings).toEqual([]);
    expect(word.askable.length).toBe(digit.askable.length);
    expect(word.notOffered.map((n) => n.why)).toEqual(digit.notOffered.map((n) => n.why));
  });

  it("holds nothing for a German meeting sechs Wochen off", () => {
    const r = read("Termin Freitag in sechs Wochen um 14 Uhr", "de");
    expect(r.findings).toEqual([]);
    expect(r.notOffered.map((n) => n.why)).toEqual(["ambiguous_day"]);
    expect(r.askable.length).toBe(1);
  });

  it("asks the same for a German meeting sechs Wochen off as with the digit 6", () => {
    const word = read("Termin Freitag in sechs Wochen um 14 Uhr", "de");
    const digit = read("Termin Freitag in 6 Wochen um 14 Uhr", "de");
    expect(digit.findings).toEqual([]);
    expect(word.askable.length).toBe(digit.askable.length);
    expect(word.notOffered.map((n) => n.why)).toEqual(digit.notOffered.map((n) => n.why));
  });

  it("still holds the coming Friday when no weeks are said", () => {
    const r = read("Meeting Friday at 14:00", "en");
    expect(r.findings.map((f) => f.key)).toEqual(["2026-11-13T14:00"]);
  });
});
