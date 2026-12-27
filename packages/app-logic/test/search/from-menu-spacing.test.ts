import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, storeFiltersOf } from "../../src/search/facets.js";

/**
 * The menu collapses a doubled space, so "Blue  Desk" and "Blue Desk" would read as one choice while
 * pressing them picks different people; both then wear their own address. A name padded around another
 * sender's address likewise reads as that address and falls back to the padded sender's own address.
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

describe("the From choices where a collapsed space hides the difference", () => {
  it("shows both addresses where one name differs only by a doubled space", () => {
    const east = addressOf("east");
    const west = addressOf("west");
    const north = addressOf("north");
    const items = fromGroup([
      letter("letter-east", east, "Blue  Desk"),
      letter("letter-west", west, "Blue Desk"),
      letter("letter-north", north, "West"),
    ]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      [east, 1],
      [west, 1],
      ["West", 1],
    ]);
    const second = filterOf(items[1]!.pick, translate);
    expect(storeFiltersOf([second])).toEqual({ sender: west });
  });

  it("shows the padded sender's own address where the name reads as another sender's address", () => {
    const east = addressOf("east");
    const west = addressOf("west");
    const items = fromGroup([letter("letter-east", east, ` ${west} `), letter("letter-west", west, "West")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      [east, 1],
      ["West", 1],
    ]);
  });
});
