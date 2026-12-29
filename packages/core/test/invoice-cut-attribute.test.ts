import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One letter from its lines; CRLF joins them, as on the wire. */
const letter = (tail: string): Buffer => Buffer.from(
  [
    "Content-Type: text/html; charset=utf-8", "",
    `<p>Invoice 42</p>${tail}`,
  ].join("\r\n"),
  "utf8",
);

const read = async (tail: string) => {
  const m = await normalizeMime(letter(tail));
  return { ...m, damaged: arrivedDamaged(m.headers) };
};

describe("an invoice link cut after a quoted greater-than sign", () => {
  const tails = [
    ["link cut inside an href value after a quoted greater-than", '<a title="Orders > Invoices" href="https://example.test/invo'],
    ["image alt cut inside its value after a quoted greater-than", '<img alt="Total > CHF 100'],
  ] as const;

  it.each(tails)("a %s warns and keeps the amount", async (_, tail) => {
    const m = await read(tail);
    expect(m.textBody.trim()).toBe("Invoice 42");
    expect(m.damaged).toBe(true);
  });

  it("an unmatched quote in prose after a closed tag is not damage", async () => {
    const m = await read('<p class="price">Total = "CHF 100');
    expect(m.damaged).toBe(false);
    expect(m.textBody).toContain("Total");
  });
});