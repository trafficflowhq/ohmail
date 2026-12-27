/** A noon word after a range word is the stated end of the morning appointment, not a start of its own. */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import type { FoundReading } from "../src/found/types.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const reading = (body: string): FoundReading =>
  readFound(
    {
      subject: "",
      body: `12 March 2027 from ${body}`,
      sentAt: { kind: "instant", epochMs: Date.parse("2026-12-01T12:00Z") },
      language: "en",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.parse("2026-12-01T12:00Z") },
      zones,
    },
  );

/** The one finding a letter gives. */
const finding = (body: string) => {
  const r = reading(body);
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${body}"`);
  return f;
};

const noon: { kind: "zoned"; wall: { hour: number; minute: number } } = {
  kind: "zoned",
  wall: { hour: 12, minute: 0 },
};

describe("the noon at the end of a range", () => {
  it("keeps a street name after the noon word out of the end", () => {
    const f = finding("9am to Noon Street");
    expect(f.event.endGiven).toBe(false);
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 0 } });
  });

  it("takes noon after a range word as the stated end", () => {
    const f = finding("8:00 AM to noon");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 8, minute: 0 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });

  it("takes midday after a range word as the stated end", () => {
    const f = finding("9am to midday");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 0 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });
});
