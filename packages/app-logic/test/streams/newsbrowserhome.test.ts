/** @vitest-environment jsdom */
/* Alt+Home and Alt+End are the browser's own shortcuts: a paragraph counts no hand,
 * starts no flight and drives nothing. Plain Home and Ctrl+ArrowDown stay end jumps. */
import { describe, expect, it, vi } from "vitest";
import { listenToKeys } from "../../src/streams/stream-input.js";
import { createStreamReadRule } from "../../src/streams/read-rule.js";

const AT = 1_000;

function wire() {
  const el = document.createElement("div");
  const paragraph = document.createElement("p");
  el.append(paragraph);
  document.body.append(el);
  const rule = createStreamReadRule();
  const startFlight = vi.fn();
  const countHand = vi.fn();
  const keys = listenToKeys(
    el,
    rule,
    () => AT,
    startFlight,
    () => {},
    () => {},
    () => {},
    countHand,
  );
  return { el, paragraph, rule, startFlight, countHand, stop: keys.stop };
}

function press(target: Element, key: string, altKey = false, ctrlKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, altKey, ctrlKey, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("Alt with an end jump on a paragraph", () => {
  it("counts no hand and drives nothing for Alt+Home", () => {
    const { el, paragraph, rule, startFlight, countHand, stop } = wire();
    try {
      const event = press(paragraph, "Home", true);

      expect(countHand).toHaveBeenCalledTimes(0);
      expect(startFlight).toHaveBeenCalledTimes(0);
      expect(rule.handDrove).toBe(false);
      expect(rule.driven).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      stop();
      el.remove();
    }
  });

  it("counts no hand and drives nothing for Alt+End", () => {
    const { el, paragraph, rule, startFlight, countHand, stop } = wire();
    try {
      const event = press(paragraph, "End", true);

      expect(countHand).toHaveBeenCalledTimes(0);
      expect(startFlight).toHaveBeenCalledTimes(0);
      expect(rule.handDrove).toBe(false);
      expect(rule.driven).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      stop();
      el.remove();
    }
  });

  it("still counts one hand and flies for plain Home", () => {
    const { el, paragraph, rule, startFlight, countHand, stop } = wire();
    try {
      press(paragraph, "Home");

      expect(countHand).toHaveBeenCalledTimes(1);
      expect(startFlight).toHaveBeenCalledTimes(1);
      expect(startFlight).toHaveBeenCalledWith(false);
      expect(rule.handDrove).toBe(true);
    } finally {
      stop();
      el.remove();
    }
  });

  it("still counts one hand and flies for Ctrl+ArrowDown", () => {
    const { el, paragraph, rule, startFlight, countHand, stop } = wire();
    try {
      press(paragraph, "ArrowDown", false, true);

      expect(countHand).toHaveBeenCalledTimes(1);
      expect(startFlight).toHaveBeenCalledTimes(1);
      expect(startFlight).toHaveBeenCalledWith(false);
      expect(rule.handDrove).toBe(true);
    } finally {
      stop();
      el.remove();
    }
  });
});
