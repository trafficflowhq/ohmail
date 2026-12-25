/**
 * The shelf while the mailbox catches up: rows may already be readable before the whole account
 * can be counted. Walks the same facts the Screener feeds the two readings — the Waiting list's
 * own input and the derived lists' mirror count — and pins what each surface may say at every
 * step: content whenever rows exist, skeleton before any drain, pending while anything is owed,
 * empty only once caught up — and a count only once the mirror can speak for the whole pile.
 */
import { describe, expect, test } from "vitest";
import {
  countWhen,
  listSurface,
  mirrorCountInput,
  saysEmpty,
  waitingSurfaceInput,
} from "../src/list-surface.js";
import type {
  ListSurface,
  ListSurfaceInput,
  MirrorCountFacts,
  WaitingSurfaceFacts,
} from "../src/list-surface.js";

interface Facts {
  source: "store" | "device";
  settled: boolean;
  owed: boolean;
  copyBehind: boolean;
  storeImportOpen: boolean;
  queueAnswered: boolean;
  storeTotal: number;
  count: number;
}

const START: Facts = {
  source: "device",
  settled: false,
  owed: false,
  copyBehind: false,
  storeImportOpen: false,
  queueAnswered: false,
  storeTotal: 0,
  count: 0,
};

/** The shared reading: rows first, then settlement, then what is owed. */
function expectDeviceReading(
  input: ListSurfaceInput,
  surface: ListSurface,
  pendingFlag: boolean,
  settled: boolean,
  label: string,
): void {
  if (input.count > 0) {
    expect(surface, label).toBe("content");
  } else if (!settled) {
    expect(surface, label).toBe("skeleton");
  } else if (pendingFlag) {
    expect(surface, label).toBe("pending");
  } else {
    expect(surface, label).toBe("empty");
  }
}

function expectWaiting(f: Facts, label: string): void {
  const facts: WaitingSurfaceFacts = {
    source: f.source,
    storeTotal: f.storeTotal,
    queueAnswered: f.queueAnswered,
    settled: f.settled,
    owed: f.owed,
    storeImportOpen: f.storeImportOpen,
    count: f.count,
  };
  const input = waitingSurfaceInput(facts);
  const surface = listSurface(input);
  if (f.source === "store" && f.queueAnswered) {
    // The store's queue is exact: rows whenever present; zero rows ask why.
    if (f.count > 0) {
      expect(surface, label).toBe("content");
    } else if (f.storeImportOpen) {
      expect(surface, label).toBe("pending");
      expect(input.why, label).toBe("importing");
    } else if (f.storeTotal > 0) {
      expect(surface, label).toBe("pending");
      expect(input.why, label).toBe("listing");
    } else {
      expect(surface, label).toBe("empty");
      expect(input.why, label).toBeNull();
    }
    // The store's total may be stated only once the import is closed and the list is
    // not waiting on rows it cannot show yet.
    const sayable = !f.storeImportOpen && !(f.count === 0 && f.storeTotal > 0);
    expect(countWhen(input, f.storeTotal), label).toBe(sayable ? f.storeTotal : undefined);
  } else {
    expectDeviceReading(input, surface, f.owed, f.settled, label);
    expect(input.why, label).toBe(f.owed ? "importing" : null);
    const sayable = f.settled && !f.owed;
    expect(countWhen(input, f.count), label).toBe(sayable ? f.count : undefined);
  }
  expect(saysEmpty(surface), label).toBe(surface === "empty");
}

function expectSpam(f: Facts, label: string): void {
  const facts: MirrorCountFacts = {
    settled: f.settled,
    owed: f.owed,
    copyBehind: f.copyBehind,
    count: f.count,
  };
  const input = mirrorCountInput(facts);
  const surface = listSurface(input);
  // Spam also treats a copy still taking the account in as owed.
  expectDeviceReading(input, surface, f.owed || f.copyBehind, f.settled, label);
  const sayable = f.settled && !f.owed && !f.copyBehind;
  expect(countWhen(input, f.count), label).toBe(sayable ? f.count : undefined);
  expect(saysEmpty(surface), label).toBe(surface === "empty");
}

function checkBoth(f: Facts, label: string): void {
  expectWaiting(f, label);
  expectSpam(f, label);
}

describe("the shelf while the mailbox catches up", () => {
  test("the pinned transitions from nothing settled to a closed import", () => {
    checkBoth(START, "start: device, nothing settled, no rows");

    const settledOwed: Facts = { ...START, settled: true, owed: true };
    checkBoth(settledOwed, "settled with mail owed");

    const oneRowOwed: Facts = { ...settledOwed, count: 1 };
    checkBoth(oneRowOwed, "one visible row while mail is still owed");

    const storeListing: Facts = {
      ...oneRowOwed,
      source: "store",
      queueAnswered: true,
      storeTotal: 2,
      storeImportOpen: true,
      count: 0,
    };
    checkBoth(storeListing, "store queue answered, total two, zero rows, import open");

    const closed: Facts = { ...storeListing, storeImportOpen: false, storeTotal: 0 };
    checkBoth(closed, "import closed with total zero");
  });

  test("seed fifteen walk: thirty-two catches, every reading re-checked", () => {
    walkCatchUp(15);
  });

  test("seed forty-one walk: thirty-two catches, every reading re-checked", () => {
    walkCatchUp(41);
  });
});

/** One linear congruential draw per step; the seed and step ride in every failure message. */
function makeDraw(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 4294967296) * n);
  };
}

function walkCatchUp(seed: number): void {
  let f: Facts = {
    source: "store",
    settled: true,
    owed: true,
    copyBehind: false,
    storeImportOpen: false,
    queueAnswered: true,
    storeTotal: 0,
    count: 0,
  };
  const draw = makeDraw(seed);
  let firstOwedRow = -1;
  for (let step = 0; step < 32; step++) {
    if (draw(2) === 0) {
      // Toggle one drawn flag.
      const which = draw(5);
      if (which === 0) f = { ...f, settled: !f.settled };
      else if (which === 1) f = { ...f, owed: !f.owed };
      else if (which === 2) f = { ...f, copyBehind: !f.copyBehind };
      else if (which === 3) f = { ...f, storeImportOpen: !f.storeImportOpen };
      else f = { ...f, queueAnswered: !f.queueAnswered };
    } else {
      // Cycle the rows on screen through none, one, two.
      f = { ...f, count: (f.count + 1) % 3 };
    }
    const label = `seed ${seed} step ${step}`;
    checkBoth(f, label);
    if (firstOwedRow < 0 && f.owed && f.count > 0) {
      firstOwedRow = step;
      const facts: MirrorCountFacts = {
        settled: f.settled,
        owed: f.owed,
        copyBehind: f.copyBehind,
        count: f.count,
      };
      const input = mirrorCountInput(facts);
      // A row on screen while mail is owed still withholds the count.
      expect(countWhen(input, 1), `${label}: owed count with a row on screen`).toBe(undefined);
    }
  }
  expect(firstOwedRow, `seed ${seed}: the walk never reached an owed row`).toBeGreaterThanOrEqual(0);
}