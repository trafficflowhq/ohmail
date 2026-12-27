/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createThreadRead } from "@ohmail/client-engine";
import { createThreadReadDom } from "../../src/reading/reader-seen.js";

/**
 * Zoom is not reading: a Ctrl wheel and a sideways wheel over an unentered conversation enter nothing
 * and read nothing; an ordinary vertical wheel is a hand, as ever.
 */
type Box = { top: number; bottom: number };
function boxed(el: Element, box: Box): void {
  const shape = { ...box, left: 0, right: 600, width: 600, height: box.bottom - box.top, x: 0, y: box.top };
  (el as HTMLElement).getBoundingClientRect = () => ({ ...shape, toJSON: () => ({}) }) as DOMRect;
}

/** One wheel at time zero on a fresh unentered conversation; a look again at 701. */
function glance(init: WheelEventInit): {
  onEnter: ReturnType<typeof vi.fn>;
  onRead: ReturnType<typeof vi.fn>;
  prevented: boolean;
} {
  let t = 0;
  const scroller = document.createElement("div");
  boxed(scroller, { top: 0, bottom: 400 });
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  const article = document.createElement("article");
  article.dataset.convId = "a";
  article.setAttribute("data-unseen", "");
  article.setAttribute("data-body-ready", "");
  const from = document.createElement("div");
  from.className = "msg-from";
  const body = document.createElement("div");
  body.className = "msg-body";
  for (const el of [article, from, body]) boxed(el, { top: 0, bottom: 100 });
  article.append(from, body);
  scroller.append(article);
  document.body.append(scroller);

  const record = createThreadRead();
  const onEnter = vi.fn(() => record.enter(t));
  const onRead = vi.fn();
  let queued: (() => void) | null = null;
  const flush = (): void => {
    while (queued !== null) {
      const run = queued;
      queued = null;
      run();
    }
  };
  const dom = createThreadReadDom({
    scroller,
    record,
    onRead,
    onEnter,
    now: () => t,
    visible: () => true,
    documentFocused: () => true,
    frame: (run) => {
      queued = run;
      return () => {};
    },
    after: () => () => {},
  });
  try {
    flush();
    const e = new WheelEvent("wheel", { ...init, cancelable: true, bubbles: true });
    scroller.dispatchEvent(e);
    flush();
    t = 701;
    dom.poke();
    flush();
    return { onEnter, onRead, prevented: e.defaultPrevented };
  } finally {
    dom.dispose();
    scroller.remove();
  }
}

describe("the wheel glance", () => {
  it("a zoom wheel and a sideways wheel enter nothing and read nothing", () => {
    const gestures: WheelEventInit[] = [
      { ctrlKey: true, deltaY: 20 },
      { deltaX: 12, deltaY: 0 },
    ];
    for (const init of gestures) {
      const r = glance(init);
      expect(r.onEnter).not.toHaveBeenCalled();
      expect(r.onRead).not.toHaveBeenCalled();
      expect(r.prevented).toBe(false);
    }
  });

  it("an ordinary vertical wheel enters once and reads once", () => {
    const r = glance({ deltaY: 20 });
    expect(r.onEnter).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledWith(["a"]);
    expect(r.prevented).toBe(false);
  });
});
