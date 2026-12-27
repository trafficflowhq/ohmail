/**
 * A wide listing whose XML opening names the byte order without a mark at the front: the declaration
 * itself opens with "<?" in UTF-16, which gives the order the same way a mark would.
 */
import { describe, expect, it } from "vitest";
import { readMultistatus } from "../src/caldav/multistatus.js";

const XML = `<multistatus xmlns="DAV:"><response><href>/work/</href><status>HTTP/1.1 200 OK</status></response><sync-token>été</sync-token></multistatus>`;
const SUCCESS = {
  ok: true,
  value: { responses: [{ href: "/work/", status: 200, propstats: [] }], syncToken: "été" },
};

const utf8 = readMultistatus(new TextEncoder().encode(XML));
const leDeclaration = `<?xml version="1.0" encoding="UTF-16LE"?>`;
const beDeclaration = `<?xml version="1.0" encoding="UTF-16BE"?>`;
const unmarkedLe = Buffer.from(`${leDeclaration}${XML}`, "utf16le");
const unmarkedBe = Buffer.from(`${beDeclaration}${XML}`, "utf16le").swap16();

describe("the same listing declared in a byte order without a mark", () => {
  it("utf-8 reads the response and the sync token", () => {
    expect(utf8).toEqual(SUCCESS);
  });

  it.each([
    ["little-endian", unmarkedLe],
    ["big-endian", unmarkedBe],
  ] as const)("the unmarked %s copy reads exactly what the utf-8 bytes read", (_order, body) => {
    const result = readMultistatus(body);
    expect(result).toEqual(SUCCESS);
    expect(result).toEqual(utf8);
  });

  it("the cut little-endian copy stays unreadable, with no partial listing", () => {
    const cut = unmarkedLe.subarray(0, unmarkedLe.length - 1);
    expect(readMultistatus(cut)).toEqual({ ok: false, reason: "unreadable" });
  });
});
