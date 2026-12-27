import { afterEach, expect, it, vi } from "vitest";
import { nowIn, readerZones } from "@ohmail/app-logic/calendar";

const midnight = Date.UTC(2026, 11, 20);
const realOptions = new Intl.DateTimeFormat().resolvedOptions();

let restore: (() => void) | null = null;
let spy: ReturnType<typeof vi.spyOn> | null = null;

afterEach(() => {
  restore?.();
  restore = null;
  spy = null;
});

/** Make the platform report `zone` as the device's own zone, for every reading from here on. */
function report(zone: string) {
  if (spy === null) {
    spy = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    restore = () => spy?.mockRestore();
  }
  spy.mockReturnValue({ ...realOptions, timeZone: zone });
}

it("follows the device to a new offset without a reload", () => {
  report("+05:30");
  expect(nowIn(midnight, "+05:30", readerZones())).toMatchObject({
    day: { day: 20 },
    minutes: 5 * 60 + 30,
  });
  report("-03:30");
  const zones = readerZones();
  expect(nowIn(midnight, "-03:30", zones)).toMatchObject({
    day: { day: 19 },
    minutes: 20 * 60 + 30,
  });
  expect(nowIn(midnight, "+05:30", zones)).toBeNull();
});

it("drops the old offsets once the device shows UTC", () => {
  report("UTC");
  const zones = readerZones();
  expect(nowIn(midnight, "+05:30", zones)).toBeNull();
  expect(nowIn(midnight, "-03:30", zones)).toBeNull();
  expect(nowIn(midnight, "UTC", zones)).toMatchObject({ day: { day: 20 }, minutes: 0 });
  expect(readerZones()).toBe(zones);
});