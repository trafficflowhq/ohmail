/**
 * The appointment on the line just above a complete reply header stays; only a wrapped header's
 * first line is dropped, as before.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const read = (language: "en" | "de", body: string) =>
  readFound(
    {
      subject: "",
      body,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-11-10T08:00:00Z") },
      language,
      place: "ohbox",
    },
    { zone: "Europe/Zurich", now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") }, zones },
  );

const keys = (language: "en" | "de", body: string) => read(language, body).findings.map((f) => f.key);

describe("the appointment just above a complete reply header", () => {
  it("keeps the appointment above a complete English header", () => {
    expect(keys("en", "On Saturday at 19:30\nOn Tuesday Lea wrote:\n> hi")).toEqual(["2026-11-14T19:30"]);
  });

  it("keeps the appointment above a complete German header", () => {
    expect(keys("de", "Am Samstag um 19:30\nAm Dienstag schrieb Lea:\n> Hallo")).toEqual([
      "2026-11-14T19:30",
    ]);
  });

  it("still drops the first line of a wrapped header", () => {
    expect(keys("en", "On Saturday at 19:30\nLea wrote:\n> hi")).toEqual([]);
  });
});
