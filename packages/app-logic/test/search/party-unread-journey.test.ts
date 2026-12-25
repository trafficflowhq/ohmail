import { describe, expect, it } from "vitest";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import type { SearchHit } from "@ohmail/client-engine";
import { applyNarrowing } from "../../src/search/narrowing.js";
import type { SearchNarrowing } from "../../src/search/question.js";
import type { SearchPerson } from "../../src/search/types.js";

/**
 * FOLLOW ONE PERSON THROUGH THEIR MAIL: a reader picks a person, changes sides, opens an unread result
 * and moves on. Twenty drawn rounds, one fixed seed, so a failure can name the round that turned.
 */

const SEED = 100;
let state = SEED;

function draw(n: number): number {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 4294967296) * n);
}

const cedar: EmailAddress = { name: null, address: "cedar@example.invalid" };
const pine: EmailAddress = { name: null, address: "pine@example.invalid" };

function letter(id: string, from: EmailAddress, to: EmailAddress[], cc: EmailAddress[]): EngineMessage {
  return {
    id,
    accountId: "acct-one",
    mailboxId: "box-one",
    threadId: null,
    messageIdHeader: null,
    subject: `note ${id}`,
    from,
    to,
    cc,
    date: "2026-06-20T10:00:00.000Z",
    folder: "INBOX",
    snippet: "",
    unread: true,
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

function hit(id: string, from: EmailAddress, to: EmailAddress[], cc: EmailAddress[]): SearchHit {
  return { message: letter(id, from, to, cc), score: 1, matches: [] };
}

// A written by Cedar, B to Cedar, C cc'd on a letter Cedar receives, D with neither.
function freshRows(): SearchHit[] {
  return [
    hit("letter-a", cedar, [pine], []),
    hit("letter-b", pine, [cedar], []),
    hit("letter-c", pine, [pine], [cedar]),
    hit("letter-d", pine, [pine], []),
  ];
}

const shown = (list: readonly SearchHit[], n: SearchNarrowing, openId: string | null): string[] =>
  applyNarrowing(list, n, openId).map(({ message }) => message.id);

const DIRECTIONS = ["any", "from", "to"] as const;

describe("the person's journey through narrowing", () => {
  it("reads one result of a narrowed question, lets it go, and drops the filters", () => {
    state = SEED;
    for (let round = 0; round < 20; round++) {
      const dir = round < 3 ? DIRECTIONS[round] : DIRECTIONS[draw(3)];
      // The filter spells the address in another case than the rows.
      const person: SearchPerson = { address: "Cedar@Example.invalid", name: "Cedar", dir };
      const question: SearchNarrowing = { person, unread: true, date: null };
      const eligible =
        dir === "any"
          ? ["letter-a", "letter-b", "letter-c"]
          : dir === "from"
            ? ["letter-a"]
            : ["letter-b", "letter-c"];
      const rows = freshRows();

      expect(shown(rows, question, null), `round ${round}, dir ${dir}`).toEqual(eligible);

      // One eligible result is opened and read: while it stands open, the question still shows all of them;
      // once closed, exactly the others.
      const openedId = eligible[draw(eligible.length)];
      const readOne = rows.map((h) =>
        h.message.id === openedId ? { message: { ...h.message, unread: false }, score: 1, matches: [] } : h,
      );
      expect(shown(readOne, question, openedId), `round ${round}, dir ${dir}, opened ${openedId}`).toEqual(
        eligible,
      );
      const others = eligible.filter((id) => id !== openedId);
      expect(shown(readOne, question, null), `round ${round}, dir ${dir}, opened ${openedId} closed`).toEqual(
        others,
      );

      // Unread goes off with the person kept: the full eligible set comes back.
      const noUnread: SearchNarrowing = { person, unread: false, date: null };
      expect(shown(rows, noUnread, null), `round ${round}, dir ${dir}, unread off`).toEqual(eligible);

      // The person goes too: every row shows, in the input order.
      const bare: SearchNarrowing = { person: null, unread: false, date: null };
      expect(shown(rows, bare, null), `round ${round}, dir ${dir}, person off`).toEqual([
        "letter-a",
        "letter-b",
        "letter-c",
        "letter-d",
      ]);

      // The changes were copies: the rows this round started with stay unread.
      expect(
        rows.every(({ message }) => message.unread),
        `round ${round}, rows untouched`,
      ).toBe(true);
    }
  });
});
