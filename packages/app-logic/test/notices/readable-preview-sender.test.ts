/** @vitest-environment jsdom */
/** The new-mail preview keeps the address as its sender when the name cleans to nothing. */
import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, noticeChoicesOf, type SyncChange } from "@ohmail/client-engine";
import { NoticeCaller, type HostNoticeEmitter } from "../../src/notices/use-notices.js";

const AT = "2026-11-17T09:00:00.000Z";
const ADDRESS = "someone@example.test";
let seq = 0;

function letter(id: string, name: string): SyncChange {
  const entity = {
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "Review",
    from: { name, address: ADDRESS },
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

function callerOf() {
  const emitter: HostNoticeEmitter = {
    carries: ["ohbox"],
    acts: [],
    ahead: "none",
    showsMailDetails: true,
    post: () => true,
    takeBack: () => {},
  };
  const post = vi.spyOn(emitter, "post");
  let details = true;
  const caller = new NoticeCaller(emitter, {
    choices: () => noticeChoicesOf({ showMailDetails: details }, null, { ohcalPhone: false }),
    permission: () => "granted",
    devices: () => null,
    atDevices: () => null,
    told: { read: () => null, write: () => {} },
    calendar: "none",
  });
  return { caller, post, hide: () => (details = false) };
}

it("keeps the address as the sender when the name cleans to nothing", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("name-of-spaces", "  ")]);
  caller.settle("acct", store, Date.parse(AT));
  // A zero-width mark cleans to nothing either.
  await store.applyChanges([letter("name-of-blank-mark", "\u200B")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post.mock.calls.map(([notice, , id, shown]) => [notice, id, shown])).toEqual([
    [{ kind: "ohbox", count: 1 }, "name-of-spaces", { sender: ADDRESS, subject: "Review" }],
    [{ kind: "ohbox", count: 1 }, "name-of-blank-mark", { sender: ADDRESS, subject: "Review" }],
  ]);
});

it("keeps a readable name, and drops the details once the switch is off", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post, hide } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("name-of-pat", "Pat")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post.mock.calls[0]?.[2]).toBe("name-of-pat");
  expect(post.mock.calls[0]?.[3]).toEqual({ sender: "Pat", subject: "Review" });
  hide();
  await store.applyChanges([letter("later-letter", "  ")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post.mock.calls[1]?.[2]).toBe("later-letter");
  expect(post.mock.calls[1]?.[3]).toBeUndefined();
});
