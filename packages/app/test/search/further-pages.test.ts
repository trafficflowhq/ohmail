/** A date-ordered search that stopped at the bound offers to continue, instead of asking for date order. */
import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";
import en from "../../messages/search.en.json" with { type: "json" };
import de from "../../messages/search.de.json" with { type: "json" };

type Lang = "en" | "de";
const CATALOGUES: Record<Lang, unknown> = { en, de };
/** The order each language asks in: both are date orders, so neither can ask for a date order. */
const ASKED: Record<Lang, string> = { en: "date_asc", de: "date_desc" };
const SAID: Record<Lang, string> = { en: "There may be more matches.", de: "Es kann weitere Treffer geben." };

/** Three matches, two walked, the store's bound reached and the end not reached. */
function model(sort: string): SearchListModel {
  return {
    sort,
    verdict: { kind: "matched", scope: "whole", count: { kind: "exact", n: 3 }, near: false, waitedMs: null },
    indexing: false,
    storeIndexing: null,
    filtered: false,
    cutShort: false,
    bounded: 2,
    found: 3,
  } as unknown as SearchListModel;
}

function translator(lang: Lang) {
  return createTranslator({
    locale: lang,
    messages: CATALOGUES[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "search" as never,
    timeZone: "Europe/Zurich",
    onError: () => {},
    getMessageFallback: () => "",
  }) as never;
}

describe("a date search stopped at its bound", () => {
  it("offers to continue in English and German, with the count of what it found", () => {
    for (const lang of ["en", "de"] as const) {
      const { count, lines } = saidOf(model(ASKED[lang]), translator(lang), lang);
      expect(count).toBe("3");
      expect(lines).toEqual([{ say: SAID[lang], further: true }]);
    }
  });

  it("keeps a relevance search's own line, which does offer to continue", () => {
    const { lines } = saidOf(model("relevance"), translator("en"), "en");
    expect(lines).toEqual([{ say: "These are the 2 best matches. Sort by date to see them all." }]);
  });

  it("names the press and the timed-out search as continuing, in both catalogues", () => {
    expect(en.search.saidBoundedFurther).toBe("Continue search");
    expect(de.search.saidBoundedFurther).toBe("Suche fortsetzen");
    expect(en.search.saidCutShort).toBe(
      "The search took too long and stopped before it finished. Continue the search or use more specific words.",
    );
    expect(de.search.saidCutShort).toBe(
      "Die Suche hat zu lange gedauert und wurde vorzeitig beendet. Setze die Suche fort oder verwende genauere Wörter.",
    );
  });
});
