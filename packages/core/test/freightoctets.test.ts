import { describe, expect, it } from "vitest";
import { transferDecoded } from "../src/mime-sections.js";

const decodeQp = (input: Buffer): Buffer =>
  Buffer.from(transferDecoded(input, "quoted-printable")!);

const origSubstr = String.prototype.substr;
const origSlice = String.prototype.slice;

describe("quoted-printable escape scanning", () => {
  it("slices for hex only at an equals sign, with exact output", () => {
    const source = "x".repeat(128) + "=3D=FF";
    const input = Buffer.from(source, "latin1");
    let extractions = 0;
    String.prototype.substr = function (this: string, start: number, length?: number) {
      if (this === source && length === 2) extractions += 1;
      return origSubstr.call(this, start, length);
    };
    String.prototype.slice = function (this: string, start: number, end?: number) {
      if (this === source && typeof end === "number" && end - start === 2) extractions += 1;
      return origSlice.call(this, start, end);
    };
    let out: Buffer;
    try {
      out = decodeQp(input);
    } finally {
      String.prototype.substr = origSubstr;
      String.prototype.slice = origSlice;
    }
    expect(extractions).toBeLessThanOrEqual(2);
    expect(out).toEqual(
      Buffer.concat([Buffer.from("x".repeat(128)), Buffer.from([61, 255])]),
    );
  });

  it("a non-hex pair stays literal and a decoded trailing space survives", () => {
    expect(decodeQp(Buffer.from("A=0G=1=\r\nxyz=20"))).toEqual(
      Buffer.from("A=0G=1xyz "),
    );
  });
});