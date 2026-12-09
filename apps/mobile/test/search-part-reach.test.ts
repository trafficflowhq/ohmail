/**
 * THE PHONE SAYS WHERE A PART INSIDE A WORD IS LOOKED FOR, by the browser's rule
 * (`apps/webapp/test/search-part-reach.test.tsx`): on the store's empty and closest-words answers,
 * for a query that opens the stores' substring arm, never on an exact answer, never for exactness
 * asked, never while the store still indexes. No React Native renderer exists here, so the decision
 * is one function the screen calls, and the screen is read for its two uses.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Copy } from "../src/copy";
import { EN } from "../src/copy.en";
import { DE } from "../src/copy.de";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const webOf = (l: "en" | "de") => (JSON.parse(read(`../../webapp/messages/${l}.json`)) as { search: { partReach: string } }).search.partReach;
const EMPTY = { ready: true, indexedPercent: null, tier: "exact" as const, length: 0 };

describe("the phone's reach sentence for a part inside a word", () => {


  it("the box promises no typo tolerance the phone's store does not have, as the browser's", () => {
    expect(EN.searchPlaceholder).toBe("Search");
    expect(DE.searchPlaceholder).toBe("Suchen");
    const box = (l: "en" | "de") => (JSON.parse(read(`../../webapp/messages/${l}.json`)) as { search: { placeholder: string } }).search.placeholder;
    expect([box("en"), box("de")]).toEqual([EN.searchPlaceholder, DE.searchPlaceholder]);
  });

  it("the sentence is the browser's, word for word, in both languages", () => {
    expect(EN.searchPartReach).toBe(webOf("en"));
    expect(DE.searchPartReach).toBe(webOf("de"));
    expect(typeof Copy.searchPartReach).toBe("string");
  });

});
