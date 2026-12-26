/**
 * A wide listing arrives in whichever byte order UTF-16 the server likes, marked by a byte order
 * mark; the same listing must read the same wherever it came from, and a cut one must not read at all.
 */
import { describe, expect, it } from "vitest";
import { readMultistatus } from "../src/caldav/multistatus.js";

const XML = `<multistatus xmlns="DAV:"><response><href>/work/</href><status>HTTP/1.1 200 OK</status></response><sync-token>été</sync-token></multistatus>`;

const utf8 = readMultistatus(new TextEncoder().encode(XML));
// One actual U+FEFF character before the XML, in the little-endian order.
const littleEndian = Buffer.from(`\uFEFF${XML}`, "utf16le");
const bigEndian = Buffer.from(littleEndian).swap16();

describe("the same listing in each byte order of UTF-16", () => {
  it("utf-8 reads the response and the sync token", () => {
    expect(utf8).toEqual({
      ok: true,
      value: { responses: [{ href: "/work/", status: 200, propstats: [] }], syncToken: "été" },
    });
  });

  it.each([
    ["little-endian", littleEndian],
    ["big-endian", bigEndian],
  ] as const)("the %s copy reads exactly what the utf-8 bytes read", (_order, body) => {
    const result = readMultistatus(body);
    expect(result.ok).toBe(true);
    expect(result).toEqual(utf8);
  });

  it("the little-endian copy with its last byte taken off is unreadable, with no partial listing", () => {
    const cut = littleEndian.subarray(0, littleEndian.length - 1);
    expect(readMultistatus(cut)).toEqual({ ok: false, reason: "unreadable" });
  });
});
