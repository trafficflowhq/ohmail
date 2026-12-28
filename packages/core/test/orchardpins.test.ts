import { describe, expect, it } from "vitest";
import { resurfacedFolds, type FoldMember } from "../src/conversation-fold.js";

function member(over: Partial<FoldMember> & { id: string }): FoldMember {
  return {
    id: over.id,
    threadId: over.threadId ?? null,
    arrivedMs: over.arrivedMs ?? null,
    fromSomeone: over.fromSomeone ?? false,
    unread: over.unread ?? false,
    state: over.state ?? null,
    setAtMs: over.setAtMs ?? null,
    placed: over.placed ?? true,
  };
}

describe("opening Ohbox without grouping unpinned conversations", () => {
  it("stops before reading a thread when no letter is pinned", () => {
    let threadReads = 0;
    const unpinned: FoldMember = {
      id: "only-one",
      get threadId() {
        threadReads += 1;
        return "A";
      },
      arrivedMs: null,
      fromSomeone: false,
      unread: false,
      state: null,
      setAtMs: null,
      placed: true,
    };
    expect(resurfacedFolds([unpinned])).toEqual([]);
    expect(threadReads).toBe(0);
  });

  it("keeps the rows a set of pins brings back, with the same members and order", () => {
    const tenAm = Date.parse("2026-12-24T10:00:00Z");
    const elevenAm = Date.parse("2026-12-24T11:00:00Z");
    const reply = member({ id: "reply", threadId: "A", arrivedMs: elevenAm, fromSomeone: true, unread: true });
    const bPin = member({ id: "b-pin", threadId: "B", state: "resurfaced", setAtMs: tenAm });
    const aPin = member({ id: "a-pin", threadId: "A", state: "bubbled_up", setAtMs: tenAm, placed: false });
    const heldNonpin = member({ id: "held", threadId: "A", placed: false });
    const unrelated = member({ id: "c", threadId: "C" });
    const folds = resurfacedFolds([reply, bPin, aPin, heldNonpin, unrelated]);
    expect(folds.map((f) => f.key)).toEqual(["A", "B"]);
    const [a, b] = folds;
    expect(a.members.map((m) => m.id)).toEqual(["reply", "a-pin"]);
    expect(a.pinned.map((m) => m.id)).toEqual(["a-pin"]);
    expect(a.newSince.map((m) => m.id)).toEqual(["reply"]);
    expect(a.pulledForward).toBe(true);
    expect(b.members.map((m) => m.id)).toEqual(["b-pin"]);
    expect(b.pulledForward).toBe(false);
  });
});