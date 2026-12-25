import { describe, it, expect } from "vitest";
import { decodeEncodedWords } from "../src/consent-seed.js";

/**
 * A malformed encoded-word must survive as the literal text it already is on screen. Buffer's
 * base64 decoder accepts junk silently, so a broken word used to decode into empty or wrong
 * output and the displayed name lost a piece of itself.
 */
describe("decodeEncodedWords keeps the original text when a base64 word is broken", () => {
  it("leaves the whole line as it was when the word carries characters no base64 alphabet knows", () => {
    expect(decodeEncodedWords("Ada =?utf-8?B?!!!?= Test")).toBe("Ada =?utf-8?B?!!!?= Test");
  });

  it("keeps each broken word as the literal wrapper on screen", () => {
    expect(decodeEncodedWords("=?utf-8?B?A?=")).toBe("=?utf-8?B?A?=");
    expect(decodeEncodedWords("=?utf-8?B?a=b?=")).toBe("=?utf-8?B?a=b?=");
    expect(decodeEncodedWords("=?utf-8?B?QQ===?=")).toBe("=?utf-8?B?QQ===?=");
    expect(decodeEncodedWords("=?utf-8?B?QQ=?=")).toBe("=?utf-8?B?QQ=?=");
  });

  it("keeps a broken word literal between two valid ones, folds removed around the literal", () => {
    expect(decodeEncodedWords("=?utf-8?B?QQ==?= =?utf-8?B?!!!?= =?utf-8?B?QQ==?="))
      .toBe("A =?utf-8?B?!!!?= A");
  });

  it("still decodes padded and unpadded base64 words alike", () => {
    expect(decodeEncodedWords("=?utf-8?B?QQ==?=")).toBe("A");
    expect(decodeEncodedWords("=?utf-8?B?QQ?=")).toBe("A");
  });

  it("still joins two adjacent words split by a fold, lower-case b followed by Q", () => {
    expect(decodeEncodedWords("=?utf-8?b?QQ==?= =?utf-8?Q?B?=")).toBe("AB");
  });
});