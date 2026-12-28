import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, storeFiltersOf } from "../../src/search/facets.js";

/**
 * A display name made only of characters that paint nothing reads as empty on the chip. Such a row
 * wears its address instead, and the filter still carries the sender's real address.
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

const addressOf = (part: string): string => [part, "example.invalid"].join("@");

const invisibles: readonly [string, string][] = [
  ["zero width space with a word joiner", String.fromCharCode(8203, 8288)],
  ["a soft hyphen", String.fromCharCode(173)],
];

describe("a From name that reads as nothing on screen falls back to the address", () => {
  it.each(invisibles)("shows the address behind a name of %s", (_what, name) => {
    const address = addressOf("hollow");
    const items = fromGroup([letter("letter-hush", address, name)]);
    expect(items.map((i) => [i.label, i.count])).toEqual([[address, 1]]);
    expect(storeFiltersOf([filterOf(items[0]!.pick, translate)])).toEqual({ sender: address });
  });

  it("keeps a visible name and its raw pick", () => {
    const address = addressOf("atelier");
    const items = fromGroup([letter("letter-studio", address, "Studio")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([["Studio", 1]]);
    expect(storeFiltersOf([filterOf(items[0]!.pick, translate)])).toEqual({ sender: address });
  });
});
