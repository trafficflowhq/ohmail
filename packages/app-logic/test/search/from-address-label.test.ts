import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { facetGroupsOf, filterOf, storeFiltersOf } from "../../src/search/facets.js";

/**
 * A display name that happens to equal another sender's address must not wear that sender's own
 * label: the row then shows its address, so the three names stay distinct and the third filter
 * still sends its own sender.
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

describe("the From chips reserve the displayed addresses", () => {
  it("shows the address of the row whose name equals another sender's address", () => {
    const east = addressOf("east");
    const west = addressOf("west");
    const north = addressOf("north");
    const items = fromGroup([
      letter("letter-east", east, "Desk"),
      letter("letter-west", west, "Desk"),
      letter("letter-north", north, east),
    ]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      [east, 1],
      [west, 1],
      [north, 1],
    ]);
    const third = filterOf(items[2]!.pick, translate);
    expect(storeFiltersOf([third])).toEqual({ sender: north });
  });

  it("keeps the visible display name while no name collides with an address", () => {
    const north = addressOf("north");
    const items = fromGroup([letter("letter-north", north, "Studio")]);
    expect(items.map((i) => [i.label, i.count])).toEqual([["Studio", 1]]);
    expect(storeFiltersOf([filterOf(items[0]!.pick, translate)])).toEqual({ sender: north });
  });
});
