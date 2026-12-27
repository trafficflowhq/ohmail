import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";
import { facetGroupsOf, filterOf, storeFiltersOf } from "../../src/search/facets.js";

/**
 * One lookalike character — a zero width space, a discretionary hyphen — hides between the letters
 * of the same name on two senders, or on two mailboxes, and reads alike on screen. The key strips
 * it, so the two choices stay told apart by their own addresses.
 */
const translate = (key: string): string => key;

const letter = (id: string, address: string, name: string): EngineMessage =>
  ({
    id,
    threadId: null,
    folder: "INBOX",
    hasAttachments: false,
    from: { name, address },
  }) as unknown as EngineMessage;

const addressOf = (part: string): string => [part, "example.invalid"].join("@");

const fact = (id: string, name: string): MailboxLabelFact => ({
  id,
  address: addressOf(id),
  displayName: name,
});

const fromItems = (rows: readonly EngineMessage[]) => {
  const group = facetGroupsOf(null, false, () => rows, [], translate).find((g) => g.group === "from");
  expect(group, "the rows fallback still shows a From group").toBeDefined();
  return group!.items;
};

describe("two choices whose names read alike through a lookalike character", () => {
  it.each([
    ["a zero width space", "\u200b", "Stud\u200Bio", "Studio"],
    ["a discretionary hyphen", "\u00ad", "Stud\u00adio", "Studio"],
  ])(
    "keeps both senders as their own addresses with %s between the letters",
    (_case, mark, sneaky, plain) => {
      const east = addressOf("east");
      const south = addressOf("south");
      const north = addressOf("north");
      const items = fromItems([
        letter("letter-east", east, plain),
        letter("letter-south", south, sneaky),
        letter("letter-north", north, "West"),
      ]);
      expect(items.map((i) => [i.label, i.count])).toEqual([
        [east, 1],
        [south, 1],
        ["West", 1],
      ]);
      const second = filterOf(items[1]!.pick, translate);
      expect(storeFiltersOf([second])).toEqual({ sender: south });

      const facts = [fact("east", plain), fact("south", sneaky), fact("north", "West")];
      const resolve = mailboxLabelResolver(facts);
      expect([resolve("east"), resolve("south")]).toEqual([east, south]);
      expect([resolve("east", "label"), resolve("south", "label")]).toEqual([null, null]);
      expect([resolve("east", "short"), resolve("south", "short")]).toEqual(["east", "south"]);
      expect(resolve("north", "label")).toBe("West");
    },
  );

  it("keeps a plainly distinct name in both forms", () => {
    const east = addressOf("east");
    const south = addressOf("south");
    const north = addressOf("north");
    const items = fromItems([
      letter("letter-east", east, "Studio"),
      letter("letter-south", south, "Studio"),
      letter("letter-north", north, "West"),
    ]);
    expect(items.map((i) => [i.label, i.count])).toEqual([
      [east, 1],
      [south, 1],
      ["West", 1],
    ]);
    const resolve = mailboxLabelResolver([
      fact("east", "Studio"),
      fact("south", "Studio"),
      fact("north", "West"),
    ]);
    expect(resolve("north")).toBe("West");
    expect(resolve("north", "label")).toBe("West");
    expect(resolve("north", "short")).toBe("West");
  });
});
