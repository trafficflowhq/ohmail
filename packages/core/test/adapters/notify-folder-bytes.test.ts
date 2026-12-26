import { describe, expect, it } from "vitest";
import { parseStatusNotice } from "../../src/adapters/imap-notify.js";

const atom = (value: string) => ({ type: "ATOM", value });
const items = [atom("MESSAGES"), atom("3"), atom("UIDNEXT"), atom("9")];

describe("a STATUS whose folder name arrives as a buffer literal", () => {
  it("reads a utf8 session's literal name as its text", () => {
    expect(parseStatusNotice([
      { type: "LITERAL", value: Buffer.from("Büro") }, items,
    ], true)).toEqual({ path: "Büro", messages: 3, uidNext: 9 });
  });

  it("reads a non-utf8 session's literal name as a modified utf-7 name", () => {
    expect(parseStatusNotice([
      { type: "LITERAL", value: Buffer.from("Entw&APw-rfe") }, items,
    ], false)).toEqual({ path: "Entwürfe", messages: 3, uidNext: 9 });
  });

  it("still reads a plain atom name, with the same counts", () => {
    expect(parseStatusNotice([atom("Work"), items], true)).toEqual({
      path: "Work", messages: 3, uidNext: 9,
    });
  });
});