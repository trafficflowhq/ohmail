/** A month chip's spoken name says when a calendar can only be viewed: the lock icon is silent. */
import { describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { spokenLine, spokenRun } from "../../src/month/spoken-run.js";

const saying: Record<string, string> = {
  "create.toWord": "to",
  "edit.cancelled": "cancelled",
  "edit.readOnlyCalendar": "View only",
};
const words = ((key: string) => saying[key] ?? key) as unknown as Parameters<typeof spokenRun>[2];

const duty = (state: ViewEvent["state"], viewOnly: boolean): ViewEvent =>
  ({ title: "Duty", state, waits: true, viewOnly }) as unknown as ViewEvent;

const piece = (startMinute: number | null, state: ViewEvent["state"], viewOnly: boolean) => ({
  item: duty(state, viewOnly),
  startMinute,
});

const days = { first: "2026-11-01", last: "2026-11-03", allDay: true, startMinute: null, endMinute: null };

describe("a month chip on a view-only calendar", () => {
  it("says a timed line is view only", () => {
    expect(spokenLine(piece(540, "plain", true), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November, View only",
    );
  });

  it("says a struck run is view only after the cancelled word", () => {
    expect(spokenRun(piece(null, "off", true), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November, cancelled, View only",
    );
  });

  it("says nothing of a writable plain timed line", () => {
    expect(spokenLine(piece(540, "plain", false), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November",
    );
  });
});
