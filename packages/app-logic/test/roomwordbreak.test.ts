import { describe, expect, it } from "vitest";
import { externalTargetOf, proseDestination } from "../src/session/open-external.js";

const base = "https://meet.example.test/r";

describe("a trailing word break after a copied meeting link", () => {
  it("peels a word break alone at the end of prose", () => {
    const label = proseDestination(`${base}\u200B`);
    expect(label).toBe(base);
    expect(externalTargetOf(label, base)).toBe(base);
  });

  it("peels a word break beside its closing parenthesis", () => {
    const label = proseDestination(`${base}\u200B)`, "(");
    expect(label).toBe(base);
    expect(externalTargetOf(label, base)).toBe(base);
  });

  it("keeps a word break inside the path when more path follows", () => {
    const kept = `${base}\u200B/a`;
    expect(proseDestination(kept)).toBe(kept);
    expect(externalTargetOf(proseDestination(kept), base)).toBe(`${base}%E2%80%8B/a`);
  });
});
