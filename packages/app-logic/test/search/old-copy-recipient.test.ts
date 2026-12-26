import { describe, expect, it } from "vitest";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { SearchIndex } from "@ohmail/client-engine";
import { narrowingMatch } from "../../src/search/narrowing.js";
import type { SearchNarrowing } from "../../src/search/question.js";

/**
 * OLD ROWS AN OLDER BUILD STORED: they may lack `to` and `cc` entirely. Narrowing and search must read them
 * without throwing, and the missing lists must answer as empty.
 */

const pine: EmailAddress = { name: null, address: "pine" };
const cedar: EmailAddress = { name: null, address: "cedar" };

function letter(id: string): EngineMessage {
  return {
    id,
    accountId: "acct-one",
    mailboxId: "box-one",
    threadId: null,
    messageIdHeader: null,
    subject: `note ${id}`,
    from: pine,
    to: [],
    cc: [],
    date: "2026-06-20T10:00:00.000Z",
    folder: "INBOX",
    snippet: "",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: "2026-06-20T10:00:00.000Z",
  };
}

// The legacy rows: `to` and `cc` taken off by destructuring, the shape then cast to EngineMessage.
const { to: droppedTo, ...restCc } = letter("old-copy");
const ccOnly: EngineMessage = { ...restCc, cc: [{ name: null, address: "Cedar" }] } as EngineMessage;

const { cc: droppedCc, ...restBare } = letter("old-bare");
const noLists: EngineMessage = { ...restBare, to: [] } as EngineMessage;

const toCedar: EngineMessage = { ...letter("old-to"), to: [cedar], cc: [] };

const asksToCedar: SearchNarrowing = {
  person: { address: "cedar", name: null, dir: "to" },
  unread: false,
  date: null,
};

describe("older letters without a complete recipient list", () => {
  it("answers a recipient question from the Cc list when To is absent", () => {
    expect(narrowingMatch(asksToCedar)(ccOnly)).toBe(true);
  });

  it("treats an empty To and an absent Cc as no recipient, not an error", () => {
    expect(narrowingMatch(asksToCedar)(noLists)).toBe(false);
  });

  it("keeps the ordinary To match with an empty Cc", () => {
    expect(narrowingMatch(asksToCedar)(toCedar)).toBe(true);
  });

  for (const row of [ccOnly, noLists]) {
    it(`searches a prefix of the subject on the incomplete row ${row.id}`, () => {
      const index = new SearchIndex();
      index.add({ ...row, subject: "report.pdf" });
      expect(index.search("report.p").items.map((h) => h.message.id)).toEqual([row.id]);
    });
  }
});
