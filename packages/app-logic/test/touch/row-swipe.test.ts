import { describe, expect, it } from "vitest";
import {
  SWIPE_CLAIM_DX,
  SWIPE_CLAIM_RATIO,
  SWIPE_FIRE_DX,
  swipeEnd,
  swipeStart,
  swipeMove,
  swipeClaims,
  swipeVerbFor,
} from "@ohmail/app-logic/touch";

/*
 * THE PHONE'S SWIPE ARITHMETIC, AS IT SHIPPED: the table of cases a list's touch layer is built on. A finger claims a
 * row at 12 across when it moves 1.6 times more across than down, and fires at 76. How far the row is drawn is the
 * row's own.
 */

describe("the claim", () => {
  it.each([
    [11, 0, false],
    [12, 0, true],
    [-12, 0, true],
    [40, 30, false],
    [40, 10, true],
    [0, 60, false],
    [16, 10, true],
    [16, 11, false],
  ])("(%d, %d) claims: %s", (dx, dy, claims) => {
    expect(swipeClaims(dx, dy)).toBe(claims);
  });

  it("keeps the shipped numbers", () => {
    expect([SWIPE_CLAIM_DX, SWIPE_CLAIM_RATIO, SWIPE_FIRE_DX]).toEqual([12, 1.6, 76]);
  });
});

describe("the verb", () => {
  it.each([
    [75, null],
    [-75, null],
    [76, "read"],
    [-76, "later"],
    [300, "read"],
    [-300, "later"],
  ])("a release at %d presses %s", (dx, verb) => {
    expect(swipeVerbFor(dx)).toBe(verb);
  });
});

describe("sender routing swipes", () => {
  it.each([
    [75, null],
    [76, "right"],
    [167, "right"],
    [168, "tray"],
    [-168, "left"],
  ] as const)("releases at %i into %s", (dx, result) => {
    const track = swipeMove(swipeStart(0, 0), dx, 0, dx);
    expect(swipeEnd(track, false, { left: true, right: true, tray: true })).toBe(result);
    expect(swipeEnd(track, true, { left: true, right: true, tray: true })).toBeNull();
  });
});
