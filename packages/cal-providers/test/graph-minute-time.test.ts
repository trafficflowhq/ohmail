/**
 * A UTC meeting Graph writes without seconds keeps its instants and its bounds; the seconds, when
 * written, stay as they are written.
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

it("reads a minute-only start and end as the same instants and bounds", () => {
  const pairs: [string, string][] = [
    ["2026-05-10T10:00", "2026-05-10T11:00:00"],
    ["2026-05-10T10:00:00", "2026-05-10T11:00Z"],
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

it("keeps the ordinary pair with seconds on both at those same bounds", () => {
  const start = "2026-05-10T10:00:00";
  const end = "2026-05-10T11:00:00";
  expect(recordOf(meeting(start, end), zones, 0)).toMatchObject({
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
});
