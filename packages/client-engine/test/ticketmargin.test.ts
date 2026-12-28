// @vitest-environment jsdom
/**
 * A media attribute with a CSS comment between its tokens (`screen /* mobile *\/ and (max-width:600px)`)
 * must still decide the sheet for the frame: the ticket rule stays at a phone width and goes at a wide
 * one, and the threshold is recorded either way.
 */
import { describe, expect, it } from "vitest";
import { letterMediaAt } from "../src/letter-layout";

const ATTR = "screen /* mobile */ and (max-width:600px)";
const RULE = ".ticket{display:block}";

describe("a style media attribute with a comment between its tokens", () => {
  it("keeps the rule at a phone width and drops it at a wide one, recording the threshold", () => {
    const phone = letterMediaAt({ width: 390 });
    expect(phone.sheet(RULE, { media: ATTR })).toBe(RULE);
    expect(phone.breaks).toEqual([{ px: 600, strict: true }]);

    const wide = letterMediaAt({ width: 700 });
    expect(wide.sheet(RULE, { media: ATTR })).toBeNull();
    expect(wide.breaks).toEqual([{ px: 600, strict: true }]);
  });

  it("a media block with a comment in its query keeps its rule", () => {
    const phone = letterMediaAt({ width: 390 });
    expect((phone.sheet(`@media ${ATTR}{${RULE}}`) ?? "").trim()).toBe(RULE);
  });
});