import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { filtersFromLink, searchLink, SEARCH_LINK_FIELDS } from "../../src/search/link.js";
import { NO_NARROWING } from "../../src/search/question.js";
import { filterOf, matchesFolder, storeFiltersOf } from "../../src/search/facets.js";

/**
 * A folder pick typed before any path is known carries a leaf word, not a server path. A shared link
 * kept only the path, so reopening the question returned none of the folders' filters and Work and
 * Other came back beside Bills. The leaf word now travels as its own field and comes back the same.
 */
const translate = (key: string): string => key;
const letter = (folder: string): EngineMessage => ({ folder }) as unknown as EngineMessage;

/** Keep only the nonempty fields the address door reads back. */
function share(words: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SEARCH_LINK_FIELDS) {
    const value = words[key];
    if (value) out[key] = value;
  }
  return out;
}

describe("a device folder filter returns with a shared search link", () => {
  it("keeps a leaf-only folder pick through the address", () => {
    const pressed = [filterOf({ group: "folder", key: "Bills", raw: null }, translate)];
    const words = share(searchLink("tax", pressed, NO_NARROWING));
    expect(words.folder).toBeUndefined();
    expect(words.folderLeaf).toBe("Bills");
    const restored = filtersFromLink(words, translate);
    expect(restored).toEqual([{ group: "folder", label: "Bills" }]);
    // A leaf word never becomes a server path: the store hears nothing about the folder.
    expect(storeFiltersOf(restored)).toBeUndefined();
    const folders = ["Home/Bills", "Work/Bills", "Work/Other"] as const;
    expect(folders.map((f) => matchesFolder(letter(f), restored[0]!))).toEqual([true, true, false]);
  });

  it("lets an exact path win over a leaf word", () => {
    const exact = filterOf({ group: "folder", key: "Bills", raw: "Work/Bills" }, translate);
    const words = share(searchLink("tax", [exact], NO_NARROWING));
    expect(words.folder).toBe("Work/Bills");
    expect(words.folderLeaf).toBeUndefined();
    // Even a link that carries both fields restores only the exact filter.
    const restored = filtersFromLink({ ...words, folderLeaf: "Bills" }, translate);
    expect(restored).toEqual([exact]);
    const folders = ["Work/Bills", "Home/Bills"] as const;
    expect(folders.map((f) => matchesFolder(letter(f), restored[0]!))).toEqual([true, false]);
    // Reserializing keeps the path and drops the leaf word.
    expect(share(searchLink("tax", restored, NO_NARROWING))).toEqual({ q: "tax", folder: "Work/Bills" });
  });
});
