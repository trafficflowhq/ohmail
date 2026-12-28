/** When the next card is still below the scrollport, growth at the foot of the letter above must not pull the scroll down. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { attachHold } from "../../src/streams/stream-scroll-hold.js";
vi.mock("../../src/geometry/index.js", () => ({
  cssRect: (el: Element): DOMRect => (el as HTMLElement).getBoundingClientRect(),
}));

let elapsed = 0;
let frame: (() => void) | null = null;
let stop: (() => void) | null = null;
/** A scroller of 0..500 at scroll 600; card a of height h at content y 400, card b twelve pixels after a. */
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
  const a = card(() => rect(400 - top, height));
  const b = card(() => rect(400 + height + 12 - top, 200));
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
    bTop: () => (b.getBoundingClientRect() as DOMRect).top,
    grow: (extra: number) => (height += extra),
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
describe("the last visible letter stays steady when the next card is still below", () => {
  it("a card below the scrollport does not pull the scroll down", () => {
    const w = world(700);
    expect(w.bTop()).toBe(512);
    run();
    w.grow(100);
    run();
    expect(w.el.scrollTop).toBe(600);
  });
  it("a card a few pixels below the foot also stays", () => {
    const w = world(695);
    expect(w.bTop()).toBe(507);
    run();
    w.grow(100);
    run();
    expect(w.el.scrollTop).toBe(600);
  });
  it("a card already in view is still the anchor and the scroll carries the growth", () => {
    const w = world(650);
    expect(w.bTop()).toBe(462);
    run();
    w.grow(100);
    run();
    expect(w.el.scrollTop).toBe(700);
  });
});
