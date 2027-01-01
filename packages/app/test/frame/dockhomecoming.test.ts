/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { watchKeyboardRoom } from "../../src/frame/keyboard-room.js";
import type { KeyboardReading, Signal } from "../../src/host/signals.js";

const cover = (root: HTMLElement) => root.style.getPropertyValue("--fr-keyboard-cover");
const keysUp = (root: HTMLElement) => root.hasAttribute("data-keys-up");

/** A fresh iframe window: 390 by 844, a visual viewport 500 tall, one saved animation frame at a time. */
function world() {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const win = frame.contentWindow as Window & typeof globalThis;
  const doc = frame.contentDocument!;
  const size = (name: string, value: number) =>
    Object.defineProperty(win, name, { configurable: true, writable: true, value });
  size("innerWidth", 390);
  size("innerHeight", 844);
  const queued: FrameRequestCallback[] = [];
  Object.defineProperty(win, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: (draw: FrameRequestCallback) => {
      queued.push(draw);
      return 1;
    },
  });
  const visual = new win.EventTarget();
  Object.defineProperties(visual, {
    height: { configurable: true, writable: true, value: 500 },
    scale: { value: 1 },
    offsetTop: { value: 0 },
  });
  Object.defineProperty(win, "visualViewport", { configurable: true, writable: true, value: visual });
  const keyboard: Signal<KeyboardReading | null> = {
    read: () => null,
    subscribe: () => () => undefined,
  };
  const input = doc.createElement("input");
  doc.body.appendChild(input);
  input.focus();
  const root = doc.documentElement;
  const stop = watchKeyboardRoom(root, keyboard);
  return {
    root,
    restore: (height: number, persisted: boolean) => {
      visual.height = height;
      win.dispatchEvent(new win.PageTransitionEvent("pageshow", { persisted }));
      for (const draw of queued.splice(0)) draw(0);
    },
    stop: () => {
      stop();
      frame.remove();
    },
  };
}

describe("a restored page finds the room the keys left", () => {
  it("a restored page without a resize stops charging the room once the keys are gone", () => {
    const w = world();
    expect(cover(w.root)).toBe("344px");
    expect(keysUp(w.root)).toBe(true);
    w.restore(844, true);
    expect(cover(w.root)).toBe("");
    expect(keysUp(w.root)).toBe(false);
    w.stop();
  });

  it("a restored page charges the room the keys still take, and nothing re-runs after the stop", () => {
    const w = world();
    w.restore(510, true);
    expect(cover(w.root)).toBe("334px");
    expect(keysUp(w.root)).toBe(true);
    w.restore(844, false);
    expect(cover(w.root)).toBe("334px");
    w.stop();
    w.restore(510, true);
    expect(cover(w.root)).toBe("");
    expect(keysUp(w.root)).toBe(false);
  });
});
