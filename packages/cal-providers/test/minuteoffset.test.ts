/**
 * Google writes some times to the minute only, with the offset and no seconds ("2026-12-27T09:30+01:00");
 * the shared provider time grammar must read them as the moment they name, and only with the offset there.
 */
import { instant, intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";
import { instantOfRfc3339 } from "../src/json-answers.js";

const ZONES = intlZones();

describe("minute-precision times", () => {
  it("takes a Google meeting written without seconds", () => {
    const converted = convertEvent(
      {
        id: "session",
        iCalUID: "session",
        start: { dateTime: "2026-12-27T09:30+01:00" },
        end: { dateTime: "2026-12-27T10:30+01:00" },
      },
      ZONES,
      0,
    );
    expect(converted.kind).toBe("item");
    if (converted.kind !== "item") throw new Error("the meeting must not be left out");
    expect(converted.item.kind).toBe("upsert");
    expect(converted.item.event.start).toEqual(instant(1798360200000));
  });

  it("reads a minute time with a Z offset as the moment it names", () => {
    expect(instantOfRfc3339("2026-12-27T09:30Z")).toBe(1798363800000);
  });

  it("keeps fraction truncation, and still refuses a fraction without seconds", () => {
    expect(instantOfRfc3339("2026-12-27T08:30:15.5Z")).toBe(1798360215000);
    expect(instantOfRfc3339("2026-12-27T08:30.5Z")).toBeNull();
  });
});
