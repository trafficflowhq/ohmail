/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import type { KeyBinding } from "../src/keys/binding.js";
import type { DecisionDestination } from "../src/screener/decision.js";
import { screenerKeys, type ScreenerKeyWords, type ScreenerKeysInput } from "../src/screener/keys.js";

/**
 * A held key must not decide a second sender: a keydown with `repeat` runs nothing, so the decision fires once per
 * physical press even while the key is held and the selection moves between events.
 */

const WORDS: ScreenerKeyWords = {
  next: "next",
  prev: "prev",
  accept: "accept",
  applyAll: "apply all",
  card: "card",
  segPrev: "section before",
  segNext: "section after",
  undo: "undo",
  close: "close",
  file: { ohbox: "file o", reads: "file r", receipts: "file c", screened: "file n", spam: "file x" },
  fileRead: { ohbox: "read o", reads: "read r", receipts: "read c", screened: "read n", spam: "read x" },
};

function over(spies: { decide: ReturnType<typeof vi.fn>; applyAll: ReturnType<typeof vi.fn> }) {
  return {
    words: WORDS,
    segment: "waiting" as const,
    step: { down: spies.stepDown ?? null, up: null },
    decidable: true,
    decide: spies.decide,
    suggested: "ohbox" as DecisionDestination,
    applyAll: spies.applyAll,
    card: null,
    go: () => {},
    undo: () => {},
    escape: null,
  } as ScreenerKeysInput;
}

/** One fresh keydown, then the same key held: the second event carries `repeat`. */
function pressPair(keys: readonly KeyBinding[], chord: string, shift: boolean) {
  const binding = keys.find((b) => b.chord === chord);
  if (!binding) throw new Error(`no key ${chord}`);
  binding.run(new KeyboardEvent("keydown", { shiftKey: shift }));
  binding.run(new KeyboardEvent("keydown", { shiftKey: shift, repeat: true }));
}

describe("a held key", () => {
  it("files one sender: each decision runs once per press, not once per repeat", () => {
    const decide = vi.fn();
    const applyAll = vi.fn();
    const keys = screenerKeys(over({ decide, applyAll }));
    pressPair(keys, "n", false);
    pressPair(keys, "shift+r", true);
    pressPair(keys, "Enter", false);
    pressPair(keys, "shift+a", true);
    expect(decide.mock.calls).toEqual([
      ["screened", false],
      ["reads", true],
      ["ohbox", false],
    ]);
    expect(applyAll).toHaveBeenCalledTimes(1);
  });

  it("walks the list twice for two presses of the walk key, once per press", () => {
    const stepDown = vi.fn();
    const keys = screenerKeys(over({ decide: vi.fn(), applyAll: vi.fn(), stepDown }));
    pressPair(keys, "j", false);
    expect(stepDown).toHaveBeenCalledTimes(2);
  });
});
