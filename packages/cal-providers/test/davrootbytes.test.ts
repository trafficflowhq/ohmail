/**
 * A complete CalDAV listing whose UTF-16 bytes start straight with the root tag: no declaration and no
 * byte order mark to read the order from. The opening "<" with its zero byte beside it must still name
 * the byte order, and a listing whose last byte is cut must be refused, not half-read.
 */
import { describe, expect, it } from "vitest";
import { readMultistatus } from "../src/caldav/multistatus.js";

const XML = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>/work/</d:href><d:status>HTTP/1.1 200 OK</d:status></d:response><d:sync-token>été</d:sync-token></d:multistatus>`;

const LISTED = {
  ok: true,
  value: { responses: [{ href: "/work/", status: 200, propstats: [] }], syncToken: "été" },
};

describe("a UTF-16 listing that starts with its root tag", () => {
  it("little endian without a mark reads the answer whole", () => {
    expect(readMultistatus(new Uint8Array(Buffer.from(XML, "utf16le")))).toEqual(LISTED);
  });

  it("big endian without a mark reads the answer whole", () => {
    const swapped = Buffer.from(Buffer.from(XML, "utf16le"));
    swapped.swap16();
    expect(readMultistatus(new Uint8Array(swapped))).toEqual(LISTED);
  });

  it("a listing cut one byte short is unreadable, not half-read", () => {
    const cut = Buffer.from(Buffer.from(XML, "utf16le")).subarray(0, -1);
    expect(readMultistatus(new Uint8Array(cut))).toEqual({ ok: false, reason: "unreadable" });
  });
});
