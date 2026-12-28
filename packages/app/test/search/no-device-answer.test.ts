/** A search whose server gave no answer and whose filter has no hits must not claim the hits come from this device. */
import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";
import en from "../../messages/search.en.json" with { type: "json" };
import de from "../../messages/search.de.json" with { type: "json" };

type Lang = "en" | "de";
const CATALOGUES: Record<Lang, unknown> = { en, de };
const SHORT: Record<Lang, { refused: string; answered: string }> = {
  en: {
    refused: "Your server could not run this search.",
    answered: "Your server did not answer.",
  },
  de: {
    refused: "Dein Server konnte diese Suche nicht ausführen.",
    answered: "Dein Server hat nicht geantwortet.",
  },
};
const FULL: Record<Lang, string> = {
  en: "Your server did not answer, so these are from the recent mail this device holds.",
  de: "Dein Server hat nicht geantwortet. Diese Treffer stammen aus den neueren Mails auf diesem Gerät.",
};

/** A verdict with no answer: no hits, the store did not settle the emptiness, nothing else to say. */
function model(refused: boolean, found: number, settledEmpty: boolean): SearchListModel {
  return {
    verdict: { kind: "unanswered", refused },
    indexing: false,
    storeIndexing: null,
    bounded: null,
    filtered: true,
    found,
    settledEmpty,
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

describe("a filter search whose server gave no answer", () => {
  it("says only that the server was silent when no hits stand, in both languages", () => {
    for (const lang of ["en", "de"] as const) {
      expect(saidOf(model(false, 0, false), translator(lang), lang)).toEqual({
        count: "0",
        lines: [{ say: SHORT[lang].answered, warn: true, again: true }],
      });
      expect(saidOf(model(true, 0, false), translator(lang), lang)).toEqual({
        count: "0",
        lines: [{ say: SHORT[lang].refused, warn: true, again: true }],
      });
    }
  });

  it("keeps the full device sentence when hits stand on a settled empty answer", () => {
    for (const lang of ["en", "de"] as const) {
      expect(saidOf(model(false, 1, true), translator(lang), lang)).toEqual({
        count: "1",
        lines: [{ say: FULL[lang], warn: true, again: true }],
      });
    }
  });

  it("names no device hits when a finished device search found none", () => {
    for (const lang of ["en", "de"] as const) {
      expect(saidOf(model(false, 0, true), translator(lang), lang).lines).toEqual([
        { say: SHORT[lang].answered, warn: true, again: true },
      ]);
    }
  });
});
