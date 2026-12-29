/**
 * "entfallen" also waives a fee: "Für Mitglieder entfallen die Gebühren" says nothing of the
 * meeting, while "Der Termin entfällt" and a meeting word beside the verb still cancel.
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

describe("a waived fee is no cancellation", () => {
  it("waived fees for members leave the meeting standing", () => {
    const r = read("Für Mitglieder entfallen morgen um 14 Uhr die Gebühren.");
    expect(r.findings.map((f) => f.key)).toEqual(["2026-11-11T14:00"]);
  });

  it("a Termin that falls away cancels", () => {
    const r = read("Der Termin morgen um 14 Uhr entfällt.");
    expect(r.findings).toEqual([]);
    expect(r.askable).toEqual([]);
  });

  it("a Kurs that falls away cancels beside a registration that stands", () => {
    const r = read("Bei Regen entfällt der Kurs morgen um 14 Uhr, die Anmeldung bleibt gültig.");
    expect(r.findings).toEqual([]);
    expect(r.askable).toEqual([]);
  });

  it("a waived entry fee leaves the concert standing", () => {
    const r = read("Es entfällt der Eintritt für das Konzert morgen um 14 Uhr.");
    expect(r.findings.map((f) => f.key)).toEqual(["2026-11-11T14:00"]);
  });

  it("a Sitzung that must fall away cancels", () => {
    const r = read("Die Sitzung morgen um 14 Uhr muss leider entfallen.");
    expect(r.findings).toEqual([]);
    expect(r.askable).toEqual([]);
  });

  it("a concert that falls away cancels, whatever is said of its costs in the next clause", () => {
    for (const body of [
      "Das Konzert morgen um 14 Uhr entfällt, die Kosten werden erstattet.",
      "Das Konzert morgen um 14 Uhr entfällt und die Gebühren werden erstattet.",
      "Das Konzert morgen um 14 Uhr entfällt – Eintritt wird erstattet.",
    ]) {
      const r = read(body);
      expect([body, r.findings, r.askable]).toEqual([body, [], []]);
    }
  });

  it("a meeting that stands keeps standing where the next clause waives its costs", () => {
    for (const body of [
      "Das Treffen findet morgen um 14 Uhr statt, die Gebühren entfallen.",
      "Eintritt und Gebühren entfallen morgen um 14 Uhr.",
    ])
      expect([body, read(body).findings.map((f) => f.key)]).toEqual([body, ["2026-11-11T14:00"]]);
  });
});
