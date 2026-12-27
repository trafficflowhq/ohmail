/**
 * A weekly series ends its one content line with CRLF or LF: that is the same line, not a second one.
 * The repeat keeps its rule; a line that follows the ending is still a second line and stays unreadable.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";

const raw = {
  id: "one",
  iCalUID: "one",
  status: "confirmed",
  start: { date: "2026-11-17" },
  end: { date: "2026-11-18" },
};
const zones = intlZones();
const now = Date.UTC(2026, 10, 16);

describe("series with the line ending on Google's rule", () => {
  it("keeps the weekly rule when the line ends with CRLF", () => {
    expect(convertEvent({ ...raw, recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4\r\n"] }, zones, now)).toMatchObject(
      {
        kind: "item",
        item: { kind: "upsert", event: { rules: [{ rule: { freq: "WEEKLY", count: 4 } }] } },
      },
    );
  });

  it("keeps the weekly rule when the line ends with LF", () => {
    expect(convertEvent({ ...raw, recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4\n"] }, zones, now)).toMatchObject({
      kind: "item",
      item: { kind: "upsert", event: { rules: [{ rule: { freq: "WEEKLY", count: 4 } }] } },
    });
  });

  it("leaves the event out as unreadable when a line follows the ending", () => {
    expect(
      convertEvent({ ...raw, recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4\r\nSUMMARY:x"] }, zones, now),
    ).toMatchObject({
      kind: "left",
      left: { reason: "unreadable" },
    });
  });
});
