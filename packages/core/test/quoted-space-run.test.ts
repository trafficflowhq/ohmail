import { describe, expect, it } from "vitest";
import { transferDecoded } from "../src/mime-sections.js";

const decodeQp = (input: string): Buffer =>
  Buffer.from(transferDecoded(Buffer.from(input), "quoted-printable")!);

describe("quoted-printable space runs", () => {
  it("a long space run decodes well under the cap", () => {
    const input = "a" + " ".repeat(32_000) + "b";
    const started = performance.now();
    const out = decodeQp(input);
    const ms = performance.now() - started;
    expect(ms, `decode took ${Math.round(ms)} ms`).toBeLessThan(250);
    expect(out).toEqual(Buffer.from(input));
  });

  it("trailing space runs go, interior ones stay", () => {
    expect(decodeQp("a \t\r\nb \nc\t\rd  ")).toEqual(Buffer.from("a\r\nb\nc\rd"));
  });

  it("soft breaks and encoded bytes still decode after the space pass", () => {
    expect(decodeQp("a= \t\r\nb=20=09")).toEqual(Buffer.from("ab \t"));
  });
});