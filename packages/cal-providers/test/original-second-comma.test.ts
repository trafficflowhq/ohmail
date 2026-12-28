/** A changed day whose original start writes its fraction with a decimal comma is still kept as a day. */
import { intlZones } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const dayWith = (originalStart: string) => ({
  id: "visit",
  type: "exception",
  seriesMasterId: "round",
  originalStart,
});

it.each(["2026-12-27T09:30:15,500+01:00", "2026-12-27T09:30:15.500+01:00"])(
  "keeps the changed day whole when originalStart carries %s",
  (originalStart) => {
    const view = recordOf(dayWith(originalStart), intlZones(), 0);
    expect(view).toMatchObject({
      kind: "day",
      changed: true,
      seriesId: "round",
      originalStartMs: 1798360215000,
    });
  },
);
