/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWalkedSquares } from "../../src/ohbox/walked-row.js";
import { createThreadWalkChannel } from "../../src/reading/thread-walk-channel.js";
import { msg } from "./harness.js";

/*
 * WHEN THE CONVERSATION REDUCES TO ONE LETTER the live answer is empty, and the row offers no squares: the
 * snapshot's older member is no longer a letter anyone may jump to, so a press must never queue for it.
 */

afterEach(cleanup);

const a = msg({ id: "a", unread: false, threadId: "one" });
const b = msg({ id: "b", unread: true, threadId: "one" });

describe("the walk after the conversation is down to one letter", () => {
  it("offers no squares and no jump once the live lookup answers nothing", () => {
    const walk = createThreadWalkChannel();
    const asked: string[] = [];
    // The reader stood on a; a has since left, so the row now holds only b, still unread.
    walk.publish({ messages: [a, b], here: "a", openedId: "a" });
    const row = { members: [b], openTarget: b };
    const view = renderHook(() =>
      useWalkedSquares(
        {
          walk,
          stripOpen: (m: EngineMessage) => void m,
          conversationOf: (id: string): readonly EngineMessage[] => {
            asked.push(id);
            return [];
          },
        },
        row,
        ["unread"],
      ),
    );
    expect(asked).toEqual(["a", "b"]);
    expect(view.result.current).toBeNull();
    expect(walk.pending).toBeNull();
  });

  it("still draws the snapshot's own members in their order with no live lookup", () => {
    const walk = createThreadWalkChannel();
    walk.publish({ messages: [a, b], here: "a", openedId: "a" });
    const row = { members: [b], openTarget: b };
    const withLookup = renderHook(() =>
      useWalkedSquares({ walk, stripOpen: (m: EngineMessage) => void m, conversationOf: () => [] }, row, [
        "unread",
      ]),
    );
    const plain = renderHook(() =>
      useWalkedSquares({ walk, stripOpen: (m: EngineMessage) => void m }, row, ["read", "unread"]),
    );
    expect(plain.result.current?.marks).toEqual(["read", "unread"]);
    expect(plain.result.current?.here).toBe(0);
    withLookup.unmount();
    plain.unmount();
  });
});
