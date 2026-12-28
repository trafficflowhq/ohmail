import { describe, expect, it } from "vitest";
import { whole } from "../../src/reader/head-names.js";

describe("whole mirrors the encoded name to the readable address", () => {
  const address = "team@bücher.test";

  it("prints just the readable address when the name holds the encoded spelling", () => {
    expect(whole({ name: "team@xn--bcher-kva.test", address })).toBe("team@bücher.test");
  });

  it("keeps name and readable address when the name differs", () => {
    expect(whole({ name: "desk@xn--bcher-kva.test", address })).toBe(
      "desk@xn--bcher-kva.test team@bücher.test",
    );
  });
});
