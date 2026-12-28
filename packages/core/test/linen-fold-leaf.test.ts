import { describe, expect, it } from "vitest";
import { structureOf } from "../src/adapters/imap-structure.js";

describe("folded leaf types", () => {
  it("joins a fold inside a leaf type into one type", () => {
    const tree = structureOf({
      type: "multipart/mixed",
      childNodes: [
        { type: "TEXT\r\n /PLAIN", size: 10 },
        { type: "Text\n\t/ HTML", size: 20 },
      ],
    });
    expect(tree?.type).toBe("multipart/mixed");
    const children = tree?.children ?? [];
    expect(children.map((child) => child.type)).toEqual(["text/plain", "text/html"]);
  });

  it("keeps a folded message wrapper as the server sent it", () => {
    const tree = structureOf({
      type: "multipart/mixed",
      childNodes: [{ type: "MESSAGE\r\n /RFC822", size: 30 }],
    });
    const [leaf] = tree?.children ?? [];
    expect(leaf?.type).toBe("message\r\n /rfc822");
  });
});