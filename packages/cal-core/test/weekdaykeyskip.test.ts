/**
 * Skipping the slow path: two keys that are not equal and whose first is not a wall key
 * (two moments, two instants) can never name one another. Counting Number calls
 * shows that namesOccurrence does not parse such keys.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { namesOccurrence } from "../src/recur/key.js";
import { intlZones } from "../src/time/zones.js";

describe("keys that are not wall keys skip the parse", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("two unequal moment keys never reach a parse, and a wall key still matches", () => {
    const zones = intlZones();
    const a = String(Date.UTC(2026, 10, 20, 8, 30));
    const b = String(Date.UTC(2026, 10, 21, 8, 30));
    let reads = 0;
    let matched: boolean;
    try {
      vi.stubGlobal(
        "Number",
        new Proxy(Number, {
          apply(target, receiver, args: unknown[]) {
            if (args[0] === a || args[0] === b) reads++;
            return Reflect.apply(target, receiver, args as never);
          },
        }),
      );
      matched = namesOccurrence(a, b, "Europe/Zurich", zones);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(matched).toBe(false);
    expect(reads).toBe(0);
    expect(namesOccurrence("Studio|West|20261120T0930|false", a, "Europe/Zurich", zones)).toBe(true);
  });
});
