/** The hold's window and the opened card's deadline are elapsed-time deadlines: a wall clock correction — forward or back — must not cut the window short nor stretch it past one second. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { attachHold } from "../../src/streams/stream-scroll-hold.js";

vi.mock("../../src/geometry/index.js", () => ({
  cssRect: (el: Element): DOMRect => (el as HTMLElement).getBoundingClientRect(),
}));

let wall = 100000;
let elapsed = 0;
let frame: (() => void) | null = null;
let stop: (() => void) | null = null;

/** A scroller of height 180 at top zero, and one card of height 80 whose top is `y - scrollTop`. */
function world(): { core: StreamScrollCore; el: HTMLElement; grow: (y: number) => void } {
  let y = 10;
  let top = 0;
  const rect = (t: number, h: number): DOMRect => ({ top: t, bottom: t + h, height: h }) as DOMRect;
  const doc = new EventTarget();
  Object.defineProperty(doc, "hidden", { value: false });
  const el = new EventTarget();
  Object.defineProperty(el, "ownerDocument", { value: doc });
  Object.defineProperty(el, "scrollTop", { get: () => top, set: (v: number) => (top = v) });
  Object.defineProperty(el, "scrollTo", {
    value: (o?: ScrollToOptions) => o?.top !== undefined && (top = o.top),
  });
  Object.defineProperty(el, "getBoundingClientRect", { value: () => rect(0, 180) });
  const card = new EventTarget();
  Object.defineProperty(card, "getBoundingClientRect", { value: () => rect(y - top, 80) });
  Object.defineProperty(card, "classList", { value: { contains: () => false } });
  const core = {
    inputs: {},
    holdRaf: 0,
    holdAt: null,
    holdAcc: 0,
    jump: null,
    toggledFn: () => {},
    all: () => [card],
    one: () => card,
    idOf: () => "A",
    own: (scroll: () => void): void => scroll(),
  } as unknown as StreamScrollCore;
  stop = attachHold(core, el as unknown as HTMLElement);
  return { core, el: el as unknown as HTMLElement, grow: (next: number) => (y = next) };
}

const run = (): void => frame?.();

beforeEach(() => {
  wall = 100000;
  elapsed = 0;
  frame = null;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("MutationObserver", undefined);
  vi.spyOn(Date, "now").mockImplementation(() => wall);
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the anchor hold against a changed system clock", () => {
  it("a sixty-second forward correction keeps the growth absorbed", () => {
    const w = world();
    run();
    w.grow(40);
    elapsed = 50;
    wall = 160000;
    run();
    expect(w.el.scrollTop).toBe(30);
  });
  it("a correction back past the window ends the loop, with the growth unabsorbed", () => {
    const w = world();
    run();
    w.grow(40);
    elapsed = 1100;
    wall = 40000;
    run();
    expect(w.el.scrollTop).toBe(0);
    expect(w.core.holdRaf).toBe(0);
  });
  it("a small forward step inside the window still absorbs the growth", () => {
    const w = world();
    run();
    w.grow(40);
    elapsed = 50;
    wall = 100050;
    run();
    expect(w.el.scrollTop).toBe(30);
  });
});
