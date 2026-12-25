/** @vitest-environment jsdom */
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useOlderMail } from "../../src/lists/older-mail.js";

/**
 * One press must reach the next letter the list can actually show. A page whose every row the
 * page cache resolves to null (the mirror records it gone, and no later copy exists) shows
 * nothing — that page is walked past and the next cursor asked, exactly as a suppressed page is.
 */

function letter(id: string): EngineMessage {
  return { id } as unknown as EngineMessage;
}

/**
 * A stub engine: older mail available, coverage unknown (the list keeps offering), the mirror
 * holds nothing (`read().get` undefined), and `storePageRow` answers per the case.
 */
function stubEngine(opts: {
  pages: Array<{ items: EngineMessage[]; nextCursor: string | null }>;
  get?: (type: string, id: string) => EngineMessage | undefined;
  storePageRow: (item: EngineMessage) => EngineMessage | null;
}): { engine: OhmailEngine; cursors: Array<string | undefined> } {
  const cursors: Array<string | undefined> = [];
  let page = 0;
  const engine = {
    listOlderAvailable: () => true,
    storeCoverage: () => ({ state: "unknown" as const }),
    read: () => ({ get: (type: string, id: string): EngineMessage | undefined => opts.get?.(type, id) }),
    storePageRow: opts.storePageRow,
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

describe("one press of older mail", () => {
  it("walks past a page the cache resolves to null and shows the next readable letter", async () => {
    const a = letter("letter-a");
    const b = letter("letter-b");
    const stub = stubEngine({
      pages: [
        { items: [a], nextCursor: "cursor-c" },
        { items: [b], nextCursor: null },
      ],
      // A resolves to null (mirror records it gone, no cache copy); B resolves to itself.
      storePageRow: (item) => (item.id === a.id ? null : b),
    });
    const { result } = renderHook(() => useOlderMail(stub.engine, "ohbox", 0));
    await act(async () => {
      result.current.loadMore();
    });
    expect(stub.cursors, "only the first page was ever asked for").toEqual([undefined, "cursor-c"]);
    expect(result.current.items.map((m) => m.id)).toEqual(["letter-b"]);
    expect(result.current.exhausted).toBe(true);
  });

  it("stops after the first page when the mirror resolves its row", async () => {
    const a = letter("letter-a");
    const b = letter("letter-b");
    const cacheLookup = vi.fn((item: EngineMessage) => (item.id === a.id ? null : b));
    const stub = stubEngine({
      pages: [
        { items: [a], nextCursor: "cursor-c" },
        { items: [b], nextCursor: null },
      ],
      // The mirror holds A: the exact mirror-first resolution shows it, no hop.
      get: (_type, id) => (id === a.id ? a : undefined),
      storePageRow: cacheLookup,
    });
    const { result } = renderHook(() => useOlderMail(stub.engine, "ohbox", 0));
    await act(async () => {
      result.current.loadMore();
    });
    expect(stub.cursors).toEqual([undefined]);
    expect(
      cacheLookup,
      "the mirror's row resolved, so the page cache was never consulted",
    ).not.toHaveBeenCalled();
    expect(result.current.items.map((m) => m.id)).toEqual(["letter-a"]);
    expect(result.current.exhausted).toBe(false);
  });
});
