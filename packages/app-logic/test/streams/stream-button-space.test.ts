/** @vitest-environment jsdom */
/**
 * A press on a button inside the stream is not a scroll gesture: a Space keydown on the button
 * or its inner span records no hand, counts no hand and calls no flight, and stays uncancelled
 * so the button still activates. Space on plain stream content is still a hand.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { listenToKeys } from "../../src/streams/stream-input.js";
import type { StreamReadRule } from "../../src/streams/stream-read-types.js";

const AT = 1_000;

function ruleStub(): StreamReadRule {
  return {
    enter: vi.fn(),
    selectionChanged: vi.fn(),
    preview: vi.fn(),
    holdsEntered: vi.fn(() => false),
    scrollKey: vi.fn(),
    appMoved: vi.fn(),
    hand: vi.fn(),
    touchDown: vi.fn(),
    touchUp: vi.fn(),
    look: vi.fn(() => []),
    still: vi.fn(() => []),
    band: vi.fn(() => []),
    settled: vi.fn(),
    rest: vi.fn(() => []),
    previewDwell: vi.fn(() => []),
    previewDue: null,
    keepUnread: vi.fn(),
    keptUnread: vi.fn(() => false),
    shown: vi.fn(() => false),
    read: vi.fn(() => false),
    driven: false,
    handDrove: false,
  };
}

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.body.innerHTML = "";
});

function fixture() {
  const el = document.createElement("div");
  const button = document.createElement("button");
  const inner = document.createElement("span");
  button.append(inner);
  const paragraph = document.createElement("p");
  paragraph.textContent = "a letter's first line";
  el.append(button, paragraph);
  document.body.append(el);
  return { el, button, inner, paragraph };
}

function wire(rule: StreamReadRule, el: HTMLElement) {
  const startFlight = vi.fn();
  const streamStill = vi.fn();
  const onWheel = vi.fn();
  const onEnter = vi.fn();
  const countHand = vi.fn();
  const keys = listenToKeys(el, rule, () => AT, startFlight, streamStill, onWheel, onEnter, countHand);
  stop = keys.stop;
  return { rule, startFlight, streamStill, onWheel, onEnter, countHand };
}

function spaceOn(target: Element): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("a Space press on a button inside the stream", () => {
  it("records no hand on the button or its inner span", () => {
    const rule = ruleStub();
    const { el, button, inner } = fixture();
    const { countHand, streamStill, startFlight } = wire(rule, el);

    const onButton = spaceOn(button);
    const onInner = spaceOn(inner);

    expect(countHand).not.toHaveBeenCalled();
    expect(rule.hand).not.toHaveBeenCalled();
    expect(rule.scrollKey).not.toHaveBeenCalled();
    expect(streamStill).not.toHaveBeenCalled();
    expect(startFlight).not.toHaveBeenCalled();
    expect(onButton.defaultPrevented).toBe(false);
    expect(onInner.defaultPrevented).toBe(false);
  });

  it("still records a hand for Space and PageDown on plain content, and nothing after stop", () => {
    const rule = ruleStub();
    const { el, button, paragraph } = fixture();
    const { countHand, streamStill } = wire(rule, el);

    spaceOn(paragraph);
    expect(countHand).toHaveBeenCalledTimes(1);
    expect(rule.hand).toHaveBeenCalledWith("key", AT);
    expect(streamStill).toHaveBeenCalledWith("key");

    countHand.mockClear();
    const pageDown = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
    paragraph.dispatchEvent(pageDown);
    expect(countHand).toHaveBeenCalledTimes(1);
    expect(rule.hand).toHaveBeenLastCalledWith("key", AT);
    expect(streamStill).toHaveBeenLastCalledWith("key");

    stop?.();

    spaceOn(button);
    spaceOn(paragraph);
    expect(countHand).toHaveBeenCalledTimes(1);
    expect(rule.hand).toHaveBeenCalledTimes(2);
  });
});
