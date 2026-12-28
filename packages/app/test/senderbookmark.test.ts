/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameHost } from "../src/frame/contract.js";
import { routeOf } from "../src/frame/route.js";
import { useListReturn } from "../src/frame/route-memory.js";

const SENDER_PAGE = "#/address/sender%40example.com";

/** A world whose Ohbox row stands at one scroll top; capture sees a position only while Ohbox is the place. */
function world(at: { top: number }) {
  let fragment = "#/ohbox/m/a1";
  const capture = vi.fn(() => {
    const here = routeOf(fragment);
    return here.place === "ohbox" && here.open !== null
      ? { key: "ohbox", id: here.open, offset: 14, top: at.top, footerOffset: null }
      : undefined;
  });
  const host = {
    device: { address: { listPosition: { capture, save: vi.fn() }, read: () => fragment } },
    session: { scope: "fixture" },
  } as unknown as FrameHost;
  return {
    host,
    stand(next: string, top: number) {
      fragment = next;
      at.top = top;
    },
  };
}

afterEach(cleanup);

describe("a sender's address page gives the Ohbox place back", () => {
  it("carries the row position back once, then lets go", () => {
    const at = { top: 1500 };
    const w = world(at);
    const { result } = renderHook(() => useListReturn(w.host));
    act(() => {
      result.current(routeOf("#/ohbox/m/a1"), routeOf(SENDER_PAGE), SENDER_PAGE);
    });
    w.stand(SENDER_PAGE, 0);
    let handoff: ReturnType<typeof result.current>;
    act(() => {
      handoff = result.current(routeOf(SENDER_PAGE), routeOf("#/ohbox/m/a1"), "#/ohbox/m/a1");
    });
    expect(handoff).toEqual({ key: "ohbox", id: "a1", offset: 14, top: 1500, footerOffset: null });
    let again: ReturnType<typeof result.current>;
    act(() => {
      again = result.current(routeOf(SENDER_PAGE), routeOf("#/ohbox/m/a1"), "#/ohbox/m/a1");
    });
    expect(again).toBeUndefined();
  });

  it("a different letter is not the saved place, and a search still carries its own", () => {
    const at = { top: 900 };
    const w = world(at);
    const { result } = renderHook(() => useListReturn(w.host));
    act(() => {
      result.current(routeOf("#/ohbox/m/a1"), routeOf(SENDER_PAGE), SENDER_PAGE);
    });
    w.stand(SENDER_PAGE, 0);
    let other: ReturnType<typeof result.current>;
    act(() => {
      other = result.current(routeOf(SENDER_PAGE), routeOf("#/ohbox/m/b2"), "#/ohbox/m/b2");
    });
    expect(other).toBeUndefined();
    w.stand("#/ohbox/m/a1", 900);
    act(() => {
      result.current(routeOf("#/ohbox/m/a1"), routeOf("#/search"), "#/search");
    });
    w.stand("#/search", 0);
    let fromSearch: ReturnType<typeof result.current>;
    act(() => {
      fromSearch = result.current(routeOf("#/search"), routeOf("#/ohbox/m/a1"), "#/ohbox/m/a1");
    });
    expect(fromSearch).toEqual({ key: "ohbox", id: "a1", offset: 14, top: 900, footerOffset: null });
  });
});
