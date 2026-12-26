/**
 * A moved day of a series whose original time carries twelve fraction digits keeps its moment: the
 * parser reads a fraction up to twelve digits and still works to whole seconds.
 */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

const exception = (start: string) => ({
  id: "d",
  type: "exception",
  seriesMasterId: "m",
  originalStart: start,
});

const morning = Date.UTC(2026, 11, 30, 9);

it("keeps a moved day whose original time has twelve fraction digits", () => {
  const record = recordOf(exception("2026-12-30T09:00:00.123456789012Z"), zones, 0);
  expect(record).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
});

it("keeps the same day with an offset past the fraction and refuses a wide offset", () => {
  const shifted = recordOf(exception("2026-12-30T10:00:00.123456789012+01:00"), zones, 0);
  expect(shifted).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
  const whole = recordOf(exception("2026-12-30T09:00:00Z"), zones, 0);
  expect(whole).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
  const wide = recordOf(exception("2026-12-30T09:00:00+24:00"), zones, 0);
  expect(wide).toMatchObject({ kind: "lost_day" });
});
