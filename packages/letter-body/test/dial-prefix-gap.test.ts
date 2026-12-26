import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The runs a written line gives, with their place in the line and the number they dial. */
const runsOf = (text: string) => contactRuns(text).map(({ at, text: words, href }) => [at, words, href]);

it("calls a number written with a space after the international prefix", () => {
  expect(runsOf("Tel: 00 41 44 555 01 23")).toEqual([
    [5, "00 41 44 555 01 23", "tel:+41445550123"],
  ]);
  expect(runsOf("Tel: 00 49 30 123456")).toEqual([[5, "00 49 30 123456", "tel:+4930123456"]]);
});

it("keeps the prefix beside its first group, and takes no two spaces after it", () => {
  expect(runsOf("Tel: 0041 44 555 01 23")).toEqual([[5, "0041 44 555 01 23", "tel:+41445550123"]]);
  expect(contactRuns("Tel: 00  41 44 555 01 23")).toEqual([]);
});