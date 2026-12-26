import { afterEach, expect, it, vi } from "vitest";
import { deviceZone } from "../web/src/device-zone";

const midnight = Date.UTC(2026, 11, 20);
const realOptions = new Intl.DateTimeFormat().resolvedOptions();

let restore: (() => void) | null = null;

afterEach(() => {
  restore?.();
  restore = null;
  vi.resetModules();
});

/** A fresh singleton whose platform clock reports `zone` as the device's own zone. */
async function device(zone: string) {
  vi.resetModules();
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ ...realOptions, timeZone: zone });
  restore = () => spy.mockRestore();
  return await import("@ohmail/app-logic/calendar");
}

it("opens the calendar at the local day and minutes of a device half an hour ahead of UTC", async () => {
  const { nowIn, readerZones } = await device("+05:30");
  expect(nowIn(midnight, deviceZone("+05:30"), readerZones())).toMatchObject({
    day: { day: 20 },
    minutes: 5 * 60 + 30,
  });
});

it("keeps the previous day for a device half an hour behind UTC", async () => {
  const { nowIn, readerZones } = await device("-03:30");
  expect(nowIn(midnight, deviceZone("-03:30"), readerZones())).toMatchObject({
    day: { day: 19 },
    minutes: 20 * 60 + 30,
  });
});

it("leaves every other zone to the platform's own rules", async () => {
  const { nowIn, readerZones } = await device("+05:30");
  expect(nowIn(midnight, "UTC", readerZones())).toMatchObject({ day: { day: 20 }, minutes: 0 });
  expect(nowIn(midnight, "-03:30", readerZones())).toBeNull();
  expect(readerZones()).toBe(readerZones());
});