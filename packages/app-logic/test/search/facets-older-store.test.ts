/** @vitest-environment jsdom */
/**
 * THE CHIPS OVER AN OLDER STORE'S FACETS: a store that answers a row per letter counts letters, so its walk's end (the
 * walker's total exact, its facets kept with `facetsExact` false) leaves the From, folder and files chips standing
 * with no count; a grouped store's exact facets keep theirs. Watched red: the chips took the per-letter counts once a
 * small walk reached its end.
 */
import { renderHook } from "@testing-library/react";
import type { StoreSearchMeta } from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { facetGroupsOf, useStoreFacets } from "../../src/search/facets.js";
import type { Translator } from "../../src/text/translator.js";

const facets = {
  folder: { INBOX: 7 },
  sender: [{ address: "ann@example.test", count: 7 }],
  hasAttachments: { true: 2, false: 5 },
  unread: { true: 0, false: 7 },
};
const t = ((key: string) => key) as unknown as Translator;
/** The walker's reading at its walk's end: an older store (letters) or a grouped one (conversations). */
const ready = (grouped: boolean): StoreSearchMeta =>
  ({
    total: 3,
    grouped,
    totalExact: true,
    about: null,
    tier: "exact",
    ms: 4,
    bounded: false,
    indexed: null,
    facets,
    facetsExact: grouped,
    importing: false,
    fromMirror: false,
    waitedMs: null,
  }) as StoreSearchMeta;

function chips(grouped: boolean) {
  const asked = { current: { question: 1, text: "invoice" } };
  const { result } = renderHook(() => useStoreFacets(ready(grouped), [], 1, asked));
  const store = result.current!;
  return facetGroupsOf(store.facets, store.exact, () => [], [], t);
}

describe("the chips over an older store's facets", () => {
  it("at its walk's end stand with no count: From, folder and files", () => {
    const groups = chips(false);
    expect(groups.map((g) => g.group)).toEqual(["from", "folder", "refine"]);
    for (const g of groups)
      for (const item of g.items) expect(item.count, `${g.group} ${item.label}`).toBeNull();
  });

  it("CONTROL: a grouped store's exact facets keep their counts", () => {
    const from = chips(true).find((g) => g.group === "from")!;
    expect(from.items.map((i) => i.count)).toEqual([7]);
  });
});
