import { describe, expect, it } from "vitest";
import { normalizeMime } from "../src/mime.js";

/**
 * A soft-wrapped plain part (`format=flowed`) whose bytes lie about their charset. The parser joins the
 * flowed lines before it decodes, so the same replacement-sign check, label eligibility and verified
 * second reading must decide for it as for any other text.
 */

/** One letter from its header lines and the body's own bytes; no date, so the identity reads none. */
const letter = (headers: string[], body: Buffer): Buffer =>
  Buffer.concat([Buffer.from([...headers, "", ""].join("\r\n"), "latin1"), body]);

/** Two trailing spaces end the first line: one is the wrap mark, one is a real space between the words. */
const wrapped = (encoding: BufferEncoding): Buffer => Buffer.from(
  "Gr\u00fc\u00dfe aus" + "  " + "\r\n" + "Z\u00fcrich am Montag um zw\u00f6lf Uhr." + "\r\n",
  encoding,
);

const headers = [
  "Subject: Train", "From: ada@example.test", "To: ben@example.test",
];

const read = (type: string, body: Buffer) => normalizeMime(letter([...headers, `Content-Type: ${type}`], body));

describe("accents in a soft-wrapped part that lies about its charset", () => {
  it("a latin1 body labelled UTF-8 with format=flowed is read again and keeps its accents", async () => {
    const m = await read("text/plain; charset=utf-8; format=flowed", wrapped("latin1"));
    expect(m.textBody.trim()).toBe("Gr\u00fc\u00dfe aus  Z\u00fcrich am Montag um zw\u00f6lf Uhr.");
    expect(m.firstReading).toBeDefined();
  });

  it("the same letter with delsp=yes unwraps to one space between the words", async () => {
    const m = await read("text/plain; charset=utf-8; format=flowed; delsp=yes", wrapped("latin1"));
    expect(m.textBody.trim()).toBe("Gr\u00fc\u00dfe aus Z\u00fcrich am Montag um zw\u00f6lf Uhr.");
    expect(m.firstReading).toBeDefined();
  });

  it("a delsp=yes letter that really is UTF-8 is left as it is", async () => {
    const m = await read("text/plain; charset=utf-8; format=flowed; delsp=yes", wrapped("utf8"));
    expect(m.textBody.trim()).toBe("Gr\u00fc\u00dfe aus Z\u00fcrich am Montag um zw\u00f6lf Uhr.");
    expect(m.firstReading).toBeUndefined();
  });
});