import { describe, expect, it } from "vitest";
import { forwardWords } from "../../src/write/files/Forwarded.js";
import type { Text } from "../../src/text/index.js";

/** What goes with a forward is said where the tiles cannot show it, and only there. */

const t = ((key: string) => key) as unknown as Text;
const said = (key: string) => forwardWords(t, { key, bytes: { size: 5, kept: 5, limit: 5 } }, String);

describe("the line under a forward's files", () => {
  it("says what goes when the files could not be read, or when a removed one goes too", () => {
    expect(said("forwardFilesUnreadAllGo")).toBe("forwarded.allGo");
    expect(said("forwardFilesUnreadKept")).toBe("forwarded.keptGo");
    expect(said("forwardFilesUnreadRemovedGo")).toBe("forwarded.removedGo");
    expect(said("forwardFilesRemovedGo")).toBe("forwarded.removedGo");
  });

  it("stays silent where the heading already counts the files", () => {
    expect(said("forwardFilesLine")).toBeUndefined();
    expect(said("forwardFilesAllGo")).toBeUndefined();
  });
});
