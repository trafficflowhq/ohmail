/** One match among the walked rows says its own line in both languages; the plural line stays for the rest. */
import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";
import en from "../../messages/search.en.json" with { type: "json" };
import de from "../../messages/search.de.json" with { type: "json" };

type Lang = "en" | "de";
const CATALOGUES: Record<Lang, unknown> = { en, de };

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

/** The last line a reader of that language hears under the results. */
function lastSay(model: SearchListModel, lang: Lang): string | undefined {
  const t = createTranslator({
    locale: lang,
    messages: CATALOGUES[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "search" as never,
    timeZone: "Europe/Zurich",
    onError: () => {},
    getMessageFallback: () => "",
  }) as never;
  const { lines } = saidOf(model, t, lang);
  return lines[lines.length - 1]?.say;
}

describe("a filter that leaves one search result", () => {
  it("says one match as one match, in English and German", () => {
    const one = model(true, 500, 1, { kind: "atLeast", n: 1 });
    expect(lastSay(one, "en")).toBe("This is the best match. Sort by date to see them all.");
    expect(lastSay(one, "de")).toBe("Das ist der beste Treffer. Sortiere nach Datum, um alle zu sehen.");
  });

  it("keeps the original plural lines, with the bounded count formatted per locale", () => {
    const many = model(false, 1500, 4000, { kind: "exact", n: 4000 });
    expect(lastSay(many, "en")).toBe("These are the 1,500 best matches. Sort by date to see them all.");
    expect(lastSay(many, "de")).toBe(
      "Das sind die 1.500 besten Treffer. Sortiere nach Datum, um alle zu sehen.",
    );
  });
});
