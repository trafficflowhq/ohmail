import { describe, expect, it } from "vitest";
import { swipeEnd, swipeMove, swipeStart } from "../../src/touch/row-swipe-track.js";

/*
 * A finger that turns across the row and changes its mind before lifting. The claim must be kept once it holds,
 * the drawn travel must follow the page travel however the finger turns, and the release reads the FINAL
 * position only: a late reversal that ends short of a side's edge presses nothing there, and one that ends
 * across the firing point presses that side — never the one it passed on the way.
 */

/** Page travels the finger can end a turn on: short of firing, on it, past it, and across the tray line. */
const PAGES = [-100, -76, -75, 0, 75, 76, 167, 168, 200];

interface SideSet {
  readonly left: boolean;
  readonly right: boolean;
  readonly tray?: boolean;
}

const BOTH_TRAY: SideSet = { left: true, right: true, tray: true };
const LEFT_ONLY: SideSet = { left: true, right: false };
const RIGHT_NO_TRAY: SideSet = { left: false, right: true };
const NEITHER: SideSet = { left: false, right: false };

/** What the release must read, written from the rule: null short of the firing point or on a missing side. */
function expectedRelease(dx: number, has: SideSet): "left" | "right" | "tray" | null {
  if (Math.abs(dx) < 76) return null;
  if (dx > 0) return !has.right ? null : has.tray && dx >= 168 ? "tray" : "right";
  return has.left ? "left" : null;
}

/** The draw the plan names: one step of the linear congruential generator, picked by its remainder. */
function draw(s: number): { s: number; page: number } {
  const next = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  return { s: next, page: PAGES[next % PAGES.length] };
}

/**
 * One gesture: down at the origin unclaimed, claimed across, then four drawn page travels picked from the seed.
 * After each turn the claim must be kept and the drawn travel must equal the page travel.
 */
function turnTrip(seed: number) {
  let s = seed;
  let track = swipeStart(0, 0);
  track = swipeMove(track, 5, 40, 5);
  expect(track.claimed, `seed ${seed} first rest stays unclaimed`).toBe(false);
  track = swipeMove(track, 32, 20, 16);
  expect(track.claimed, `seed ${seed} second rest claims`).toBe(true);
  for (let turn = 1; turn <= 4; turn++) {
    const rolled = draw(s);
    s = rolled.s;
    track = swipeMove(track, rolled.page * 2, 80, rolled.page);
    expect(track.claimed, `seed ${seed} turn ${turn} keeps the claim`).toBe(true);
    expect(track.dx, `seed ${seed} turn ${turn} draws the page travel`).toBe(rolled.page);
  }
  return track;
}

const SETS: ReadonlyArray<readonly [string, SideSet]> = [
  ["both with tray", BOTH_TRAY],
  ["left only", LEFT_ONLY],
  ["right without tray", RIGHT_NO_TRAY],
  ["neither side", NEITHER],
];

describe("a turn across the row", () => {
  for (const [label, has] of SETS) {
    it(`releases into what ${label} allows`, () => {
      for (const seed of [83, 84]) {
        for (let gesture = 1; gesture <= 32; gesture++) {
          const track = turnTrip(seed);
          const dx = track.dx;
          expect(swipeEnd(track, false, has), `seed ${seed} gesture ${gesture} at ${dx}`).toBe(
            expectedRelease(dx, has),
          );
          expect(swipeEnd(track, true, has), `seed ${seed} gesture ${gesture} cancel`).toBeNull();
        }
      }
    });
  }

  it("a late reversal that ends at the left edge presses left", () => {
    let track = swipeMove(swipeStart(0, 0), 32, 20, 16);
    track = swipeMove(track, 360, 80, 180);
    track = swipeMove(track, -152, 80, -76);
    expect(swipeEnd(track, false, BOTH_TRAY)).toBe("left");
  });

  it("a fresh start that never claims presses nothing", () => {
    const track = swipeMove(swipeStart(0, 0), 4, 80, 100);
    expect(track.claimed).toBe(false);
    expect(track.dx).toBe(0);
    expect(swipeEnd(track, false, BOTH_TRAY)).toBeNull();
  });
});
