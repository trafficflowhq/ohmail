/**
 * A geographical IANA name written with a single leading slash (`/Europe/Zurich`) reaches the
 * platform, while a prefix that is no vendor's stays unresolved.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "../src/time/zones.js";

const platform = intlZones();
const summer = Date.UTC(2026, 6, 1);

describe("a leading slash before a geographical IANA name", () => {
  it("resolves the offset of a name written with one", () => {
    expect(platform.offsetAt("/Europe/Zurich", summer)).toBe(7_200_000);
    expect(platform.offsetAt("/America/New_York", summer)).toBe(-14_400_000);
  });

  it("leaves a prefix it does not know unresolved", () => {
    expect(platform.offsetAt("/unknown.example/20050126_1/Europe/Berlin", summer)).toBeNull();
  });
});
