/** @vitest-environment jsdom */
import type { SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlaceLiveArgs } from "../src/lists/place-live.js";
import { useSearchOpen } from "../src/search/live-open.js";

/** One letter as the engine hands it, from the few fields a case names. */
function letter(id: string): EngineMessage {
  return { id } as unknown as EngineMessage;
}

/** The runtime route, wholeThread and all: what the frame's seat hands when a link arrived. */
function argsOver(route: Record<string, unknown>): { args: PlaceLiveArgs; go: ReturnType<typeof vi.fn> } {
  const go = vi.fn();
  const args = { route, commands: { go } } as unknown as PlaceLiveArgs;
  return { args, go };
}

describe("a search hit opens beside the list", () => {
  it("drops wholeThread from the target even where the runtime route carries it", () => {
    const route = {
      place: "search",
      sub: null,
      stage: null,
      open: "a",
      words: { q: "rent" },
      wholeThread: true,
    };
    const { args, go } = argsOver(route);
    const carry = vi.fn();
    const hit: SearchHit = { message: letter("b"), score: 1, matches: [] };
    const { result } = renderHook(() =>
      useSearchOpen(
        args,
        () => undefined,
        () => false,
        carry,
      ),
    );
    result.current(hit, { q: "rent" });
    expect(carry).toHaveBeenCalledTimes(1);
    expect(carry).toHaveBeenCalledWith(hit.message);
    expect(go).toHaveBeenCalledTimes(1);
    const [target, how] = go.mock.calls[0]!;
    expect(target).toEqual({ place: "search", sub: null, open: "b", words: { q: "rent" } });
    expect(target).not.toHaveProperty("wholeThread");
    expect(how).toEqual({ entered: true, replace: true, history: "preview" });
  });

  it("walks from one open letter to the next with the same target and preview history", () => {
    const route = { place: "search", sub: null, open: "a", words: { q: "rent" } };
    const { args, go } = argsOver(route);
    const carry = vi.fn();
    const hit: SearchHit = { message: letter("b"), score: 1, matches: [] };
    const { result } = renderHook(() =>
      useSearchOpen(
        args,
        () => undefined,
        () => false,
        carry,
      ),
    );
    result.current(hit, { q: "rent" }, false);
    expect(carry).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledTimes(1);
    const [target, how] = go.mock.calls[0]!;
    expect(target).toEqual({ place: "search", sub: null, open: "b", words: { q: "rent" } });
    expect(how).toEqual({ entered: undefined, replace: true, history: "preview" });
  });
});
