/**
 * A UTC meeting Graph writes with an explicit zero offset (+00:00, with and without a seven-digit
 * fraction) keeps its instants and its bounds; a nonzero offset on a UTC zone keeps null bounds.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordBounds, recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

const meeting = (start: string, end: string) => ({
  id: "a",
  iCalUId: "uid-a",
  type: "singleInstance",
  start: { dateTime: start, timeZone: "UTC" },
  end: { dateTime: end, timeZone: "UTC" },
});

const tenUtc = Date.UTC(2026, 4, 10, 10);
const elevenUtc = Date.UTC(2026, 4, 10, 11);

it("reads a UTC meeting closed with +00:00, plain and with a fraction, as the same instants", () => {
  expect(tenUtc).toBe(1778407200000);
  expect(elevenUtc).toBe(1778410800000);
  const pairs = [
    ["2026-05-10T10:00:00+00:00", "2026-05-10T11:00:00+00:00"],
    ["2026-05-10T10:00:00.0000000+00:00", "2026-05-10T11:00:00.0000000+00:00"],
  ];
  for (const [start, end] of pairs) {
    const rec = recordOf(meeting(start, end), zones, 0);
    expect(rec).toMatchObject({
      kind: "item",
      item: {
        kind: "upsert",
        event: {
          start: { kind: "instant", epochMs: tenUtc },
          end: { kind: "instant", epochMs: elevenUtc },
        },
      },
    });
    expect(recordBounds(meeting(start, end), zones)).toEqual({ start: tenUtc, end: elevenUtc });
  }
});

it("keeps a nonzero offset's bounds null on a UTC zone", () => {
  const offset = meeting("2026-05-10T10:00:00+01:00", "2026-05-10T11:00:00+01:00");
  expect(recordBounds(offset, zones)).toBeNull();
});
