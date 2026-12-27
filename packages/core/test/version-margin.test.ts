import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";
import { boundaryHintsOf } from "../src/mime-parse.js";

/** One multipart letter whose part version value carries the comment in the place under test. */
const letter = (version: string): Buffer => Buffer.from(
  [
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=wrong",
    "",
    "--real",
    `MIME-Version: ${version}`,
    "Content-Type: text/plain",
    "",
    "Meet at six",
    "--real--",
    "",
  ].join("\r\n"),
  "latin1",
);

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { text: m.textBody.trim(), damaged: arrivedDamaged(m.headers) };
};

describe("a part version line with the comment on another place", () => {
  it("recovers when the comment sits folded on a line under the version", async () => {
    const r = await read(letter("1.0\r\n (Mac Mail 16.0)"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("recovers when the comment stands before the version", async () => {
    const r = await read(letter("(Mail) 1.0"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("withholds the boundary when words stand between version and content", () => {
    expect(boundaryHintsOf(letter("1.0\r\nPlease keep this line"))).toBeUndefined();
  });
});