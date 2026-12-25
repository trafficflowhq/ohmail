import { describe, expect, it } from "vitest";
import { compoundWords } from "../src/message-search.js";

describe("compoundWords edge trimming", () => {
  it("indexes a dotted word with a long internal dash run once, and fast", () => {
    const text = "ab" + "-".repeat(24_000) + "cd.ef";
    const started = performance.now();
    const result = compoundWords(text);
    const elapsed = performance.now() - started;
    expect(result).toBe("ef");
    expect(elapsed).toBeLessThan(250);
  });

  it("keeps the short answers the same", () => {
    expect(compoundWords("__ab.cd--")).toBe("ab cd");
    expect(compoundWords("ab.cd", "--ab.cd__")).toBe("");
    expect(compoundWords("ab._cd_.ef")).toBe("ab _cd_ ef");
    expect(compoundWords("/ab.cd")).toBe("");
  });
});