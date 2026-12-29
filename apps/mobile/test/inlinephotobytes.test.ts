/**
 * A staged photo read on the phone passes through the engine package's one byte helper: the hold's
 * base64 fills a single preallocated array, the same helper the bridge's http answers use.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { phoneFileShell } from "../web/src/file-shell";

const SCOPE = "p0123456789abcdef0123456789abcdef";
const decode = vi.hoisted(() => vi.fn());

vi.mock("../web/src/engine-package", async () => {
  const engine = await import("@ohmail/client-engine");
  return { bytesOfBase64: decode.mockImplementation(engine.bytesOfBase64) };
});

const shell = phoneFileShell({
  request: async (kind: string) => (kind === "file.prepare" ? { hold: "f1", size: 3 } : { b64: "AID/" }),
} as never, SCOPE);

describe("a photo read from the phone's hold", () => {
  beforeEach(() => {
    decode.mockClear();
  });

  it("stages the photo without touching the decoder", async () => {
    const part = await shell.stage("att-1", "image/jpeg");
    expect(part).toMatchObject({ kind: "file", size: 3 });
    expect(decode, "the bytes come only when the page asks to read").not.toHaveBeenCalled();
  });

  it("decodes the hold's bytes with the engine's one byte helper", async () => {
    const part = await shell.stage("att-1", "image/jpeg");
    const blob = await part.read!();
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 128, 255]);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledWith("AID/");
  });
});