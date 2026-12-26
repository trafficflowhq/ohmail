/** @vitest-environment jsdom */
/**
 * Ctrl+PageDown and Ctrl+PageUp are tab turns, not stream scroll gestures: delivered to a
 * paragraph they count no hand and read nothing. Plain paging stays a hand.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listenToKeys } from "../../src/streams/stream-input.js";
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
    (by) => {
      read.push(...rule.still(LOOK, by));
    },
    () => {},
    () => {},
    () => {
      hands.count += 1;
    },
  );
  stop = keys.stop;
  return { paragraph, hands, read };
}

function press(target: Element, key: string, ctrlKey: boolean): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("Ctrl with a page key on a stream that fits", () => {
  it("counts no hand and reads nothing for Ctrl+PageDown and Ctrl+PageUp", () => {
    const { paragraph, hands, read } = wire();

    const down = press(paragraph, "PageDown", true);
    const up = press(paragraph, "PageUp", true);

    expect(hands.count).toBe(0);
    expect(read).toEqual([]);
    expect(down.defaultPrevented).toBe(false);
    expect(up.defaultPrevented).toBe(false);
  });

  it("still counts one hand and reads what stands in view for plain PageDown", () => {
    const { paragraph, hands, read } = wire();

    const event = press(paragraph, "PageDown", false);

    expect(hands.count).toBe(1);
    expect(read).toEqual(["a"]);
    expect(event.defaultPrevented).toBe(false);
  });
});
