import { expect, it } from "vitest";
import { nowIn, readerZones } from "@ohmail/app-logic/calendar";
import { deviceZone } from "../web/src/device-zone";

const midnight = Date.UTC(2026, 11, 20);

it.each([
  "+00:00", "-00:00", "GMT", "UTC", "Etc/GMT", "Etc/UTC", "Etc/UCT", "UCT",
  "Universal", "Etc/Universal", "Zulu", "Etc/Zulu", "Greenwich", "Etc/Greenwich",
  "GMT+0", "GMT-0", "Etc/GMT+0", "Etc/GMT-0", "GMT" + "0", "Etc/GMT" + "0",
])("opens the calendar at midnight for the device zone %s", (alias) => {
  const zone = deviceZone(alias);
  expect(zone).toBe("UTC");
  expect(nowIn(midnight, zone, readerZones())).toMatchObject({ minutes: 0 });
});

it("keeps local time and daylight saving rules for a regional alias", () => {
  const zone = deviceZone("US/Eastern");
  expect(nowIn(midnight, zone, readerZones())).toMatchObject({ minutes: 19 * 60 });
  expect(nowIn(Date.UTC(2026, 6, 1), zone, readerZones())).toMatchObject({ minutes: 20 * 60 });
});

it("leaves a truly unknown device zone unreadable", () => {
  expect(nowIn(midnight, deviceZone("Unknown/Nowhere"), readerZones())).toBeNull();
});
