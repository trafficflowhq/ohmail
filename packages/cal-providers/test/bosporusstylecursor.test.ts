import { describe, expect, it } from "vitest";
import { onlyParagraphs } from "../src/microsoft/notes.js";

/** A Turkish capital grows into two code units when lowercased, so a copy that changes length misreads where a style ends. */
describe("a style sheet holding a Turkish capital", () => {
  it("takes a converted body with a wrapper after the style", () => {
    expect(
      onlyParagraphs(
        '<!-- converted from text --><style>/* İstanbul */</style><body><span lang="tr">Room</span></body>',
      ),
    ).toBe(true);
  });

  it("does not take a converted body with a link after the style", () => {
    expect(
      onlyParagraphs(
        '<!-- converted from text --><style>/* İstanbul */</style><body><a href="#">Room</a></body>',
      ),
    ).toBe(false);
  });
});
