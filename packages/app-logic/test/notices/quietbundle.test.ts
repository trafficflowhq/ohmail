/** @vitest-environment jsdom */
/** A held new-mail notice goes quiet once the whole batch it counted was read on another device. */
import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, noticeChoicesOf, type SyncChange } from "@ohmail/client-engine";
import { NoticeCaller, type HostNoticeEmitter } from "../../src/notices/use-notices.js";

const AT = "2026-11-17T09:00:00.000Z";
let seq = 0;

function letter(id: string): SyncChange {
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
    folder: "INBOX",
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

function readOf(change: SyncChange): SyncChange {
  return {
    ...change,
    op: "update",
    seq: ++seq,
    entity: { ...(change.entity as object), unread: false },
  } as SyncChange;
}

function callerOf() {
  const emitter: HostNoticeEmitter = {
    carries: ["ohbox"],
    acts: [],
    ahead: "none",
    post: () => true,
    takeBack: () => {},
  };
  const post = vi.spyOn(emitter, "post");
  const caller = new NoticeCaller(emitter, {
    choices: () => noticeChoicesOf({ showMailDetails: false }, null, { ohcalPhone: false }),
    permission: () => "granted",
    devices: () => null,
    atDevices: () => null,
    told: { read: () => null, write: () => {} },
    calendar: "none",
  });
  return { caller, post };
}

it("a batch posts once with no target, holds while one arrival is unread, and goes false once all were read", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  await store.applyChanges([letter("earlier")]);
  caller.settle("acct", store, Date.parse(AT));
  const first = letter("first-of-batch");
  const second = letter("second-of-batch");
  await store.applyChanges([first, second]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]![0]).toMatchObject({ kind: "ohbox", count: 2 });
  expect(post.mock.calls[0]![2]).toBeUndefined();
  const held = post.mock.calls[0]![1]!;
  await store.applyChanges([readOf(first)]);
  caller.settle("acct", store, Date.parse(AT));
  expect(held()).toBe(true);
  await store.applyChanges([readOf(second)]);
  caller.settle("acct", store, Date.parse(AT));
  expect(held()).toBe(false);
  expect(post).toHaveBeenCalledTimes(1);
});
