/**
 * A bold time on the line after a day: the star marks around "15:30" or "Uhrzeit:" must not break
 * the label check that reads "Time: 15:30" across the line break.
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
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-11-10T09:00:00Z") },
      zones,
    },
  );

const keys = (language: "en" | "de", body: string) => read(language, body).findings.map((f) => f.key);

describe("a bold time under a day", () => {
  it("keeps an English bold time under the day", () => {
    expect(keys("en", "Meeting Friday\nTime: **15:30**")).toEqual(["2026-11-13T15:30"]);
  });

  it("keeps a German bold label under the day", () => {
    expect(keys("de", "Treffen am Freitag\n**Uhrzeit:** 15:30")).toEqual(["2026-11-13T15:30"]);
  });

  it("keeps noon after the label", () => {
    expect(keys("en", "Meeting Friday\nTime: noon")).toEqual(["2026-11-13T12:00"]);
  });
});
