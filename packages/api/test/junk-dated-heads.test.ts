import { describe, it, expect } from "vitest";
import type { FolderPageItem } from "@trafficflow/core/adapters/imap";
import { mergeWindowLanes, type WindowLanePage } from "../src/folder-window.js";

/** One row for the fixtures: identity comes from uid/seq, the date from the caller. */
function itemOf(uid: number, seq: number, date: string | null): FolderPageItem {
  return {
    uid, seq, subject: "",
    from: { name: null, address: "" },
    date, messageIdHeader: null, seen: false,
  };
}

describe("junk heads with missing dates", () => {
  it("keeps dated mail ahead of undated mail across mailboxes", () => {
    const pages: WindowLanePage[] = [
      { boxId: "0", page: { uidValidity: "1", total: 1, items: [itemOf(1, 1, null)], nextBeforeSeq: null } },
      {
        boxId: "1",
        page: {
          uidValidity: "1", total: 1,
          items: [itemOf(1, 1, "1969-12-31T23:59:59Z")], nextBeforeSeq: null,
        },
      },
      {
        boxId: "2",
        page: {
          uidValidity: "1", total: 1,
          items: [itemOf(1, 1, "1970-01-01T00:00:00Z")], nextBeforeSeq: null,
        },
      },
    ];

    const merged = mergeWindowLanes(pages, {});
    expect(merged.taken.map((t) => t.boxId)).toEqual(["2", "1", "0"]);
    expect(merged.nextBefore).toEqual({});
  });

  it("keeps input order on equal readable dates", () => {
    const same = new Date(Date.UTC(2026, 0, 1)).toISOString();
    const pages: WindowLanePage[] = ["first", "second"].map((boxId, n) => ({
      boxId,
      page: {
        uidValidity: "1", total: 1,
        items: [itemOf(n + 1, 1, same)], nextBeforeSeq: null,
      },
    }));

    const merged = mergeWindowLanes(pages, {});
    expect(merged.taken.map((t) => t.boxId)).toEqual(["first", "second"]);
    expect(merged.nextBefore).toEqual({});
  });
});