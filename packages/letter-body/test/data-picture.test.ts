import { describe, expect, it } from "vitest";
import { dataPicture } from "../src/display-pictures.js";

function pictureBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
  return bytes;
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function wrap(text: string, width: number, eol: string): string {
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return lines.join(eol);
}

describe("data: pictures decoded in chunks", () => {
  for (const [size, width, eol] of [
    [700_000, 76, "\r\n"],
    [900_000, 76, "\r\n"],
    [900_000, 64, "\n"],
  ] as const) {
    it(`keeps every byte of a ${size}-byte picture wrapped at ${width}`, async () => {
      const bytes = pictureBytes(size);
      const src = "data:image/jpeg;base64," + wrap(base64(bytes), width, eol);
      const blob = await dataPicture(src);
      expect(blob).not.toBeNull();
      expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(bytes);
    });
  }

  it("keeps the original for a payload outside the base64 alphabet", async () => {
    expect(await dataPicture("data:image/png;base64,AAAA*AAA")).toBeNull();
  });
});
