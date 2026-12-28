/** A dash before a noon word ends the range as a to/till/until word does. */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import type { FoundReading } from "../src/found/types.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const reading = (tail: string): FoundReading =>
  readFound(
    {
      subject: "Meeting",
      body: `Meeting on 21 November 2026 at ${tail}`,
      sentAt: { kind: "instant", epochMs: Date.UTC(2026, 10, 10, 12) },
      language: "en",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.UTC(2026, 10, 10, 12) },
      zones,
    },
  );

/** The one finding a letter gives. */
const finding = (tail: string) => {
  const r = reading(tail);
  expect(r.findings).toHaveLength(1);
  const f = r.findings[0];
  if (f === undefined) throw new Error(`nothing found for "${tail}"`);
  return f;
};

const noon: { kind: "zoned"; wall: { hour: number; minute: number } } = {
  kind: "zoned",
  wall: { hour: 12, minute: 0 },
};

describe("a stated noon end after a dash", () => {
  it("takes an en dash before noon as a range ending at noon", () => {
    const f = finding("10am–noon.");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 10, minute: 0 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });

  it("takes a hyphen before midday after a minutes time as a range ending at noon", () => {
    const f = finding("9:15 AM - midday!");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 15 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });

  it("keeps a street name after the dash out of the end", () => {
    const f = finding("10am – Noon Street.");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 10, minute: 0 } });
    expect(f.event.end).toMatchObject({ kind: "zoned", wall: { hour: 11, minute: 0 } });
    expect(f.event.endGiven).toBe(false);
  });
});
