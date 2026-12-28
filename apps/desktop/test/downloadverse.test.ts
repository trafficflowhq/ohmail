/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPDATER_HTML, UPDATER_JS } from "../src/updater-window";

/**
 * The status sentence is what a screen reader announces. It must carry a live role from the very
 * first paint, and repeated download updates must not churn its text node: the page rewrites the
 * sentence only when the phase actually changes, so the announcement happens once per phase.
 */

interface Internals {
  transformCallback(cb: (payload: unknown) => void, once?: boolean): number;
  invoke(command: string, payload?: Record<string, unknown>): Promise<unknown>;
}

/** Install the page's DOM (from the real HTML) and a stubbed shell, then run the page's script. */
function loadPage(internals: Internals): { captured: ((payload: unknown) => void) | null } {
  const bodyInner = /<body[^>]*>([\s\S]*)<\/body>/.exec(UPDATER_HTML)?.[1] ?? "";
  // innerHTML never executes a <script>, so the page's own script tag is inert here; we run
  // UPDATER_JS by hand below, which is the point.
  document.body.innerHTML = bodyInner;

  let captured: ((payload: unknown) => void) | null = null;
  const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
  win.__TAURI_INTERNALS__ = {
    transformCallback(cb: (payload: unknown) => void) {
      captured = cb;
      return internals.transformCallback(cb);
    },
    invoke(command: string, payload?: Record<string, unknown>) {
      return internals.invoke(command, payload);
    },
  };

  // Run in the window scope so `window`/`document` resolve to the jsdom globals the script reads.
  window.eval(UPDATER_JS);
  return { captured };
}

const okInternals = (): Internals => ({
  transformCallback: () => 1,
  invoke: () => Promise.resolve(null),
});

describe("the updater progress page — the sentence announced once", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
  });

  it("carries the live role from load and keeps one text node while downloading", () => {
    const { captured } = loadPage(okInternals());
    const status = document.getElementById("status")!;
    expect(status.getAttribute("role")).toBe("status");
    const track = document.getElementById("track")!;
    captured!({ payload: { downloaded: 1, total: 100 } });
    const node = status.firstChild;
    expect(node).not.toBeNull();
    expect(status.textContent).toBe("Downloading the update…");
    captured!({ payload: { downloaded: 2, total: 100 } });
    expect(status.firstChild).toBe(node);
    expect(status.textContent).toBe("Downloading the update…");
    expect(track.getAttribute("aria-valuenow")).toBe("2");
  });

  it("turns to verifying with the aria value at one hundred", () => {
    const { captured } = loadPage(okInternals());
    const status = document.getElementById("status")!;
    captured!({ payload: { downloaded: 50, total: 100 } });
    const node = status.firstChild;
    captured!({ payload: { downloaded: 100, total: 100 } });
    expect(status.textContent).toBe("Verifying the update…");
    expect(document.getElementById("track")!.getAttribute("aria-valuenow")).toBe("100");
    // The turn itself replaces the text node; only the phase change does.
    expect(status.firstChild).not.toBe(node);
  });
});