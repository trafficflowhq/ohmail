/** @vitest-environment jsdom */
/**
 * After a press inside the stream, focus moving to a button outside it withdraws the claim to a
 * free PageDown: later keys on the body count no hand and read nothing.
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
    (by) => read.push(...rule.still(LOOK, by)),
    () => {},
    () => {},
    () => {
      hands.count += 1;
    },
  );
  stop = keys.stop;
  return { paragraph, hands, read, rule };
}

function pressHere(target: Element): void {
  target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
}

function keyOnBody(key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

describe("a button outside the stream that came and went", () => {
  it("leaves a key on the body without a hand and without a read", () => {
    const { paragraph, hands, read, rule } = wire();
    pressHere(paragraph);
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    button.remove();
    expect(document.activeElement).toBe(document.body);
    const event = keyOnBody("PageDown");
    expect(hands.count).toBe(0);
    expect(read).toEqual([]);
    expect(rule.handDrove).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it("still counts one hand and reads the top card when focus never left", () => {
    const { paragraph, hands, read } = wire();
    pressHere(paragraph);
    const event = keyOnBody("PageDown");
    expect(hands.count).toBe(1);
    expect(read).toEqual(["a"]);
    expect(event.defaultPrevented).toBe(false);
  });
});
