/**
 * Cancellation nouns in German letters: "Stornierung" and "Annullierung" cancel a sentence like
 * their participles do, so no appointment is proposed for a cancelled meeting.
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

const read = (body: string): ReturnType<typeof readFound> =>
  readFound({ subject: "", body, sentAt, language: "de", place: "ohbox" } as FoundLetter, context);

describe("German cancellation nouns", () => {
  it("offers nothing for a cancelled appointment: Stornierung", () => {
    const r = read("Stornierung: Termin morgen um 14 Uhr");
    expect(r.findings).toEqual([]);
    expect(r.askable).toEqual([]);
  });

  it("offers nothing for a cancelled appointment: Annullierung", () => {
    const r = read("Annullierung: Termin morgen um 14 Uhr");
    expect(r.findings).toEqual([]);
    expect(r.askable).toEqual([]);
  });

  it("still offers the plain appointment", () => {
    const r = read("Termin morgen um 14 Uhr");
    expect(r.findings.map((f) => f.key)).toEqual(["2026-11-11T14:00"]);
  });
});
