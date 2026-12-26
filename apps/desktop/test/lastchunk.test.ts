/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPDATER_HTML, UPDATER_JS } from "../src/updater-window";

/**
 * A download that is ALMOST finished must still say so. Rounding the share of the total down to a
 * whole percent claimed "Verifying the update…" at 100% while 400,000 of 100,000,000 bytes were
 * still to arrive — the same share the main window's Settings pane computes with `Math.floor`, so
 * the progress window now matches it: one percent for the status, the fill, the text and the
 * accessible value, and verification only once every byte is there.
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

describe("the updater progress page — the last chunk", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.innerHTML = "";
  });

  it("stays on downloading until the last byte, at the share the main window shows", () => {
    const { captured } = loadPage(okInternals());
    captured!({ payload: { downloaded: 99600000, total: 100000000 } });
    const fill = document.getElementById("fill")! as HTMLElement;
    const track = document.getElementById("track")!;
    expect(document.getElementById("status")!.textContent).toBe("Downloading the update…");
    expect(document.getElementById("pct")!.textContent).toBe("99%");
    expect(fill.style.width).toBe("99%");
    expect(track.getAttribute("aria-valuenow")).toBe("99");
  });

  it("turns to verifying only once every byte is there", () => {
    const { captured } = loadPage(okInternals());
    captured!({ payload: { downloaded: 100000000, total: 100000000 } });
    expect(document.getElementById("status")!.textContent).toBe("Verifying the update…");
    expect(document.getElementById("pct")!.textContent).toBe("100%");
    expect(document.getElementById("track")!.getAttribute("aria-valuenow")).toBe("100");
  });
});