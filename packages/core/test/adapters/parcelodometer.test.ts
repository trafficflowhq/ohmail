import { describe, expect, it } from "vitest";
import {
  FolderChangeGate, parseStatusNotice, type FolderWatchEvent,
} from "../../src/adapters/imap-notify.js";

const atom = (value: string) => ({ type: "ATOM", value });
const literal = (text: string) => ({ type: "LITERAL", value: Buffer.from(text) });

describe("a mailbox count that arrives as literal bytes", () => {
  it("reads a literal MESSAGES and asks for a visit instead of calling the folder unchanged", () => {
    const events: FolderWatchEvent[] = [];
    const gate = new FolderChangeGate({
      ignore: () => false,
      ownWrite: () => false,
      onChange: () => {},
      onEvent: (event) => { events.push(event); },
    });
    try {
      gate.seed({ path: "Work", messages: 2 });
      const notice = parseStatusNotice([atom("Work"), [atom("MESSAGES"), literal("3")]], true);
      if (notice === undefined) throw new Error("the notice vanished");
      expect(notice.messages).toBe(3);
      gate.notice(notice);
      expect(events).toContain("change");
      expect(events).not.toContain("same");
    } finally {
      gate.close();
    }
  });

  it("keeps a full-width literal modseq, an ordinary uidNext, and skips a malformed literal value", () => {
    const notice = parseStatusNotice([
      atom("Work"),
      [
        atom("HIGHESTMODSEQ"), literal("18446744073709551615"),
        atom("UIDNEXT"), atom("9"),
        atom("MESSAGES"), literal("3x"),
      ],
    ], true);
    expect(notice).toEqual({ path: "Work", uidNext: 9, highestModseq: "18446744073709551615" });
  });
});