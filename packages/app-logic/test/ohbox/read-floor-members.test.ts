/** @vitest-environment jsdom */
/**
 * Marking the conversation read must not ask the live array once per drawn id: the floor is built
 * into a Set once per press, so the live array's includes is never called.
 */
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Hold } from "../../src/ohbox/hold.js";
import { useMarks } from "../../src/ohbox/marks.js";

type MarksArgs = Parameters<typeof useMarks>;

/** A live array whose counts every ask of includes, then delegates to the array's own includes. */
function watched(ids: string[], asked: string[]): string[] {
  Object.defineProperty(ids, "includes", {
    enumerable: false,
    configurable: true,
    writable: true,
    value(id: string): boolean {
      asked.push(id);
      return Array.prototype.includes.call(ids, id);
    },
  });
  return ids;
}

function press(drawn: string[], live: string[]): { bulkRun: ReturnType<typeof vi.fn>; asked: string[] } {
  const asked: string[] = [];
  watched(live, asked);
  const bulkRun = vi.fn();
  const selected = { id: "a", threadId: "t", triage: null, unread: true } as unknown as EngineMessage;
  const input = {
    columnHidden: () => false,
    readSetFor: () => drawn,
    bulk: { run: bulkRun },
  } as unknown as MarksArgs[0];
  const holdArg = {
    visit: { current: new Map() },
    heldRead: { current: "a" },
    hold: vi.fn(),
    readSetForRef: { current: () => live },
  } as unknown as Hold;
  const { result } = renderHook(() => useMarks(input, holdArg, selected, () => {}));
  result.current.markConversationRead(selected);
  return { bulkRun, asked };
}

describe("the read floor press", () => {
  it("sends the drawn ids in their drawn order and never asks the live array", () => {
    const { bulkRun, asked } = press(["a", "c", "b"], ["b", "late", "a"]);
    expect(bulkRun).toHaveBeenCalledTimes(1);
    expect(bulkRun).toHaveBeenCalledWith("read", ["a", "b"], { rows: 1 });
    expect(asked).toHaveLength(0);
  });

  it("keeps the drawn order when the live mirror lists them reversed", () => {
    const drawn = ["a", "b"];
    const live = ["b", "a"];
    const plainLive = [...live];
    const { bulkRun } = press(drawn, live);
    expect(bulkRun).toHaveBeenCalledWith(
      "read",
      drawn.filter((id) => plainLive.includes(id)),
      { rows: 1 },
    );
  });
});
