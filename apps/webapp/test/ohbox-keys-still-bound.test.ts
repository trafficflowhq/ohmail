import { describe, expect, it } from "vitest";
import { ohboxKeys } from "../../../packages/app-logic/src/ohbox/keys.js";

/* The bindings themselves are asked: `x` and the range keys come from the selection every list shares. */
/**
 * THE KEYS TODAY'S PANE-FOOT LEGEND TAUGHT ARE STILL BOUND IN THE OHBOX: the legend was display only, and j/k/↵/t/x/u
 * remain declared bindings (the dispatcher and the generated `?` sheet both read them from `useKeyBindings`). Read from
 * the seated Ohbox's behaviour hook, which binds them. Moved from `shortcut-hint.test.tsx`, whose other cases read
 * today's strip and views, as it was.
 */

describe("every pane-foot strip is the affordance, not a legend", () => {
  it("the keys the legend used to teach are still BOUND in the Ohbox", () => {
    // The fix is display-only. j/k/↵/t/x/u remain declared bindings (the dispatcher and the
    // generated sheet both read them from `useKeyBindings`).
    const step = { disabled: false, run: () => undefined, label: "step" };
    const bound = ohboxKeys({
      t: (key: string) => key, stepDown: step, stepUp: step, order: ["a"], selected: { id: "a" }, picked: new Set<string>(),
    } as unknown as Parameters<typeof ohboxKeys>[0]);
    for (const chord of ["j", "k", "Enter", "t", "x", "u"]) {
      expect(
        bound.some((binding) => binding.chord === chord && !binding.disabled),
        `OhboxView no longer binds ${chord}`,
      ).toBe(true);
    }
  });
});
