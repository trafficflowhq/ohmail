import { describe, expect, it, vi } from "vitest";
import { imagePipeVia } from "../../src/host/image-pipe-wire.js";

type Request = (path: string, init?: RequestInit) => Promise<Response>;

/** The door's answer: ok, a jpeg type, and these bytes. */
const doorWith =
  (bytes: Uint8Array): Request =>
  async () =>
    ({
      ok: true,
      headers: { get: () => "image/jpeg" },
      arrayBuffer: async () => bytes.buffer,
    }) as unknown as Response;

describe("picture bytes in smaller batches", () => {
  it("walks a picture-sized body in slices of at most eight thousand bytes", async () => {
    const bytes = Uint8Array.from({ length: 32771 }, (_, i) => i % 256);
    const pipe = imagePipeVia(doorWith(bytes));
    const spy = vi.spyOn(Uint8Array.prototype, "subarray");
    let lengths: number[] = [];
    try {
      await pipe.fetch("m", "https://example.org/photo.jpg");
      lengths = spy.mock.results
        .map((result) => result.value)
        .filter((view: Uint8Array | undefined) => view instanceof Uint8Array && view.buffer === bytes.buffer)
        .map((view) => view.byteLength);
    } finally {
      spy.mockRestore();
    }
    expect(lengths.length).toBeGreaterThan(0);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(8192);
    await expect(pipe.fetch("m", "https://example.org/photo.jpg")).resolves.toBe(
      `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("keeps a one-byte picture exact", async () => {
    const pipe = imagePipeVia(doorWith(Uint8Array.from([255])));
    await expect(pipe.fetch("m", "https://example.org/photo.jpg")).resolves.toBe(
      "data:image/jpeg;base64,/w==",
    );
  });
});
