import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const base = "https://example.org/a";

describe("full-width round pair in prose", () => {
  it("peels the closing full-width bracket when it wraps the link", () => {
    expect(proseDestination(`${base}）.`, "（")).toBe(base);
  });

  it("keeps the inner balanced full-width pair inside the link", () => {
    expect(proseDestination(`${base}（b））`, "（")).toBe(`${base}（b）`);
  });

  it("leaves a full-width pair intact with no opener", () => {
    expect(proseDestination(`${base}（b）`)).toBe(`${base}（b）`);
  });
});
