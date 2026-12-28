/** A saved sender filter reads with its readable domain before any search result arrives. */
import { describe, expect, it } from "vitest";
import { filtersFromLink, searchLink } from "../../src/search/link.js";
import { storeFiltersOf, withPressed } from "../../src/search/facets.js";
import { NO_NARROWING } from "../../src/search/question.js";

const quiet = () => "";

describe("a restored sender chip", () => {
  it("shows the readable domain, and keeps the encoded address for the store and the link", () => {
    const encoded = "cat@xn--bcher-kva.test";
    const pressed = filtersFromLink({ sender: encoded }, quiet);
    expect(withPressed([], pressed)[0]!.items[0]!.label).toBe("cat@bücher.test");
    expect(storeFiltersOf(pressed)?.sender).toBe(encoded);
    expect(searchLink("", pressed, NO_NARROWING).sender).toBe(encoded);
  });

  it("leaves a plain address as it stands", () => {
    const plain = "cat+work@example.test";
    const pressed = filtersFromLink({ sender: plain }, quiet);
    expect(withPressed([], pressed)[0]!.items[0]!.label).toBe(plain);
  });
});
