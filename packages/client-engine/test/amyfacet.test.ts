/**
 * THE CHIPS KEEP THEIR PLACES WHEN THE CASE CHANGES: the store groups senders by lower(address)
 * but displays one spelling; the exact answer may spell an address the estimate drew differently.
 * One sender is one lowercase address — the chip stays in its drawn place, in the exact row's spelling.
 */
import { describe, expect, it } from "vitest";
import type { ServerSearchFacets } from "../src/index.js";
import { facetsInPlace } from "../src/store-timeline.js";

const f = (sender: Array<[string, number]>, folder: Record<string, number>): ServerSearchFacets => ({
  folder, sender: sender.map(([address, count]) => ({ address, count })),
  hasAttachments: { true: 0, false: 0 }, unread: { true: 0, false: 0 },
});

describe("a sender stays in place when its address case changes", () => {
  it("the drawn chip keeps its place when the exact answer spells its address with a capital", () => {
    const drawn = f([["amy@example.org", 10], ["bob@example.org", 9]], {});
    const exact = f([["bob@example.org", 10], ["Amy@example.org", 9]], {});
    const out = facetsInPlace(drawn, exact);
    expect(out.sender).toEqual([
      { address: "Amy@example.org", count: 9 },
      { address: "bob@example.org", count: 10 },
    ]);
  });

  it("a drawn sender keeps its place before a newcomer, both in the exact answer's order", () => {
    const drawn = f([["amy@example.org", 4]], {});
    const exact = f([["Amy@example.org", 12], ["cy@example.org", 3]], {});
    const out = facetsInPlace(drawn, exact);
    expect(out.sender).toEqual([
      { address: "Amy@example.org", count: 12 },
      { address: "cy@example.org", count: 3 },
    ]);
  });
});