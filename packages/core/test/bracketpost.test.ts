import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";
import { boundaryHintsOf } from "../src/mime-parse.js";

/** One multipart letter whose part version value carries the build note in the place under test. */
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

describe("a version comment quoting a paren with a backslash", () => {
  it("recovers when a backslash quotes the closing paren", async () => {
    expect(boundaryHintsOf(letter("1.0 (build \\) win)"))).toBe("real");
    const r = await read(letter("1.0 (build \\) win)"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("recovers when a backslash quotes an opening paren", async () => {
    expect(boundaryHintsOf(letter("1.0 (build \\( mac)"))).toBe("real");
    const r = await read(letter("1.0 (build \\( mac)"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("still recovers a stray escaped close under the old reading", () => {
    expect(boundaryHintsOf(letter("1.0 (build \\)"))).toBe("real");
  });
});