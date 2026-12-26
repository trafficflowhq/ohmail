/**
 * MARK ALL READ counts letters, not rows: a letter under two tags shows twice in the flattened list, but the menu's
 * count and the ids it marks must hold each letter once.
 */
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { unreadIdsOf } from "../../src/place-list/mark-all-read.js";

describe("unreadIdsOf", () => {
  it("names each unread letter once when a letter carries two tags", () => {
    // The flattened all-tags list, a letter under two tags shown twice.
    const rows = [
      { id: "a", unread: true },
      { id: "c", unread: false },
      { id: "b", unread: true },
      { id: "a", unread: true },
    ];
    expect(unreadIdsOf(rows)).toEqual(["a", "b"]);
  });

  it("keeps the traversal order and lets no read row reserve a place", () => {
    const rows = [
      { id: "a", unread: false },
      { id: "b", unread: true },
      { id: "a", unread: true },
    ];
    expect(unreadIdsOf(rows)).toEqual(["b", "a"]);
  });
});
