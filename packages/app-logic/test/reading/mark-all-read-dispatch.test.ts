import type { EngineMutation } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { markAllReads, MARK_SEEN_CHUNK } from "../../src/reading/read-all.js";

describe("dispatchMarkAllRead — chunked at the route's cap", () => {
  it("splits more ids than the batch cap into ceil(n/cap) mark_seen mutations, each within the cap and unread:false", () => {
    const n = 2 * MARK_SEEN_CHUNK + 37; // 437
    const ids = Array.from({ length: n }, (_, i) => `id-${i}`);

    const seen: readonly EngineMutation[] = markAllReads(ids);

    expect(seen).toHaveLength(Math.ceil(n / MARK_SEEN_CHUNK)); // 3
    // RED-FIRST: replace the loop with a single `mutate({..., messageIds: ids, ...})` and this
    // fails — one 437-id mutation would 413 on the wire.
    for (const m of seen) {
      expect(m.kind).toBe("mark_seen");
      const mm = m as Extract<EngineMutation, { kind: "mark_seen" }>;
      expect(mm.unread).toBe(false);
      expect(mm.messageIds.length).toBeLessThanOrEqual(MARK_SEEN_CHUNK);
    }
    // Every id is covered exactly once, order preserved.
    const flat = seen.flatMap((m) => (m as Extract<EngineMutation, { kind: "mark_seen" }>).messageIds);
    expect(flat).toEqual(ids);
  });

  it("dispatches nothing for an empty selection", () => {
    expect(markAllReads([])).toEqual([]);
  });

  it("a selection at exactly the cap is one chunk", () => {
    const ids = Array.from({ length: MARK_SEEN_CHUNK }, (_, i) => `id-${i}`);
    expect(markAllReads(ids)).toHaveLength(1);
  });

  it("marks the selection unread instead when asked, still within the cap", () => {
    const ids = Array.from({ length: MARK_SEEN_CHUNK + 1 }, (_, i) => `id-${i}`);
    const seen = markAllReads(ids, true);
    expect(seen).toHaveLength(2);
    for (const m of seen) {
      expect(m.kind).toBe("mark_seen");
      const mm = m as Extract<EngineMutation, { kind: "mark_seen" }>;
      expect(mm.unread).toBe(true);
      expect(mm.messageIds.length).toBeLessThanOrEqual(MARK_SEEN_CHUNK);
    }
    expect(seen.flatMap((m) => (m as Extract<EngineMutation, { kind: "mark_seen" }>).messageIds)).toEqual(
      ids,
    );
  });
});
