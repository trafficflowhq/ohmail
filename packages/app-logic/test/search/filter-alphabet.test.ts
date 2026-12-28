/** @vitest-environment jsdom */
/** Sorting follows the interface's language, not the device's own locale. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSearchPlaceInventory } from "../../src/search/place-inventory.js";
import { useSearchTags } from "../../src/search/live.js";

vi.mock("../../src/text/format-words.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/format-words.js")>()),
  activeFormatLocale: () => "de",
}));

type TagsEngine = Parameters<typeof useSearchTags>[0];

const engineFor = (folders: readonly string[]): TagsEngine =>
  ({
    read: () => ({
      stampOf: () => 1,
      list: (type: string) =>
        folders.map((folder) => (type === "tag" ? { id: folder, name: folder } : { folder })),
    }),
    searchPlaces: () => Promise.resolve(null),
  }) as unknown as TagsEngine;

const onSwedishDevice = (body: () => void): void => {
  const original = String.prototype.localeCompare;
  vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (
    this: string,
    that: string,
    locales?: string | string[],
    options?: Intl.CollatorOptions,
  ) {
    return original.call(this, that, locales ?? "sv", options);
  });
  try {
    body();
  } finally {
    vi.restoreAllMocks();
  }
};

describe("search tags and folder counts sort in the interface's language", () => {
  afterEach(cleanup);

  it("gives tags and mirror folders in German order on a Swedish device", () => {
    onSwedishDevice(() => {
      const engine = engineFor(["Zug", "Ärzte", "Basel"]);
      const { result } = renderHook(() => ({
        tags: useSearchTags(engine, true),
        folders: useSearchPlaceInventory(engine, "acct"),
      }));
      expect(result.current.tags?.map((tag) => tag.name)).toEqual(["Ärzte", "Basel", "Zug"]);
      expect(result.current.folders.map((row) => row.label)).toEqual(["Ärzte", "Basel", "Zug"]);
    });
  });

  it("keeps German order within equal counts and puts the fullest folder first", () => {
    onSwedishDevice(() => {
      const engine = engineFor(["Zug", "Zug", "Ärzte", "Basel"]);
      const { result } = renderHook(() => useSearchPlaceInventory(engine, "acct"));
      expect(result.current.map((row) => [row.label, row.count])).toEqual([
        ["Zug", 2],
        ["Ärzte", 1],
        ["Basel", 1],
      ]);
    });
  });
});
