/**
 * Exchange writes Windows zone names in whatever case a client sent, and the platform's lookup folds
 * ASCII letters without regard to case. A name a file carries as `pacific standard time` must find
 * the same zone as `Pacific Standard Time`, while names that are not Windows rows keep their own
 * spelling and a character outside ASCII is never folded onto a name of the table.
 */
import { describe, expect, it } from "vitest";
import { intlZones, platformZoneName } from "../src/time/zones.js";

const at = (iso: string): number => Date.parse(iso);
const JAN_FIRST = at("2026-01-01T00:00:00Z");
const JUL_FIRST = at("2026-07-01T00:00:00Z");

describe("a Windows zone name in lower case", () => {
  const pacific = [
    "Pacific Standard Time",
    "pacific standard time",
    "PACIFIC STANDARD TIME",
    "PaCiFiC sTaNdArD tImE",
  ] as const;

  it.each(pacific)("turns %s into the zone the table holds", (spelling) => {
    expect(platformZoneName(spelling)).toBe("America/Los_Angeles");
  });

  it.each(pacific)("answers the same offsets for %s as for the exact spelling", (spelling) => {
    const zones = intlZones();
    expect(zones.offsetAt(spelling, JAN_FIRST)).toBe(-28_800_000);
    expect(zones.offsetAt(spelling, JUL_FIRST)).toBe(-25_200_000);
  });
});

describe("names that are not a row of the Windows table", () => {
  it("keeps the spelling of a name the platform knows", () => {
    expect(platformZoneName("Europe/Zurich")).toBe("Europe/Zurich");
    expect(intlZones().offsetAt("Europe/Zurich", JAN_FIRST)).toBe(3_600_000);
  });

  it("keeps the spelling of a name only a file defines", () => {
    expect(platformZoneName("Custom/Test")).toBe("Custom/Test");
    expect(intlZones().offsetAt("Custom/Test", JAN_FIRST)).toBeNull();
  });

  it("still has no offset for a word every object has", () => {
    expect(intlZones().offsetAt("constructor", JAN_FIRST)).toBeNull();
  });

  it("has no platform name for a bare offset", () => {
    expect(platformZoneName("+01:00")).toBeNull();
  });

  it("does not fold a character outside ASCII onto a name of the table", () => {
    // A Kelvin sign in place of the first letter of "tokyo" must not become the Tokyo row.
    const kelvin = `To${String.fromCharCode(0x212a)}yo Standard Time`;
    expect(platformZoneName(kelvin)).toBe(kelvin);
    expect(intlZones().offsetAt(kelvin, JAN_FIRST)).toBeNull();
  });
});
