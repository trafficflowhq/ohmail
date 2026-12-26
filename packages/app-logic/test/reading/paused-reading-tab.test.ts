/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createThreadRead } from "@ohmail/client-engine";
import { createThreadReadDom } from "../../src/reading/reader-seen.js";

/**
 * THE CLOCK STOPS WITH THE TAB. A look while the tab is hidden must cancel the dwell in the moment of
 * the change, not one frame later, and the dwell only starts over from the tab's return.
 */
type Box = { top: number; bottom: number };
function boxed(el: Element, box: Box): void {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({
      ...box,
      left: 0,
      right: 600,
      width: 600,
      height: box.bottom - box.top,
      x: 0,
      y: box.top,
      toJSON: () => ({}),
    }) as DOMRect;
}

describe("a tab that disappears between frames", () => {
  it("hiding cancels the dwell at once; the letter reads only after a whole stay back", () => {
    let t = 0;
    let shown = true;
    const scroller = document.createElement("div");
    boxed(scroller, { top: 0, bottom: 400 });
    Object.defineProperty(scroller, "clientHeight", { value: 400 });
    const article = document.createElement("article");
    article.dataset.convId = "a";
    article.setAttribute("data-unseen", "");
    article.setAttribute("data-body-ready", "");
    boxed(article, { top: 0, bottom: 100 });
    const from = document.createElement("div");
    from.className = "msg-from";
    boxed(from, { top: 0, bottom: 100 });
    const body = document.createElement("div");
    body.className = "msg-body";
    boxed(body, { top: 0, bottom: 100 });
    article.append(from, body);
    scroller.appendChild(article);
    document.body.appendChild(scroller);

    const record = createThreadRead();
    const onRead = vi.fn();
    let queued: (() => void) | null = null;
    const dom = createThreadReadDom({
      scroller,
      record,
      onRead,
      onEnter: () => {},
      now: () => t,
      visible: () => shown,
      documentFocused: () => true,
      frame: (run) => {
        queued = run;
        return () => {};
      },
      after: () => () => {},
    });
    const flush = (): void => {
      while (queued !== null) {
        const run = queued;
        queued = null;
        run();
      }
    };
    try {
      record.enter(0);
      dom.poke();
      flush();
      expect(record.due).toBe(700);

      t = 200;
      shown = false;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(record.due).toBe(null);

      t = 900;
      shown = true;
      document.dispatchEvent(new Event("visibilitychange"));
      flush();
      expect(onRead).not.toHaveBeenCalled();
      // The stay starts over at 900, due at 1600.
      expect(record.due).toBe(1600);

      t = 1600;
      dom.poke();
      flush();
      expect(onRead).toHaveBeenCalledTimes(1);
      expect(onRead).toHaveBeenCalledWith(["a"]);
    } finally {
      dom.dispose();
    }
  });
});
