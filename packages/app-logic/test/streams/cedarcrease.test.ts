/** When a receipt closes, the receipt below keeps its place; one still below the scrollport is never anchored. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { attachHold } from "../../src/streams/stream-scroll-hold.js";
vi.mock("../../src/geometry/index.js", () => ({
  cssRect: (el: Element): DOMRect => (el as HTMLElement).getBoundingClientRect(),
}));

let elapsed = 0;
let frame: (() => void) | null = null;
let stop: (() => void) | null = null;
/** Scroller 0..500 at scroll 600; card a starts at content y 610 with height h, card b twelve pixels after a. */
function world(h: number) {
  let height = h;
  let top = 600;
  const rect = (t: number, hh: number): DOMRect => ({ top: t, bottom: t + hh, height: hh }) as DOMRect;
  const doc = new EventTarget();
  Object.defineProperty(doc, "hidden", { value: false });
  const el = new EventTarget();
  Object.defineProperty(el, "ownerDocument", { value: doc });
  Object.defineProperty(el, "scrollTop", { get: () => top, set: (v: number) => (top = v) });
  Object.defineProperty(el, "scrollTo", {
    value: (o?: ScrollToOptions) => o?.top !== undefined && (top = o.top),
  });
  Object.defineProperty(el, "getBoundingClientRect", { value: () => rect(0, 500) });
  const card = (box: () => DOMRect): HTMLElement => {
    const c = new EventTarget();
    Object.defineProperty(c, "getBoundingClientRect", { value: box });
    Object.defineProperty(c, "classList", { value: { contains: () => false } });
    return c as unknown as HTMLElement;
  };
  const a = card(() => rect(610 - top, height));
  const b = card(() => rect(610 + height + 12 - top, 200));
  const cards = [a, b];
  const core = {
    inputs: {},
    holdRaf: 0,
    holdAt: null,
    holdAcc: 0,
    jump: null,
    toggledFn: () => {},
    all: () => cards,
    one: (_el: unknown, sid: string) => (sid === "a" ? a : b),
    idOf: (c: Element) => (c === a ? "a" : "b"),
    own: (scroll: () => void): void => scroll(),
  } as unknown as StreamScrollCore;
  stop = attachHold(core, el as unknown as HTMLElement);
  return {
    el: el as unknown as HTMLElement,
    core,
    bTop: () => (b.getBoundingClientRect() as DOMRect).top,
    shrink: (less: number) => (height -= less),
  };
}
const run = (): void => frame?.();
beforeEach(() => {
  elapsed = 0;
  frame = null;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("MutationObserver", undefined);
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
});
afterEach(() => {
  stop?.();
  stop = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe("a closing receipt keeps the next receipt steady", () => {
  it("the next receipt holds its place while the one above shrinks out of it", () => {
    const w = world(300);
    expect(w.bTop()).toBe(322);
    w.core.toggledFn("a", false);
    w.shrink(120);
    run();
    expect(w.bTop()).toBe(322);
    expect(w.el.scrollTop).toBe(480);
  });
  it("a next receipt still below the scrollport is not anchored and the scroll stays", () => {
    const w = world(520);
    expect(w.bTop()).toBe(542);
    w.core.toggledFn("a", false);
    w.shrink(120);
    run();
    expect(w.el.scrollTop).toBe(600);
  });
});
