/** @vitest-environment jsdom */
/**
 * A mod binding takes one modifier: a press holding Ctrl and Meta together is not mod+k. The
 * combined press used to match the same way as either modifier alone, so one gesture could toggle
 * the command palette.
 */
import { describe, expect, it } from "vitest";
import { chordMatches } from "../src/keys/keymap.js";

const press = (init: KeyboardEventInit) =>
  new KeyboardEvent("keydown", { key: "k", cancelable: true, ...init });

describe("mod+k against a press holding both modifiers", () => {
  it("does not match when Ctrl and Meta are held together", () => {
    expect(chordMatches("mod+k", press({ ctrlKey: true, metaKey: true }))).toBe(false);
  });

  it("matches Ctrl alone", () => {
    expect(chordMatches("mod+k", press({ ctrlKey: true }))).toBe(true);
  });

  it("matches Meta alone", () => {
    expect(chordMatches("mod+k", press({ metaKey: true }))).toBe(true);
  });
});
