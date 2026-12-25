/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { MONO_PALETTE_STYLE_ID, paintMonoPalette } from "../src/theme/mono-palette.js";
import { armSchemeTransitions, resetSchemeTransitionsForTests } from "../src/theme/scheme-transition.js";

/**
 * A quick return from Standard: the removal for the Standard choice is queued inside the
 * transition and a repaint to the palette happens before that callback runs. Running the
 * queued removal must not strip the palette that was just chosen again.
 */
describe("palette return paint", () => {
  const queued: Array<() => void> = [];

  function stubStartViewTransition(): void {
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      writable: true,
      value: (callback: () => void) => {
        queued.push(callback);
        return undefined;
      },
    });
  }

  function drain(): void {
    const pending = queued.splice(0, queued.length);
    for (const run of pending) run();
  }

  it("keeps the repainted palette style after a queued removal", async () => {
    stubStartViewTransition();
    try {
      // 1. Unarmed: the first paint applies right away and its rule is what stays.
      const css = await paintMonoPalette("everforest", () => true);
      expect(css).not.toBeNull();
      const style = document.getElementById(MONO_PALETTE_STYLE_ID);
      expect(style).not.toBeNull();
      expect(style?.textContent).toBe(css);

      // 2. Armed; queue the Standard removal with a predicate reading a mutable flag.
      armSchemeTransitions();
      let current = true;
      await paintMonoPalette(null, () => current);
      expect(queued.length).toBe(1);

      // 3. Return to the palette before the queued removal runs.
      current = false;
      const returned = await paintMonoPalette("everforest", () => true);
      expect(returned).toBe(css);

      // 4. The queued removal now runs; the style must survive with the original rule.
      drain();
      const kept = document.getElementById(MONO_PALETTE_STYLE_ID);
      expect(kept).not.toBeNull();
      expect(kept?.textContent).toBe(css);

      // 5. A later Standard choice with a live predicate really removes it.
      await paintMonoPalette(null, () => true);
      expect(queued.length).toBe(1);
      drain();
      expect(document.getElementById(MONO_PALETTE_STYLE_ID)).toBeNull();
    } finally {
      delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
      document.getElementById(MONO_PALETTE_STYLE_ID)?.remove();
      resetSchemeTransitionsForTests();
    }
  });
});
