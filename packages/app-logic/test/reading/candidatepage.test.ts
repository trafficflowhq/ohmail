/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createThreadRead } from "@ohmail/client-engine";
import { createThreadReadDom } from "../../src/reading/reader-seen.js";

/** One PageDown on the pane, then a scroll 20 ms later, then the dwell moment. */
function pageDown(init: KeyboardEventInit & { keyCode?: number }): {
  onEnter: ReturnType<typeof vi.fn>;
  onRead: ReturnType<typeof vi.fn>;
} {
  let t = 0;
  const box = (el: Element, bottom: number): void => {
    const shape = { left: 0, right: 600, width: 600, height: bottom, x: 0, y: 0 };
    (el as HTMLElement).getBoundingClientRect = () =>
      ({ ...shape, top: 0, bottom, toJSON: () => ({}) }) as DOMRect;
  };
  const scroller = document.createElement("div");
  box(scroller, 400);
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  Object.defineProperty(scroller, "scrollHeight", { value: 800 });
  const article = document.createElement("article");
  article.dataset.convId = "a";
  article.setAttribute("data-unseen", "");
  article.setAttribute("data-body-ready", "");
  const from = document.createElement("div");
  from.className = "msg-from";
  const body = document.createElement("div");
  body.className = "msg-body";
  for (const el of [article, from, body]) box(el, 100);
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
  vi.useFakeTimers();
  const dom = createThreadReadDom({
    scroller,
    record,
    onRead,
    onEnter,
    now: () => t,
    visible: () => true,
    documentFocused: () => true,
    frameHovered: () => false,
    frame: (run) => {
      queued = run;
      return () => {};
    },
    after: () => () => {},
  });
  try {
    flush();
    const key = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(key, "keyCode", { value: init.keyCode });
    scroller.dispatchEvent(key);
    t = 20;
    scroller.scrollTop = 10;
    scroller.dispatchEvent(new Event("scroll"));
    flush();
    t = 721;
    dom.poke();
    flush();
    return { onEnter, onRead };
  } finally {
    dom.dispose();
    scroller.remove();
    vi.useRealTimers();
  }
}

describe("a scroll key while the input method owns it", () => {
  it("a composing PageDown enters and reads nothing", () => {
    const r = pageDown({ isComposing: true });
    expect(r.onEnter).not.toHaveBeenCalled();
    expect(r.onRead).not.toHaveBeenCalled();
  });

  it("a PageDown with the legacy composition code enters and reads nothing", () => {
    const r = pageDown({ keyCode: 229 });
    expect(r.onEnter).not.toHaveBeenCalled();
    expect(r.onRead).not.toHaveBeenCalled();
  });

  it("an ordinary PageDown still credits the hand scroll, enters and reads once", () => {
    const r = pageDown({});
    expect(r.onEnter).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledTimes(1);
    expect(r.onRead).toHaveBeenCalledWith(["a"]);
  });
});
