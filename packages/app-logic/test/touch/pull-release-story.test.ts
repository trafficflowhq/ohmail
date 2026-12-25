import { describe, expect, it } from "vitest";
import { pullEnd, pullMove, pullStart } from "@ohmail/app-logic/touch";

/** The same seed walks the same steps everywhere: each draw follows the last. */
function seededDraw(seed: number) {
  let s = seed;
  return (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

/** A drag's first move: down past the slop, sideways, up, or losing the top. */
const FIRST_MOVES = [
  { x: 0, y: 30, atTop: true },
  { x: 30, y: 1, atTop: true },
  { x: 0, y: -30, atTop: true },
  { x: 0, y: 2, atTop: false },
] as const;

/** Back from 220 down: 129 and 300 stand past the fire, 0 and 128 short of it. */
const BACK_Y = [0, 128, 129, 300];
/** The first three drags are forced, so their walk is fixed. */
const FORCED_BACK_Y = [129, 129, 300];

describe("a pull released while an earlier check still runs", () => {
  it("keeps claimed, hold and run exact through twenty-four drags of two seeds", () => {
    for (const seed of [91, 92]) {
      const draw = seededDraw(seed);
      let busy = false;
      for (let step = 0; step < 24; step += 1) {
        const forced = step < 3;
        if (!forced && draw(2) === 0) busy = false;
        const dir = forced ? step : draw(4);
        const cancelled = !forced && draw(4) === 0;
        const y = forced ? FORCED_BACK_Y[step] : BACK_Y[draw(4)];
        const first = FIRST_MOVES[dir];
        let track = pullStart(0, 0, true);
        track = pullMove(track, first.x, first.y, first.atTop);
        track = pullMove(track, 0, 220, true);
        track = pullMove(track, 0, y, true);
        const end = pullEnd(track, cancelled, busy);
        const where = `seed ${seed}, step ${step}`;
        // Only the initial down drag survives its first move.
        expect(end.claimed, where).toBe(dir === 0);
        // A claimed, uncancelled release holds at 129 or 300 down, short of it at 0 or 128.
        const hold = dir === 0 && !cancelled && (y === 129 || y === 300);
        expect(end.hold, where).toBe(hold);
        // A hold runs only while nothing else is busy.
        expect(end.run, where).toBe(hold && !busy);
        if (end.run) busy = true;
      }
    }
  });

  it("holds nothing short of the fire, nothing a cancel takes back, and nothing off the top", () => {
    let track = pullStart(0, 0, true);
    track = pullMove(track, 0, 30, true);
    track = pullMove(track, 0, 220, true);
    track = pullMove(track, 0, 128, true);
    expect(pullEnd(track, false, false)).toEqual({ claimed: true, hold: false, run: false });

    track = pullStart(0, 0, true);
    track = pullMove(track, 0, 30, true);
    track = pullMove(track, 0, 220, true);
    track = pullMove(track, 0, 300, true);
    expect(pullEnd(track, true, false)).toEqual({ claimed: true, hold: false, run: false });

    let offTop = pullStart(0, 0, false);
    expect(offTop).toBeNull();
    offTop = pullMove(offTop, 0, 30, true);
    expect(offTop).toBeNull();
    offTop = pullMove(offTop, 0, 300, true);
    expect(offTop).toBeNull();
    expect(pullEnd(offTop, false, false)).toEqual({ claimed: false, hold: false, run: false });
  });
});
