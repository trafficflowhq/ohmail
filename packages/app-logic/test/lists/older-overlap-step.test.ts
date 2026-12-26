/** @vitest-environment jsdom */
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOlderMail } from "../../src/lists/older-mail.js";

/**
 * A press must reach mail the list does not show yet. A page repeating a row already on screen
 * adds nothing new — the walk continues past it to the next cursor, up to the hop limit.
 */

function letter(id: string): EngineMessage {
  return { id } as unknown as EngineMessage;
}

/**
 * A stub engine: older mail available, coverage unknown, the mirror empty, and every cached
 * row resolves to itself (the page cache always holds what was fetched).
 */
function stubEngine(opts: { pages: Array<{ items: EngineMessage[]; nextCursor: string | null }> }): {
  engine: OhmailEngine;
  cursors: Array<string | undefined>;
} {
  const cursors: Array<string | undefined> = [];
  let page = 0;
  const engine = {
    listOlderAvailable: () => true,
    storeCoverage: () => ({ state: "unknown" as const }),
    read: () => ({ get: () => undefined }),
    storePageRow: (item: EngineMessage) => item,
    listOlder: vi.fn(async (_view: unknown, o: { cursor?: string }) => {
      cursors.push(o.cursor);
      const p = opts.pages[Math.min(page, opts.pages.length - 1)];
      page += 1;
      return { state: "ready" as const, items: p.items, nextCursor: p.nextCursor };
    }),
  } as unknown as OhmailEngine;
  return { engine, cursors };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("one press past a page of rows already on screen", () => {
  it("walks past a repeated row to the next letter the list does not hold", async () => {
    const a = letter("letter-a");
    const b = letter("letter-b");
    const stub = stubEngine({
      pages: [
        { items: [a], nextCursor: "cursor-a" },
        { items: [a], nextCursor: "cursor-b" },
        { items: [b], nextCursor: null },
      ],
    });
    const { result } = renderHook(() => useOlderMail(stub.engine, "ohbox", 0));
    await act(async () => {
      result.current.loadMore();
    });
    expect(result.current.items.map((m) => m.id)).toEqual(["letter-a"]);
    expect(stub.cursors).toEqual([undefined]);
    expect(result.current.exhausted).toBe(false);
    await act(async () => {
      result.current.loadMore();
    });
    expect(stub.cursors, "the repeated page is walked past, to the cursor after it").toEqual([
      undefined,
      "cursor-a",
      "cursor-b",
    ]);
    expect(result.current.items.map((m) => m.id)).toEqual(["letter-a", "letter-b"]);
    expect(result.current.exhausted).toBe(true);
  });

  it("stops at a repeated page that also brings a row the list does not hold", async () => {
    const a = letter("letter-a");
    const b = letter("letter-b");
    const stub = stubEngine({
      pages: [
        { items: [a], nextCursor: "cursor-a" },
        { items: [a, b], nextCursor: "cursor-b" },
      ],
    });
    const { result } = renderHook(() => useOlderMail(stub.engine, "ohbox", 0));
    await act(async () => {
      result.current.loadMore();
    });
    await act(async () => {
      result.current.loadMore();
    });
    expect(stub.cursors, "the repeated row did not hide the new one in the same page").toEqual([
      undefined,
      "cursor-a",
    ]);
    expect(result.current.items.map((m) => m.id)).toEqual(["letter-a", "letter-b"]);
    expect(result.current.exhausted).toBe(false);
  });
});
