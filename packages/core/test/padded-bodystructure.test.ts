import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

describe("padded BODYSTRUCTURE tokens", () => {
  it("recognizes padded type, disposition and encoding, keeping child order", () => {
    const tree = structureOf({
      type: "multipart/mixed",
      childNodes: [
        {
          type: " TEXT/PLAIN ",
          encoding: " BASE64 ",
          disposition: " ATTACHMENT ",
          dispositionParameters: { Filename: " a.txt " },
          size: 120,
        },
        {
          type: "text/plain",
          encoding: "7bit",
          disposition: "inline",
          size: 40,
        },
      ],
    });
    expect(tree?.type).toBe("multipart/mixed");
    const [first, second] = tree?.children ?? [];
    expect(first?.type).toBe("text/plain");
    expect(first?.encoding).toBe("base64");
    expect(first?.disposition?.type).toBe("attachment");
    expect(first?.disposition?.params.filename).toBe(" a.txt ");
    expect(first?.size).toBe(120);
    expect(second?.type).toBe("text/plain");
    expect(second?.encoding).toBe("7bit");
    expect(second?.disposition?.type).toBe("inline");
  });

  it("trims tab padding on the root type and treats blank encoding and disposition as absent", () => {
    const tree = structureOf({
      type: "\t text/plain \t",
      encoding: "",
      childNodes: [
        {
          type: "application/octet-stream",
          encoding: "   ",
          disposition: "\t ",
          dispositionParameters: { Filename: " a.txt " },
          size: 7,
        },
      ],
    });
    expect(tree?.type).toBe("text/plain");
    expect(tree?.encoding).toBeNull();
    const [leaf] = tree?.children ?? [];
    expect(leaf?.encoding).toBeNull();
    expect(leaf?.disposition).toBeNull();
    expect(leaf?.size).toBe(7);
  });
});