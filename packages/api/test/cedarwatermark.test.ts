import { describe, it, expect } from "vitest";
import type { FolderPageItem } from "@trafficflow/core/adapters/imap";
import {
  mergeWindowLanes, mintWindowCursor, parseWindowCursor,
  type CursorEntry, type WindowLanePage,
} from "../src/folder-window.js";

const boxOne = "6f1e2d3c-4b5a-4988-8776-654321fedcba";
const boxTwo = "1a2b3c4d-5e6f-4a7b-9c8d-0e1f2a3b4c5d";

function itemOf(seq: number, date: string): FolderPageItem {
  return {
    uid: seq, seq, subject: "",
    from: { name: null, address: "" },
    date, messageIdHeader: null, seen: false,
  };
}

/** Newest-first rows: seq count down to 1, all dated the same day. */
function rowsOf(count: number, date: string): FolderPageItem[] {
  return Array.from({ length: count }, (_, n) => itemOf(count - n, date));
}

const newer = "2026-12-23T00:00:00.000Z";
const older = "2026-12-22T00:00:00.000Z";

function pagesWith(held: CursorEntry): { pages: WindowLanePage[]; merged: ReturnType<typeof mergeWindowLanes> } {
  const pages: WindowLanePage[] = [
    { boxId: boxOne, page: { uidValidity: "1", total: 50, items: rowsOf(50, newer), nextBeforeSeq: null } },
    { boxId: boxTwo, page: { uidValidity: "1", total: 7, items: rowsOf(7, older), nextBeforeSeq: null } },
  ];
  return { pages, merged: mergeWindowLanes(pages, { [boxTwo]: held }) };
}

/** The wire round trip readJunkPage makes: copy v and s only, mint, parse strictly. */
function roundTrip(nextBefore: Record<string, CursorEntry>) {
  const wire: Record<string, CursorEntry> = {};
  for (const [id, e] of Object.entries(nextBefore)) wire[id] = { v: e.v, s: e.s };
  const cursor = mintWindowCursor(wire);
  expect(cursor).not.toBeNull();
  return parseWindowCursor(cursor!, "junk-window", undefined, true);
}

describe("a deferred mailbox whose held position is zero", () => {
  it("keeps showing older working when the page filled from another mailbox", () => {
    const { merged } = pagesWith({ v: "1", s: 0, pending: true });
    expect(merged.taken.map((t) => t.boxId)).toEqual(Array.from({ length: 50 }, () => boxOne));
    expect(merged.taken.map((t) => t.row.seq)).toEqual(Array.from({ length: 50 }, (_, n) => 50 - n));

    const parsed = roundTrip(merged.nextBefore);
    expect(parsed[boxTwo]!.s).toBe(8);

    // Filter box two to what is still older and merge against an exhausted box one.
    const second: WindowLanePage[] = [
      { boxId: boxOne, page: { uidValidity: "1", total: 0, items: [], nextBeforeSeq: null } },
      {
        boxId: boxTwo,
        page: {
          uidValidity: "1", total: 7,
          items: rowsOf(7, older).filter((r) => r.seq < parsed[boxTwo]!.s), nextBeforeSeq: null,
        },
      },
    ];
    const resumed = mergeWindowLanes(second, parsed);
    expect(resumed.taken.map((t) => t.boxId)).toEqual(Array.from({ length: 7 }, () => boxTwo));
    expect(resumed.taken.map((t) => t.row.seq)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  it("keeps a nonzero held position untouched", () => {
    const { merged } = pagesWith({ v: "1", s: 12, pending: true });
    expect(merged.taken.map((t) => t.boxId)).toEqual(Array.from({ length: 50 }, () => boxOne));
    expect(roundTrip(merged.nextBefore)[boxTwo]!.s).toBe(12);
  });
});