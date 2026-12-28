/**
 * AN ALL-ASCII PIECE, the shape a base64 bridge body has, costs one byte per code unit:
 * counting it must not read the characters one by one. Mixed pieces keep the slow count.
 */
import { describe, expect, it, vi } from "vitest";
import { PIECE_MAX_BYTES, pieceBytes } from "../src/shell/framing";

describe("pieceBytes over the bridge", () => {
  it("counts an all-ASCII piece without reading any character", () => {
    const chunk = "a2tr".repeat(32);
    const spy = vi.spyOn(String.prototype, "charCodeAt");
    let calls = -1;
    let size: number | null;
    try {
      size = pieceBytes(chunk);
    } finally {
      calls = spy.mock.calls.length;
      spy.mockRestore();
    }
    expect(size).toBe(128);
    expect(calls).toBe(0);
  });

  it("refuses a piece over the byte ceiling", () => {
    expect(pieceBytes("A".repeat(PIECE_MAX_BYTES + 1))).toBeNull();
  });

  it("still counts a mixed piece as its UTF-8 size", () => {
    expect(pieceBytes("aé😀")).toBe(7);
  });
});