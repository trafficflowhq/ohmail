/**
 * Device matches with an unfinished walk: the count stays the matches found, and the line offers to keep
 * going instead of claiming the search is done. Both languages carry the new line.
 */
import { describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";
import en from "../../messages/search.en.json";
import de from "../../messages/search.de.json";

const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true });
const model = (cutShort: boolean, found: number): SearchListModel =>
  ({
    verdict: { kind: "unfinished" },
    indexing: false,
    storeIndexing: null,
    bounded: 0,
    found,
    cutShort,
    filtered: false,
  }) as unknown as SearchListModel;

describe("older mail stays available while the walk is unfinished", () => {
  it("keeps the two device matches and says the walk stopped, with the press to continue", () => {
    const said = saidOf(model(true, 2), t as never, "en");
    expect(said.count).toBe("2");
    expect(said.lines).toEqual([{ say: "saidCutShort", further: true }]);
  });

  it("CONTROL: an unfinished walk with matches found offers the older-mail line to continue", () => {
    const said = saidOf(model(false, 2), t as never, "en");
    expect(said.count).toBe("2");
    expect(said.lines).toEqual([{ say: "saidOlderMatches", further: true }]);
  });

  it("CONTROL: an empty walk answered whole still says nothing in recent mail matches", () => {
    const said = saidOf(model(false, 0), t as never, "en");
    expect(said.lines).toEqual([{ say: "saidBoundedEmpty", further: true }]);
  });

  it("is written in English and German", () => {
    expect(en.search.saidOlderMatches).toMatch(/Older mail may contain more matches/);
    expect(de.search.saidOlderMatches).toMatch(/In älteren Mails kann es weitere Treffer geben/);
  });
});
