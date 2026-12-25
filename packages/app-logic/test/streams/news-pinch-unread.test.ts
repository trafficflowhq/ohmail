/** @vitest-environment jsdom */
/** A two-finger spread on a page that fits whole is zoom, not a hand: the cards stay unread. */
import { describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamItemBox, type StreamLook } from "../../src/streams/read-rule.js";
import { listenToTouch } from "../../src/streams/stream-input.js";

/** Two cards of 300 px each in a 600 px view: the stream fits whole. */
const ITEMS: StreamItemBox[] = [
  { id: "i0", top: 0, height: 300, unread: true, ready: true },
  { id: "i1", top: 300, height: 300, unread: true, ready: true },
];
const look: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 600,
  items: ITEMS,
  at: 1000,
};

function world() {
  const el = document.createElement("div");
  const rule = createStreamReadRule();
  const read: string[] = [];
  const stop = listenToTouch(
    el,
    rule,
    () => 1000,
    (by) => read.push(...rule.still(look, by)),
    () => {},
  );
  return { el, rule, read, stop };
}

interface Point {
  clientX: number;
  clientY: number;
}

const point = (y: number): Point => ({ clientX: 100, clientY: y });

function send(el: HTMLElement, type: string, touches: Point[]): void {
  const e = new Event(type);
  Object.assign(e, { touches });
  el.dispatchEvent(e);
}

describe("a two-finger spread on a stream that fits whole", () => {
  it("reads nothing and leaves no hand's mark while the pinch runs", () => {
    const { el, rule, read, stop } = world();
    send(el, "touchstart", [point(200)]);
    send(el, "touchstart", [point(200), point(300)]);
    send(el, "touchmove", [point(160), point(340)]);
    send(el, "touchend", [point(160)]);
    send(el, "touchmove", [point(130)]);
    stop();
    expect(read).toEqual([]);
    expect(rule.handDrove).toBe(false);
  });

  it("reads both cards once a lone finger afterwards carries them", () => {
    const { el, read, stop } = world();
    send(el, "touchstart", [point(200)]);
    send(el, "touchstart", [point(200), point(300)]);
    send(el, "touchmove", [point(160), point(340)]);
    send(el, "touchend", [point(160)]);
    send(el, "touchend", []);
    send(el, "touchstart", [point(200)]);
    send(el, "touchmove", [point(160)]);
    stop();
    expect(read).toEqual(["i0", "i1"]);
  });

  it("goes on as a scroll when the second finger only touched briefly", () => {
    const { el, rule, read, stop } = world();
    send(el, "touchstart", [point(400)]);
    send(el, "touchstart", [point(400), point(300)]);
    send(el, "touchend", [point(400)]);
    send(el, "touchmove", [point(390)]);
    send(el, "touchmove", [point(320)]);
    stop();
    expect(rule.handDrove).toBe(true);
    expect(read).toEqual(["i0", "i1"]);
  });
});
