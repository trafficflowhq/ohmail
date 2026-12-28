/**
 * A train found in a mail with no stated end gets its full hour even when the clock goes back at the stated start:
 * the end then names its moment, not a wall reading the start already used.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { fieldsOf } from "../../../src/calendar/found/fields.js";
import { ZURICH, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();

describe("a found train across the clock going back", () => {
  it("carries the later instant when the stated start is a repeated hour", () => {
    const s = suggestion("a", "calendar", {
      proposed: {
        title: "Train",
        start: { kind: "zoned", value: "20261025T023000", zone: ZURICH },
        end: null,
        place: null,
      },
    });
    expect(fieldsOf(s, zones)).toMatchObject({
      start: { kind: "zoned", value: "20261025T023000", zone: ZURICH },
      end: { kind: "instant", value: "20261025T013000Z" },
    });
  });

  it("keeps a zoned end where the later hour names its moment back", () => {
    const s = suggestion("a", "calendar", {
      proposed: {
        title: "Train",
        start: { kind: "zoned", value: "20261025T033000", zone: ZURICH },
        end: null,
        place: null,
      },
    });
    expect(fieldsOf(s, zones)?.end).toEqual({ kind: "zoned", value: "20261025T043000", zone: ZURICH });
  });
});
