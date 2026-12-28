/** When a neighbor card collapses to an empty box, the visible reader stays put, and growth above it carries the scroll. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamScrollCore } from "../../src/streams/stream-scroll-core.js";
import { attachHold } from "../../src/streams/stream-scroll-hold.js";
vi.mock("../../src/geometry/index.js", () => ({
  cssRect: (el: Element): DOMRect => (el as HTMLElement).getBoundingClientRect(),
}));
let elapsed = 0;
let frame: (() => void) | null = null;
let stop: (() => void) | null = null;
type Box = { top: number; height: number };
/** A scroller of 0..500 at scroll 600; the two cards read their box from the given objects, so the test can move them. */
function world(a: Box, b: Box) {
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
  const card = (box: Box): HTMLElement => {
    const c = new EventTarget();
    Object.defineProperty(c, "getBoundingClientRect", { value: () => rect(box.top, box.height) });
    Object.defineProperty(c, "classList", { value: { contains: () => false } });
    return c as unknown as HTMLElement;
  };
  const aEl = card(a);
  const bEl = card(b);
  const cards = [aEl, bEl];
  const core = {
    inputs: {},
    holdRaf: 0,
    holdAt: null,
    holdAcc: 0,
    jump: null,
    toggledFn: () => {},
    all: () => cards,
    one: (_el: unknown, sid: string) => (sid === "a" ? aEl : bEl),
    idOf: (c: Element) => (c === aEl ? "a" : "b"),
    own: (scroll: () => void): void => scroll(),
  } as unknown as StreamScrollCore;
  stop = attachHold(core, el as unknown as HTMLElement);
  return { core, el: el as unknown as HTMLElement };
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
describe("a collapsing neighbor keeps the visible place", () => {
  it("a card that mounts with an empty box does not drag the reader to its top", () => {
    // Card a at content y 680 height 100, card b at content y 800 height 200, reader at scroll 600.
    const a: Box = { top: 80, height: 100 };
    const b: Box = { top: 200, height: 200 };
    const { core, el } = world(a, b);
    run();
    a.top = 0;
    a.height = 0;
    run();
    expect(el.scrollTop).toBe(600);
    expect(core.holdAt?.sid).toBe("b");
    expect(core.holdAcc).toBe(0);
  });
  it("growth above the visible card carries the scroll while the collapsed one is out of the way", () => {
    const a: Box = { top: 0, height: 0 };
    const b: Box = { top: 200, height: 200 };
    const { el } = world(a, b);
    run();
    b.top = 250; // moved from content y 800 to 850 under the reader's scroll
    run();
    expect(el.scrollTop).toBe(650);
  });
  it("control: with both cards shown, moving the first carries the same growth", () => {
    const a: Box = { top: 80, height: 100 };
    const b: Box = { top: 200, height: 200 };
    const { el } = world(a, b);
    run();
    a.top = 130;
    run();
    expect(el.scrollTop).toBe(650);
  });
});
