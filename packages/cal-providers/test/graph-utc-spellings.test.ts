/**
 * The zero offsets a provider may spell compactly or in lowercase (+0000, z) read as the UTC walls
 * Graph means; a nonzero offset on a UTC wall stays left and unreadable with null bounds.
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

const tenUtc = 1778407200000;
const elevenUtc = 1778410800000;

it("reads a UTC meeting closed with +0000 or z as the same instants and bounds", () => {
  expect(tenUtc).toBe(Date.UTC(2026, 4, 10, 10));
  expect(elevenUtc).toBe(Date.UTC(2026, 4, 10, 11));
  for (const suffix of ["+0000", "z"]) {
    const rec = meeting(`2026-05-10T10:00:00${suffix}`, `2026-05-10T11:00:00${suffix}`);
    expect(recordOf(rec, zones, 0)).toMatchObject({
      kind: "item",
      item: {
        kind: "upsert",
        event: {
          start: { kind: "instant", epochMs: tenUtc },
          end: { kind: "instant", epochMs: elevenUtc },
        },
      },
    });
    expect(recordBounds(rec, zones)).toEqual({ start: tenUtc, end: elevenUtc });
  }
});

it("keeps a nonzero offset's meeting left and unreadable with null bounds on a UTC wall", () => {
  const offset = meeting("2026-05-10T10:00:00+0100", "2026-05-10T11:00:00+0100");
  expect(recordOf(offset, zones, 0)).toMatchObject({ kind: "left", left: { id: "a", reason: "unreadable" } });
  expect(recordBounds(offset, zones)).toBeNull();
});
