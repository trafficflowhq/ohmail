import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/** A server that leaves a literal double-quoted label around the charset value. */
describe("quoted charset value in content parameters", () => {
  it("unwraps one pair of double quotes and decodes as windows-1251", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { charset: '"windows-1251"', " Charset\t": '"windows-1251"' },
    });
    expect(node?.params.charset).toBe("windows-1251");
    const text = new TextDecoder(node?.params.charset ?? "utf-8")
      .decode(Uint8Array.of(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2));
    expect(text).toBe("Привет");
  });

  it("keeps canonical utf-8 and the original padded entry when both are present", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: { charset: "utf-8", " Charset\t": '"windows-1251"' },
    });
    expect(node?.params.charset).toBe("utf-8");
    expect(node?.params[" charset\t"]).toBe('"windows-1251"');
  });
});