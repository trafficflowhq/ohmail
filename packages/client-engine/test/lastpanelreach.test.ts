import { describe, expect, it } from "vitest";
import { threadWalk } from "../src/thread-walk.js";

/**
 * A tall heading pushes the conversation down: the first top already sits below the reading line, so the
 * start gives the line that height for free. The end's slide counts only what is still missing after
 * the start and the rise, so the last top reaches the line exactly at the scroll's end.
 */
const TALL_HEADING = { tops: [150, 310, 480], view: 300, max: 260, opened: 2 };
const SHORT_FIRST = { tops: [16, 310, 480], view: 300, max: 260, opened: 2 };

describe("threadWalk with a tall heading", () => {
  it("the last press lands at the scroll's end and rings the last letter there", () => {
    const w = threadWalk(TALL_HEADING);
    expect(w.scrollFor(2)).toBe(260);
    expect(w.lineAt(260)).toBe(220);
    expect(w.current(230)).toBe(1);
    expect(w.current(260)).toBe(2);
  });

  it("a short first letter keeps the same landing and the same ring before the end", () => {
    const w = threadWalk(SHORT_FIRST);
    expect(w.scrollFor(2)).toBe(260);
    expect(w.current(230)).toBe(1);
  });
});