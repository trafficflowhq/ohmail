/** The sender line of an incoming result: the address once, readably spelled, never repeated. */
import { describe, expect, it } from "vitest";
import type { SearchHit } from "@ohmail/client-engine";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { SearchWords } from "../../src/search/beside.js";
import { hitWho } from "../../src/search/row-words.js";

const STORED = "x@xn--bcher-kva.invalid";
const READABLE = "x@bücher.invalid";

/** A hit whose from carries the given name and the synthetic stored address. */
function hitWith(fromName: string | null): SearchHit {
  return {
    message: {
      from: { name: fromName, address: STORED },
    },
    score: 1,
    matches: [],
  } as unknown as SearchHit;
}

const words: Pick<SearchWords, "name" | "address"> = {
  name: (m) => m.from.name || null,
  address: (m) => displayAddress(m.from.address),
};

describe("the sender line of an incoming search result", () => {
  it("names the sender readably once when the name repeats the address or is invisible", () => {
    const stored = hitWho(hitWith(STORED), words);
    const readable = hitWho(hitWith(READABLE), words);
    const invisible = hitWho(hitWith("\u200B"), words);
    for (const got of [stored, readable, invisible]) {
      expect(got.who).toBe(READABLE);
      expect(got.address).toBeUndefined();
      expect(got.people).toEqual([{ name: READABLE, address: STORED }]);
    }
  });

  it("keeps a genuinely different name beside the readable address", () => {
    const got = hitWho(hitWith("Lee"), words);
    expect(got.who).toBe("Lee");
    expect(got.address).toBe(READABLE);
    expect(got.people).toEqual([{ name: "Lee", address: STORED }]);
  });
});
