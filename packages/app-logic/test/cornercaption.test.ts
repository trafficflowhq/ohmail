import { describe, expect, it } from "vitest";
import { proseDestination } from "../src/session/open-external.js";

const base = "https://example.org/a";

describe("corner brackets in prose", () => {
  it("peels 【 】 with the full stop when it wraps the link", () => {
    expect(proseDestination(`${base}】。`, "【")).toBe(base);
  });

  it("peels 〈 〉 with the full stop when it wraps the link", () => {
    expect(proseDestination(`${base}〉。`, "〈")).toBe(base);
  });

  it("peels 《 》 with the full stop when it wraps the link", () => {
    expect(proseDestination(`${base}》。`, "《")).toBe(base);
  });

  it("keeps the closing corner bracket when there is no opener", () => {
    expect(proseDestination(`${base}】`)).toBe(`${base}】`);
  });
});
