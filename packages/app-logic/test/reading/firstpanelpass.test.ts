/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createThreadRead } from "@ohmail/client-engine";
import { createThreadReadDom, panelsOf } from "../../src/reading/reader-seen.js";

function boxed(el: Element, box: { top: number; bottom: number }): void {
  const shape = { ...box, left: 0, right: 600, width: 600, height: box.bottom - box.top, x: 0, y: box.top };
  (el as HTMLElement).getBoundingClientRect = () => ({ ...shape, toJSON: () => ({}) }) as DOMRect;
}

/** A scroller with two ready unread letters; the frame queues the first look, the clock stays at zero. */
function fixture() {
  const scroller = document.createElement("div");
  boxed(scroller, { top: 0, bottom: 400 });
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  const articles = new Map<string, HTMLElement>();
  const bodies = new Set<HTMLElement>();
  const letter = (id: string, top: number, bottom: number): void => {
    const article = document.createElement("article");
    article.dataset.convId = id;
    article.setAttribute("data-unseen", "");
    article.setAttribute("data-body-ready", "");
    const from = document.createElement("div");
    from.className = "msg-from";
    const body = document.createElement("div");
    body.className = "msg-body";
    for (const el of [article, from, body]) boxed(el, { top, bottom });
    article.append(from, body);
    scroller.append(article);
    articles.set(id, article);
    bodies.add(body);
  };
  letter("a", 0, 100);
  letter("b", 120, 220);
  document.body.append(scroller);
  const record = createThreadRead();
  const wanted = panelsOf(scroller);
  const realStyle = window.getComputedStyle.bind(window);
  const seen: Element[] = [];
  vi.spyOn(window, "getComputedStyle").mockImplementation((target, pseudo) => {
    if (bodies.has(target as HTMLElement)) seen.push(target);
    return realStyle(target, pseudo);
  });
  const observe = vi.spyOn(record, "observe");
  let queued: (() => void) | null = null;
  const dom = createThreadReadDom({
    scroller,
    record,
    onRead: vi.fn(),
    onEnter: vi.fn(),
    now: () => 0,
    visible: () => true,
    documentFocused: () => true,
    frame: (run) => {
      queued = run;
      return () => {};
    },
    after: () => () => {},
  });
  return {
    articles,
    observe,
    dom,
    wanted,
    bodyReads: () => seen.length,
    run: () => {
      const run = queued;
      queued = null;
      run?.();
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the first panel pass", () => {
  it("the opening reads no body style until the first frame, then observes the pair", () => {
    const f = fixture();
    expect(f.bodyReads()).toBe(0);
    f.run();
    expect(f.bodyReads()).toBe(2);
    expect(f.observe).toHaveBeenCalledTimes(1);
    expect(f.observe).toHaveBeenCalledWith(f.wanted, { top: 0, bottom: 400 }, new Set(["a", "b"]), 0);
    f.dom.dispose();
  });

  it("a letter that grew before the first look skips that look and observes on the next one", () => {
    const f = fixture();
    boxed(f.articles.get("b")!, { top: 120, bottom: 260 });
    f.run();
    expect(f.observe).not.toHaveBeenCalled();
    f.run();
    expect(f.observe).toHaveBeenCalledTimes(1);
    f.dom.dispose();
  });
});
