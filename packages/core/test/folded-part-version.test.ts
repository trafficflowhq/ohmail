import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One multipart letter whose part folds its MIME-Version after the colon. */
const letter = (eol: string, indent: string, declared: string): Buffer =>
  Buffer.from(
    [
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary=${declared}`,
      "",
      "--actual",
      "MIME-Version:",
      `${indent}1.0`,
      "Content-Type: text/plain",
      "",
      "Meet at noon",
      "--actual--",
      "",
    ].join(eol),
    "latin1",
  );

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { text: m.textBody.trim(), damaged: arrivedDamaged(m.headers) };
};

describe("a part whose MIME-Version is folded after the colon", () => {
  it("recovers a CRLF-folded version under a declaration that never comes", async () => {
    const r = await read(letter("\r\n", " ", "wrong"));
    expect(r.text).toBe("Meet at noon");
    expect(r.damaged).toBe(true);
  });

  it("recovers a tab-folded version under an LF letter", async () => {
    const r = await read(letter("\n", "\t", "wrong"));
    expect(r.text).toBe("Meet at noon");
    expect(r.damaged).toBe(true);
  });

  it("reads whole a letter whose declaration holds the token with the fold", async () => {
    const r = await read(letter("\r\n", " ", "actual"));
    expect(r.text).toBe("Meet at noon");
    expect(r.damaged).toBe(false);
  });
});