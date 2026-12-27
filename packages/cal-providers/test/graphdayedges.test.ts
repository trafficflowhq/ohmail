/**
 * A moved day of a series whose original time the server padded with spaces or a tab keeps its
 * moment: the shared parser trims the padding before reading the time.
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

it("keeps a moved day whose original time carries padding", () => {
  const padded = recordOf(exception(" 2026-12-30T09:00:00Z "), zones, 0);
  expect(padded).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
  const tabbed = recordOf(exception("\t2026-12-30T10:00:00.1234567+01:00\t"), zones, 0);
  expect(tabbed).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
});

it("keeps the unpadded time exactly as before", () => {
  const whole = recordOf(exception("2026-12-30T09:00:00Z"), zones, 0);
  expect(whole).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
});
