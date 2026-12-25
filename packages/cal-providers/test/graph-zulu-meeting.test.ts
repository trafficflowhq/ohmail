/**
 * A UTC meeting Graph writes with a trailing Z (and one with seven digits of fraction) keeps its
 * instants, the same ones the unsuffixed times give.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

const meeting = (start: string, end: string) => ({
  id: "a",
  type: "singleInstance",
  start: { dateTime: start, timeZone: "UTC" },
  end: { dateTime: end, timeZone: "UTC" },
});

const tenUtc = Date.UTC(2026, 4, 10, 10);
const elevenUtc = Date.UTC(2026, 4, 10, 11);

it("reads a UTC meeting written with a trailing Z as the same instants", () => {
  const suffixed = recordOf(meeting("2026-05-10T10:00:00.0000000Z", "2026-05-10T11:00:00Z"), zones, 0);
  expect(suffixed).toMatchObject({
    kind: "item",
    item: {
      kind: "upsert",
      event: { start: { kind: "instant", epochMs: tenUtc }, end: { kind: "instant", epochMs: elevenUtc } },
    },
  });
});

it("keeps the same instants without the trailing Z", () => {
  const plain = recordOf(meeting("2026-05-10T10:00:00.0000000", "2026-05-10T11:00:00"), zones, 0);
  expect(plain).toMatchObject({
    kind: "item",
    item: {
      kind: "upsert",
      event: { start: { kind: "instant", epochMs: tenUtc }, end: { kind: "instant", epochMs: elevenUtc } },
    },
  });
});
