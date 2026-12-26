import { describe, expect, it } from "vitest";
import { displayDomainLabel } from "../src/text/idn.js";

/**
 * A crafted label may decode to text holding a narrow no-break space (U+202F): the sender's
 * domain then looks like two words. Such a label must be shown raw, and neighbouring labels
 * still decode as usual.
 */
describe("displayDomainLabel with a label decoding to U+202F", () => {
  it("shows the whole domain raw when one label decodes with U+202F between letters", () => {
    expect(displayDomainLabel("person@xn--ab-j4t.example")).toBe("@xn--ab-j4t.example");
  });

  it("shows the other labels decoded while the rejected one stays raw", () => {
    expect(displayDomainLabel("person@xn--ab-j4t.xn--bcher-kva.example")).toBe("@xn--ab-j4t.bücher.example");
  });

  it("keeps the ordinary decode untouched", () => {
    expect(displayDomainLabel("person@xn--bcher-kva.example")).toBe("@bücher.example");
  });
});
