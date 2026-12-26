import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, matchesFacet, storeFiltersOf } from "../../src/search/facets.js";

/**
 * Before the archive's summary lands, the From chips are counted over the rows on the device. Two senders whose
 * letters share one display name must stay two separate choices, each carrying the address its filter sends, so
 * pressing one never matches the other and the press still narrows the question sent to the store.
 */
const translate = (key: string): string => key;

const letter = (id: string, address: string, name: string | null): EngineMessage =>
  ({
    id,
    threadId: null,
    folder: "INBOX",
    hasAttachments: false,
    from: { name, address },
  }) as unknown as EngineMessage;

const fromGroup = (rows: readonly EngineMessage[]) => {
  const groups = facetGroupsOf(null, false, () => rows, [], translate);
  const group = groups.find((g) => g.group === "from");
  expect(group, "the rows fallback still shows a From group").toBeDefined();
  return group!.items;
};

describe("the From chips over the rows before the summary lands", () => {
  it("keeps two senders with the same display name as two choices, each with its own address", () => {
    const items = fromGroup([letter("letter-east", "east", "Desk"), letter("letter-west", "west", "Desk")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      ["east", 1],
      ["west", 1],
    ]);
    const first = filterOf(items[0]!.pick, translate);
    expect(storeFiltersOf([first])).toEqual({ sender: "east" });
    expect(matchesFacet(letter("probe-one", "east", "Desk"), first)).toBe(true);
    expect(matchesFacet(letter("probe-two", "west", "Desk"), first)).toBe(false);
  });

  it("keeps the visible display name while one sender stands alone", () => {
    const items = fromGroup([letter("letter-east", "east", "Desk")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([["Desk", 1]]);
    expect(storeFiltersOf([filterOf(items[0]!.pick, translate)])).toEqual({ sender: "east" });
  });
});
