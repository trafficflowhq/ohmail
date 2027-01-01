/**
 * THE DOCK'S ROOM: how far a reply's text may grow at the foot of its reading column, and what it takes expanded.
 * Six lines to start; it grows with the text to the larger of eight lines and 40 % of the column, and never takes
 * the conversation under 200 px; expanded it leaves a 148 px strip. A column under 640 px, and a phone, is compact:
 * five lines, 112 px of conversation kept, a 64 px strip.
 */
import { describe, expect, it } from "vitest";
import { COMPACT_BELOW, dockLeast, dockRoom } from "../../src/write/dock/use-dock.js";

const LINE = 27.2;

describe("the dock's room", () => {
  it("on a tall column the cap is 40 % of it, and expanded leaves the strip", () => {
    // 1440 × 900: the reading column is 876 px high; the sheet's own chrome beside its text is 190 px.
    const room = dockRoom({ pane: 876, chrome: 190, line: LINE }, false);
    expect(room.lines).toBe(6);
    expect(room.cap).toBe(Math.round(876 * 0.4));
    expect(room.wide).toBe(876 - 190 - 148);
  });

  it("where 40 % is under eight lines, eight lines are the cap", () => {
    // 40 % of 660 px is 264 px; eight lines of a larger text size are 272 px.
    const room = dockRoom({ pane: 660, chrome: 100, line: 34 }, false);
    expect(room.cap).toBe(8 * 34);
  });

  it("the conversation keeps 200 px: the cap gives way before it does", () => {
    const room = dockRoom({ pane: 660, chrome: 220, line: LINE }, false);
    expect(room.cap).toBe(660 - 220 - 200);
    expect(660 - 220 - room.cap).toBe(200);
  });

  it("the text never goes under its starting lines, however low the column", () => {
    const full = dockRoom({ pane: 400, chrome: 200, line: LINE }, false);
    expect(full.cap).toBe(Math.round(6 * LINE));
    expect(full.wide).toBe(Math.round(6 * LINE));
    const compact = dockRoom({ pane: 300, chrome: 200, line: LINE }, true);
    expect(compact.cap).toBe(Math.round(5 * LINE));
  });

  it("compact starts at five lines, keeps 112 px of conversation and a 64 px strip", () => {
    // A phone's reading column with the keyboard up.
    const room = dockRoom({ pane: 420, chrome: 110, line: LINE }, true);
    expect(room.lines).toBe(5);
    expect(room.cap).toBe(420 - 110 - 112);
    expect(room.wide).toBe(420 - 110 - 64);
  });

  it("the empty lines give way first, a whole line at a time, and two stay", () => {
    const least = (fits: number, drawn = LINE) => dockLeast({ lines: 5, drawn, fits });
    expect(least(400), "room for everything: its five lines").toBe(5 * LINE);
    expect(least(100), "three lines and a half fit").toBe(3 * LINE);
    expect(least(-60), "the rest alone is taller than the column").toBe(2 * LINE);
    // A box of whole pixels is a hair lower than its lines.
    expect(least(Math.floor(5 * LINE) - 0.5)).toBe(5 * LINE);
    // A phone's larger text: the same room holds fewer of its taller lines.
    expect(least(100, 1.5 * LINE)).toBe(2 * 1.5 * LINE);
  });

  it("a column is compact under 640 px", () => {
    expect(COMPACT_BELOW).toBe(640);
  });
});
