/**
 * A vendor prefix written in capital letters (Mozilla's, Free Association's) is taken off the same
 * way as the lower-case spelling: the name behind it reaches the platform untouched.
 */
import { describe, expect, it } from "vitest";
import { intlZones, platformZoneName } from "../src/time/zones.js";

const platform = intlZones();
const winter = Date.UTC(2026, 11, 4);

describe("a vendor prefix in capital letters", () => {
  it("takes a capitalised Mozilla prefix off the name it carries", () => {
    expect(platformZoneName("/MOZILLA.ORG/20050126_1/Europe/Berlin")).toBe("Europe/Berlin");
    expect(platform.offsetAt("/MOZILLA.ORG/20050126_1/Europe/Berlin", winter)).toBe(3_600_000);
  });

  it("takes a capitalised Free Association prefix and its capitalised Tzfile part off", () => {
    expect(platformZoneName("/freeassociation.sourceforge.net/TZFILE/Europe/Berlin")).toBe("Europe/Berlin");
    expect(platform.offsetAt("/freeassociation.sourceforge.net/TZFILE/Europe/Berlin", winter)).toBe(
      3_600_000,
    );
  });

  it("leaves a prefix it does not know unresolved", () => {
    expect(platformZoneName("/unknown.example/20050126_1/Europe/Berlin")).toBeNull();
    expect(platform.offsetAt("/unknown.example/20050126_1/Europe/Berlin", winter)).toBeNull();
  });
});
