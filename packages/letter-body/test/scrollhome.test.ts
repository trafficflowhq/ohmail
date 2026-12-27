/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { fitDarkPaint, releaseDarkPaint } from "../src/dark-paint.js";

// A tall dark letter in a short port: the pacing of a burst is the only thing that moves it, and
// jsdom does no layout, so every measure the pacing reads is written by hand.
let stop: (() => void) | undefined;

function world() {
  document.documentElement.setAttribute("data-webkit-gtk", "");
  const port = document.createElement("div");
  const frame = document.createElement("iframe");
  port.append(frame);
  document.body.append(port);
  let top = 0;
  Object.defineProperty(port, "scrollTop", {
    get: () => top,
    set: (next: number) => void (top = next),
  });
  Object.defineProperty(port, "clientHeight", { value: 600 });
  Object.defineProperty(port, "scrollHeight", { value: 18000 });
  const doc = frame.contentDocument!;
  // jsdom's window does not carry the element it came from, and the fit looks for it there.
  Object.defineProperty(doc.defaultView, "frameElement", { value: frame });
  doc.documentElement.setAttribute("data-ohmail-dark", "");
  Object.defineProperty(doc.body, "offsetWidth", { value: 1000 });
  Object.defineProperty(doc.body, "offsetHeight", { value: 18000 });
  vi.spyOn(doc.defaultView!, "getComputedStyle").mockReturnValue({
    backgroundImage: "none",
    outlineStyle: "none",
    getPropertyValue: () => "",
  } as unknown as CSSStyleDeclaration);
  // One snapshot per tick: what a tick queues waits for the next one.
  const queued = new Map<number, FrameRequestCallback>();
  let serial = 0;
  let tick = 0;
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    const id = ++serial;
    queued.set(id, run);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => void queued.delete(id));
  fitDarkPaint(doc, () => [port]);
  stop = () => releaseDarkPaint(doc);
  return {
    queued,
    top: () => top,
    wheel(deltaY: number) {
      frame.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
    },
    move: (px: number) => void (top = px),
    drain(times = 1) {
      for (let i = 0; i < times; i++) {
        const due = [...queued.values()];
        queued.clear();
        for (const run of due) run(++tick);
      }
    },
  };
}

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-webkit-gtk");
});

it("keeps what a burst of its own started, a half-screen per tick, to the whole wheel distance", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain(4);
  expect(pane.top()).toBe(1200);
  expect(pane.queued.size).toBe(0);
});

it("leaves the letter where a scroll of its own put it, and drops the burst left behind", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain();
  expect(pane.top()).toBe(300);
  pane.move(0);
  pane.drain(3);
  expect(pane.top()).toBe(0);
  expect(pane.queued.size).toBe(0);
});

it("measures the burst that follows such a scroll from where the letter now is", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain();
  expect(pane.top()).toBe(300);
  pane.move(0);
  pane.wheel(250);
  pane.drain(3);
  expect(pane.top()).toBe(250);
});