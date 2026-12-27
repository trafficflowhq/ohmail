import { describe, it, expect } from "vitest";
import { normalizeMessageId } from "@trafficflow/core/mail";
import { midKey } from "../src/folder-window.js";

/**
 * The attribution key a live junk row and a mirror row must both produce, so a verdict can be
 * credited to us. Synthetic inputs only; no database — `midKey` and `normalizeMessageId` are pure.
 */
describe("the message-id key of a filed junk letter", () => {
  it("keeps a nested id's stored form and the envelope's key equal", () => {
    const raw = "<<Ab2>>";
    // The shared parser keeps one pair of angle brackets off and nothing else.
    expect(normalizeMessageId(raw)).toBe("<Ab2");
    const stored = "<Ab2";
    expect(midKey(raw)).toBe(stored);
    expect(midKey(stored)).toBe(stored);
    expect(midKey(midKey(raw))).toBe(stored);
    expect(midKey("Ab2")).not.toBe(stored);
  });

  it("finds the bare id inside a trailing comment and a leading note", () => {
    expect(midKey("<Ab2> (copy)")).toBe("Ab2");
    expect(midKey("(note) <Ab2>")).toBe("Ab2");
  });

  it("matches the plain envelope to the bare id and keeps case apart", () => {
    expect(midKey("<Ab2>")).toBe("Ab2");
    expect(midKey("Ab2")).toBe("Ab2");
    expect(midKey("<Ab2>")).not.toBe(midKey("ab2"));
  });

  it("still gives the empty key to blank and bracket-only input", () => {
    expect(midKey("")).toBe("");
    expect(midKey("  ")).toBe("");
    expect(midKey("<>")).toBe("");
  });
});