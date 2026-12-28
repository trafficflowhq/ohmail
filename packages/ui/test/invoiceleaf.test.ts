/**
 * A heading on a line of its own belongs to the page with the body under it: when two breaks come
 * back to back and the first sits at least floor deep, the page ends after the pair, not at the
 * single line break search that would otherwise land behind the heading.
 */
import { describe, expect, it } from "vitest";
import { pageEnds } from "@ohmail/ui/long-text";

describe("show more keeps a heading with its balance", () => {
  it("ends the page after the pair of breaks, for a carriage-return pair and a bare carriage return", () => {
    for (const br of ["\r\n", "\r"]) {
      const prefix = "a".repeat(65_500) + br + br;
      const body = prefix + "Invoice 42" + br + "Balance " + "0".repeat(30);
      expect(pageEnds(body, 2)).toEqual([prefix.length, body.length]);
    }
  });

  it("keeps the current result for line feeds", () => {
    const prefix = "a".repeat(65_500) + "\n" + "\n";
    const body = prefix + "Invoice 42" + "\n" + "Balance " + "0".repeat(30);
    expect(pageEnds(body, 2)).toEqual([65_502, body.length]);
  });
});
