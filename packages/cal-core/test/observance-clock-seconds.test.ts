/**
 * Offsets with seconds and colons (`+05:45:00`, `-03:30:15`) are normalized to the compact form and
 * read: one observance from the block, and the zone answers the right offset.
 */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { zoneDefinitionOf } from "../src/ical/vtimezone.js";
import { fileZones } from "../src/time/zones.js";

function definitionWith(offset: string): ReturnType<typeof zoneDefinitionOf> {
  const text = [
    "BEGIN:VTIMEZONE",
    "TZID:Desk",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
  ].join("\r\n");
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error("the fixture text was not read");
  return zoneDefinitionOf(parsed.components[0]!);
}

describe("a zone offset with seconds in a colon-separated form", () => {
  it("a positive colon offset with seconds reads as its observance", () => {
    const definition = definitionWith("+05:45:00");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(20700000);
  });

  it("a negative colon offset with seconds reads as its observance", () => {
    const definition = definitionWith("-03:30:15");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(-12615000);
  });

  it("the compact spelling with seconds keeps working", () => {
    const definition = definitionWith("-033015");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(-12615000);
  });
});
