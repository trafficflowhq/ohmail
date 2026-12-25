import { describe, expect, it } from "vitest";

import { boundedFetch, type BoundedFetchOptions } from "../src/adapters/imap-bounds.js";

/**
 * A sampled read that met a ceiling keeps the fitting prefix and notifies once; a replay from the
 * first unkept row finishes the wire order. The oracle is an independent longest-fitting prefix
 * over prefix sums and lengths; the harness records every notification and every map call.
 */

type Row = { uid: number; size: number };

const MAX_ROWS = 4;
const MAX_BYTES = 10;

async function* wire(rows: readonly Row[]): AsyncGenerator<Row> {
  for (const row of rows) yield row;
}

function readHarness() {
  const abandons: { notify: boolean; bound: string; limit: number; observed: number }[] = [];
  const mapped: number[] = [];
  const opts: BoundedFetchOptions<Row, number> = {
    max: MAX_ROWS,
    bytes: { max: MAX_BYTES, of: (row: Row) => row.size },
    bound: "sample_rows",
    onOverflow: "stop",
    onAbandon: (notify, because) => {
      abandons.push({
        notify, bound: because.bound, limit: because.limit, observed: because.observed,
      });
    },
    map: (row: Row) => {
      mapped.push(row.uid);
      return row.uid;
    },
  };
  return { abandons, mapped, opts };
}

/** Linear congruential draws, one stream per seed, x reset at each seed. */
function makeDraw(seed: number): (choices: number) => number {
  let x = seed;
  return (choices: number) => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return Math.floor((x / 4294967296) * choices);
  };
}

function sample(seed: number): Row[] {
  const draw = makeDraw(seed);
  const uids: number[] = [];
  const seen = new Set<number>();
  while (uids.length < 16) {
    const uid = draw(64) + 1;
    if (seen.has(uid)) continue;
    seen.add(uid);
    uids.push(uid);
  }
  for (let i = uids.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    const swap = uids[i]!;
    uids[i] = uids[j]!;
    uids[j] = swap;
  }
  return uids.map((uid) => ({ uid, size: 1 + draw(8) }));
}

/** Oracle: the largest prefix whose length is within MAX_ROWS and whose sum is within MAX_BYTES. */
function fittingPrefix(rows: readonly Row[]): number {
  const sums: number[] = [];
  for (let i = 0; i < rows.length; i++) sums.push((sums[i - 1] ?? 0) + rows[i]!.size);
  for (let k = 0; k < rows.length; k++) {
    if (k >= MAX_ROWS || sums[k]! > MAX_BYTES) return k;
  }
  return rows.length;
}

describe("a sampled mailbox read after an oversized response", () => {
  it("keeps the fitting prefix, notifies once, and the replay keeps the last row with none", async () => {
    const rows: Row[] = [
      { uid: 11, size: 6 },
      { uid: 12, size: 4 },
      { uid: 13, size: 1 },
    ];
    const { abandons, mapped, opts } = readHarness();

    const first = await boundedFetch(wire(rows), opts);
    expect(first.items).toEqual([11, 12]);
    expect(first.bytes).toBe(10);
    expect(first.evicted).toBe(false);
    expect(abandons).toHaveLength(1);
    expect(abandons[0]!.notify).toBe(true);
    expect(abandons[0]!.bound).toBe("read_bytes");
    expect(abandons[0]!.limit).toBe(MAX_BYTES);
    expect(abandons[0]!.observed).toBe(11);
    expect(mapped).toEqual([11, 12]);

    const second = await boundedFetch(wire(rows.slice(first.items.length)), opts);
    expect(second.items).toEqual([13]);
    expect(second.bytes).toBe(1);
    expect(abandons).toHaveLength(1);
    expect(mapped).toEqual([11, 12, 13]);
  });

  it("replays every seed's sample until all rows fit, in wire order", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const rows = sample(seed);
      const { abandons, mapped, opts } = readHarness();
      let rest: readonly Row[] = rows;
      let calls = 0;
      let cuts = 0;
      const kept: number[] = [];
      for (;;) {
        calls += 1;
        expect(calls, `seed ${seed}: replay exceeded the cap`).toBeLessThanOrEqual(16);
        const before = abandons.length;
        const result = await boundedFetch(wire(rest), opts);
        const prefix = fittingPrefix(rest);
        const label = `seed ${seed} call ${calls} from uid ${rest[0]!.uid}`;
        expect(result.items, label).toEqual(rest.slice(0, prefix).map((row) => row.uid));
        const keptBytes = rest.slice(0, prefix).reduce((sum, row) => sum + row.size, 0);
        expect(result.bytes, label).toBe(keptBytes);
        expect(result.evicted, label).toBe(false);
        kept.push(...result.items);
        if (prefix < rest.length) {
          cuts += 1;
          expect(abandons.length - before, label).toBe(1);
          const cut = abandons[before]!;
          expect(cut.notify, label).toBe(true);
          expect(cut.bound, label).toBe(prefix === MAX_ROWS ? "sample_rows" : "read_bytes");
          rest = rest.slice(prefix);
        } else {
          expect(abandons.length - before, label).toBe(0);
          break;
        }
      }
      const wireOrder = rows.map((row) => row.uid);
      expect(cuts, `seed ${seed}: a full sample always cuts`).toBeGreaterThan(0);
      expect(kept, `seed ${seed}: kept ids equal the wire order`).toEqual(wireOrder);
      expect(mapped, `seed ${seed}: each row mapped once, in wire order`).toEqual(wireOrder);
    }
  });
});