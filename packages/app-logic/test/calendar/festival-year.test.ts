import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const options = { today: "2026-11-10" };

describe("a short range with an explicit year", () => {
  it.each([
    ["Trip 20–22 Nov 2028", "Trip", [[5, 19]]],
    ["Reise 20.–22. Nov 2028", "Reise", [[6, 22]]],
  ])("reads %s in its stated year", (line, title, marks) => {
    expect(readQuickEntry(line, options)).toMatchObject({
      title,
      day: "2028-11-20",
      endDay: "2028-11-22",
      allDay: true,
      marks,
    });
  });

  it("keeps the two-word form without a year", () => {
    expect(readQuickEntry("Trip 20–22 Nov", options)).toMatchObject({
      title: "Trip",
      day: "2026-11-20",
      endDay: "2026-11-22",
      marks: [[5, 14]],
    });
  });
});
