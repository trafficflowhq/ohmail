/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { verticalReadingWheel } from "../../src/keys/scroll-keys.js";

const diagonal = (init: WheelEventInit = {}): WheelEvent =>
  new WheelEvent("wheel", { cancelable: true, deltaX: 3, deltaY: 30, ...init });

describe("verticalReadingWheel — the person's own hand only", () => {
  it("a plain diagonal wheel is a reading hand", () => {
    expect(verticalReadingWheel(diagonal())).toBe(true);
  });

  it("a wheel canceled with preventDefault is taken by another control", () => {
    const e = diagonal();
    e.preventDefault();
    expect(verticalReadingWheel(e)).toBe(false);
  });

  it("an Alt wheel is a taken gesture, not a reading hand", () => {
    expect(verticalReadingWheel(diagonal({ altKey: true }))).toBe(false);
  });

  it("a Meta wheel is a taken gesture, not a reading hand", () => {
    expect(verticalReadingWheel(diagonal({ metaKey: true }))).toBe(false);
  });

  it("a Ctrl wheel is the browser's zoom", () => {
    expect(verticalReadingWheel(diagonal({ ctrlKey: true }))).toBe(false);
  });

  it("a Shift wheel is a sideways scroll", () => {
    expect(verticalReadingWheel(diagonal({ shiftKey: true }))).toBe(false);
  });

  it("an upward vertical wheel still counts", () => {
    expect(verticalReadingWheel(diagonal({ deltaX: 0, deltaY: -30 }))).toBe(true);
  });

  it("a wheel with no delta is no scroll", () => {
    expect(verticalReadingWheel(diagonal({ deltaX: 0, deltaY: 0 }))).toBe(false);
  });

  it("every delta mode counts as the person's own scroll", () => {
    for (const deltaMode of [0, 1, 2]) {
      expect(verticalReadingWheel(diagonal({ deltaMode }))).toBe(true);
    }
  });
});
