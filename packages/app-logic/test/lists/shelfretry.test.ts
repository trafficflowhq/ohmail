/** @vitest-environment jsdom */
import type { ListOlderOutcome, OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOlderMail } from "../../src/lists/older-mail.js";

/**
 * A refusal AFTER an overlap hop must resume where the walk stopped: the failed hop's cursor is
 * committed and the failure sentence (empty for a code the server did not address to the reader)
 * is shown, so Retry asks from there — for a page of hidden rows AND for an empty one.
 */

function letter(id: string): EngineMessage {
  return { id } as unknown as EngineMessage;
}

/** The answer queue, and the cursors every ask was made with. */
function stubEngine(answers: ListOlderOutcome[]): {
  engine: OhmailEngine;
  cursors: Array<string | undefined>;
} {
  const cursors: Array<string | undefined> = [];
  let index = 0;
  const engine = {
    listOlderAvailable: () => true,
    storeCoverage: () => ({ state: "unknown" as const }),
    read: () => ({ get: (): EngineMessage | undefined => undefined }),
    storePageRow: (item: EngineMessage) => item,
    listOlder: vi.fn(async (_view: unknown, o: { cursor?: string }) => {
      cursors.push(o.cursor);
      const next = answers[Math.min(index, answers.length - 1)];
      index += 1;
      return next;
    }),
  } as unknown as OhmailEngine;
  return { engine, cursors };
}

const suppress = (id: string) => (id === "a" ? ("hide" as const) : ("show" as const));

function mount(engine: OhmailEngine) {
  return renderHook(() => useOlderMail(engine, "folder", 1, "work", undefined, suppress));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("older mail retry after an overlap hop fails", () => {
  it("keeps the cursor and the failure sentence when the first page holds only a hidden row", async () => {
    const stub = stubEngine([
      { state: "ready", items: [letter("a")], nextCursor: "c" },
      { state: "failed", code: null, error: "offline" },
      { state: "ready", items: [letter("b")], nextCursor: null },
    ]);
    const { result } = mount(stub.engine);
    await act(async () => result.current.loadMore());
    expect(stub.cursors).toEqual([undefined, "c"]);
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.exhausted).toBe(false);
    expect(result.current.error).toBe("");
    await act(async () => result.current.loadMore());
    expect(stub.cursors).toEqual([undefined, "c", "c"]);
    expect(result.current.items.map((m) => m.id)).toEqual(["b"]);
    expect(result.current.exhausted).toBe(true);
    expect(result.current.error).toBe(null);
  });

  it("resumes at the failed cursor when the first page was empty", async () => {
    const stub = stubEngine([
      { state: "ready", items: [], nextCursor: "c" },
      { state: "failed", code: null, error: "offline" },
      { state: "ready", items: [letter("b")], nextCursor: null },
    ]);
    const { result } = mount(stub.engine);
    await act(async () => result.current.loadMore());
    expect(stub.cursors).toEqual([undefined, "c"]);
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.exhausted).toBe(false);
    expect(result.current.error).toBe("");
    await act(async () => result.current.loadMore());
    expect(stub.cursors).toEqual([undefined, "c", "c"]);
    expect(result.current.items.map((m) => m.id)).toEqual(["b"]);
    expect(result.current.exhausted).toBe(true);
    expect(result.current.error).toBe(null);
  });

  it("still takes a showing first page with no cursor in one request", async () => {
    const stub = stubEngine([{ state: "ready", items: [letter("b")], nextCursor: null }]);
    const { result } = mount(stub.engine);
    await act(async () => result.current.loadMore());
    expect(stub.cursors).toEqual([undefined]);
    expect(result.current.items.map((m) => m.id)).toEqual(["b"]);
    expect(result.current.exhausted).toBe(true);
    expect(result.current.error).toBe(null);
  });
});
