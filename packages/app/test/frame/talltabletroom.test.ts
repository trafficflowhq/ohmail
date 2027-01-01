/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { watchKeyboardRoom } from "../../src/frame/keyboard-room.js";
import type { KeyboardReading, Signal } from "../../src/host/signals.js";

const cover = (root: HTMLElement) => root.style.getPropertyValue("--fr-keyboard-cover");

/** A fresh iframe window: 800 wide, no visual viewport, one saved animation frame at a time. */
function world() {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
  const doc = frame.contentDocument!;
  const size = (name: string, value: number) =>
    Object.defineProperty(win, name, { configurable: true, writable: true, value });
  size("innerWidth", 800);
  size("innerHeight", 500);
  const queued: FrameRequestCallback[] = [];
  Object.defineProperty(win, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: (draw: FrameRequestCallback) => {
      queued.push(draw);
      return 1;
    },
  });
  let native = 0;
  const keyboard: Signal<KeyboardReading | null> = {
    read: () => ({ height: native }),
    subscribe: () => () => undefined,
  };
  const input = doc.createElement("input");
  doc.body.appendChild(input);
  const root = doc.documentElement;
  const stop = watchKeyboardRoom(root, keyboard);
  input.focus();
  return {
    root,
    raise: (height: number) => {
      native = height;
    },
    resize: (width: number, height: number) => {
      size("innerWidth", width);
      size("innerHeight", height);
      win.dispatchEvent(new win.Event("resize"));
      for (const draw of queued.splice(0)) draw(0);
    },
    stop: () => {
      stop();
      frame.remove();
    },
  };
}

describe("a tablet window that grew gives the search field its room back", () => {
  it("drops the leftover cover once the window grew and the keys came back", () => {
    const w = world();
    try {
      w.resize(800, 900);
      w.raise(300);
      w.resize(800, 600);
      expect(w.root.hasAttribute("data-keys-up")).toBe(true);
      expect(cover(w.root)).toBe("0px");
      w.resize(800, 900);
      expect(cover(w.root)).toBe("300px");
    } finally {
      w.stop();
    }
  });
});
