import { describe, expect, it } from "vitest";
import { transferDecoded } from "../src/mime-sections.js";

const decodeQp = (input: Buffer): Buffer =>
  Buffer.from(transferDecoded(input, "quoted-printable")!);

const origCharAt = String.prototype.charAt;

describe("plain report without escapes", () => {
  it("cleans first, so a Latin-1 line break and a trailing run stay decoded", () => {
    const input = Buffer.from("Zürich=\r\n-West \t\r\nCHF=0G", "latin1");
    const expected = Buffer.concat([
      Buffer.from("Zürich", "latin1"),
      Buffer.from("-West\r\nCHF=0G", "latin1"),
    ]);
    const source = "Zürich-West\r\nCHF=0G";
    let seen = 0;
    String.prototype.charAt = function (this: string, pos: number): string {
      if (this === source) seen += 1;
      return origCharAt.call(this, pos);
    };
    let out: Buffer;
    try {
      out = decodeQp(input);
    } finally {
      String.prototype.charAt = origCharAt;
    }
    expect(seen).toBe(0);
    expect(out).toEqual(expected);
  });

  it("a hex escape still decodes, including a decoded interior space", () => {
    expect(decodeQp(Buffer.from("Z=c3=bcrich=20West"))).toEqual(
      Buffer.from("Zürich West", "utf8"),
    );
  });
});