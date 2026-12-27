/** @vitest-environment jsdom */
/** A new-mail notice held by the browser goes quiet once the letter is read on another device. */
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
    from: { name: "Ada", address: "someone@example.test" },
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

function callerOf(details: boolean) {
  const emitter: HostNoticeEmitter = {
    carries: ["ohbox"],
    acts: [],
    ahead: "none",
    showsMailDetails: details,
    post: () => true,
    takeBack: () => {},
  };
  const post = vi.spyOn(emitter, "post");
  const caller = new NoticeCaller(emitter, {
    choices: () => noticeChoicesOf({ showMailDetails: details }, null, { ohcalPhone: false }),
    permission: () => "granted",
    devices: () => null,
    atDevices: () => null,
    told: { read: () => null, write: () => {} },
    calendar: "none",
  });
  return { caller, post };
}

it("the held callback stays true while the single letter is still unread", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf(true);
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("single-letter")]);
  caller.settle("acct", store, Date.parse(AT));
  const held = post.mock.calls[0]![1]!;
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(1);
  expect(held()).toBe(true);
});

it("a letter read on another device quiets the held callback", async () => {
  for (const details of [true, false]) {
    const store = new MemoryMirrorStore();
    await store.load();
    const { caller, post } = callerOf(details);
    caller.settle("acct", store, Date.parse(AT));
    await store.applyChanges([letter("same-letter")]);
    caller.settle("acct", store, Date.parse(AT));
    const held = post.mock.calls[0]![1]!;
    const change = letter("same-letter");
    await store.applyChanges([
      { ...change, op: "update", entity: { ...(change.entity as object), unread: false } } as SyncChange,
    ]);
    caller.settle("acct", store, Date.parse(AT));
    expect(held(), JSON.stringify(details)).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  }
});
