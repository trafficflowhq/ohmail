/** The footer counts the matches left by the facets, not the archive total, once filters narrow the walk. */
import { describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";

const t = Object.assign(
  (key: string, values?: { readonly count?: string; readonly total?: string }) => {
    if (values?.count !== undefined) return `${key} ${values.count}`;
    return values?.total === undefined ? key : `${key} ${values.total}`;
  },
  { rich: (key: string) => key, has: () => true },
);

function model(
  filtered: boolean,
  bounded: number,
  found: number,
  count: { kind: "atLeast" | "exact"; n: number },
): SearchListModel {
  return {
    verdict: { kind: "matched", scope: "whole", count, near: false, waitedMs: null },
    indexing: false,
    storeIndexing: null,
    bounded,
    cutShort: false,
    found,
    filtered,
  } as unknown as SearchListModel;
}

function lastSay(model: SearchListModel, locale: string): string | undefined {
  const { lines } = saidOf(model, t as never, locale);
  return lines[lines.length - 1]?.say;
}

describe("the bounded footer counts the matches a filter left", () => {
  it("says the filtered count under a tag filter in English and German", () => {
    const filtered = model(true, 500, 12, { kind: "atLeast", n: 12 });
    expect(lastSay(filtered, "en")).toBe("saidBounded 12");
    expect(lastSay(filtered, "de")).toBe("saidBounded 12");
  });

  it("keeps the bounded count unfiltered, formatted for the locale", () => {
    const plain = model(false, 1500, 4000, { kind: "exact", n: 4000 });
    expect(lastSay(plain, "en")).toBe("saidBounded 1,500");
    expect(lastSay(plain, "de")).toBe("saidBounded 1.500");
  });
});
