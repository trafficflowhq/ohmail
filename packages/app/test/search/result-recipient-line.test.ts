/** The address line under a one-recipient own-sent result: readably spelled, or not at all. */
import { describe, expect, it } from "vitest";
import type { SearchHit } from "@ohmail/client-engine";
import type { SearchWords } from "../../src/search/beside.js";
import { hitWho, type OwnSent } from "../../src/search/row-words.js";

const STORED = "x@xn--bcher-kva.invalid";
const READABLE = "x@bücher.invalid";
const NAME = "Bücherleser";

/** A hit with one To address, spelled the way it is stored. */
function hitWith(toName: string | null): SearchHit {
  return {
    message: {
      to: [{ name: toName, address: STORED }],
    },
    score: 1,
    matches: [],
  } as unknown as SearchHit;
}

const words: Pick<SearchWords, "name" | "address"> = {
  name: () => null,
  address: () => STORED,
};

function ownSent(name: string, extra: number): OwnSent {
  return { label: `To ${NAME}`, recipient: { name, address: STORED, extra } };
}

describe("the address line of an own-sent search result", () => {
  it("shows the readable domain under the name, and keeps the stored address for identity", () => {
    const got = hitWho(hitWith(NAME), words, ownSent(NAME, 0));
    expect(got.address).toBe(READABLE);
    expect(got.people[0]).toEqual({ name: NAME, address: STORED });
  });

  it("shows no second line where the name is only spaces, already the address, or more recipients follow", () => {
    const spaces = hitWho(hitWith("   "), words, ownSent(READABLE, 0));
    expect(spaces.address).toBeUndefined();
    const many = hitWho(hitWith(NAME), words, ownSent(NAME, 1));
    expect(many.address).toBeUndefined();
  });
});
