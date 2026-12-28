/** @vitest-environment jsdom */
/**
 * THE DESKTOP WINDOW MUST OPEN AFTER A RENDERER CRASH EVEN WHEN HISTORY REFUSES THE CLEANUP:
 * a refused `replaceState` must not stop the mark from being taken before the first render.
 */
import { describe, expect, it, vi } from "vitest";

import { takeReloadedMark } from "../src/renderer-reloaded.js";

describe("takeReloadedMark when history refuses the cleanup", () => {
  it("still takes the mark when the history write is refused", () => {
    const place = { pathname: "/", search: "?renderer=reloaded&from=menu", hash: "#/ohbox" };
    const replaceState = vi.fn(() => {
      throw new DOMException("History unavailable", "SecurityError");
    });
    const entries = { state: { kept: true }, replaceState };

    expect(takeReloadedMark(place, entries)).toBe(true);
    expect(replaceState).toHaveBeenCalledTimes(1);
    /* The place was never touched: the refusal left the address exactly as it was. */
    expect(place.pathname).toBe("/");
    expect(place.search).toBe("?renderer=reloaded&from=menu");
    expect(place.hash).toBe("#/ohbox");
  });

  it("keeps the ordinary cleanup when history accepts the write", () => {
    const place = { pathname: "/", search: "?renderer=reloaded&from=menu", hash: "#/ohbox" };
    const replaceState = vi.fn();
    const state = { kept: true };
    const entries = { state, replaceState };

    expect(takeReloadedMark(place, entries)).toBe(true);
    expect(replaceState).toHaveBeenCalledTimes(1);
    const [data, title, url] = replaceState.mock.calls[0];
    expect(data).toBe(state);
    expect(title).toBe("");
    expect(url).toBe("/?from=menu#/ohbox");
  });
});