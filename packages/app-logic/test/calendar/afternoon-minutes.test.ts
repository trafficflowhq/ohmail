import { describe, expect, it } from "vitest";

import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const today = "2026-12-26";

describe("afternoon range with minutes", () => {
  it("keeps a half-hour start in the afternoon when the end says pm", () => {
    expect(readQuickEntry("Call 2:30-3:30pm", { today })).toEqual({
      title: "Call",
      from: 870,
      to: 930,
      marks: [[5, 16]],
      allDay: false,
    });
  });

  it("leaves an explicit am start alone", () => {
    const reading = readQuickEntry("Call 2:30am-3:30pm", { today });
    expect(reading?.from).toBe(150);
    expect(reading?.to).toBe(930);
  });
});
