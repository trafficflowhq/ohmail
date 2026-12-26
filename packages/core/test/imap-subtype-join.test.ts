import { describe, expect, it } from "vitest";

import { structureOf } from "../src/adapters/imap-structure.js";
import { candidateSections } from "../src/mime-sections.js";

/** The tree imapflow hands for a single-part mail: the attachment leaf itself. */
function tree(type: string): ReturnType<typeof structureOf> {
  return structureOf({
    type,
    encoding: "base64",
    parameters: {},
    disposition: "attachment",
    dispositionParameters: { filename: "bill.pdf" },
    size: 1234,
  });
}

const row = { partId: null, contentType: "application/pdf", filename: "bill.pdf" };

describe("a padded subtype separator in the server's type", () => {
  it("joins application / pdf so the section is found", () => {
    expect(candidateSections(tree("application / pdf")!, row)).toEqual(["1"]);
  });

  it("joins a slash flanked by a tab and upper case", () => {
    expect(candidateSections(tree("APPLICATION/\tPDF")!, row)).toEqual(["1"]);
  });

  it("leaves an incomplete type such as application/x pdf alone", () => {
    expect(tree("application/x pdf")!.type).toBe("application/x pdf");
    expect(candidateSections(tree("application/x pdf")!, row)).toEqual([]);
  });
});