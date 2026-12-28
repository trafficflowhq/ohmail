/** @vitest-environment jsdom */
/** New-mail notices name the sender's domain in readable form, on phones and computers alike. */
import { expect, it, vi } from "vitest";
import { MemoryMirrorStore, noticeChoicesOf, type SyncChange } from "@ohmail/client-engine";
import { NoticeCaller, type HostNoticeEmitter } from "../../src/notices/use-notices.js";

const AT = "2026-11-17T09:00:00.000Z";
const ADDRESS = "sam@xn--bcher-kva.example";
const READABLE = "sam@bücher.example";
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
  const caller = new NoticeCaller(emitter, {
    choices: () => noticeChoicesOf({ showMailDetails: true }, null, { ohcalPhone: false }),
    permission: () => "granted",
    devices: () => null,
    atDevices: () => null,
    told: { read: () => null, write: () => {} },
    calendar: "none",
  });
  return { caller, post };
}

it("names the sender's domain readably when the name cleans to nothing or repeats the address", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("name-of-nothing", "")]);
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("name-of-the-address", ADDRESS)]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post.mock.calls.map(([, , , shown]) => shown)).toEqual([
    { sender: READABLE, subject: "Review" },
    { sender: READABLE, subject: "Review" },
  ]);
});

it("keeps a readable name, with the letter id as before", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const { caller, post } = callerOf();
  caller.settle("acct", store, Date.parse(AT));
  await store.applyChanges([letter("named-letter", "Sam")]);
  caller.settle("acct", store, Date.parse(AT));
  expect(post.mock.calls[0]?.[2]).toBe("named-letter");
  expect(post.mock.calls[0]?.[3]).toEqual({ sender: "Sam", subject: "Review" });
});
