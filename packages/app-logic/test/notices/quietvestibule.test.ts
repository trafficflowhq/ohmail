/** @vitest-environment jsdom */
/** A waiting-sender notice goes false when the last waiting sender leaves before the page draws it. */
import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, noticeChoicesOf, type SyncChange } from "@ohmail/client-engine";
import { NoticeCaller, type HostNoticeEmitter } from "../../src/notices/use-notices.js";

const AT = "2026-11-17T09:00:00.000Z";
let seq = 0;

function letter(id: string, folder: string): SyncChange {
  const entity = {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "Review",
    from: { name: "", address: "someone@example.test" },
    to: [],
    cc: [],
    date: AT,
    folder,
    snippet: "",
    unread: true,
    hasAttachments: false,
    attachmentCount: 0,
    attachments: [],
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
    updatedAt: AT,
  };
  return { type: "message", op: "create", id, seq: ++seq, updatedAt: AT, entity } as SyncChange;
}

function callerOf() {
  const emitter: HostNoticeEmitter = {
    carries: ["screener"],
    acts: [],
    ahead: "none",
    post: () => true,
    takeBack: () => {},
  };
  const post = vi.spyOn(emitter, "post");
  const caller = new NoticeCaller(emitter, {
    choices: () => noticeChoicesOf({ showMailDetails: false, screener: true }, null, { ohcalPhone: false }),
    permission: () => "granted",
    devices: () => null,
    atDevices: () => null,
    told: { read: () => null, write: () => {} },
    calendar: "none",
  });
  return { caller, post };
}

it("one waiting sender posts once, and the held check goes false when that sender's letter is filed away", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("waited-one", "ohmail/Screener")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]![0]).toMatchObject({ kind: "screener", count: 1 });
  const held = post.mock.calls[0]![1]!;
  expect(held()).toBe(true);
  const moved = letter("waited-one", "INBOX");
  await store.applyChanges([{ ...moved, op: "update", seq: ++seq } as SyncChange]);
  caller.settle("acct", store, Date.parse(AT));
  expect(held()).toBe(false);
  expect(post).toHaveBeenCalledTimes(1);
});
