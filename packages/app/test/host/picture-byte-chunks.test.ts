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

describe("picture bytes on the pipe", () => {
  it("walks a picture-sized body by slice and never touches the byte iterator", async () => {
    const bytes = Uint8Array.from({ length: 32769 }, (_, i) => i % 256);
    const pipe = imagePipeVia(doorWith(bytes));
    const spy = vi.spyOn(Uint8Array.prototype, Symbol.iterator);
    let calls = -1;
    try {
      await pipe.fetch("m", "https://example.org/image.jpg");
      calls = spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(0);
    await expect(pipe.fetch("m", "https://example.org/image.jpg")).resolves.toBe(
      `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("pads the last slice of a two-byte picture", async () => {
    const pipe = imagePipeVia(doorWith(Uint8Array.from([0, 255])));
    await expect(pipe.fetch("m", "https://example.org/image.jpg")).resolves.toBe(
      "data:image/jpeg;base64,AP8=",
    );
  });
});
