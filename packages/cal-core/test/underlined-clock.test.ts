/**
 * An underlined time on the line after a weekday: the underscore marks around the label or the
 * value must step aside like the star marks of a bold span.
 */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const inst = Date.UTC(2026, 10, 9, 10);

const read = (language: "en" | "de", body: string) =>
  readFound(
    {
      subject: "Dinner",
      body,
      sentAt: { kind: "instant", epochMs: inst },
      language,
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: inst },
      zones,
    },
  );

const keys = (language: "en" | "de", body: string) => read(language, body).findings.map((f) => f.key);

describe("an underlined time under a weekday", () => {
  it("keeps an English underlined time", () => {
    expect(keys("en", "Tuesday\nTime: __19:30__")).toEqual(["2026-11-10T19:30"]);
  });

  it("keeps a German underlined label", () => {
    expect(keys("de", "Dienstag\n_Uhrzeit:_ 19:30")).toEqual(["2026-11-10T19:30"]);
  });

  it("refuses a room label beside a time", () => {
    expect(keys("en", "Tuesday\nRoom: 19:30")).toEqual([]);
  });
});
