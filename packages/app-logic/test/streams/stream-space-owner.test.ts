/** @vitest-environment jsdom */
/**
 * Space that belongs to an input method — Ctrl with Space, composing, its key code — counts
 * no hand and reads nothing, and its intent is null. Plain Space stays a hand.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listenToKeys, streamKeyIntent } from "../../src/streams/stream-input.js";
import { createStreamReadRule } from "../../src/streams/read-rule.js";
import type { StreamLook } from "../../src/streams/stream-read-types.js";

const AT = 1_000;

/** A stream that fits whole, with one ready unread at the top. */
const LOOK: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 600,
  items: [{ id: "a", top: 0, height: 300, unread: true, ready: true }],
  at: AT,
};

let stop: (() => void) | null = null;
let el: HTMLElement | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  el?.remove();
  el = null;
});

function wire() {
  el = document.createElement("div");
  const paragraph = document.createElement("p");
  el.append(paragraph);
  document.body.append(el);
  const rule = createStreamReadRule();
  const hands = { count: 0 };
  const read: string[] = [];
  const keys = listenToKeys(
    el,
    rule,
    () => AT,
    () => {},
    (by) => read.push(...rule.still(LOOK, by)),
    () => {},
    () => {},
    () => {
      hands.count += 1;
    },
  );
  stop = keys.stop;
  return { paragraph, hands, read };
}

function press(target: Element, key: string, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("Space that belongs to the input method", () => {
  it.each([{ ctrlKey: true }, { isComposing: true }])(
    "counts no hand, reads nothing and stays uncancelled for guarded Space %j",
    (init) => {
      const { paragraph, hands, read } = wire();
      const event = press(paragraph, " ", init);
      expect(hands.count).toBe(0);
      expect(read).toEqual([]);
      expect(streamKeyIntent(event)).toBe(null);
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it("counts no hand and reads nothing for the composing key code", () => {
    const { paragraph, hands, read } = wire();
    const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { get: () => 229 });
    paragraph.dispatchEvent(event);
    expect(hands.count).toBe(0);
    expect(read).toEqual([]);
    expect(streamKeyIntent(event)).toBe(null);
    expect(event.defaultPrevented).toBe(false);
  });

  it("still counts one hand and reads the top card for plain Space", () => {
    const { paragraph, hands, read } = wire();
    const event = press(paragraph, " ", {});
    expect(hands.count).toBe(1);
    expect(read).toEqual(["a"]);
    expect(event.defaultPrevented).toBe(false);
    expect(streamKeyIntent(event)).toBe("page");
  });

  it("classifies Ctrl with an arrow as an end jump", () => {
    const { paragraph } = wire();
    expect(streamKeyIntent(press(paragraph, "ArrowDown", { ctrlKey: true }))).toBe("end");
  });
});
