import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { openTargetFor, readerMessageFor, type OpenTarget } from "../../src/search/open-target.js";

/**
 * THE JOURNEY OF A SEARCH HIT: readable in the reader before its destination list arrives,
 * and — once it has arrived — opened at that list, in the right mailbox, at the exact letter.
 * Each round draws its narrowing and mailbox from a fixed seed, so a failing round names
 * itself through its message id.
 */

const FOLDERS = [
  "INBOX",
  "ohmail/News",
  "ohmail/Receipts",
  "ohmail/Screened",
  "ohmail/Quarantine",
  "Projects",
];
const MAILBOXES = ["west", "east"];

let seed = 102;
const draw = (choices: number): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor((seed / 4294967296) * choices);
};

const STAMP = "2026-08-04T09:00:00.000Z";

const hit = (round: number, mailboxId: string, folder: string): EngineMessage => ({
  id: `m${round}`,
  accountId: "acct",
  mailboxId,
  threadId: null,
  messageIdHeader: null,
  subject: `letter ${round}`,
  from: { name: null, address: "sender@ex.example" },
  to: [],
  cc: [],
  date: STAMP,
  // The folders feature admits paths the six-folder union never names; the sibling wiring
  // test casts the same way.
  folder: folder as EngineMessage["folder"],
  snippet: "snippet",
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
  updatedAt: STAMP,
});

interface Round {
  folder: string;
  narrow: boolean;
  hit: EngineMessage;
}

const ROUNDS: Round[] = [];
for (let round = 0; round < 24; round += 1) {
  const folder = FOLDERS[round % FOLDERS.length];
  const narrow = draw(2) === 1;
  const mailboxId = MAILBOXES[draw(2)];
  ROUNDS.push({ folder, narrow, hit: hit(round, mailboxId, folder) });
}

// ONE LOAD FLAG DRIVES ALL THREE CALLBACKS: unloaded, no list holds the hit and no row speaks
// for its sender; loaded, they answer as a settled mirror would — and both mailboxes' Projects
// folder gets its own id, because two mailboxes may name the same folder.
let loaded = false;
const holds = (): boolean => loaded;
const rowFor = (): string | null => (loaded ? "group" : null);
const folderTargetFor = (m: EngineMessage): string | null => (loaded ? `box-${m.mailboxId}` : null);

const open = (round: Round): OpenTarget =>
  openTargetFor(round.hit, round.narrow, rowFor, undefined, undefined, holds, folderTargetFor);

const destinationFor = (round: Round): OpenTarget => {
  const { hit: m } = round;
  switch (round.folder) {
    case "INBOX":
      return { kind: "ohbox", id: m.id, reader: round.narrow };
    case "ohmail/News":
      return { kind: "stream", view: "reads", id: m.id };
    case "ohmail/Receipts":
      return { kind: "stream", view: "receipts", id: m.id };
    case "ohmail/Screened":
      return { kind: "screener", segment: "screened", row: "group", letter: m.id };
    case "ohmail/Quarantine":
      return { kind: "screener", segment: "spam", row: "group", letter: m.id };
    default:
      return { kind: "folder", folderId: `box-${m.mailboxId}`, id: m.id };
  }
};

describe("a search hit before and after its destination loads", () => {
  it("unloaded, every folder opens the reader, and the reader shows the carried hit", () => {
    loaded = false;
    for (const round of ROUNDS) {
      expect(open(round)).toEqual({ kind: "reader", id: round.hit.id });
      // The reader over an empty mirror shows the row search carried; once the mirror holds a
      // copy, that copy wins — even when its subject changed.
      expect(
        readerMessageFor(
          round.hit.id,
          () => undefined,
          round.hit,
          () => false,
        ),
      ).toBe(round.hit);
      const mirrored = { ...round.hit, subject: "a different subject" };
      expect(
        readerMessageFor(
          round.hit.id,
          () => mirrored,
          round.hit,
          () => false,
        ),
      ).toBe(mirrored);
    }
  });

  it("loaded, each folder opens its own destination, and dropping the load returns the reader", () => {
    loaded = true;
    for (const round of ROUNDS) {
      expect(open(round)).toEqual(destinationFor(round));
    }
    loaded = false;
    for (const round of ROUNDS) {
      expect(open(round)).toEqual({ kind: "reader", id: round.hit.id });
    }
  });
});
