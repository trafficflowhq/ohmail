/** A card that fills the scrollport is its own anchor: growth below the reader must not move the scroll, a shift above it must carry it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { attachHold } from "../../src/streams/stream-scroll-hold.js";
vi.mock("../../src/geometry/index.js", () => ({
  cssRect: (el: Element): DOMRect => (el as HTMLElement).getBoundingClientRect(),
}));

let elapsed = 0;
let frame: (() => void) | null = null;
let stop: (() => void) | null = null;
/** A scroller of 0..500 at scroll 600; card a of height 1200 at content y `y`, optional card b directly after a. */
function world(withB: boolean) {
  let y = 400;
  let h = 1200;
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
  const a = card(() => rect(y - top, h));
  const b = card(() => rect(y + h - top, 200));
  const cards: HTMLElement[] = withB ? [a, b] : [a];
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
    grow: (extra: number) => (h += extra),
    moveTo: (next: number) => (y = next),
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
describe("a card filling the scrollport is its own anchor", () => {
  it("growth below the reader leaves the scroll where it is", () => {
    const w = world(true);
    run();
    w.grow(250);
    run();
    expect(w.el.scrollTop).toBe(600);
  });
  it("a shift of the last card down carries the scroll along", () => {
    const w = world(false);
    run();
    w.moveTo(650);
    run();
    expect(w.el.scrollTop).toBe(850);
  });
  it("the end of the last card, with the footer below it, is carried along too", () => {
    const w = world(false);
    w.el.scrollTop = 1300;
    run();
    w.moveTo(600);
    run();
    expect(w.el.scrollTop).toBe(1500);
  });
  it("the same shift still carries the scroll with a card after it", () => {
    const w = world(true);
    run();
    w.moveTo(650);
    run();
    expect(w.el.scrollTop).toBe(850);
  });
});
