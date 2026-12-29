/**
 * A size that reached the screen but not the jar stays readable, so the row still shows it:
 * while the jar refuses writes, the default read answers the applied choice, and a supplied jar
 * always answers its own value. Once the jar takes a write again, the choice clears and normal
 * reads resume.
 */
import { describe, expect, it, vi } from "vitest";
import { readTextSize, setTextSize } from "../../src/text/text-size.js";
import { TEXT_SIZE_KEY } from "../../src/text/text-size-values.js";

describe("the applied choice beside a full jar", () => {
  it("stays readable until a write lands", () => {
    let raw = "100";
    let full = true;
    const fake = {
      getItem: (key: string): string | null => (key === TEXT_SIZE_KEY ? raw : null),
      setItem: (_key: string, value: string): void => {
        if (full) throw new Error("QuotaExceededError");
        raw = value;
      },
    } as unknown as Storage;
    const setProperty = vi.fn();
    const removeProperty = vi.fn();
    const root = { style: { setProperty, removeProperty } } as unknown as HTMLElement;
    vi.stubGlobal("localStorage", fake);
    try {
      // The jar is full: 150 reaches the screen but not the jar.
      setTextSize(150, root);
      expect(setProperty).toHaveBeenCalledWith("--ui-zoom", "1.5");
      expect(raw).toBe("100");
      // The default read keeps the applied choice; a supplied jar answers its own value.
      expect(readTextSize()).toBe(150);
      expect(readTextSize(fake)).toBe(100);
      // A write that lands clears the kept choice.
      full = false;
      setTextSize(125, root);
      expect(raw).toBe("125");
      expect(readTextSize()).toBe(125);
      // Normal reads from the jar resumed.
      raw = "110";
      expect(readTextSize()).toBe(110);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
