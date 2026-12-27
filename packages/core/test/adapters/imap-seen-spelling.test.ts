import { describe, it, expect } from "vitest";
import { ImapAdapter } from "../../src/adapters/imap.js";

/**
 * A server may spell the seen flag \SEEN, \seen or \Seen — the page predicate must read all
 * three spellings as read, and \Unseen (nor a missing flag) as unread. Ten readers of the
 * page's items make this decision from `seen`, so one spelling-dependent answer lies ten times.
 */

const cfg = { host: "x", port: 0, secure: false, auth: { user: "u", pass: "p" } };

function fakeClient() {
  const spellings = ["\\SEEN", "\\seen", "\\Seen", "\\Unseen"];
  return {
    capabilities: new Map<string, boolean>([["IDLE", true]]),
    mailbox: false as unknown,
    async list() {
      return [{ path: "Junk", name: "Junk", delimiter: "/", flags: new Set<string>() }];
    },
    async getMailboxLock() {
      client.mailbox = { path: "Junk", exists: 4, uidValidity: 7n };
      return { release() { /* nothing */ } };
    },
    async *fetch(range: string | number[]) {
      const [startRaw, endRaw] = String(range).split(":");
      const start = Number(startRaw);
      const end = Number(endRaw ?? startRaw);
      for (let seqNo = start; seqNo <= Math.min(end, 4); seqNo++) {
        yield {
          uid: seqNo,
          seq: seqNo,
          envelope: { subject: "Note", from: [], date: new Date(Date.UTC(2026, 0, seqNo)), messageId: `<m${seqNo}@example.com>` },
          flags: new Set<string>([spellings[seqNo - 1]!]),
          internalDate: new Date(Date.UTC(2026, 0, seqNo)),
        };
      }
    },
    async logout() { /* nothing */ },
    close() { /* nothing */ },
  };
}

const client = fakeClient();

describe("listFolderPage — the read flag under any server spelling", () => {
  it("uppercase, lowercase and title-case spellings all read as read; \\Unseen stays unread", async () => {
    const adapter = new ImapAdapter(cfg, { client });
    await adapter.connect();
    const page = await adapter.listFolderPage("Junk", {});
    expect(page).not.toBeNull();
    expect(page!.items.map((i) => [i.uid, i.seen])).toEqual([
      [4, false],
      [3, true],
      [2, true],
      [1, true],
    ]);
  });
});