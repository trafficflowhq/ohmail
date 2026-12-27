import { describe, expect, it } from "vitest";
import { createStreamLeave, type StreamLeaveState } from "../../src/streams/leave.js";

const rows = (chars: string): { readonly id: string; readonly unread: boolean }[] =>
  chars.split("").map((id) => ({ id, unread: true }));
const holds =
  (ids: string) =>
  (id: string): boolean =>
    ids.includes(id);
const state = (): StreamLeaveState => ({
  drove: true,
  newestSeenId: "a",
  bottomVisibleId: "d",
  read: holds("bcd"),
});

describe("the waterline keeps a read when the first anchor has left", () => {
  it("flips the earned read of a surviving row even when the remembered anchor is gone", () => {
    const leave = createStreamLeave();
    leave.remember(state(), rows("abcd"));
    expect(leave.read("c")).toBe(true);
    expect(leave.take(rows("xbcd"), holds("bd"))).toEqual({ upToId: "c", messageIds: ["c"] });
    expect(leave.take(rows("xbcd"), holds("bd"))).toBeNull();
  });

  it("keeps the surviving anchor as the new place and flips only the earned rows around it", () => {
    const leave = createStreamLeave();
    leave.remember(state(), rows("abcd"));
    expect(leave.take(rows("xabcd"), holds("bd"))).toEqual({ upToId: "a", messageIds: ["c"] });
  });

  it("writes nothing and forgets the read where the anchor and every earned row are gone", () => {
    const leave = createStreamLeave();
    leave.remember(state(), rows("abcd"));
    expect(leave.take(rows("xbd"), holds("bd"))).toBeNull();
    expect(leave.read("c")).toBe(false);
  });
});
