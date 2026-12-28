import { describe, expect, it } from "vitest";
import { createStreamLeave, type StreamLeaveState } from "../../src/streams/leave.js";

const rows = (chars: string): { readonly id: string; readonly unread: boolean }[] =>
  chars.split("").map((id) => ({ id, unread: true }));
const holds =
  (ids: string) =>
  (id: string): boolean =>
    ids.includes(id);
const scan = (newestSeenId: string, bottomVisibleId: string, read: string): StreamLeaveState => ({
  drove: true,
  newestSeenId,
  bottomVisibleId,
  read: holds(read),
});

describe("the line stays below a read that survived its anchor leaving", () => {
  it("places the line on the first surviving earned read, not on a later remembered anchor", () => {
    const leave = createStreamLeave();
    leave.remember(scan("a", "c", "b"), rows("abcdef"));
    leave.remember(scan("d", "f", "e"), rows("abcdef"));
    expect(leave.take(rows("xbcdef"), holds(""))).toEqual({ upToId: "b", messageIds: ["b", "e"] });
    expect(leave.take(rows("xbcdef"), holds(""))).toBeNull();
  });

  it("falls back to the surviving anchor when the earlier earned read is held unread", () => {
    const leave = createStreamLeave();
    leave.remember(scan("a", "c", "b"), rows("abcdef"));
    leave.remember(scan("d", "f", "e"), rows("abcdef"));
    expect(leave.take(rows("xbcdef"), holds("b"))).toEqual({ upToId: "d", messageIds: ["e"] });
  });
});
