import { describe, it, expect, vi } from "vitest";
import type { FolderPageItem } from "@trafficflow/core/adapters/imap";
import { mergeWindowLanes, type WindowLanePage } from "../src/folder-window.js";

/** One row for the fixtures: identity comes from uid/seq, the date from the caller. */
function itemOf(uid: number, seq: number, date: string): FolderPageItem {
  return {
    uid, seq, subject: "",
    from: { name: null, address: "" },
    date, messageIdHeader: null, seen: false,
  };
}

describe("window lane head dates", () => {
  it("parses each mailbox head date once per head, not once per comparison", () => {
    const laneCount = 20;
    const perLane = 50;
    const pages: WindowLanePage[] = [];
    for (let i = 0; i < laneCount; i++) {
      const items: FolderPageItem[] = [];
      for (let j = 0; j < perLane; j++) {
        const date = new Date(Date.UTC(2026, 0, 1) - 1000 * (20 * j + i)).toISOString();
        items.push(itemOf(50 - j, 50 - j, date));
      }
      pages.push({ boxId: String(i), page: { uidValidity: "1", total: perLane, items, nextBeforeSeq: null } });
    }

    const parseSpy = vi.spyOn(Date, "parse");
    let count: number;
    let merged: ReturnType<typeof mergeWindowLanes>;
    try {
      merged = mergeWindowLanes(pages, {});
    } finally {
      count = parseSpy.mock.calls.length;
      parseSpy.mockRestore();
    }

    // 20 starting heads plus at most 49 replacements once heads advance.
    expect(count).toBeLessThanOrEqual(69);
    expect(merged.taken).toHaveLength(50);
    for (let k = 0; k < 50; k++) {
      expect(merged.taken[k]!.boxId).toBe(String(k % laneCount));
      expect(merged.taken[k]!.row.seq).toBe(50 - Math.floor(k / laneCount));
    }
    expect(merged.nextBefore["0"]!.s).toBe(48);
    expect(merged.nextBefore["19"]!.s).toBe(49);
  });

  it("keeps input order on equal dates and returns no cursor when both lanes drain", () => {
    const same = new Date(Date.UTC(2026, 0, 1)).toISOString();
    const pages: WindowLanePage[] = ["first", "second"].map((boxId, n) => ({
      boxId,
      page: {
        uidValidity: "1", total: 1,
        items: [itemOf(n + 1, 7, same)],
        nextBeforeSeq: null,
      },
    }));

    const merged = mergeWindowLanes(pages, {});
    expect(merged.taken.map((t) => t.boxId)).toEqual(["first", "second"]);
    expect(merged.nextBefore).toEqual({});
  });
});