/**
 * THE SCROLL WORD ONLY NEEDS COUNTS: sightOf says how many events lie out of sight per day, so reading each block's
 * start more than once (as sorting does) is work the scroll never sees.
 */
import { describe, expect, it } from "vitest";
import { instant } from "@ohmail/cal-core";
import { outOfSight, sightOf } from "../../src/calendar/grid/edges.js";
import type { Segment } from "../../src/calendar/grid/place.js";

const VIEW = { from: 480, to: 960 };
const SHORTEST = 15;

function itemOf(id: string, minutes: number): Segment["item"] {
  return { id, start: instant(0), end: instant(minutes * 60_000) };
}

/** A quarter-hour block whose start getter counts every read; its end is a plain getter. */
function countedBlock(index: number, reads: { count: number }): Segment {
  return {
    item: itemOf("cedar", 15),
    before: false,
    after: false,
    get from() {
      reads.count += 1;
      return index * 5;
    },
    get to() {
      return index * 5 + 15;
    },
  };
}

function block(from: number, to: number, id: string): Segment {
  return { item: itemOf(id, to - from), from, to, before: false, after: false };
}

describe("sightOf counts", () => {
  it("a week of blocks reads each start at most once", () => {
    const reads = { count: 0 };
    const days = Array.from({ length: 7 }, () => ({
      blocks: Array.from({ length: 250 }, (_, i) => countedBlock(i, reads)),
    }));
    const word = sightOf(days, VIEW, SHORTEST);
    expect(word).toBe(Array(7).fill("94:58").join(" "));
    expect(reads.count).toBeLessThanOrEqual(1750);
  });

  it("edge blocks agree with what out of sight lists", () => {
    const blocks = [
      block(460, 480, "maple"),
      block(470, 471, "aspen"),
      block(959, 970, "willow"),
      block(960, 970, "alder"),
    ].reverse();
    const ref = outOfSight(blocks, VIEW, SHORTEST);
    expect(`${ref.above.length}:${ref.below.length}`).toBe("1:1");
    expect(sightOf([{ blocks: [] }, { blocks }], VIEW, SHORTEST)).toBe("0:0 1:1");
  });
});
