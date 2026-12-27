import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const base = "https://meet.example/room";

describe("sentence punctuation after a quoted destination", () => {
  it("peels a corner bracket with a full stop", () => {
    expect(proseDestination(`${base}」。`, "「")).toBe(base);
  });

  it("peels a full-width parenthesis with a full-width exclamation mark", () => {
    expect(proseDestination(`${base}）！`, "（")).toBe(base);
  });

  it("peels the ideographic full stop and the enumeration comma", () => {
    expect(proseDestination(`${base}。」`, "「")).toBe(base);
    expect(proseDestination(`${base}」、`, "「")).toBe(base);
  });

  it("keeps a balanced parenthesised group with no opener", () => {
    expect(proseDestination(`${base}（会場）`)).toBe(`${base}（会場）`);
  });
});
