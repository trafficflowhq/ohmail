import { describe, expect, it } from "vitest";
import { boundaryHintsOf } from "../src/mime-parse.js";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

const body = (extra: string[]): Buffer => Buffer.from(
  [
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=wrong",
    "",
    "This is a MIME encoded message.",
    ...extra,
    "--real",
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

describe("the sentence a mail program puts above the parts", () => {
  it("recovers the part under a declaration that never comes", async () => {
    const r = await read(body([]));
    expect(r.text).toBe("Meet at six");
    expect(r.damaged).toBe(true);
  });

  it("withholds the delimiter when a line of its own stands before it", () => {
    expect(boundaryHintsOf(body(["Please keep this line"]))).toBeUndefined();
  });
});