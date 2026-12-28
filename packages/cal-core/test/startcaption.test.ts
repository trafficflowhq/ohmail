/**
 * Two words form one time label: "Start Time: 15:30" on the line under a day must not break
 * the sentence there, while "End Time: 15:30" still does.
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

describe("a start label under a day", () => {
  it("keeps a two-word start label with a numeral", () => {
    expect(keys("en", "Meeting Friday\nStart Time: 15:30")).toEqual(["2026-11-13T15:30"]);
  });

  it("keeps a two-word start label with a half day", () => {
    expect(keys("en", "Meeting Friday\nStart time: 3 pm")).toEqual(["2026-11-13T15:00"]);
  });

  it("keeps the one-word start label", () => {
    expect(keys("en", "Meeting Friday\nStart: 15:30")).toEqual(["2026-11-13T15:30"]);
  });

  it("does not keep a two-word end label", () => {
    expect(keys("en", "Meeting Friday\nEnd Time: 15:30")).toEqual([]);
  });
});
