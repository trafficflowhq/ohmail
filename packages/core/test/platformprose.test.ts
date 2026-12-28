import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One loose multipart with a body joined by the wire's line endings; the last empty string ends it. */
const letter = (body: string): Buffer => Buffer.from(
  ["Subject: Train", "MIME-Version: 1.0", "Content-Type: multipart/mixed", "", body, ""].join("\r\n"),
  "latin1",
);

const read = async (body: string) => {
  const m = await normalizeMime(letter(body));
  return { ...m, damaged: arrivedDamaged(m.headers) };
};

describe("damaged mail that uses carriage returns", () => {
  it("a lone CR between the lines is a line break the recovery can read", async () => {
    const m = await read("Gate 7\rBoard at noon");
    expect(m.textBody.trim()).toBe("Gate 7\nBoard at noon");
    expect(m.firstReading).toBeDefined();
    expect(m.damaged).toBe(true);
  });

  it("a part header on a lone CR still keeps the raw headers out of the prose", async () => {
    const m = await read("Gate 7\rContent-Type: text/plain\r\rBoard at noon");
    expect(m.textBody.trim()).toBe("");
    expect(m.damaged).toBe(true);
  });
});