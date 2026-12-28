import { describe, expect, it } from "vitest";
import { whole } from "../../src/reader/head-names.js";

describe("whole on an international domain", () => {
  const address = "ada@xn--bcher-kva.test";

  it("prints only the readable address when the name repeats it in another spelling", () => {
    expect(whole({ name: "ada@bücher.test", address })).toBe("ada@bücher.test");
  });

  it("prints name and readable address when the name differs", () => {
    expect(whole({ name: "Ada", address })).toBe("Ada ada@bücher.test");
  });

  it("keeps a plain domain as it is", () => {
    expect(whole({ name: "Ada", address: "ada@example.test" })).toBe("Ada ada@example.test");
  });
});
