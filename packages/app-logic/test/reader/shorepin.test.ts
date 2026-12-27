import { describe, expect, it } from "vitest";
import { threadOpeningAt } from "../../src/reader/thread-landing.js";

/** The world from the job: two letters, the second saved at offset 700, a 400 px view, a 14 px reading line. */
function world(offset: number) {
  const at = new Map([["b", { top: 1300, bottom: 1400, letter: {} as HTMLElement }]]);
  return threadOpeningAt(
    { at, line: 14, view: 400 },
    ["a", "b"],
    { current: null },
    { current: null },
    { anchored: true, resume: { square: "b", offset }, newestFirst: false },
  );
}

describe("bringing the saved letter back into view after the window shrinks", () => {
  it("takes the current reading line when the saved offset sits below the shortened view", () => {
    for (const offset of [700, 400]) {
      const { restoredOffset, pinned } = world(offset);
      expect(restoredOffset).toBe(14);
      expect(pinned).toBe(1);
    }
  });

  it("keeps a saved offset within the view", () => {
    expect(world(80).restoredOffset).toBe(80);
  });

  it("still clamps a letter taller than the view to crossing the reading line", () => {
    expect(world(-120).restoredOffset).toBe(-85);
  });
});
