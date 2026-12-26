// @vitest-environment jsdom
/**
 * THE SCROLL WORD ONLY NEEDS COUNTS: sightOf says how many events lie out of sight per day, so reading each block's
 * start more than once (as sorting does) is work the scroll never sees.
 */
import { describe, expect, it } from "vitest";
import { instant } from "@ohmail/cal-core";
import { renderHook } from "@testing-library/react";
import { useTimeGrid } from "../../src/calendar/grid/index.js";
import { readerZones } from "../../src/calendar/index.js";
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

  it("a line at an edge hides what it covers, once something is out of sight without it", () => {
    const early = block(400, 440, "maple");
    const behind = block(470, 500, "aspen");
    const later = block(950, 990, "willow");
    const gone = block(1000, 1040, "alder");
    const both = (blocks: ReturnType<typeof block>[]) => {
      const ref = outOfSight(blocks, VIEW, SHORTEST, 30);
      expect(sightOf([{ blocks }], VIEW, SHORTEST, 30)).toBe(`${ref.above.length}:${ref.below.length}`);
      return [ref.above.map((s) => s.from), ref.below.map((s) => s.from)];
    };
    // Alone each is in view, so no line stands and nothing is covered.
    expect(both([behind, later])).toEqual([[], []]);
    expect(both([early, behind, later, gone])).toEqual([
      [470, 400],
      [950, 1000],
    ]);
  });

  it("the drawn day names what the line covers, as the scroll counts it", () => {
    const day = { year: 2026, month: 11, day: 16 };
    const at = (id: string, hour: number, minute: number) => ({
      id,
      start: instant(Date.UTC(2026, 10, 16, hour, minute)),
      end: instant(Date.UTC(2026, 10, 16, hour + 1, minute)),
    });
    const input = {
      events: [at("near", 14, 45), at("far", 16, 45)],
      days: [day],
      zone: "UTC",
      zones: readerZones(),
      nowMs: Date.UTC(2026, 10, 16, 9),
      hourPx: 56,
      inView: { from: 480, to: 900 },
      picked: null,
      free: false,
    };
    const below = (edgeMinutes: number) =>
      renderHook(() => useTimeGrid({ ...input, edgeMinutes })).result.current.days[0]!.below.map(
        (s) => s.item.id,
      );
    expect(below(0)).toEqual(["far"]);
    expect(below(36)).toEqual(["near", "far"]);
  });
});
