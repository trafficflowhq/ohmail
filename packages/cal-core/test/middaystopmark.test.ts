/** A noon end keeps the sentence's final punctuation without losing the end. */
import { describe, expect, it } from "vitest";
import { readFound } from "../src/found/rules.js";
import type { FoundReading } from "../src/found/types.js";
import { intlZones } from "../src/time/zones.js";

const zones = intlZones();

const reading = (tail: string): FoundReading =>
  readFound(
    {
      subject: "Team meeting",
      body: `Meeting on November 21, 2026 from ${tail}`,
      sentAt: { kind: "instant", epochMs: Date.UTC(2026, 10, 12, 10) },
      language: "en",
      place: "ohbox",
    },
    {
      zone: "Europe/Zurich",
      now: { kind: "instant", epochMs: Date.UTC(2026, 10, 12, 10) },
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

describe("the noon end before a sentence's final punctuation", () => {
  it("takes a period after the noon word as the sentence's end", () => {
    const f = finding("9am to noon.");
    expect(f.key).toBe("2026-11-21T09:00");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 0 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });

  it("takes an exclamation mark after the noon word as the sentence's end", () => {
    const f = finding("9am to midday!");
    expect(f.key).toBe("2026-11-21T09:00");
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 0 } });
    expect(f.event.end).toMatchObject(noon);
    expect(f.event.endGiven).toBe(true);
  });

  it("keeps a street name after the noon word out of the end", () => {
    const f = finding("9am to Noon Street");
    expect(f.event.endGiven).toBe(false);
    expect(f.event.start).toMatchObject({ kind: "zoned", wall: { hour: 9, minute: 0 } });
    expect(f.event.end).toMatchObject({ kind: "zoned", wall: { hour: 10, minute: 0 } });
  });
});
