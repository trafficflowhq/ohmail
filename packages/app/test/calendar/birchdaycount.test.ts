import { expect, it } from "vitest";
import { draftTimes, endDayOf, moveDraftStart, startDraft } from "../../src/calendar/event-draft.js";

/** An all-day span moves as a whole: the same number of days, from the new start. */
function movedFrom(anchor: string, slot: string, day: string) {
  const draft = startDraft(anchor, 540, slot);
  return { ...draft, ...moveDraftStart(draft, day, draft.from, "UTC") };
}

it("keeps three selected days when the start moves across the year", () => {
  const moved = movedFrom("2026-12-28", "date-2026-12-30", "2027-01-04");
  expect(draftTimes(moved, "UTC").times?.end.value).toBe("20270107");
  expect(draftTimes(moved, "UTC").times?.start.value).toBe("20270104");
  expect(endDayOf(moved)).toBe("2027-01-06");
});

it("keeps one day when the start moves back a single day", () => {
  const moved = movedFrom("2026-12-28", "date-2026-12-28", "2026-12-27");
  expect(draftTimes(moved, "UTC").times?.end.value).toBe("20261228");
  expect(endDayOf(moved)).toBe("2026-12-27");
});

it("leaves the three selected days alone when the start does not move", () => {
  const moved = movedFrom("2026-12-28", "date-2026-12-30", "2026-12-28");
  expect(draftTimes(moved, "UTC").times?.end.value).toBe("20261231");
  expect(endDayOf(moved)).toBe("2026-12-30");
});
