/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { scrollProgrammatically, stampLive } from "@ohmail/app-logic/session/programmatic-scroll";

/**
 * THE STAMP OUTLIVES ANY TASK, IN REAL TIME. The browser sends a programmatic write's `scroll`
 * event in the next frame, so a task longer than any clock window between the write and that frame
 * let the first round's 100 ms stamp expire and the scroll read as the person's. Real timers here:
 * a 150 ms busy task after the write, the stamp still live; two animation frames later, gone.
 * Mutation: clear the stamp on a 100 ms timer instead — the first assertion goes red.
 */
const el = (): HTMLDivElement => {
  const d = document.createElement("div");
  let top = 0;
  Object.defineProperty(d, "scrollTop", { configurable: true, get: () => top, set: (v: number) => { top = v; } });
  document.body.appendChild(d);
  return d;
};
const frame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

describe("the programmatic stamp is the frame's", () => {
  it("survives a 150 ms task after the write and clears two frames later", async () => {
    const sc = el();
    scrollProgrammatically(sc, 640);
    const end = performance.now() + 150;
    while (performance.now() < end) { /* the long task: a heavy body's parse */ }
    expect(stampLive(sc), "inside the task, the write's scroll event is still to come").toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(stampLive(sc), "the scroll event's turn: still stamped").toBe(true);
    await frame(); await frame(); await frame();
    expect(stampLive(sc)).toBe(false);
  });
  it("writes nothing where the column stands there already, and stamps it all the same", () => {
    const sc = el();
    let written = 0;
    Object.defineProperty(sc, "scrollTop", { get: () => 640, set: () => { written += 1; } });
    scrollProgrammatically(sc, 640);
    expect(written, "a write ends a scroll that is under way in WebKit").toBe(0);
    expect(stampLive(sc)).toBe(true);
    scrollProgrammatically(sc, 700);
    expect(written).toBe(1);
  });
  it("a value off the stamped one is not stamped", () => {
    const sc = el();
    scrollProgrammatically(sc, 640);
    sc.scrollTop = 900;
    expect(stampLive(sc)).toBe(false);
  });
});
