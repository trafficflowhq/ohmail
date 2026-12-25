import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One letter whose part delimiter holds a space, declared as given. */
const letter = (declared: string): Buffer => Buffer.from(
  [
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${declared}"`,
    "",
    "--part two",
    "Content-Type: text/plain",
    "",
    "Meet at six",
    "--part two--",
    "",
  ].join("\r\n"),
  "latin1",
);

const read = async (raw: Buffer) => {
  const m = await normalizeMime(raw);
  return { text: m.textBody.trim(), damaged: arrivedDamaged(m.headers) };
};

describe("a delimiter whose token holds a space", () => {
  it("recovers under a declaration that never comes", async () => {
    const r = await read(letter("other"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("reads whole a letter whose declaration holds the same space", async () => {
    const r = await read(letter("part two"));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(false);
  });
});