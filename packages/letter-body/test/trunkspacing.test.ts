import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The runs a written line gives, with their place in the line and the number they dial. */
const runsOf = (text: string) => contactRuns(text).map(({ at, text: words, href }) => [at, words, href]);

it("calls a number with dashes around the optional zero", () => {
  expect(runsOf("Tel: +49-(0)-30-5550-1234")).toEqual([[5, "+49-(0)-30-5550-1234", "tel:+493055501234"]]);
  expect(runsOf("Tel: +41 (0)-44 555 01 00")).toEqual([[5, "+41 (0)-44 555 01 00", "tel:+41445550100"]]);
});

it("takes no two spaces before the optional zero", () => {
  expect(contactRuns("Tel: +41  (0)44 555 01 00")).toEqual([]);
});