import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

// One utf-8-labelled base64 part: a utf-8 word, a break, then latin-1 words on the same wire line.
const body = (between: string): Buffer =>
  Buffer.concat([
    Buffer.from(`東京${between}`, "utf8"),
    Buffer.from("Gr\xfc\xdfe aus K\xf6ln", "latin1"),
  ]);

const read = async (bytes: Buffer) => {
  const raw = Buffer.from(
    [
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: base64",
      "",
      bytes.toString("base64"),
      "",
    ].join("\r\n"),
    "latin1",
  );
  const m = await normalizeMime(raw);
  return { text: m.textBody, damaged: arrivedDamaged(m.headers) };
};

describe("a base64 letter broken only by a carriage return", () => {
  it("recovers the latin words the carriage return hid behind one long line", async () => {
    const r = await read(body("\r"));
    expect(r.text).toBe("東京\rGrüße aus Köln");
    expect(r.damaged).toBe(false);
  });

  it("a space where the return stood keeps the gaps and says so", async () => {
    const r = await read(body(" "));
    expect(r.text).toBe("東京 Gr\ufffd\ufffde aus K\ufffdln");
    expect(r.damaged).toBe(true);
  });
});