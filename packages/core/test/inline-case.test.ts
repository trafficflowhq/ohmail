import { describe, expect, it } from "vitest";
import {
  prepareHtmlForStorage,
  stripInlineDataUris,
  STRIPPED_DATA_URI,
} from "../src/html-storage.js";

/** A body whose only content is one inline picture, then words that must survive. */
function bodyWith(head: string, payloadChars: number): string {
  return '<img src="' + head + "A".repeat(payloadChars) + '">END';
}

function wrapped(src: string): string {
  return '<img src="' + src + '">END';
}

/** Scheme and base64 marker in the cases real mail arrives in, lowercase as the control. */
const heads = [
  "DATA:image/png;BASE64,",
  "data:image/png;Base64,",
  "DaTa:image/png;base64,",
  "data:image/png;base64,",
];

describe("inline data uri stripping ignores marker case", () => {
  it.each(heads)("a large payload with marker %s is stripped and the words after it survive", (head) => {
    const stored = prepareHtmlForStorage(bodyWith(head, 270000));
    expect(stored).toBe(wrapped(STRIPPED_DATA_URI));
  });

  it.each(heads)("a payload at the strip floor is replaced with marker %s", (head) => {
    expect(stripInlineDataUris(bodyWith(head, 512))).toBe(wrapped(STRIPPED_DATA_URI));
  });

  it.each(heads)("a payload just under the strip floor is left alone with marker %s", (head) => {
    const body = bodyWith(head, 511);
    expect(stripInlineDataUris(body)).toBe(body);
  });

  it.each(heads)("stripping twice with marker %s gives the same result", (head) => {
    const once = stripInlineDataUris(bodyWith(head, 512));
    expect(stripInlineDataUris(once)).toBe(once);
  });

  it("a non-base64 encoding stays unchanged no matter how long it is", () => {
    const body = bodyWith("data:image/png;plain,", 512);
    expect(stripInlineDataUris(body)).toBe(body);
  });
});