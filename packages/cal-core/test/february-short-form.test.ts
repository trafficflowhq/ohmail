/**
 * The letter reader knows the German short month "Febr." beside "Feb.": a meeting written in
 * either is found.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";
import type { FoundContext, FoundLetter, FoundReading } from "../src/found/types.js";

const zones = intlZones();
const sentAt = { kind: "instant" as const, epochMs: Date.UTC(2026, 5, 1, 8) };

const letter = (body: string): FoundLetter =>
  ({ subject: "", body, sentAt, language: "de", place: "ohbox" }) as FoundLetter;

const context = (): FoundContext => ({
  zone: "Europe/Zurich",
  now: { kind: "instant", epochMs: Date.UTC(2026, 5, 1, 8) },
  zones,
});

const read = (body: string): FoundReading => readFound(letter(body), context());

describe("the German short month for February", () => {
  it("finds a meeting written with Febr.", () => {
    const r = read("Treffen am 12. Febr. 2027 um 14:30.");
    expect(r.findings.map((f) => f.key)).toEqual(["2027-02-12T14:30"]);
  });

  it("finds the same meeting written with Feb.", () => {
    const r = read("Treffen am 12. Feb. 2027 um 14:30.");
    expect(r.findings.map((f) => f.key)).toEqual(["2027-02-12T14:30"]);
  });
});
