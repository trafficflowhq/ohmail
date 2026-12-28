import { describe, expect, it } from "vitest";
import { mailboxChips } from "../../src/reader/mailbox-label.js";

const ENCODED = "xn--bcher-kva.example";

describe("mailbox chips on international domains", () => {
  it("reads the decoded domain on a chip beside a plain one", () => {
    const info = `info@${ENCODED}`;
    const post = `post@north.example`;
    const chips = mailboxChips([info, post]);
    expect(chips.get(info)).toBe("büch…");
    expect(chips.get(post)).toBe("north");
  });

  it("falls back to the local part when both mailboxes share the decoded domain", () => {
    const info = `info@${ENCODED}`;
    const post = `post@xn--bcher-kva.test`;
    const chips = mailboxChips([info, post]);
    expect(chips.get(info)).toBe("info");
    expect(chips.get(post)).toBe("post");
  });
});
