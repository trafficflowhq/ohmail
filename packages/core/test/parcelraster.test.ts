import { describe, expect, it, vi } from "vitest";
import { transferDecoded } from "../src/mime-sections.js";

/**
 * A wrapped photo attachment (one base64 payload, wrapped every 76 characters with CRLF) should
 * decode in a single pass: Node's own decoder skips CR/LF and stops at the padding, so a clean
 * single payload needs no per-line rebuild. Payloads with data after padding or stray punctuation
 * keep walking the streaming copy.
 */

describe("one wrapped payload decodes without rebuilding every line", () => {
  it("a clean wrapped payload answers with the exact bytes and never concatenates", () => {
    const b64 = Buffer.alloc(115, 37).toString("base64");
    const wrapped = Buffer.from(b64.match(/.{1,76}/g)!.join("\r\n"), "ascii");
    const want = Buffer.alloc(115, 37);
    const concat = vi.spyOn(Buffer, "concat");
    let calls = -1;
    let got: Uint8Array | null;
    try {
      got = transferDecoded(wrapped, "base64");
      calls = concat.mock.calls.length;
    } finally {
      concat.mockRestore();
    }
    expect(calls).toBe(0);
    expect(Buffer.from(got!).equals(want)).toBe(true);
  });

  it("padded pieces after the first padding still decode through the fallback", () => {
    const got = transferDecoded(Buffer.from("YQ==\r\nYg=="), "base64");
    expect(Buffer.from(got!).toString()).toBe("ab");
  });
});