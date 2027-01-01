/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { watchKeyboardRoom } from "../../src/frame/keyboard-room.js";
import type { KeyboardReading, Signal } from "../../src/host/signals.js";

const cover = (root: HTMLElement) => root.style.getPropertyValue("--fr-keyboard-cover");
const keysUp = (root: HTMLElement) => root.hasAttribute("data-keys-up");

/** A fresh iframe window: 390 wide and 844 tall, no visual viewport, one saved animation frame at a time. */
function world() {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const win = frame.contentWindow!;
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

describe("the keyboard's room keeps one reference height", () => {
  it("charges the whole keys in one step and the whole keys again when the window grows back", () => {
    const w = world();
    w.raise(344);
    w.resize(390, 844);
    expect(cover(w.root)).toBe("344px");
    w.resize(430, 500);
    expect(cover(w.root)).toBe("0px");
    w.resize(430, 844);
    expect(cover(w.root)).toBe("344px");
    expect(keysUp(w.root)).toBe(true);
    w.raise(0);
    w.resize(430, 844);
    expect(cover(w.root)).toBe("");
    expect(keysUp(w.root)).toBe(false);
    w.stop();
  });

  it("charges the whole keys when the height then the width shrink in separate frames", () => {
    const w = world();
    w.raise(344);
    w.resize(390, 844);
    expect(cover(w.root)).toBe("344px");
    w.resize(390, 500);
    expect(cover(w.root)).toBe("0px");
    w.resize(430, 500);
    expect(cover(w.root)).toBe("0px");
    w.resize(430, 844);
    expect(cover(w.root)).toBe("344px");
    expect(keysUp(w.root)).toBe(true);
    w.stop();
  });
});
