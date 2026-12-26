import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const options = { today: "2026-11-20" };

describe("a range ending at noon", () => {
  it.each([
    ["Call 11-12pm", 660, 720],
    ["Call 10-12 pm", 600, 720],
    ["Call 11-12am", 1380, 1440],
  ])("reads %s as an hour", (line, from, to) => {
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Call",
      allDay: false,
      from,
      to,
    });
  });

  it.each([
    ["Call 11am-12pm", 660, 720],
    ["Call 1-2pm", 780, 840],
  ])("keeps the old reading for %s", (line, from, to) => {
    expect(readQuickEntry(line, options)).toMatchObject({ title: "Call", from, to });
  });
});
