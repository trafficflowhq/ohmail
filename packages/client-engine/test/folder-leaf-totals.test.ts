import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * FOLDER FACET COUNTS UNDER A FOLDER NAMED AFTER A PROTOTYPE KEY.
 *
 * Reported: two hits under `Boxes/constructor` answered a folder count of
 * `function Object() { [native code] }11` — a string where a number belongs.
 * Two holes let prototype names in:
 *
 *  ·  `VIEW_OF_FOLDER[m.folder]` on a plain object: a top-level folder named
 *     `constructor` finds `Object.prototype.constructor`, so the "view" became
 *     the function itself and its source text the facet key;
 *  ·  the running count `facets.folder[view]` on `{}`: reading `constructor`
 *     or `toString` before writing finds the prototype's function, and the
 *     first `+ 1` concatenates onto its source text instead of counting.
 *
 * The fix keeps both reads to own properties: the view map is consulted with a
 * hasOwnProperty test and the counts live in a null-prototype record. The
 * public shape does not change — still `Record<string, number>`, one entry per
 * leaf, still JSON.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-09-08T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

function msg(o: { id: string; folder: string }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: "Station",
    from: { name: null, address: "someone@mail.test" },
    snippet: "",
    date: "2026-09-01T09:00:00.000Z",
    folder: o.folder as EngineMessage["folder"],
  };
}

/** A fresh index per case, two distinct ids, both under the given folder. */
function corpus(folder: string): SearchIndex {
  const idx = new SearchIndex();
  idx.add(msg({ id: "station-one", folder }));
  idx.add(msg({ id: "station-two", folder }));
  return idx;
}

describe("folder facet totals under a prototype-named folder", () => {
  it("two hits under Boxes/constructor count as the leaf at two", () => {
    const result = corpus("Boxes/constructor").search("station");
    expect(result.items).toHaveLength(2);
    expect(Object.entries(result.facets.folder)).toEqual([["constructor", 2]]);
  });

  it("two hits under a top-level constructor folder count as the leaf at two", () => {
    const result = corpus("constructor").search("station");
    expect(result.items).toHaveLength(2);
    expect(Object.entries(result.facets.folder)).toEqual([["constructor", 2]]);
  });

  it("two hits under Boxes/toString count as the leaf at two", () => {
    const result = corpus("Boxes/toString").search("station");
    expect(result.items).toHaveLength(2);
    expect(Object.entries(result.facets.folder)).toEqual([["toString", 2]]);
  });

  it("keeps the view map for INBOX and the leaf for an ordinary custom folder", () => {
    const inbox = corpus("INBOX").search("station");
    expect(inbox.items).toHaveLength(2);
    expect(Object.entries(inbox.facets.folder)).toEqual([["ohbox", 2]]);
    const july = corpus("Boxes/July").search("station");
    expect(july.items).toHaveLength(2);
    expect(Object.entries(july.facets.folder)).toEqual([["July", 2]]);
  });
});