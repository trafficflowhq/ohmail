/** A month chip's spoken name also says the change a letter writes on the event's second line. */
import { describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import type { CalendarEventView } from "../../src/calendar/view.js";
import { asLetterSays } from "../../src/calendar/later-letters.js";
import { spokenLine, spokenRun } from "../../src/month/spoken-run.js";

const saying: Record<string, string> = {
  "create.toWord": "to",
  "edit.cancelled": "cancelled",
  toAnswer: "to answer",
};
const words = ((key: string) => saying[key] ?? key) as unknown as Parameters<typeof spokenRun>[2];

const drawn = (text: string): ViewEvent =>
  asLetterSays({
    title: "Duty",
    state: "plain",
    waits: true,
    letter: { id: "m", cancelled: false, text },
  } as unknown as CalendarEventView) as unknown as ViewEvent;

const piece = (item: ViewEvent, startMinute: number | null) => ({ item, startMinute });

const days = { first: "2026-11-01", last: "2026-11-03", allDay: true, startMinute: null, endMinute: null };

describe("a month chip speaks the drawn change letter", () => {
  it("says the moved hour on a timed line", () => {
    expect(spokenLine(piece(drawn("Moved to 11:00"), 540), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November, Moved to 11:00",
    );
  });

  it("says the moved day on a run over days", () => {
    expect(spokenRun(piece(drawn("Moved to Tuesday"), null), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November, Moved to Tuesday",
    );
  });

  it("says nothing of a second line that no letter wrote", () => {
    const item = { title: "Duty", state: "plain", waits: true, second: "Room A" } as unknown as ViewEvent;
    expect(spokenLine(piece(item, 540), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November",
    );
  });
});
