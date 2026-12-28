import { describe, expect, it } from "vitest";
import { readQuickEntry } from "../../src/calendar/quick-entry.js";

const options = { today: "2026-11-10" };

describe("guest word with combining marks", () => {
  it("takes a decomposed accent on the guest word", () => {
    const result = readQuickEntry("Coffee with Jose\u0301 tomorrow 1pm", options);
    expect(result?.guest).toBe("Jose\u0301");
    expect(result?.title).toBe("Coffee with Jose\u0301");
    expect(result?.day).toBe("2026-11-11");
    expect(result?.from).toBe(780);
  });

  it("takes a decomposed umlaut after mit", () => {
    const result = readQuickEntry("Besuch mit Jo\u0308rg morgen", options);
    expect(result?.guest).toBe("Jo\u0308rg");
  });

  it("offers nobody for a digit in the guest word", () => {
    const result = readQuickEntry("Coffee with Ben2 tomorrow", options);
    expect(result?.guest).toBeUndefined();
  });
});
