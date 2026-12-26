import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One multipart letter whose part begins with a MIME-Version comment line before its content header. */
const letter = (declared: string): Buffer => Buffer.from(
  [
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary=wrong`,
    "",
    "--real",
    "MIME-Version: 1.0 (Mac Mail 16.0)",
    "Content-Type: text/plain",
    "",
    "Meet at six",
    "--real--",
    "",
  ].join("\r\n").replace("boundary=wrong", `boundary=${declared}`),
  "latin1",
);

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { text: m.textBody.trim(), damaged: arrivedDamaged(m.headers) };
};

describe("a part whose version line carries a parenthesized comment", () => {
  it("recovers under a declaration that never comes", async () => {
    const r = await read(letter("wrong"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("reads whole a letter whose declaration holds the same token", async () => {
    const r = await read(letter("real"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(false);
  });
});