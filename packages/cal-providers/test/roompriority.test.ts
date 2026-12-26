/**
 * When the primary room does not fit, the meeting is recovered from the alternatives: a singular
 * displayName over the line limit or blank in trim falls back to the first usable alternative, while
 * a usable singular still wins over them all.
 */
import { intlZones, MAX_LINE_CHARS } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

/** One meeting at a set hour, with the primary room and the alternatives given as the case asks. */
const meeting = (over: Record<string, unknown> = {}) => ({
  id: "a",
  type: "singleInstance",
  iCalUId: "uid-a@hall.example",
  start: { dateTime: "2026-05-10T10:00:00", timeZone: "UTC" },
  end: { dateTime: "2026-05-10T11:00:00", timeZone: "UTC" },
  ...over,
});

const room = (name: string) => ({ displayName: name });
const halls = [room("Hall")];

it("keeps the meeting when the primary room name is over the line limit", () => {
  const probe = recordOf(
    meeting({ location: room("x".repeat(MAX_LINE_CHARS + 1)), locations: halls }),
    zones,
    0,
  );
  expect(probe).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Hall" } } });
});

it("keeps the meeting when the primary room name is blank in trim", () => {
  const probe = recordOf(meeting({ location: room("   "), locations: halls }), zones, 0);
  expect(probe).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Hall" } } });
});

it("keeps the usable primary room ahead of the alternatives", () => {
  const probe = recordOf(meeting({ location: room("Studio"), locations: halls }), zones, 0);
  expect(probe).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Studio" } } });
});
