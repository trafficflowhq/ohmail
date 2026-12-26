/**
 * The appointment above a forwarded message's own header — a From line, a Sent line, a dashed
 * separator — stays; only a wrapped attribution's first line is dropped, as before.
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

describe("the appointment above a forwarded message", () => {
  it("keeps the appointment above a From and Sent header", () => {
    expect(keys("en", "On Saturday at 19:30\nFrom: Lea\nSent: Tuesday\n> hi")).toEqual(["2026-11-14T19:30"]);
  });

  it("keeps the appointment above a dashed separator", () => {
    expect(keys("en", "On Saturday at 19:30\n-----Original Message-----\n> hi")).toEqual([
      "2026-11-14T19:30",
    ]);
  });

  it("keeps the appointment above a German header", () => {
    expect(keys("de", "Am Samstag um 19:30\nVon: Lea\nGesendet: Dienstag\n> Hallo")).toEqual([
      "2026-11-14T19:30",
    ]);
  });

  it("still drops the first line of a wrapped header", () => {
    expect(keys("en", "On Saturday at 19:30\nLea wrote:\n> hi")).toEqual([]);
  });
});
