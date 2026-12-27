/**
 * Every name Microsoft uses for UTC keeps a Z meeting: utc, Etc/UTC and tzone://microsoft/utc,
 * however the provider spells the zone. A real zone's name keeps null bounds on the Z times.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordBounds, recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

const meeting = (start: string, end: string, timeZone: string) => ({
  id: "a",
  iCalUId: "uid-a",
  type: "singleInstance",
  start: { dateTime: start, timeZone },
  end: { dateTime: end, timeZone },
});

const tenUtc = Date.UTC(2026, 4, 10, 10);
const elevenUtc = Date.UTC(2026, 4, 10, 11);
const names = ["utc", "Etc/UTC", "tzone://microsoft/utc"];

it("reads a Z meeting on any of Microsoft's UTC names as the same instants and bounds", () => {
  expect(tenUtc).toBe(1778407200000);
  expect(elevenUtc).toBe(1778410800000);
  for (const timeZone of names) {
    const event = meeting("2026-05-10T10:00:00Z", "2026-05-10T11:00:00Z", timeZone);
    expect(recordOf(event, zones, 0)).toMatchObject({
      kind: "item",
      item: {
        kind: "upsert",
        event: {
          start: { kind: "instant", epochMs: tenUtc },
          end: { kind: "instant", epochMs: elevenUtc },
        },
      },
    });
    expect(recordBounds(event, zones)).toEqual({ start: tenUtc, end: elevenUtc });
  }
});

it("keeps null bounds for a Z meeting on a real zone's clock", () => {
  const event = meeting("2026-05-10T10:00:00Z", "2026-05-10T11:00:00Z", "Europe/Zurich");
  expect(recordBounds(event, zones)).toBeNull();
});
