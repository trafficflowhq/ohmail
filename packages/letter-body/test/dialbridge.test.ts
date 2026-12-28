import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

/** The runs a written line gives, with their place in the line and the number they dial. */
const runsOf = (text: string) => contactRuns(text);

it("calls a number written with one dot after the international prefix", () => {
  expect(runsOf("Tel: 00.41 44 555 01 23")).toEqual([
    { at: 5, kind: "phone", text: "00.41 44 555 01 23", href: "tel:+41445550123" },
  ]);
});

it("calls a number written with one slash after the international prefix", () => {
  expect(runsOf("Tel: 00/41 44 555 01 23")).toEqual([
    { at: 5, kind: "phone", text: "00/41 44 555 01 23", href: "tel:+41445550123" },
  ]);
});

it("calls a number written with one hyphen after the international prefix", () => {
  expect(runsOf("Tel: 00-41 44 555 01 23")).toEqual([
    { at: 5, kind: "phone", text: "00-41 44 555 01 23", href: "tel:+41445550123" },
  ]);
});

it("keeps two separators after the prefix outside", () => {
  expect(runsOf("Tel: 00--41 44 555 01 23")).toEqual([]);
});
it("leaves a number out that is too short for its country, as with a plus sign", () => {
  expect(runsOf("Tel: +41 44 555 01")).toEqual([]);
  expect(runsOf("Tel: 00-41 44 555 01")).toEqual([]);
  expect(runsOf("Tel: 0041 44 555 01")).toEqual([]);
});
