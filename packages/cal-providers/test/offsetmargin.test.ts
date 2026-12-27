/**
 * A moved day whose original time carries indentation past the parser's own length: the padding is
 * read past before the length is enforced, so the moment survives.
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

it("keeps a moved day whose original time carries indentation past the length bound", () => {
  const indented = recordOf(exception("\r\n    2026-12-30T10:00:00.1234567+01:00\r\n"), zones, 0);
  expect(indented).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
  const wide = recordOf(exception("  2026-12-30T10:00:00.123456789+01:00  "), zones, 0);
  expect(wide).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
});

it("keeps the unpadded long-fraction time as before", () => {
  const whole = recordOf(exception("2026-12-30T10:00:00.1234567+01:00"), zones, 0);
  expect(whole).toMatchObject({ kind: "day", changed: true, originalStartMs: morning });
});
