import { describe, expect, it } from "vitest";
import { externalTargetOf, proseDestination } from "../src/session/open-external.js";

const base = "https://meet.example/room";

describe("full-width square and curly brackets in prose", () => {
  it("peels the closing full-width square bracket when the sentence ends after the link", () => {
    const label = proseDestination(`${base}］。`, "［");
    expect(label).toBe(base);
    expect(externalTargetOf(label, base)).toBe(base);
  });

  it("peels the closing full-width curly brace when the sentence ends after the link", () => {
    const label = proseDestination(`${base}｝。`, "｛");
    expect(label).toBe(base);
    expect(externalTargetOf(label, base)).toBe(base);
  });

  it("peels only the outer closing square bracket and keeps the inner balanced pair", () => {
    expect(proseDestination(`${base}［A］］`, "［")).toBe(`${base}［A］`);
  });
});
