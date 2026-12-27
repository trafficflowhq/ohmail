/**
 * A relevance search whose walk paused after finding mail (a run of empty pages): the rest may still be
 * walked, so the line offers to keep going instead of naming the rows as a finished ranking.
 */
import { describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";

const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true });
const model = (walkPaused: boolean): SearchListModel =>
  ({
    verdict: {
      kind: "matched",
      scope: "whole",
      count: { kind: "atLeast", n: 2 },
      near: false,
      waitedMs: null,
    },
    sort: "relevance",
    indexing: false,
    storeIndexing: null,
    bounded: 2,
    found: 2,
    cutShort: false,
    filtered: false,
    walkPaused,
  }) as unknown as SearchListModel;

describe("a paused relevance walk keeps its way onward", () => {
  it("a paused walk over found matches says the older-mail line, not the finished rank", () => {
    const said = saidOf(model(true), t as never, "en");
    expect(said.lines.at(-1)).toEqual({ say: "saidOlderMatches", further: true });
  });

  it("CONTROL: a walk that reached the end over found matches says its ranked bound with no press", () => {
    const said = saidOf(model(false), t as never, "en");
    expect(said.lines.at(-1)).toEqual({ say: "saidBounded" });
  });
});
