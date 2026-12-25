/**
 * One conversion per second: the platform source works a zone's offset out once for each zone and
 * second it is asked about, and answers the same question again from its memory. What is checked
 * here is that asking again never costs a second conversion, and that the memory never changes an
 * answer: at the seconds either side of a change of the zone, at a zero answer, before 1970, in a
 * second zone at one instant, in a source made later, and past the ceiling of what one source holds.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_OFFSETS_HELD } from "../src/limits.js";
import { intlZones } from "../src/time/zones.js";

const ZURICH = "Europe/Zurich";
/** What Europe/Zurich is called in winter and in summer, in milliseconds east of UTC. */
const STANDARD = 3_600_000;
const DAYLIGHT = 7_200_000;

/** Count the conversions the platform makes, by the instant each was made on. */
function conversions(): (second: number) => number {
  const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
  return (second: number) => spy.mock.calls.filter((call) => call[0] === second).length;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("one platform offset calculation per repeated exact second", () => {
  it("a second asked a hundred times with different milliseconds is converted once", () => {
    const asked = conversions();
    const zones = intlZones();
    const second = Date.UTC(2026, 10, 10, 9, 30, 45);
    const answers = new Set<number>();
    for (let i = 0; i < 100; i++) answers.add(zones.offsetAt(ZURICH, second + i * 7)!);
    expect([...answers]).toEqual([STANDARD]);
    expect(asked(second)).toBe(1);
  });

  it("the seconds either side of a change of the zone keep their own offsets", () => {
    const asked = conversions();
    const zones = intlZones();
    // The last Sunday of March and of October 2026, at the UTC hour each change happens at.
    const spring = Date.UTC(2026, 2, 29, 0, 59, 59);
    const autumn = Date.UTC(2026, 9, 25, 0, 59, 59);
    expect(zones.offsetAt(ZURICH, spring)).toBe(STANDARD);
    expect(zones.offsetAt(ZURICH, spring + 1000)).toBe(DAYLIGHT);
    expect(zones.offsetAt(ZURICH, autumn)).toBe(DAYLIGHT);
    expect(zones.offsetAt(ZURICH, autumn + 1000)).toBe(STANDARD);
    // Each asked again: still one conversion per second, and the same answers.
    expect(zones.offsetAt(ZURICH, spring)).toBe(STANDARD);
    expect(zones.offsetAt(ZURICH, spring + 1000)).toBe(DAYLIGHT);
    expect(zones.offsetAt(ZURICH, autumn)).toBe(DAYLIGHT);
    expect(zones.offsetAt(ZURICH, autumn + 1000)).toBe(STANDARD);
    expect(asked(spring)).toBe(1);
    expect(asked(spring + 1000)).toBe(1);
    expect(asked(autumn)).toBe(1);
    expect(asked(autumn + 1000)).toBe(1);
  });

  it("a zero answer comes back from the memory", () => {
    const asked = conversions();
    const zones = intlZones();
    const second = Date.UTC(2026, 10, 10, 9);
    expect(zones.offsetAt("UTC", second)).toBe(0);
    expect(zones.offsetAt("UTC", second + 500)).toBe(0);
    expect(asked(second)).toBe(1);
  });

  it("a second before 1970 is answered the same when asked again", () => {
    const asked = conversions();
    const zones = intlZones();
    const other = intlZones();
    const second = Date.UTC(1969, 11, 31, 23, 59, 59);
    const answer = zones.offsetAt(ZURICH, second)!;
    expect(Number.isFinite(answer)).toBe(true);
    expect(zones.offsetAt(ZURICH, second - 1)).toBe(answer);
    expect(other.offsetAt(ZURICH, second)).toBe(answer);
    expect(asked(second)).toBe(2);
  });

  it("two zones at one instant keep their own answers", () => {
    const asked = conversions();
    const zones = intlZones();
    const second = Date.UTC(2026, 10, 10, 9);
    const zurich = zones.offsetAt(ZURICH, second)!;
    const newYork = zones.offsetAt("America/New_York", second)!;
    expect(zurich).toBe(STANDARD);
    expect(newYork).not.toBe(zurich);
    expect(zones.offsetAt("America/New_York", second + 250)).toBe(newYork);
    expect(zones.offsetAt(ZURICH, second + 750)).toBe(zurich);
    expect(asked(second)).toBe(2);
  });

  it("a source made later does not borrow another's memory", () => {
    const asked = conversions();
    const second = Date.UTC(2026, 10, 10, 9);
    const first = intlZones().offsetAt(ZURICH, second)!;
    const later = intlZones();
    expect(later.offsetAt(ZURICH, second)).toBe(first);
    expect(asked(second)).toBe(2);
  });

  it("a zone the platform does not know and a time that is no number answer null", () => {
    const asked = conversions();
    const zones = intlZones();
    expect(zones.offsetAt("Nowhere/Nope", Date.UTC(2026, 10, 10))).toBeNull();
    expect(zones.offsetAt("Nowhere/Nope", Date.UTC(2026, 10, 10))).toBeNull();
    expect(zones.offsetAt(ZURICH, Number.NaN)).toBeNull();
    expect(zones.offsetAt(ZURICH, Number.POSITIVE_INFINITY)).toBeNull();
    const second = Date.UTC(2026, 10, 10, 9);
    expect(zones.offsetAt(ZURICH, second)).toBe(STANDARD);
    expect(asked(second)).toBe(1);
  });

  it("an answer pushed past the ceiling is the same when it is asked again", () => {
    const asked = conversions();
    const zones = intlZones();
    const first = Date.UTC(2026, 10, 10, 9);
    const answer = zones.offsetAt(ZURICH, first)!;
    for (let i = 1; i <= PLATFORM_OFFSETS_HELD; i++) {
      expect(zones.offsetAt(ZURICH, first + i * 1000)).not.toBeNull();
    }
    expect(zones.offsetAt(ZURICH, first)).toBe(answer);
    expect(asked(first)).toBe(2);
  });
});
