/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, noticeChoicesOf, type SyncChange } from "@ohmail/client-engine";
import { NoticeCaller, type HostNoticeEmitter } from "../../src/notices/use-notices.js";
const AT = "2026-11-17T09:00:00.000Z";
let seq = 0;
/** One letter of the mirror, by id and folder; `"update"` moves an existing letter, seq always newer. */
function letter(id: string, folder: string, address: string, op: "create" | "update" = "create"): SyncChange {
  const entity = {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "Review",
    from: { name: "", address },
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
  return { type: "message", op, id, seq: ++seq, updatedAt: AT, entity } as SyncChange;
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

it("a waiting sender's notice goes false once that sender's letter leaves, another still waiting", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  await store.applyChanges([letter("seeded-one", "ohmail/Screener", "first@example.test")]);
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("newcomer-two", "ohmail/Screener", "second@example.test")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0]![0]).toMatchObject({ kind: "screener", count: 1 });
  const held = post.mock.calls[0]![1]!;
  expect(held()).toBe(true);
  await store.applyChanges([letter("newcomer-two", "INBOX", "second@example.test", "update")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(held()).toBe(false);
});

it("a sender who arrives in the very settle another leaves posts a fresh notice", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("seeded-one", "ohmail/Screener", "first@example.test")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(1);
  // One change moves the waiting sender away and brings a new one: the new one still posts.
  await store.applyChanges([
    letter("seeded-one", "INBOX", "first@example.test", "update"),
    letter("newcomer-two", "ohmail/Screener", "third@example.test"),
  ] as SyncChange[]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1]![0]).toMatchObject({ kind: "screener", count: 1 });
  expect(post.mock.calls[1]![1]!()).toBe(true);
  // Another letter from the same waiting sender is no new sender: nothing more posts.
  await store.applyChanges([letter("newcomer-three", "ohmail/Screener", "third@example.test")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post).toHaveBeenCalledTimes(2);
});
