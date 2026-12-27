/**
 * Opening a reminder resolves only the records of that reminder's own series, not the whole calendar: another
 * series' start is never read, and a changed day of the same series still opens where the change says.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { reminderOccurrence } from "../../src/calendar/alerts/index.js";
import { ZURICH, event } from "./invitations/fixtures.js";

const zones = intlZones();

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

/** Monday the sixteenth of November in Zurich, at nine. */
const MONDAY_MS = Date.UTC(2026, 10, 16, 8);
/** The week after: a Tuesday the seventeenth. */
const NEXT_DAY_MS = Date.UTC(2026, 10, 17, 8);
/** The key string the Monday occurrence is stored under. */
const MONDAY_KEY = "1794816000000";

describe("opening a reminder among many series", () => {
  it("another series' start is not read at all", () => {
    const first = event("r1", "20261102", {
      endsAt: null,
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    });
    const other = event("r2", "20261102", {
      endsAt: null,
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    });
    let reads = 0;
    const spy: CalendarEventRecord = {
      ...other,
      get start() {
        reads += 1;
        return other.start;
      },
    };
    const found = reminderOccurrence([held(first), held(spy)], "r1", MONDAY_MS, ZURICH, zones);
    expect(found).toEqual({ day: "2026-11-16", open: `r1@${MONDAY_KEY}` });
    expect(reads).toBe(0);
  });

  it("a changed day of the same series still opens where the change says", () => {
    const first = event("r1", "20261102", {
      endsAt: null,
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    });
    const other = event("r2", "20261102", {
      endsAt: null,
      repeat: { rules: ["FREQ=WEEKLY"], added: [], excluded: [] },
    });
    const later = event("later", "20261117", {
      uid: first.uid,
      recurrenceId: MONDAY_KEY,
    });
    const events = [held(first), held(other), held(later)];
    // The day it replaced no longer stands there.
    expect(reminderOccurrence(events, "r1", MONDAY_MS, ZURICH, zones)).toBeNull();
    const moved = reminderOccurrence(events, later.id, NEXT_DAY_MS, ZURICH, zones);
    expect(moved).toEqual({ day: "2026-11-17", open: `r1@${MONDAY_KEY}` });
  });
});
