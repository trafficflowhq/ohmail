import { describe, expect, it } from "vitest";
import { folderPicks } from "../../src/search/place-inventory.js";

describe("folderPicks tells two same-looking invoice folders apart", () => {
  it("expands leaves whose soft hyphen or zero width space reads as nothing on screen", () => {
    const paths = ["Work/Invo\u00adices", "Home/Invoices", "Trips/Trains", "Club/Tra\u200bins", "Work/Plan"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual([paths[0], paths[1], paths[2], paths[3], "Plan"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
  });

  it("keeps the soft hyphen of a lone leaf as it was spelled", () => {
    const paths = ["Work/Invo\u00adices"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual(["Invo\u00adices"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
  });
});
