import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const options = { today: "2026-11-10" };

describe("a zero-padded start keeps its typed range", () => {
  it.each(["Workshop 09:30 to 10:30 pm", "Workshop 09:30–10:30 pm", "Workshop 09:30 bis 10:30 pm"])(
    "reads %s as a morning start to an evening end",
    (line) => {
      expect(readQuickEntry(line, options)).toMatchObject({
        title: "Workshop",
        from: 570,
        to: 1350,
      });
    },
  );

  it("keeps a zero-padded hour without minutes", () => {
    expect(readQuickEntry("Workshop von 09 bis 10:30 pm", options)).toMatchObject({
      title: "Workshop",
      from: 540,
      to: 1350,
    });
  });

  it.each([
    ["Workshop 9:30 to 10:30 pm", 1290, 1350],
    ["Workshop 9:30 am to 10:30 pm", 570, 1350],
    ["Workshop 09-12am", 1260, 1440],
  ])("keeps %s unchanged", (line, from, to) => {
    expect(readQuickEntry(line, options)).toMatchObject({
      title: "Workshop",
      from,
      to,
    });
  });
});
