/** @vitest-environment jsdom */
/**
 * Two automatic writes at the same offset before one scroll event are still our own scroll:
 * a no-op run keeps the outstanding offset, so the late event is not read as a hand scroll.
 */
import { describe, expect, it } from "vitest";
import { ownStreamScroll } from "../../src/streams/stream-scroll-input.js";

describe("ownStreamScroll", () => {
  it("keeps the outstanding offset across a second write at the same place", () => {
    const el = document.createElement("div");
    const own = ownStreamScroll(el);
    own.run(() => {
      el.scrollTop = 140;
    });
    own.run(() => {
      el.scrollTop = 140;
    });
    expect(own.heard()).toBe(true);
    expect(own.heard()).toBe(false);
  });

  it("replaces the outstanding offset when the second write moves elsewhere", () => {
    const el = document.createElement("div");
    const own = ownStreamScroll(el);
    own.run(() => {
      el.scrollTop = 140;
    });
    own.run(() => {
      el.scrollTop = 180;
    });
    expect(own.heard()).toBe(true);
    expect(own.heard()).toBe(false);
  });

  it("a lone run that changes nothing is heard as no one's scroll", () => {
    const el = document.createElement("div");
    const own = ownStreamScroll(el);
    own.run(() => {
      /* writes nothing */
    });
    expect(own.heard()).toBe(false);
  });

  it("drops the outstanding offset when a hand change moved the scroller elsewhere", () => {
    const el = document.createElement("div");
    const own = ownStreamScroll(el);
    own.run(() => {
      el.scrollTop = 140;
    });
    el.scrollTop = 180;
    own.run(() => {
      /* writes nothing */
    });
    expect(own.heard()).toBe(false);
  });

  it("a sync event inside a changing run is heard inside and not after", () => {
    const el = document.createElement("div");
    const own = ownStreamScroll(el);
    let inside = false;
    own.run(() => {
      el.scrollTop = 140;
      inside = own.heard();
    });
    expect(inside).toBe(true);
    expect(own.heard()).toBe(false);
  });
});
