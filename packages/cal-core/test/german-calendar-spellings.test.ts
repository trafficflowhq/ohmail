/**
 * German cancellations and opening hours written without umlauts (ae, oe, ue) must count like the
 * umlaut spelling: the appointment stays out of the suggestions.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "@ohmail/cal-core/found/rules";
import type { FoundContext, FoundLetter, FoundReading } from "@ohmail/cal-core";
import { intlZones } from "@ohmail/cal-core/time/zones";

const zones = intlZones();
const INSTANT = Date.UTC(2026, 10, 9, 10);

const read = (subject: string, body: string): FoundReading =>
  readFound(
    {
      subject,
      body,
      sentAt: { kind: "instant", epochMs: INSTANT },
      language: "de",
      place: "ohbox",
    } as FoundLetter,
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: INSTANT },
      zones,
    } as FoundContext,
  );

const keysOf = (r: FoundReading): string[] => r.findings.map((f) => f.key);

describe("German spellings without umlauts", () => {
  it("holds back a course cancelled as entfaellt", () => {
    expect(keysOf(read("Kurs", "Kurs morgen um 19:30 entfaellt"))).toEqual([]);
  });

  it("holds back a course that faellt aus", () => {
    expect(keysOf(read("Kurs", "Kurs morgen um 19:30 faellt aus"))).toEqual([]);
  });

  it("holds back Buerozeiten", () => {
    expect(keysOf(read("Info", "Buerozeiten: Dienstag um 19:30"))).toEqual([]);
  });

  it("holds back Geschaeftszeiten", () => {
    expect(keysOf(read("Info", "Geschaeftszeiten: Dienstag um 19:30"))).toEqual([]);
  });

  it("holds back Oeffnungszeiten", () => {
    expect(keysOf(read("Info", "Oeffnungszeiten: Dienstag um 19:30"))).toEqual([]);
  });

  it("still offers the plain course time", () => {
    expect(keysOf(read("Kurs", "Kurs morgen um 19:30"))).toEqual(["2026-11-10T19:30"]);
  });
});
