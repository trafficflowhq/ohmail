import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

/** A server that pads the charset parameter token with spaces and tabs. */
describe("padded charset key in content parameters", () => {
  it("moves a padded charset key to charset and decodes as windows-1252", () => {
    const node = structureOf({
      type: "text/plain",
      encoding: "8bit",
      parameters: { " Charset\t": "windows-1252" },
    });
    expect(node?.params.charset).toBe("windows-1252");
    const text = new TextDecoder(node?.params.charset ?? "utf-8").decode(Uint8Array.of(67, 97, 102, 233));
    expect(text).toBe("Caf\u00e9");
  });

  it("keeps canonical charset when the padded key comes first", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: {
        " Charset\t": "windows-1252",
        charset: "utf-8",
        name: " a.txt ",
      },
    });
    expect(node?.params.charset).toBe("utf-8");
    expect(node?.params.name).toBe(" a.txt ");
  });

  it("keeps canonical charset when the padded key comes last", () => {
    const node = structureOf({
      type: "text/plain",
      parameters: {
        charset: "utf-8",
        " Charset\t": "windows-1252",
        name: " a.txt ",
      },
    });
    expect(node?.params.charset).toBe("utf-8");
    expect(node?.params.name).toBe(" a.txt ");
  });
});