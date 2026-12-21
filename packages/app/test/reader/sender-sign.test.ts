import { queryObjects } from "node:v8";
import { expect, it } from "vitest";
import { senderSign } from "../../src/reader/contact/sender-sign.js";

it("keeps only the current placement map after opening two hundred letters", () => {
  // Count just this session's maps after collection, independent of the worker's heap size.
  class Places extends Map<number, string> {}
  const engine = {};
  function visit(revision: number) {
    const places = new Places();
    for (let row = 0; row < 10000; row++) places.set(row, "news");
    senderSign(engine, String(revision), [revision, places], () => places.get(revision));
  }
  for (let revision = 0; revision < 200; revision++) visit(revision);
  expect(queryObjects(Places)).toBe(1);
  expect(senderSign(engine, "next", [], () => "ohbox")).toBe("ohbox");

  // A row and its reader still share a result while every input agrees.
  const places = new Map();
  const first = senderSign(engine, "letter", [1, places], () => "news");
  expect(senderSign(engine, "other", [1, places], () => null)).toBeNull();
  expect(senderSign(engine, "letter", [1, places], () => null)).toBe(first);
  expect(senderSign({}, "letter", [1, places], () => null)).toBeNull();
  expect(senderSign(engine, "letter", [1, new Map()], () => "ohbox")).toBe("ohbox");
  expect(senderSign(engine, "letter", [2, places], () => null)).toBeNull();
});
