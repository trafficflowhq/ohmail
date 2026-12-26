import { describe, expect, it } from "vitest";

import { VIEW_OF_FOLDER } from "../src/types.js";

/*
 * Mailbox folder names are arbitrary strings, so a lookup of `VIEW_OF_FOLDER` must only ever see the
 * own keys of the map: a name like "constructor" or "__proto__" must answer undefined, not a member
 * of Object.prototype. The reader (placeOfFolder) falls back to null on a missing view, so the
 * dictionary lookup has to be prototype-free for that fallback to work.
 */
const view: Record<string, string | undefined> = VIEW_OF_FOLDER;

describe("the folder-to-view map answers only its own keys", () => {
  it("has no view for the names an object prototype would answer", () => {
    expect(view["constructor"]).toBeUndefined();
    expect(view["__proto__"]).toBeUndefined();
  });

  it("still maps every folder it was written for", () => {
    expect(view["INBOX"]).toBe("ohbox");
    expect(view["ohmail/Reads"]).toBe("reads");
    expect(view["ohmail/News"]).toBe("reads");
  });
});