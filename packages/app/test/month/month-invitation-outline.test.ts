/** A month chip's spoken name says which meeting still waits for an answer, and which is struck. */
import { describe, expect, it } from "vitest";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { spokenLine, spokenRun } from "../../src/month/spoken-run.js";

const saying: Record<string, string> = {
  "create.toWord": "to",
  "edit.cancelled": "cancelled",
  toAnswer: "to answer",
};
const words = ((key: string) => saying[key] ?? key) as unknown as Parameters<typeof spokenRun>[2];

const duty = (state: ViewEvent["state"], withLetter = false): ViewEvent =>
  ({
    title: "Duty",
    state,
    waits: true,
    ...(withLetter ? { letter: { id: "one", cancelled: false, text: "a change is written" } } : {}),
  }) as unknown as ViewEvent;

const piece = (startMinute: number | null, state: ViewEvent["state"], withLetter = false) => ({
  item: duty(state, withLetter),
  startMinute,
});

const days = { first: "2026-11-01", last: "2026-11-03", allDay: true, startMinute: null, endMinute: null };

describe("a month run's spoken name", () => {
  it("says a run that waits for an answer", () => {
    expect(spokenRun(piece(null, "to-answer"), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November, to answer",
    );
  });

  it("keeps only the cancelled word for a struck run", () => {
    expect(spokenRun(piece(null, "off"), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November, cancelled",
    );
  });

  it("says nothing of a letter that already speaks", () => {
    expect(spokenRun(piece(null, "to-answer", true), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November",
    );
  });

  it("says nothing extra of a plain run that waits or holds a letter", () => {
    expect(spokenRun(piece(null, "plain"), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November",
    );
    expect(spokenRun(piece(null, "plain", true), days, words, "en", "2026")).toBe(
      "Duty, Sunday 1 November to Tuesday 3 November",
    );
  });
});

describe("a day's timed line spoken name", () => {
  it("says a timed line that waits for an answer", () => {
    expect(spokenLine(piece(540, "to-answer"), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November, to answer",
    );
  });

  it("keeps only the cancelled word for a struck timed line", () => {
    expect(spokenLine(piece(540, "off"), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November, cancelled",
    );
  });

  it("says nothing extra of a plain timed line that waits", () => {
    expect(spokenLine(piece(540, "plain"), "2026-11-01", words, "en", "2026")).toBe(
      "09:00 Duty, Sunday 1 November",
    );
  });
});
