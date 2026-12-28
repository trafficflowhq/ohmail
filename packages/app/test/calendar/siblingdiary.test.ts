import { describe, expect, it } from "vitest";
import { movedAcross } from "../../src/calendar/EventActionQuestion.js";

describe("a moved day in a sibling diary does not warn about this calendar", () => {
  const pressed = String(Date.UTC(2026, 11, 12, 9));

  it("stays quiet when the moved day sits in another calendar", () => {
    const rows = [
      {
        record: {
          uid: "team",
          calendarId: "work",
          recurrenceId: String(Date.UTC(2026, 11, 14, 9)),
          startsAt: "2026-12-10T09:00:00Z",
        },
      },
    ];
    expect(movedAcross(rows, "team", pressed, "home")).toBe(false);
  });

  it("warns when the moved day sits in the selected calendar", () => {
    const rows = [
      {
        record: {
          uid: "team",
          calendarId: "home",
          recurrenceId: String(Date.UTC(2026, 11, 14, 9)),
          startsAt: "2026-12-10T09:00:00Z",
        },
      },
    ];
    expect(movedAcross(rows, "team", pressed, "home")).toBe(true);
  });
});
