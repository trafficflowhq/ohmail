import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { filterOf, matchesFolder, storeFiltersOf } from "../../src/search/facets.js";

/**
 * After typing, a folder pick carries the store's own path but not yet the exact-path mark. Until it does,
 * matching falls back to the display leaf, so Work/Bills also lists Home/Bills. The device's answer must
 * hold until the store answers: the pick's path narrows exactly, as the store's own filter does.
 */
const translate = (key: string): string => key;

const letter = (folder: string): EngineMessage => ({ folder }) as unknown as EngineMessage;

describe("a folder pick with a known path narrows the device's own paint", () => {
  it("lists only the picked path, as the store's folder filter does", () => {
    const filter = filterOf({ group: "folder", key: "Work/Bills", raw: "Work/Bills" }, translate);
    const folders = ["Work/Bills", "Home/Bills"] as const;
    expect(folders.map((f) => matchesFolder(letter(f), filter))).toEqual([true, false]);
    // The same answer the store's own folder predicate would give for these letters.
    const sent = storeFiltersOf([filter])!.folder!;
    expect(folders.map((f) => f === sent)).toEqual([true, false]);
  });

  it("keeps a pathless device group matching every same-leaf path", () => {
    const filter = filterOf({ group: "folder", key: "Bills", raw: null }, translate);
    const folders = ["Work/Bills", "Home/Bills"] as const;
    expect(folders.map((f) => matchesFolder(letter(f), filter))).toEqual([true, true]);
    expect(storeFiltersOf([filter])).toBeUndefined();
  });
});
