import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, storeFiltersOf } from "../../src/search/facets.js";

/**
 * Two spellings of one accented name — precomposed, or base plus a combining accent — are the same
 * visible label: both rows then wear their own address, and the press still sends its own sender.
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

describe("the From chips under two spellings of one accented name", () => {
  it("shows both addresses where precomposed and decomposed names look alike", () => {
    const east = addressOf("east");
    const west = addressOf("west");
    const north = addressOf("north");
    const items = fromGroup([
      letter("letter-east", east, "café"),
      letter("letter-west", west, "cafe\u0301"),
      letter("letter-north", north, "Desk"),
    ]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      [east, 1],
      [west, 1],
      ["Desk", 1],
    ]);
    const second = filterOf(items[1]!.pick, translate);
    expect(storeFiltersOf([second])).toEqual({ sender: west });
  });

  it("keeps the original decomposed spelling byte for byte while no name collides", () => {
    const west = addressOf("west");
    const items = fromGroup([letter("letter-west", west, "cafe\u0301")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([["cafe\u0301", 1]]);
  });
});
