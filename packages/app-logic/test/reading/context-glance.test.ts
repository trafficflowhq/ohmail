/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createThreadRead } from "@ohmail/client-engine";
import { createThreadReadDom } from "../../src/reading/reader-seen.js";

type Box = { top: number; bottom: number };
function boxed(el: Element, box: Box): void {
  const shape = { ...box, left: 0, right: 600, width: 600, height: box.bottom - box.top, x: 0, y: box.top };
  (el as HTMLElement).getBoundingClientRect = () => ({ ...shape, toJSON: () => ({}) }) as DOMRect;
}

/** One press on the preview body at time zero; a look again at 701; then the rest's due moment. */
function press(button: number): {
  onEnter: ReturnType<typeof vi.fn>;
  onRead: ReturnType<typeof vi.fn>;
  onRest: ReturnType<typeof vi.fn>;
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
  const onRest = vi.fn();
  let queued: (() => void) | null = null;
  const flush = (): void => {
    while (queued !== null) {
      const run = queued;
      queued = null;
      run();
    }
  };
  vi.useFakeTimers();
  const dom = createThreadReadDom({
    scroller,
    record,
    onRead,
    onEnter,
    onRest,
    restMs: 1000,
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
    const e = new MouseEvent("pointerdown", { button, bubbles: true, cancelable: true });
    body.dispatchEvent(e);
    flush();
    t = 701;
    dom.poke();
    flush();
    vi.advanceTimersByTime(1001);
    return { onEnter, onRead, onRest, prevented: e.defaultPrevented };
  } finally {
    dom.dispose();
    scroller.remove();
    vi.useRealTimers();
  }
}

describe("the context press", () => {
  it("a right and a middle press enter nothing, read nothing and end the rest", () => {
    for (const button of [2, 1]) {
      const r = press(button);
      expect(r.onEnter).not.toHaveBeenCalled();
      expect(r.onRead).not.toHaveBeenCalled();
      expect(r.onRest).not.toHaveBeenCalled();
      expect(r.prevented).toBe(false);
    }
  });

  it("a primary press still enters once and reads the preview once", () => {
    const r = press(0);
    expect(r.onEnter).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledWith(["a"]);
  });
});
