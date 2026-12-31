import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { historyFolder } from "../../src/history/place-of.js";

const letter = (folder: string, physicalFolder?: string): EngineMessage =>
  ({ id: "a", folder, physicalFolder }) as unknown as EngineMessage;

describe("the folder History names for a letter", () => {
  it("is the place the lists show where the letter lies in the server's Inbox", () => {
    expect(historyFolder(letter("INBOX"), new Map([["a", "ohmail/Screener"]]))).toBe("ohmail/Screener");
    expect(historyFolder(letter("ohmail/Screener", "INBOX"), new Map([["a", "ohmail/Screener"]]))).toBe(
      "ohmail/Screener",
    );
  });

  it("is the folder it lies in everywhere else, and where the lists have no place for it", () => {
    expect(historyFolder(letter("ohmail/Reads"), new Map([["a", "INBOX"]]))).toBe("ohmail/Reads");
    expect(historyFolder(letter("INBOX"), new Map([["a", null]]))).toBe("INBOX");
    expect(historyFolder(letter("INBOX"), new Map())).toBe("INBOX");
    expect(historyFolder(letter("INBOX"), null)).toBe("INBOX");
  });
});
