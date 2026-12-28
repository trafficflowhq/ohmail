/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { fitDarkPaint, releaseDarkPaint } from "../src/dark-paint.js";

// The port can shrink under a burst; the pacing must respect the smaller range, not the old one.
let stop: (() => void) | undefined;

function world() {
  document.documentElement.setAttribute("data-webkit-gtk", "");
  const port = document.createElement("div");
  const frame = document.createElement("iframe");
  port.append(frame);
  document.body.append(port);
  let top = 0;
  let tall = 18000;
  Object.defineProperty(port, "scrollTop", {
    get: () => top,
    // A browser clamps writes to the range the port can still show.
    set: (next: number) => void (top = Math.min(Math.max(0, next), Math.max(0, tall - 600))),
  });
  Object.defineProperty(port, "clientHeight", { value: 600 });
  Object.defineProperty(port, "scrollHeight", { get: () => tall });
  const doc = frame.contentDocument!;
  Object.defineProperty(doc.defaultView, "frameElement", { value: frame });
  doc.documentElement.setAttribute("data-ohmail-dark", "");
  Object.defineProperty(doc.body, "offsetWidth", { value: 1000 });
  Object.defineProperty(doc.body, "offsetHeight", { value: 18000 });
  vi.spyOn(doc.defaultView!, "getComputedStyle").mockReturnValue({
    backgroundImage: "none",
    outlineStyle: "none",
    getPropertyValue: () => "",
  } as unknown as CSSStyleDeclaration);
  const queued = new Map<number, FrameRequestCallback>();
  let serial = 0;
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
    resize(px: number) {
      tall = px;
    },
    wheel(deltaY: number) {
      frame.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
    },
    drain(times = 1) {
      for (let i = 0; i < times; i++) {
        const due = [...queued.values()];
        queued.clear();
        for (const run of due) run(1);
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

it("keeps a reverse stroke usable after the port shrinks under the burst", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain();
  expect(pane.top()).toBe(300);
  pane.resize(900);
  pane.wheel(-250);
  pane.drain();
  expect(pane.top()).toBe(50);
  expect(pane.queued.size).toBe(0);
});

it("ends the queued frame when a shrink leaves no room for the burst left behind", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain();
  expect(pane.top()).toBe(300);
  pane.resize(900);
  pane.drain();
  expect(pane.top()).toBe(300);
  expect(pane.queued.size).toBe(0);
});

it("walks a burst of its own to the whole distance while the port is tall", () => {
  const pane = world();
  pane.wheel(1200);
  pane.drain(4);
  expect(pane.top()).toBe(1200);
  expect(pane.queued.size).toBe(0);
});