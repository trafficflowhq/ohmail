/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { fragmentAddress } from "../../src/host/browser/address.js";

/** A saved page returning from the browser's cache: the address changed with no hashchange or popstate. */

describe("a cached page showing again on History", () => {
  it("reads the restored address when the page returns from the cache", () => {
    const start = window.location.href;
    window.history.replaceState(null, "", "#/ohbox");
    const address = fragmentAddress(window);
    const seen: string[] = [];
    const stop = address.subscribe(() => {
      seen.push(address.read());
    });
    window.history.replaceState(null, "", "#/history");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(seen).toEqual(["#/history"]);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(seen).toEqual(["#/history"]);
    stop();
    window.history.replaceState(null, "", start);
  });

  it("says nothing for an unchanged hash, and nothing once stopped", () => {
    const start = window.location.href;
    window.history.replaceState(null, "", "#/ohbox");
    const address = fragmentAddress(window);
    const seen: string[] = [];
    const stop = address.subscribe(() => {
      seen.push(address.read());
    });
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(seen).toEqual([]);
    stop();
    window.history.replaceState(null, "", "#/history");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(seen).toEqual([]);
    window.history.replaceState(null, "", start);
  });
});
