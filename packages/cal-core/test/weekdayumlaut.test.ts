/**
 * German relative dates typed without their umlaut: "Uebermorgen" and "naechsten Freitag" must be
 * read exactly as the umlaut spellings are.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (body: string) =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-12-01T10:00:00Z") },
      language: "de",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-12-01T10:00:00Z") },
      zones,
    },
  );

const keys = (body: string): string[] => read(body).findings.map((f) => f.key);

describe("German relative dates without the umlaut", () => {
  it("reads a day written with Uebermorgen", () => {
    expect(keys("Uebermorgen um 14:00 Uhr")).toEqual(["2026-12-03T14:00"]);
  });

  it("still reads the umlaut spelling Übermorgen", () => {
    expect(keys("Übermorgen um 14:00 Uhr")).toEqual(["2026-12-03T14:00"]);
  });

  it("leaves a Friday written uebernaechsten for clarification", () => {
    const r = read("uebernaechsten Freitag um 14:00 Uhr");
    expect(r.findings).toEqual([]);
    expect(r.notOffered.map((x) => x.why)).toEqual(["ambiguous_day"]);
    expect(r.askable).toHaveLength(1);
  });

  it("leaves a Friday written naechsten for clarification", () => {
    const r = read("naechsten Freitag um 14:00 Uhr");
    expect(r.findings).toEqual([]);
    expect(r.notOffered.map((x) => x.why)).toEqual(["ambiguous_day"]);
    expect(r.askable).toHaveLength(1);
  });
});
