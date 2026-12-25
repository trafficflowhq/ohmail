/**
 * Where a meeting is when Graph answers it: the singular displayName as it stands, or, when that is
 * absent, the first usable name among the alternatives in the locations array. Unusable alternatives
 * are skipped without rejecting the event.
 */
import { intlZones, MAX_LINE_CHARS } from "@ohmail/cal-core";
import { expect, it } from "vitest";
import { recordOf } from "../src/microsoft/convert.js";

const zones = intlZones();

/** One meeting at a set hour, with a place given or left out as the case asks. */
const meeting = (over: Record<string, unknown> = {}) => ({
  id: "a",
  type: "singleInstance",
  iCalUId: "uid-a@hall.example",
  start: { dateTime: "2026-05-10T10:00:00", timeZone: "UTC" },
  end: { dateTime: "2026-05-10T11:00:00", timeZone: "UTC" },
  ...over,
});

const blank = { displayName: "   " };
const oversize = { displayName: "w".repeat(MAX_LINE_CHARS + 1) };
const room = (name: string) => ({ displayName: name });

it("keeps a meeting room returned only in the graph locations array", () => {
  const probe = recordOf(meeting({ locations: [room("Hall")] }), zones, 0);
  expect(probe).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Hall" } } });
  const mixed = recordOf(
    meeting({ locations: [null, {}, blank, oversize, room("Hall"), room("Other")] }),
    zones,
    0,
  );
  expect(mixed).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Hall" } } });
});

it("keeps the singular displayName when it is filled, and leaves the place empty rather than reject", () => {
  const both = recordOf(
    meeting({ location: { displayName: "Room A" }, locations: [room("Hall")] }),
    zones,
    0,
  );
  expect(both).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: "Room A" } } });
  const notArray = recordOf(meeting({ locations: "Hall" }), zones, 0);
  expect(notArray).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: null } } });
  const onlyOversize = recordOf(meeting({ locations: [oversize] }), zones, 0);
  expect(onlyOversize).toMatchObject({ kind: "item", item: { kind: "upsert", event: { location: null } } });
});
