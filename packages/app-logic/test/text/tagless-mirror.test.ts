import { describe, expect, it } from "vitest";
import { tagsOfMessage } from "../../src/text/format.js";
import type { EngineMessage, TagEntity } from "@ohmail/wire";

/**
 * AN OLDER ROW WITHOUT ITS LABEL LIST. A mirror's message type declares `labels`, but a row
 * written by an older build can lack the property entirely, and the tag lookup threw reading
 * `includes` of undefined. The rail already draws such a row as untagged; the lookup must too.
 */

const east: TagEntity = { id: "tag-east", name: "east", hue: "moss" };
const west: TagEntity = { id: "tag-west", name: "west", hue: "moss" };
const tags = [east, west];

describe("tag lookup over a tagless mirror row", () => {
  it("a row without a labels property reads as carrying no tags", () => {
    const old = { id: "old" } as unknown as EngineMessage;
    expect(tagsOfMessage(old, tags)).toEqual([]);
  });

  it("a row keeps the account tag order and leaves its own labels untouched", () => {
    const letter = {
      id: "letter",
      labels: ["tag-west", "tag-stale", "tag-east"],
    } as unknown as EngineMessage;
    expect(tagsOfMessage(letter, tags)).toEqual([east, west]);
    expect(letter.labels).toEqual(["tag-west", "tag-stale", "tag-east"]);
  });
});
