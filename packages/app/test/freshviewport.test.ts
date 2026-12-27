/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FrameHost } from "../src/frame/contract.js";
import { routeOf } from "../src/frame/route.js";
import { useListReturn } from "../src/frame/route-memory.js";

/** A world whose Ohbox list stands at one scroll top; capture sees a position only while Ohbox is the place. */
function world(at: { top: number }) {
  let fragment = "#/ohbox";
  const save = vi.fn();
  const capture = vi.fn(() =>
    routeOf(fragment).place === "ohbox"
      ? { key: "ohbox", id: null, offset: 0, top: at.top, footerOffset: null }
      : undefined,
  );
  const host = {
    device: { address: { listPosition: { capture, save }, read: () => fragment } },
    session: { scope: "fixture" },
  } as unknown as FrameHost;
  return {
    host,
    save,
    stand(next: string, top: number) {
      fragment = next;
      at.top = top;
    },
  };
}

afterEach(cleanup);

describe("a fresh visit to Ohbox does not keep the earlier search's top", () => {
  it("a browser Back between two visits drops the earlier departure", () => {
    const at = { top: 600 };
    const w = world(at);
    const { result } = renderHook(() => useListReturn(w.host));
    act(() => {
      result.current(routeOf("#/ohbox"), routeOf("#/search"), "#/search");
    });
    // Browser Back revisits Ohbox without the callback; the list now stands elsewhere.
    w.stand("#/ohbox", 1500);
    act(() => {
      result.current(routeOf("#/ohbox"), routeOf("#/history"), "#/history");
    });
    act(() => {
      result.current(routeOf("#/history"), routeOf("#/search"), "#/search");
    });
    let handoff: ReturnType<typeof result.current>;
    act(() => {
      handoff = result.current(routeOf("#/search"), routeOf("#/ohbox"), "#/ohbox");
    });
    expect(w.save).toHaveBeenCalledWith({
      key: "ohbox",
      id: null,
      offset: 0,
      top: 1500,
      footerOffset: null,
    });
    expect(handoff).toBeUndefined();
  });

  it("a direct return from Search carries the position the departure saved", () => {
    const at = { top: 1500 };
    const w = world(at);
    const { result } = renderHook(() => useListReturn(w.host));
    act(() => {
      result.current(routeOf("#/ohbox"), routeOf("#/search"), "#/search");
    });
    let handoff: ReturnType<typeof result.current>;
    act(() => {
      handoff = result.current(routeOf("#/search"), routeOf("#/ohbox"), "#/ohbox");
    });
    expect(handoff).toEqual({ key: "ohbox", id: null, offset: 0, top: 1500, footerOffset: null });
  });
});
