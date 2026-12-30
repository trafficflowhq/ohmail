/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markSeenOver } from "../../src/reader/mark-seen.js";
import { useStreamWrites } from "../../src/streams/writes.js";

/** A seat as the stream's live line assembles it, with the memoized press stubbed out. */
function openStream(view: "reads" | "receipts") {
  const engine = { tag: view } as never;
  const press = {
    mutateAndReport: vi.fn(async () => true),
    markAllRead: vi.fn(),
  };
  const { result } = renderHook(() => useStreamWrites(engine, view, press, {} as never));
  // The seam mirrors the live line's own mark-unread callback until writes says it itself.
  const unread = result.current.markUnread ?? ((id: string) => void markSeenOver(press)([id], true));
  return { result, press, engine, unread };
}

afterEach(cleanup);

describe("a queued read does not reverse a mark unread", () => {
  for (const view of ["reads", "receipts"] as const) {
    it(`drops the withdrawn letter from the ${view} flush`, () => {
      const { result, press, engine, unread } = openStream(view);
      result.current.markSeen(["a", "b"]);
      unread("a");
      result.current.flush();
      expect(press.mutateAndReport.mock.calls[0]).toEqual([
        { kind: "mark_seen", messageIds: ["a"], unread: true },
        null,
      ]);
      const batch =
        view === "reads"
          ? { kind: "feed_mark_seen", view: "reads", messageIds: ["b"] }
          : { kind: "mark_seen", via: "glance", unread: false, messageIds: ["b"] };
      expect(press.mutateAndReport.mock.calls[1]).toEqual([batch, null, engine]);
      expect(result.current.markUnread).toBeDefined();
    });
  }

  it("leaves an untouched queue alone and sends nothing after the withdrawn one", () => {
    const untouched = openStream("reads");
    untouched.result.current.markSeen(["b"]);
    untouched.result.current.flush();
    untouched.result.current.flush();
    expect(untouched.press.mutateAndReport.mock.calls).toEqual([
      [{ kind: "feed_mark_seen", view: "reads", messageIds: ["b"] }, null, untouched.engine],
    ]);

    const withdrawn = openStream("reads");
    withdrawn.result.current.markSeen(["a"]);
    withdrawn.unread("a");
    withdrawn.result.current.flush();
    withdrawn.result.current.flush();
    expect(withdrawn.press.mutateAndReport.mock.calls).toEqual([
      [{ kind: "mark_seen", messageIds: ["a"], unread: true }, null],
    ]);
    expect(withdrawn.result.current.markUnread).toBeDefined();
  });
});
