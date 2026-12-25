/**
 * Walking the month rail through count changes: every index keeps landing on the month the
 * expanded rows say it is in, and each segment's before key keeps the month's noon and the
 * id one above the first row, with the undated tail last.
 */
import { describe, expect, it } from "vitest";
import {
  UUID_MAX,
  segmentAt,
  timelineSegments,
  type StoreTimeline,
  type TimelineSegment,
} from "../src/index.js";

const MONTHS = ["2026-12", "2026-11", "2026-10", "2026-09"] as const;
const NOONS = [
  "2026-12-01T12:00:00.000Z",
  "2026-11-01T12:00:00.000Z",
  "2026-10-01T12:00:00.000Z",
  "2026-09-01T12:00:00.000Z",
] as const;
const FIRST_ID = "00000000-0000-4000-8000-00000000000f";
const STEPS = 32;

function buildTimeline(counts: readonly number[]): StoreTimeline {
  const months = MONTHS.map((m, j) => ({ month: m, count: counts[j]!, first: { date: NOONS[j]!, id: FIRST_ID } }));
  const total = counts.reduce((a, b) => a + b, 0);
  return { total, months, undated: counts[4]! };
}

/** The rows expanded one month label per row, undated rows last, and each index's run. */
function runsOf(counts: readonly number[]): { monthAt: (string | null)[]; startAt: number[]; countAt: number[] } {
  const labels: (string | null)[] = [];
  for (let j = 0; j < MONTHS.length; j += 1) {
    for (let k = 0; k < counts[j]!; k += 1) labels.push(MONTHS[j]!);
  }
  for (let k = 0; k < counts[4]!; k += 1) labels.push(null);
  const monthAt: (string | null)[] = [];
  const startAt: number[] = [];
  const countAt: number[] = [];
  let idx = 0;
  while (idx < labels.length) {
    const label = labels[idx] ?? null;
    let len = 1;
    while (idx + len < labels.length && labels[idx + len] === label) len += 1;
    for (let k = 0; k < len; k += 1) {
      monthAt.push(label);
      startAt.push(idx);
      countAt.push(len);
    }
    idx += len;
  }
  return { monthAt, startAt, countAt };
}

function must(ok: boolean, message: string): void {
  if (!ok) throw new Error(message);
}

function checkAll(tag: string, counts: readonly number[]): void {
  const segs = timelineSegments(buildTimeline(counts));
  const { monthAt, startAt, countAt } = runsOf(counts);
  const total = counts.reduce((a, b) => a + b, 0);
  for (let idx = 0; idx < total; idx += 1) {
    const seg = segmentAt(segs, idx);
    if (!seg) throw new Error(`${tag}: no segment at index ${idx}`);
    if (seg.month !== monthAt[idx]) {
      throw new Error(`${tag}: index ${idx} month is ${String(seg.month)}, expected ${String(monthAt[idx])}`);
    }
    if (seg.start !== startAt[idx]) throw new Error(`${tag}: index ${idx} start is ${seg.start}, expected ${startAt[idx]}`);
    if (seg.count !== countAt[idx]) throw new Error(`${tag}: index ${idx} count is ${seg.count}, expected ${countAt[idx]}`);
    checkBefore(`${tag}: index ${idx}`, seg, monthAt[idx] ?? null);
  }
  // Empty months have no segment of their own; the rest are all present.
  for (let j = 0; j < MONTHS.length; j += 1) {
    const present = segs.some((s) => s.month === MONTHS[j]);
    if (counts[j] === 0) must(!present, `${tag}: empty month ${MONTHS[j]} has a segment`);
    else must(present, `${tag}: month ${MONTHS[j]} is missing`);
  }
  const undatedPresent = segs.some((s) => s.month === null);
  if (counts[4] === 0) must(!undatedPresent, `${tag}: empty undated tail has a segment`);
  else must(undatedPresent, `${tag}: the undated tail is missing`);
  expect(segmentAt(segs, -1), `${tag}: index -1`).toBeNull();
  expect(segmentAt(segs, total), `${tag}: index ${total}`).toBeNull();
}

function checkBefore(tag: string, seg: TimelineSegment, month: string | null): void {
  if (month === null) {
    if (seg.before.date !== null) throw new Error(`${tag}: undated before date is ${String(seg.before.date)}, want null`);
    if (seg.before.id !== UUID_MAX) throw new Error(`${tag}: undated before id is ${seg.before.id}, want ${UUID_MAX}`);
    return;
  }
  const noon = NOONS[MONTHS.indexOf(month as (typeof MONTHS)[number])];
  if (seg.before.date !== noon) throw new Error(`${tag}: before date is ${String(seg.before.date)}, want ${noon}`);
  if (!seg.before.id.endsWith("0010")) {
    throw new Error(`${tag}: before id is ${seg.before.id}, want it to end 0010 after the carry`);
  }
}

/** Revisit one index after a change: it may have fallen off the end, or moved to another month. */
function recheck(tag: string, counts: readonly number[], visit: number): void {
  const segs = timelineSegments(buildTimeline(counts));
  const total = counts.reduce((a, b) => a + b, 0);
  if (visit >= total) {
    if (segmentAt(segs, visit) !== null) throw new Error(`${tag}: index ${visit} fell off the end but still resolves`);
    return;
  }
  const { monthAt, startAt, countAt } = runsOf(counts);
  const seg = segmentAt(segs, visit);
  if (!seg) throw new Error(`${tag}: no segment at revisited index ${visit}`);
  if (seg.month !== monthAt[visit] || seg.start !== startAt[visit] || seg.count !== countAt[visit]) {
    throw new Error(
      `${tag}: revisited index ${visit} is ${String(seg.month)}/${seg.start}/${seg.count}, ` +
        `expected ${String(monthAt[visit])}/${startAt[visit]}/${countAt[visit]}`,
    );
  }
}

function drawOf(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

function walk(seed: number): void {
  const draw = drawOf(seed);
  const counts = [2, 0, 3, 1, 2];
  for (let step = 0; step < STEPS; step += 1) {
    const tag = `seed ${seed} step ${step}`;
    const total = counts.reduce((a, b) => a + b, 0);
    const visit = total > 0 ? draw(total) : 0;
    checkAll(tag, counts);
    const which = draw(5);
    const up = draw(2) === 0;
    counts[which] = Math.max(0, counts[which]! + (up ? 1 : -1));
    checkAll(`${tag} after`, counts);
    recheck(`${tag} after`, counts, visit);
  }
}

describe("the month rail through count changes", () => {
  it("holds month, key and edges over thirty-two draws from seed fifteen", () => {
    walk(15);
  });

  it("holds month, key and edges over thirty-two draws from seed forty-one", () => {
    walk(41);
  });

  it("an empty timeline holds no segment at any index", () => {
    const segs = timelineSegments(buildTimeline([0, 0, 0, 0, 0]));
    expect(segs).toHaveLength(0);
    expect(segmentAt(segs, -1)).toBeNull();
    expect(segmentAt(segs, 0)).toBeNull();
    expect(segmentAt(segs, 5)).toBeNull();
  });
});