/**
 * Fixed-offset IANA zones (`/Etc/UTC`, `/Etc/GMT+5`) must place an event at its real hour: the
 * leading slash goes, the name reaches the platform, and the offset answers correctly.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "../src/time/zones.js";

const platform = intlZones();
const morning = Date.UTC(2026, 6, 1, 10);

describe("fixed-zone calendar imports", () => {
  it("places a ten o'clock UTC meeting in a UTC expansion at its real hour", () => {
    expect(platform.offsetAt("/Etc/UTC", morning)).toBe(0);
  });

  it("places an Etc/GMT+5 name at minus five hours", () => {
    expect(platform.offsetAt("/Etc/GMT+5", morning)).toBe(-18_000_000);
  });

  it("leaves a name behind an unknown vendor prefix unresolved", () => {
    expect(platform.offsetAt("/unknown.example/Etc/UTC", morning)).toBeNull();
  });
});
