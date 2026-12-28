/**
 * THE PAIRED PHONE'S PICTURE BYTES: the bridge's http answers reach the page through the engine
 * package's one byte helper, so a decoded picture fills one preallocated array. Text answers never
 * touch the decoder.
 */
import { describe, expect, it, vi } from "vitest";
import type { Bridge } from "../web/src/bridge";
import { bridgeFetch } from "../web/src/bridge-fetch";

const decode = vi.hoisted(() => vi.fn());

vi.mock("../web/src/engine-package", async () => {
  const engine = await import("@ohmail/client-engine");
  return { bytesOfBase64: decode.mockImplementation(engine.bytesOfBase64) };
});

const answering = (answer: object) =>
  ({ request: vi.fn(async () => answer) } as unknown as Bridge);

describe("picture bytes through the bridge", () => {
  it("decodes an image answer with the engine's one byte helper", async () => {
    const fetch = bridgeFetch(
      answering({ status: 200, headers: [["content-type", "image/jpeg"]], body: { as: "b64", b64: "AID/" } }),
      "p0",
    );
    const res = await fetch("/img?mid=m1");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 128, 255]);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith("AID/");
  });

  it("leaves a text answer alone and calls no decoder", async () => {
    decode.mockClear();
    const fetch = bridgeFetch(
      answering({ status: 200, headers: [["content-type", "text/plain"]], body: { as: "text", text: "Grüezi" } }),
      "p0",
    );
    const res = await fetch("/note");
    expect(await res.text()).toBe("Grüezi");
    expect(decode).not.toHaveBeenCalled();
  });
});