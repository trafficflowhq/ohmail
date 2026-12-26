/**
 * A weekly rule Google folds after its semicolon is kept whole: the fold is undone before the
 * scan, while a line break that is no fold still spoils the event.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";

const zones = intlZones();
const now = Date.UTC(2026, 10, 16);
const base = {
  id: "event-one",
  iCalUID: "event-one",
  status: "confirmed",
  start: { date: "2026-11-17" },
  end: { date: "2026-11-18" },
};

describe("weekly rule wrapped after its semicolon", () => {
  it.each(["\r\n", "\n"])("keeps one weekly rule from a fold after a space (%j)", (end) => {
    const result = convertEvent(
      { ...base, recurrence: [`RRULE:FREQ=WEEKLY;${end} BYDAY=TU,FR`] },
      zones,
      now,
    );
    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      const rules = result.item.event.component.properties.filter((p) => p.name === "RRULE");
      expect(rules).toEqual([{ name: "RRULE", params: [], value: "FREQ=WEEKLY;BYDAY=TU,FR" }]);
    }
  });

  it("keeps one weekly rule from a fold after a tab", () => {
    const result = convertEvent({ ...base, recurrence: ["RRULE:FREQ=WEEKLY;\r\n\tBYDAY=TU,FR"] }, zones, now);
    expect(result.kind).toBe("item");
    if (result.kind === "item" && result.item.kind === "upsert") {
      const rules = result.item.event.component.properties.filter((p) => p.name === "RRULE");
      expect(rules).toEqual([{ name: "RRULE", params: [], value: "FREQ=WEEKLY;BYDAY=TU,FR" }]);
    }
  });

  it("leaves the event out when the break joins two lines, no fold", () => {
    const result = convertEvent(
      { ...base, recurrence: ["RRULE:FREQ=DAILY\r\nATTENDEE:mailto:someone@bench.example"] },
      zones,
      now,
    );
    expect(result.kind).toBe("left");
    if (result.kind === "left") expect(result.left.reason).toBe("unreadable");
  });
});
