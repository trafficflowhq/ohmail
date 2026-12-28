/** @vitest-environment jsdom */
/**
 * A press reads only what the drawn face and the live mirror still offer together: when the mirror
 * moved between the draw and the press, no member of the changed face is read or held.
 */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Hold } from "../../src/ohbox/hold.js";
import { useMarks } from "../../src/ohbox/marks.js";

type MarksArgs = Parameters<typeof useMarks>;

function press(over: { unread: boolean; drawn: string[]; live: string[]; columnHidden?: boolean }) {
  const bulkRun = vi.fn();
  const onMarkSeen = vi.fn();
  const holdSpy = vi.fn();
  const selected = {
    id: "a",
    threadId: "t",
    triage: null,
    unread: over.unread,
  } as unknown as EngineMessage;
  const input = {
    columnHidden: () => over.columnHidden ?? false,
    readSetFor: () => over.drawn,
    onMarkSeen,
    bulk: { run: bulkRun },
  } as unknown as MarksArgs[0];
  const holdArg = {
    visit: { current: new Map() },
    heldRead: { current: null },
    hold: holdSpy,
    readSetForRef: { current: () => over.live },
  } as unknown as Hold;
  const { result } = renderHook(() => useMarks(input, holdArg, selected, () => {}));
  result.current.markConversationRead(selected);
  return { bulkRun, onMarkSeen, holdSpy };
}

describe("the conversation read press after the mirror changed", () => {
  it("reads nothing when the drawn ids are all now read", () => {
    const { bulkRun, onMarkSeen, holdSpy } = press({ unread: false, drawn: ["b"], live: ["a"] });
    expect(bulkRun).not.toHaveBeenCalled();
    expect(onMarkSeen).not.toHaveBeenCalled();
    expect(holdSpy).not.toHaveBeenCalled();
  });

  it("reads nothing and holds nothing when the whole drawn set left the mirror", () => {
    const { bulkRun, onMarkSeen, holdSpy } = press({ unread: true, drawn: ["a", "b"], live: ["c"] });
    expect(bulkRun).not.toHaveBeenCalled();
    expect(onMarkSeen).not.toHaveBeenCalled();
    expect(holdSpy).not.toHaveBeenCalled();
  });

  it("still reads the open letter alone when the column is hidden", () => {
    const { bulkRun, onMarkSeen, holdSpy } = press({
      unread: true,
      drawn: [],
      live: ["a"],
      columnHidden: true,
    });
    expect(bulkRun).toHaveBeenCalledTimes(1);
    expect(bulkRun).toHaveBeenCalledWith("read", ["a"], { rows: 1 });
    expect(holdSpy).not.toHaveBeenCalled();
    expect(onMarkSeen).not.toHaveBeenCalled();
  });
});
