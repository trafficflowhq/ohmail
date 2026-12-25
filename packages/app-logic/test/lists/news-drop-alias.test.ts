/** Dropping onto the pile that already holds a letter changes nothing — old folder spelling too. */
import { describe, expect, it } from "vitest";
import { dropLegal } from "@ohmail/app-logic/lists/drag-source";
import type { RailDropTarget } from "@ohmail/app-logic/lists/drag-source";

const ROW = { labels: [], triage: null };
const drop: RailDropTarget = { kind: "pile", action: "move:reads" };

describe("pile drop onto move:reads", () => {
  it("offers nothing for a letter already in the current News folder", () => {
    expect(dropLegal(drop, [{ ...ROW, folder: "ohmail/News" }])).toBe(false);
  });

  it("offers nothing for a letter in the legacy News folder spelling", () => {
    // Legacy spelling: an older build's folder for the same pile.
    const legacy = "ohmail/Reads" as const;
    expect(dropLegal(drop, [{ ...ROW, folder: legacy }])).toBe(false);
  });

  it("offers nothing when the selection is only News letters, however spelled", () => {
    expect(
      dropLegal(drop, [
        { ...ROW, folder: "ohmail/News" },
        { ...ROW, folder: "ohmail/Reads" },
      ]),
    ).toBe(false);
  });

  it("still offers a drop for a letter standing elsewhere", () => {
    expect(
      dropLegal(drop, [
        { ...ROW, folder: "ohmail/Reads" },
        { ...ROW, folder: "INBOX" },
      ]),
    ).toBe(true);
  });
});
