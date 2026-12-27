/**
 * An old mail editor hides whole sheets in HTML comments (`<!--` … `-->`); the width rules inside must
 * still be decided for the frame. A marker at a top-level rule boundary is read as whitespace; a
 * marker inside a quoted string is sender content and stays byte for byte.
 */
import { describe, expect, it } from "vitest";
import { letterMediaAt } from "../src/letter-layout";

const wrapped = "<!--\n@media (max-width:480px){.ticket{display:block}}\n-->";

describe("a width rule the editor wrapped in a comment", () => {
  it("is unwrapped when it applies at a narrow width", () => {
    const media = letterMediaAt({ width: 360 });
    expect((media.sheet(wrapped) ?? "").trim()).toBe(".ticket{display:block}");
    expect(media.breaks).toEqual([{ px: 480, strict: true }]);
  });

  it("is dropped when it does not apply, and the width is still reported", () => {
    const media = letterMediaAt({ width: 700 });
    expect((media.sheet(wrapped) ?? "").trim()).toBe("");
    expect(media.breaks).toEqual([{ px: 480, strict: true }]);
  });

  it("leaves a marker inside a quoted string alone", () => {
    const media = letterMediaAt({ width: 572 });
    expect(media.sheet('.ticket{content:"<!-- sale -->"}')).toBe('.ticket{content:"<!-- sale -->"}');
  });
});