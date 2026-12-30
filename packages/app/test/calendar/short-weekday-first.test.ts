import { expect, it } from "vitest";
import { readDraftEntry } from "../../src/calendar/draft-entry.js";
import type { NewEventDraft } from "../../src/calendar/draft-entry.js";

// A Tuesday, so the dotted Monday below lies in the week ahead.
const today = "2026-12-29";

const written: NewEventDraft = {
  typed: true,
  title: "Mo. 9 Uhr Zahnarzt",
  day: today,
  endDay: null,
  from: "08:00",
  to: "09:00",
  allDay: false,
  busy: true,
  private: false,
  place: null,
  notes: null,
};

it("reads a dotted weekday at the start of the line", () => {
  const read = readDraftEntry(written, today);
  expect(read?.draft).toMatchObject({
    title: "Zahnarzt",
    day: "2027-01-04",
    from: "09:00",
    to: "10:00",
    allDay: false,
  });
});
