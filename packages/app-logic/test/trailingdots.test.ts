import { describe, expect, it } from "vitest";
import { externalTargetOf, proseDestination } from "../src/session/open-external.js";

const base = "https://example.invalid/a";

describe("an ellipsis after a destination", () => {
  it("peels the single horizontal ellipsis with no opener", () => {
    expect(proseDestination(`${base}…`)).toBe(base);
    expect(externalTargetOf(proseDestination(`${base}…`), base)).toBe(base);
  });

  it("peels an ellipsis beside its closing guillemet", () => {
    expect(proseDestination(`${base}»…`, "«")).toBe(base);
    expect(externalTargetOf(proseDestination(`${base}»…`, "«"), base)).toBe(base);
  });

  it("keeps an ellipsis inside the path when more path follows", () => {
    expect(proseDestination(`${base}…/room`)).toBe(`${base}…/room`);
    expect(externalTargetOf(proseDestination(`${base}…/room`), base)).toBe(`${base}%E2%80%A6/room`);
  });
});
