/**
 * THE LINE UNDER A WALK THE STORE CUT SHORT: it says the search stopped before it finished and offers to search on,
 * where an empty walk the store answered whole says nothing in recent mail matches. Both languages carry it.
 */
import { describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";
import en from "../../messages/search.en.json";
import de from "../../messages/search.de.json";

const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true });
const model = (cutShort: boolean): SearchListModel =>
  ({
    verdict: { kind: "unfinished" },
    indexing: false,
    storeIndexing: null,
    bounded: 0,
    found: 0,
    cutShort,
  }) as unknown as SearchListModel;

describe("the line under a walk the store cut short", () => {
  it("says the search stopped, with the press that searches on", () => {
    expect(saidOf(model(true), t as never, "en").lines).toEqual([{ say: "saidCutShort", further: true }]);
  });

  it("CONTROL: an empty walk answered whole says nothing in recent mail matches", () => {
    expect(saidOf(model(false), t as never, "en").lines).toEqual([
      { say: "saidBoundedEmpty", further: true },
    ]);
  });

  it("is written in English and German", () => {
    const words = (catalogue: unknown): Record<string, string> =>
      Object.values(catalogue as Record<string, unknown>).find(
        (v) => typeof v === "object" && v !== null && "saidCutShort" in v,
      ) as Record<string, string>;
    expect(words(en)?.saidCutShort).toMatch(/took too long/);
    expect(words(de)?.saidCutShort).toMatch(/zu lange/);
  });
});
