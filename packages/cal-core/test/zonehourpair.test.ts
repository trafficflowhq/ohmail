/**
 * An offset written as a sign with hours only (`+02`, `-05`), as some mailed definitions spell it,
 * reads as the whole-hour offset: one observance from the block, and the zone answers it.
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
    "DTSTART:20200101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    "END:STANDARD",
    "END:VTIMEZONE",
  ].join("\r\n");
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error("the fixture text was not read");
  return zoneDefinitionOf(parsed.components[0]!);
}

describe("a zone offset written as a sign with hours only", () => {
  it("a positive hours-only offset reads as its observance and answers its offset", () => {
    const definition = definitionWith("+02");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(7200000);
  });

  it("a negative hours-only offset reads as its observance and answers its offset", () => {
    const definition = definitionWith("-05");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(-18000000);
  });

  it("the colon spelling keeps working", () => {
    const definition = definitionWith("+05:45");
    expect(definition).not.toBeNull();
    expect(definition!.observances.length).toBe(1);
    const zones = fileZones([definition!]);
    expect(zones.offsetAt("Desk", Date.UTC(2026, 0, 1))).toBe(20700000);
  });
});
