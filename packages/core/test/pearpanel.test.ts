import { describe, expect, it } from "vitest";
import { arrivedDamaged, normalizeMime } from "../src/mime.js";

/** One html letter whose last tag stops inside a quoted value; the reader keeps only the pears. */
const read = async (tail: string) => {
  const raw = Buffer.from(
    ["Subject: Pears", "Content-Type: text/html", "", `<p>Pears</p>${tail}`].join("\r\n") + "\r\n",
    "latin1",
  );
  const m = await normalizeMime(raw);
  return { text: m.textBody.trim(), damaged: arrivedDamaged(m.headers) };
};

describe("a cut inside a quoted picture description or style", () => {
  it.each([
    `<img alt="Today's deliv`,
    `<div style="font-family: 'Arial'; color: bl`,
    `<img alt='Box "B" insi`,
  ])("keeps the pears and warns when the tail stops at %s", async (tail) => {
    const m = await read(tail);
    expect(m.text).toBe("Pears");
    expect(m.damaged).toBe(true);
  });

  it("stays quiet for the same tag written whole", async () => {
    expect((await read(`<img alt="Today's delivery">`)).damaged).toBe(false);
  });
});