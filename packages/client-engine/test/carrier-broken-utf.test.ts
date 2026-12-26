import { describe, it, expect, vi } from "vitest";
import { bytesBlob } from "../src/bytes-blob.js";

/**
 * A standalone phone has neither Blob nor TextDecoder, so `text()` answers from the repo's own
 * decoder. A broken sequence must cost only the broken bytes: the native decoder emits the
 * replacement character for the bad prefix and keeps the text after it. The fallback used to
 * throw or swallow that text.
 */

const REPLACEMENT = String.fromCodePoint(0xfffd);

/** Hex vectors and what the native decoder answers for them. */
const broken: Array<[string, string]> = [
  ["FF 41 42 43", REPLACEMENT + "ABC"],
  ["E2 82 41", REPLACEMENT + "A"],
  ["61 E2 82", "a" + REPLACEMENT],
];

async function textOf(bytes: Uint8Array): Promise<string> {
  try {
    vi.stubGlobal("Blob", undefined);
    vi.stubGlobal("TextDecoder", undefined);
    return await bytesBlob(bytes, "text/plain").text();
  } finally {
    vi.unstubAllGlobals();
  }
}

describe("the carrier keeps the text after a broken UTF-8 sequence", () => {
  for (const [hex, want] of broken) {
    it(`reads ${hex} the way the native decoder reads it`, async () => {
      const bytes = Uint8Array.of(...hex.split(" ").map((h) => Number.parseInt(h, 16)));
      expect(await textOf(bytes)).toBe(want);
    });
  }

  it("reads a whole two- and four-byte sequence untouched", async () => {
    const bytes = Uint8Array.of(0xc3, 0xa9, 0xf0, 0x9f, 0x98, 0x80);
    expect(await textOf(bytes)).toBe(String.fromCharCode(0xe9) + String.fromCodePoint(0x1f600));
  });

  it("answers as the native decoder does over many drawn sequences", async () => {
    const edge = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc1, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff];
    let seed = 7;
    const draw = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const native = new TextDecoder("utf-8", { ignoreBOM: true });
    for (let k = 0; k < 3000; k++) {
      const bytes = Uint8Array.from({ length: 1 + draw(9) }, () => edge[draw(edge.length)]!);
      const want = native.decode(bytes);
      expect(await textOf(bytes), Array.from(bytes, (b) => b.toString(16)).join(" ")).toBe(want);
    }
  });
});