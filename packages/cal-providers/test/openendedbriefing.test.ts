/**
 * Google's endTimeUnspecified marks an end that is only a compatibility guess: the event has no
 * stated finish, so the converted event must keep no DTEND of it.
 */
import { instant, intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { convertEvent } from "../src/google/convert.js";

const ZONES = intlZones();

function convertedWith(extra: Readonly<Record<string, unknown>>) {
  const converted = convertEvent(
    {
      id: "briefing",
      start: { dateTime: "2026-12-29T10:00:00Z" },
      end: { dateTime: "2026-12-29T11:00:00Z" },
      ...extra,
    },
    ZONES,
    0,
  );
  expect(converted.kind).toBe("item");
  if (converted.kind !== "item") throw new Error("the event must not be left out");
  expect(converted.item.kind).toBe("upsert");
  return converted.item.event;
}

describe("an appointment with no stated finish", () => {
  it("keeps no end where the end is marked unspecified", () => {
    const event = convertedWith({ endTimeUnspecified: true });
    expect(event.start).toEqual(instant(Date.UTC(2026, 11, 29, 10)));
    expect(event.end).toBeNull();
    expect(event.component.properties.some((p) => p.name === "DTEND")).toBe(false);
  });

  it("keeps the end where the flag is false", () => {
    const event = convertedWith({ endTimeUnspecified: false });
    expect(event.start).toEqual(instant(Date.UTC(2026, 11, 29, 10)));
    expect(event.end).toEqual(instant(Date.UTC(2026, 11, 29, 11)));
  });

  it("keeps the end where the flag is absent", () => {
    const event = convertedWith({});
    expect(event.start).toEqual(instant(Date.UTC(2026, 11, 29, 10)));
    expect(event.end).toEqual(instant(Date.UTC(2026, 11, 29, 11)));
  });
});
