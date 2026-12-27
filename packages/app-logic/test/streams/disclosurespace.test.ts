/** @vitest-environment jsdom */
/**
 * A letter's disclosure is not a button element: Space on its summary or the span inside it is the
 * browser's own opening of it, not a scroll gesture. Space on plain letter content stays a hand.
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

/** A closed disclosure and a plain paragraph, as a letter's own document holds them. */
const LETTER = "<details><summary><span>More</span></summary>Text</details><p>Plain</p>";
let stop: (() => void) | null = null;
let el: HTMLElement | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  el?.remove();
  el = null;
});

/** A connected letter frame inside the stream, watched by a read rule. */
function wire() {
  el = document.createElement("div");
  const frame = document.createElement("iframe");
  el.append(frame);
  document.body.append(el);
  frame.contentDocument?.body.insertAdjacentHTML("afterbegin", LETTER);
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
    () => (hands.count += 1),
  );
  stop = keys.stop;
  const doc = frame.contentDocument!;
  return {
    summary: doc.querySelector("summary")!,
    word: doc.querySelector("span")!,
    paragraph: doc.querySelector("p")!,
    hands,
    read,
  };
}
function press(target: Element): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe("Space on a letter's disclosure", () => {
  it("counts no hand and reads nothing on the summary", () => {
    const { summary, hands, read } = wire();

    const event = press(summary);

    expect(hands.count).toBe(0);
    expect(read).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("counts no hand and reads nothing on the summary's own span", () => {
    const { word, hands, read } = wire();

    const event = press(word);

    expect(hands.count).toBe(0);
    expect(read).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("still counts one hand and reads what stands in view on plain content", () => {
    const { paragraph, hands, read } = wire();

    const event = press(paragraph);

    expect(hands.count).toBe(1);
    expect(read).toEqual(["a"]);
    expect(event.defaultPrevented).toBe(false);
  });
});
