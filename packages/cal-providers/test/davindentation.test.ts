/**
 * A listing that starts on the second line: blank or indentation bytes in either UTF-16 byte order sit
 * before the opening "<", and beside its zero byte they still name the order, so the answer reads.
 * A single space before UTF-8 text was ordinary text and already read; it must keep reading.
 */
import { describe, expect, it } from "vitest";
import { readMultistatus } from "../src/caldav/multistatus.js";

const XML = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/work/</d:href><d:status>HTTP/1.1 200 OK</d:status></d:response><d:sync-token>été</d:sync-token></d:multistatus>`;

const LISTED = {
  ok: true,
  value: { responses: [{ href: "/work/", status: 200, propstats: [] }], syncToken: "été" },
};

describe("a listing whose first line is blank or indentation", () => {
  it("two newline bytes in little endian before the root tag read the answer whole", () => {
    expect(readMultistatus(new Uint8Array(Buffer.from("\r\n" + XML, "utf16le")))).toEqual(LISTED);
  });

  it("a space and a tab in big endian before the root tag read the answer whole", () => {
    const swapped = Buffer.from(Buffer.from(" \t" + XML, "utf16le"));
    swapped.swap16();
    expect(readMultistatus(new Uint8Array(swapped))).toEqual(LISTED);
  });

  it("a space before UTF-8 text still reads the answer whole", () => {
    expect(readMultistatus(Buffer.from(" " + XML, "utf8"))).toEqual(LISTED);
  });
});
