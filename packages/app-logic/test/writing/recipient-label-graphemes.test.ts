/**
 * A shortened recipient label breaks only at whole characters: a combining mark stays with its
 * letter, and a character outside the basic plane is never cut into lone halves. The domain stays.
 */
import { describe, expect, it } from "vitest";
import { addressLabels, truncateAddress } from "../../src/writing/recipient-lines.js";

/* Fifteen units, so a label of the default budget gives the local part eighteen: head nine, tail eight. */
const DOMAIN = "@ab.example.com";

/** True when the text holds a surrogate that is not part of one whole character. */
function loneSurrogates(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

describe("the shortened recipient label", () => {
  it("keeps a combining mark with its letter at the head cut", () => {
    /* Ten two-unit letters cross the nine-unit head cut; each is kept whole or omitted. */
    const label = truncateAddress(`${"ë".repeat(10)}${DOMAIN}`);
    expect(label.endsWith(DOMAIN)).toBe(true);
    const head = label.slice(0, label.indexOf("…"));
    /* Every shown base letter carries its mark, and no bare mark leads the tail. */
    expect(head).not.toMatch(/e(?!̈)/);
    expect(label).not.toMatch(/^…̈/);
  });

  it("never cuts a character outside the basic plane into lone halves", () => {
    /* A twenty-one-unit local part puts a low half at exactly the tail cut. */
    const local = `${"x".repeat(12)}\u{1D11E}${"z".repeat(7)}`;
    const label = truncateAddress(local + DOMAIN);
    expect(label.endsWith(DOMAIN)).toBe(true);
    expect(loneSurrogates(label)).toBe(false);
  });

  it("still shows distinct full addresses when two shortened labels collide", () => {
    const first = `${"a".repeat(10)}mnopqr${"b".repeat(10)}${DOMAIN}`;
    const second = `${"a".repeat(10)}vwxyzu${"b".repeat(10)}${DOMAIN}`;
    expect(truncateAddress(first)).toBe(truncateAddress(second));
    expect(addressLabels([first, second])).toEqual([first, second]);
  });

  it("keeps the exact output for plain addresses", () => {
    expect(truncateAddress("post@example.com")).toBe("post@example.com");
    expect(truncateAddress(`${"abcdefghijklmnopqrstuvwxyz".repeat(2)}@example.com`)).toBe(
      "abcdefghij…qrstuvwxyz@example.com",
    );
  });
});
