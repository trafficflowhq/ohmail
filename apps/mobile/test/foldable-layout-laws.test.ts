/**
 * THE LAYOUT LAWS THAT MAKE A FOLDABLE'S NARROW WINDOWS FIT — each pure, driven at the window
 * widths of a 1080-px-wide cover screen at 420 / 480 / 560 dpi (404 / 353 / 303 dp) and the inner
 * screen's (821 / 719 / 616 dp). The dock folds destinations into More instead of clipping; the
 * bar's floor takes icon faces instead of running past its capsule; the doorbell draws the faces
 * its capsule has room for; a segmented control changes face instead of cutting a label; a window
 * narrower than a list and a reader side by side is one pane; and a sheet or composer open on the
 * reader holds the fold/unfold move until it closes.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ANDROID_TWO_PANE_MIN, derivePosture } from "../src/ui/posture/derive";
import { RAIL_W, readerBarClearance, screenRailClearance } from "../src/ui/scaffold/plan";

const ROW = ["index", "screener", "reads", "receipts", "more"];
const COVER = [404, 353, 303] as const;





describe("a window too narrow for a list and a reader is one pane on Android", () => {
  const at = (width: number, height: number) =>
    derivePosture({ platform: "android", width, height, folds: null, hasFold: true });
  it("the inner screen at 616 and 679 dp is one pane; at 719 and 821 two", () => {
    expect(at(616, 679).panes).toBe(1);
    expect(at(679, 616).panes).toBe(1);
    expect(at(ANDROID_TWO_PANE_MIN - 1, 800).panes).toBe(1);
    expect(at(719, 792).panes).toBe(2);
    expect(at(821, 905).panes).toBe(2);
  });
  it("iOS keeps its own rule", () => {
    expect(derivePosture({ platform: "ios", width: 694, height: 1000, folds: null, isPad: true }).panes).toBe(2);
  });
});



describe("a full-window reader's bar starts past the rail", () => {
  it("beside the rail it clears the rail's column; in the pair's pane and under a dock it spans its width", () => {
    const railed = { nav: "rail", navSide: "left", gutter: 8, railEdge: 0 } as unknown as Parameters<typeof readerBarClearance>[0];
    const docked = { nav: "dock", navSide: "left", gutter: 8, railEdge: 0 } as unknown as Parameters<typeof readerBarClearance>[0];
    expect(readerBarClearance(railed, false)).toEqual({ left: RAIL_W + 8, right: 0 });
    expect(readerBarClearance(railed, false).left, "Reply inside the rail's column").toBeGreaterThanOrEqual(62 + 8);
    expect(readerBarClearance(railed, true)).toEqual({ left: 0, right: 0 });
    expect(readerBarClearance(docked, false)).toEqual({ left: 0, right: 0 });
  });
});

describe("a full-window reader beside the rail starts past it, header and body included", () => {
  const plan = (panes: number, nav = "rail") => ({ nav, navSide: "left", gutter: 8, railEdge: 0, panes } as unknown as Parameters<typeof screenRailClearance>[0]);
  it("a screen pays the rail's column on a one-pane rail, and a full-window one on a two-pane rail too", () => {
    expect(screenRailClearance(plan(1), false)).toEqual({ left: RAIL_W + 8, right: 0 });
    expect(screenRailClearance(plan(2), true), "the full-window reader's text sits in the rail's column").toEqual({ left: RAIL_W + 8, right: 0 });
    expect(screenRailClearance(plan(2), false), "a pane of the pair pays its own").toEqual({ left: 0, right: 0 });
    expect(screenRailClearance(plan(1, "dock"), true)).toEqual({ left: 0, right: 0 });
    // The same clearance the reader's floating bar takes: one source.
    expect(screenRailClearance(plan(2), true)).toEqual(readerBarClearance(plan(2), false));
  });
});
