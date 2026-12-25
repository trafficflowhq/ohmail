/**
 * WHAT THE TYPED STRETCH COVERS WHILE A PERSON TYPES: a combining sign must stay with its letter, and a
 * long typed word must be marked quickly.
 */
import { describe, expect, it } from "vitest";
import { markTyped } from "../../src/base/Overlays/suggestion-mark.js";

describe("suggestion reach keeps a sign with its letter", () => {
  it("leaves a whole combining sign on the typed side", () => {
    const parts = markTyped("a\u{1D165}bc", "a");
    expect(parts.map((part) => part.text).join("")).toBe("a\u{1D165}bc");
    expect(parts.filter((part) => part.typed).map((part) => part.text)).toEqual(["a\u{1D165}"]);
    expect(parts.filter((part) => !part.typed).map((part) => part.text)).toEqual(["bc"]);
  });

  it("keeps an accent with its letter", () => {
    const parts = markTyped("e\u0301lan", "e");
    expect(parts.map((part) => part.text).join("")).toBe("e\u0301lan");
    expect(parts.filter((part) => part.typed).map((part) => part.text)).toEqual(["e\u0301"]);
    expect(parts.filter((part) => !part.typed).map((part) => part.text)).toEqual(["lan"]);
  });

  it("reads the sharp s as two when counting", () => {
    const parts = markTyped("Straße", "stras");
    expect(parts.map((part) => part.text).join("")).toBe("Straße");
    expect(parts.filter((part) => part.typed).map((part) => part.text)).toEqual(["Straß"]);
    expect(parts.filter((part) => !part.typed).map((part) => part.text)).toEqual(["e"]);
  });

  it("marks twenty-four thousand typed letters in one stretch under a tenth of a second", () => {
    const typed = "a".repeat(24000);
    const started = performance.now();
    const parts = markTyped(typed, typed);
    const spent = performance.now() - started;
    expect(parts).toEqual([{ text: typed, typed: true }]);
    expect(spent).toBeLessThan(100);
  });
});
