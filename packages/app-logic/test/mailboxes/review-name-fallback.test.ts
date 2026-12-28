import { expect, it } from "vitest";
import { seedReviewOf } from "../../src/mailboxes/first-run/answers.js";

/* One answer with three candidates: two whose names carry only invisible marks, one with a real visible name. */
const REVIEW = seedReviewOf({
  candidates: [
    { address: "quiet.one@example.invalid", name: "​⁠", messages: 2 },
    { address: "quiet.two@example.invalid", name: "‎", messages: 2 },
    { address: "kept.three@example.invalid", name: " Lina​ West ", messages: 2 },
  ],
  excluded: [],
});

it("reads a name of only invisible marks as no name, with its address intact", () => {
  expect(REVIEW?.candidates.slice(0, 2).map((c) => [c.address, c.name])).toEqual([
    ["quiet.one@example.invalid", null],
    ["quiet.two@example.invalid", null],
  ]);
});

it("keeps a name with a visible word exactly as it came, marks and spaces included", () => {
  expect(REVIEW?.candidates.slice(2).map((c) => [c.address, c.name])).toEqual([
    ["kept.three@example.invalid", " Lina​ West "],
  ]);
});
