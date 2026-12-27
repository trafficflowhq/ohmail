/**
 * A photo whose header carries stray FF fill bytes before its frame marker: the shared image read still sizes it, and
 * the page still gets the small picture with it.
 */
import { describe, expect, it, vi } from "vitest";
import { FileHold, pictureSize } from "../src/shell/file-hold";

const base = [255, 216, 255, 219, 0, 4, 1, 1];
const tail = [255, 192, 0, 11, 8, 0, 240, 1, 64, 1, 1, 17, 0, 255, 217];
const photo = (fill: number[]): Uint8Array => Uint8Array.from([...base, ...fill, ...tail]);

describe("fill bytes before the frame header", () => {
  it("a photo with one or two fill bytes still reads as 320 by 240", () => {
    for (const fill of [[255], [255, 255]]) {
      expect(pictureSize(photo(fill))).toEqual({ width: 320, height: 240 });
    }
  });

  it("the padded photo gets the small picture, as the plain one does", async () => {
    for (const fill of [[255], []]) {
      const small = vi.fn(async () => "c21hbGw=");
      const hold = new FileHold({
        http: {
          stands: async () => true,
          file: async () => ({ status: 200, type: "image/jpeg", name: null, bytes: photo(fill) }),
        },
        small,
      });
      const got = await hold.prepare({ scope: "scope", attachmentId: "att-1" }, new AbortController().signal);
      expect(got).toHaveProperty("small", "data:image/jpeg;base64,c21hbGw=");
      expect(small).toHaveBeenCalledTimes(1);
    }
  });
});