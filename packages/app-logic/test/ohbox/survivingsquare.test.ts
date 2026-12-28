/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import type { ThreadMark } from "@ohmail/client-engine";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWalkedSquares } from "../../src/ohbox/walked-row.js";
import { createThreadWalkChannel } from "../../src/reading/thread-walk-channel.js";
import { msg } from "./harness.js";

/*
 * AFTER THE ORIGINAL LETTER LEAVES THE MIRROR: the read one is read and gone, the reply has arrived. The row's
 * squares must stand on the conversation as it stands now — asked through the reader's target when the letter the
 * reader opened no longer answers.
 */

afterEach(cleanup);

const a = msg({ id: "a", unread: false, threadId: "one" });
const b = msg({ id: "b", unread: false, threadId: "one" });
const c = msg({ id: "c", unread: true, threadId: "one" });

function world(answers: Record<string, readonly EngineMessage[]>, newestFirst = false) {
  const walk = createThreadWalkChannel();
  const asked: string[] = [];
  const stripped: string[] = [];
  const conversationOf = (id: string): readonly EngineMessage[] => {
    asked.push(id);
    return answers[id] ?? [];
  };
  const row = { members: [b, c], openTarget: c };
  // The reader was on a: the mirror still holds it when the visit opens, then a leaves and c arrives.
  walk.publish({ messages: [a, b], here: "b", openedId: "a" });
  const view = renderHook(() =>
    useWalkedSquares(
      { walk, stripOpen: (m: EngineMessage) => stripped.push(m.id), conversationOf },
      row,
      ["read", "unread"],
      newestFirst,
    ),
  );
  return { walk, asked, stripped, view };
}

describe("the walk after the opened letter leaves the mirror", () => {
  it("asks the reader's target when the opened letter answers nothing", () => {
    const w = world({ a: [], b: [b, c], c: [b, c] });
    expect(w.asked).toEqual(["a", "c"]);
    expect(w.view.result.current?.marks).toEqual(["read", "unread"]);
    expect(w.view.result.current?.here).toBe(0);
    w.view.result.current?.jump(1);
    expect(w.walk.pending).toBe("c");
    expect(w.stripped).toEqual(["c"]);
  });

  it("asks nothing more when the opened letter still answers", () => {
    const w = world({ a: [b, c], b: [b, c], c: [b, c] }, true);
    expect(w.asked).toEqual(["a"]);
    expect(w.view.result.current?.marks).toEqual(["unread", "read"]);
    expect(w.view.result.current?.here).toBe(1);
  });
});
