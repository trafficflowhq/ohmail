import { expect, it } from "vitest";
import { nowIn, readerZones } from "@ohmail/app-logic/calendar";
import { deviceZone } from "../web/src/device-zone";

const midnight = Date.UTC(2026, 11, 20);

it("opens the calendar at the local hour when the device is ahead of UTC by a whole hour", () => {
  expect(deviceZone("+02:00")).toBe("Etc/GMT-2");
  expect(nowIn(midnight, deviceZone("+02:00"), readerZones())).toMatchObject({
    day: { day: 20 },
    minutes: 2 * 60,
  });
});

it("keeps the previous day when the device is behind UTC by a whole hour", () => {
  expect(deviceZone("-05:00")).toBe("Etc/GMT+5");
  expect(nowIn(midnight, deviceZone("-05:00"), readerZones())).toMatchObject({
    day: { day: 19 },
    minutes: 19 * 60,
  });
});

it("leaves a fractional device offset as it is", () => {
  expect(deviceZone("+05:30")).toBe("+05:30");
});