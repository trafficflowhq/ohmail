/** @vitest-environment jsdom */
/**
 * A keyboard user picks a result, leaves Search, comes back before the page carrying it arrives, then asks
 * something else. The held result waits through the late pages and stands again once listed; a new question
 * starts at the top. Drawn from fixed seeds, each naming its seed on failure.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

/** Numbers from a seed (mulberry). */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function mount(resumeId: string | null, rows: string[]) {
  return renderHook(
    ({ asked, rows }: { asked: string; rows: string[] }) =>
      useSearchCursor(asked, rows.length, (i) => rows[i] ?? null, null, resumeId),
    { initialProps: { asked: "paper", rows } },
  );
}

describe("a chosen search result across late pages and a new question", () => {
  it.each(Array.from({ length: 12 }, (_, n) => 31 + n))("follows the held result, seed %i", (seed) => {
    const random = numbers(seed);
    const pick = (n: number) => Math.floor(random() * n);
    const rows = Array.from({ length: 8 + pick(12) }, (_, i) => `row-${i}`);
    const k = 2 + pick(rows.length - 3);
    const held = rows[k]!;

    // First visit: the cursor stands where the person put it; rows arriving above move the row under it, not the hit.
    const first = mount(null, rows);
    act(() => first.result.current.stepTo(k));
    expect(first.result.current.at).toBe(k);
    const grown = [...Array.from({ length: 1 + pick(4) }, (_, i) => `new-${i}`), ...rows];
    first.rerender({ asked: "paper", rows: grown });
    expect(grown[first.result.current.at]!).toBe(held);
    const saved = grown[first.result.current.at]!;
    first.unmount();

    // Back before the page carrying the hit arrives: it waits, stands again once listed, and a new question starts at the top.
    const back = mount(saved, []);
    expect(back.result.current.at).toBe(-1);
    back.rerender({ asked: "paper", rows: rows.slice(0, k) });
    expect(back.result.current.at).toBe(0);
    back.rerender({ asked: "paper", rows });
    expect(back.result.current.at).toBe(k);
    back.rerender({ asked: "stone", rows });
    expect(back.result.current.at).toBe(0);
    back.unmount();
  });
});
