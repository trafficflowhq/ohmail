/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createStreamReadRule } from "../src/streams/read-rule.js";
import { watchPreviewDwell } from "../src/streams/stream-read-dwell.js";

/**
 * A hidden window that comes back without a blur is not attended again by an old entry alone: the
 * hide resets the entry, so only a fresh entered() makes it read evidence again.
 */
describe("a hide and restore without a blur", () => {
  it("an unfocused window that was hidden stops counting its old entry", () => {
    let t = 0;
    let state: DocumentVisibilityState = "visible";
    const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    const suspend = vi.fn();
    const settle = vi.fn();
    const write = vi.fn();
    const measure = (): never => {
      throw new Error("measure must not run");
    };
    const rule = createStreamReadRule(true);
    const dwell = watchPreviewDwell(document, measure, () => t, rule, {
      blocked: () => false,
      judgement: { phase: () => null, settle, suspend },
      correction: () => 0,
      flying: () => false,
      write,
    });
    try {
      dwell.entered();
      expect(dwell.attended()).toBe(true);

      t = 100;
      state = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      t = 200;
      state = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      // No blur and no fresh input in between: the old entry no longer counts.
      expect(dwell.attended()).toBe(false);

      dwell.entered();
      expect(dwell.attended()).toBe(true);
    } finally {
      dwell.stop();
      focusSpy.mockRestore();
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  });
});
