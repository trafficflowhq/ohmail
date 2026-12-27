/** @vitest-environment jsdom */
/** A queued band report that lands after the watcher stopped must read nothing. */
import { afterEach, describe, expect, it } from "vitest";
import { createStreamReadRule, type StreamLook } from "../../src/streams/read-rule.js";
import { watchStreamBand } from "../../src/streams/stream-scroll-input.js";

const look: StreamLook = {
  scrollTop: 0,
  viewHeight: 600,
  scrollHeight: 1200,
  at: 1000,
  items: [{ id: "a", top: 0, height: 140, unread: true, ready: true }],
};

const OriginalObserver = window.IntersectionObserver;

function world() {
  const el = document.createElement("div");
  const card = document.createElement("div");
  card.dataset.streamItem = "";
  el.append(card);
  document.body.append(el);
  let captured: { callback: IntersectionObserverCallback; observer: IntersectionObserver } | null = null;
  class Capturing {
    constructor(callback: IntersectionObserverCallback, _options: IntersectionObserverInit) {
      captured = { callback, observer: this as unknown as IntersectionObserver };
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  window.IntersectionObserver = Capturing as unknown as typeof IntersectionObserver;
  const rule = createStreamReadRule();
  rule.settled(look);
  rule.hand("wheel", 1000);
  const marks: string[] = [];
  const band = watchStreamBand(
    el,
    () => false,
    () => false,
    () => {
      marks.push(...rule.band(look));
    },
  );
  return { el, band, marks, rule, deliver: () => captured?.callback([], captured.observer) };
}

afterEach(() => {
  window.IntersectionObserver = OriginalObserver;
  document.body.replaceChildren();
});

describe("the band watcher after it stopped", () => {
  it("reads nothing when a queued report lands after stop", () => {
    const { band, marks, rule, deliver } = world();
    band.stop();
    deliver();
    expect(marks).toEqual([]);
    expect(rule.read("a")).toBe(false);
  });

  it("reads the card once when the report lands while the watcher runs", () => {
    const { band, marks, deliver } = world();
    deliver();
    expect(marks).toEqual(["a"]);
    band.stop();
  });
});
