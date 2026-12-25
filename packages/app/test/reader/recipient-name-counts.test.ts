import { describe, expect, it, vi } from "vitest";
import { firstNames } from "../../src/reader/head-names.js";

describe("firstNames on a long recipient list", () => {
  it("counts the first names once, not per recipient", () => {
    const names = Array.from({ length: 128 }, (_, i) => `Cedar ${i}`);
    const spy = vi.spyOn(Array.prototype, "filter");
    let shown: (string | null)[] = [];
    let counting = 0;
    try {
      const short = firstNames(names);
      shown = names.map((name) => short(name));
    } finally {
      // Here each context entry is the receiver itself, not a [this, ...args] wrapper.
      counting = spy.mock.contexts.filter(
        (receiver) =>
          Array.isArray(receiver) && receiver.length === 128 && String(receiver[0]).startsWith("Cedar"),
      ).length;
      spy.mockRestore();
    }
    // Every Cedar shares one first name, so each person keeps the whole one.
    expect(shown).toEqual(names);
    expect(counting).toBeLessThanOrEqual(1);
  });

  it("keeps duplicates, other firsts and nulls as before", () => {
    const names = ["Cedar West", "Cedar West", "Pine East"];
    const short = firstNames(names);
    expect(short("Cedar West")).toBe("Cedar");
    expect(short("Pine East")).toBe("Pine");
    expect(short(null)).toBeNull();

    const withNorth = firstNames([...names, "Cedar North"]);
    expect(withNorth("Cedar West")).toBe("Cedar West");
    expect(withNorth("Cedar North")).toBe("Cedar North");
    expect(withNorth("Pine East")).toBe("Pine");
  });
});
