import { expect, it } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import type { EngineMessage } from "../src/state/surface";

const PIN_DATE = "2026-12-25T09:00:00Z";
const REPLY_DATE = "2026-12-26T10:00:00Z";

const letter = (id: string, date: string, over: Partial<EngineMessage>): EngineMessage => ({
  id, subject: "A letter", snippet: "A body line", accountId: "acct", mailboxId: "mb",
  threadId: `thread-${id}`, messageIdHeader: null, date, folder: "INBOX", placeDecided: true,
  unread: false, from: { name: "Sender", address: `${id}@example.test` },
  to: [], cc: [], labels: [], triage: null, updatedAt: date,
  hasAttachments: false, attachmentCount: 0, remoteContent: "none",
  sensitivity: { category: null, sensitive: false, no_ai: false, no_forward: false, no_kb: false, priority: false },
  ...over,
} as EngineMessage);

const pin = (): EngineMessage => letter("pin-letter", PIN_DATE, {
  threadId: "t",
  triage: { messageId: "pin-letter", state: "resurfaced", setAt: PIN_DATE, updatedAt: PIN_DATE, bubbleUpAt: null },
});

const seeded = async (): Promise<MemoryMirrorStore> => {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: "pin-letter", seq: 1, updatedAt: PIN_DATE, entity: pin() },
  ]);
  return store;
};

it("keeps a resurfaced read pin off the widget while nothing unread arrives", async () => {
  const projected = mailWidgetRecord(await seeded());
  expect(projected.unread).toBe(0);
  expect(projected.rows).toEqual([]);
});

it("counts and shows an unread reply to the resurfaced conversation, then an ordinary letter", async () => {
  const store = await seeded();
  await store.applyChanges([
    { type: "message", op: "create", id: "reply-letter", seq: 2, updatedAt: REPLY_DATE,
      entity: letter("reply-letter", REPLY_DATE, { threadId: "t", unread: true }) },
  ]);
  const withReply = mailWidgetRecord(store);
  expect(withReply.unread).toBe(1);
  expect(withReply.rows.map(({ id }) => id)).toEqual(["reply-letter"]);

  await store.applyChanges([
    { type: "message", op: "create", id: "ordinary-letter", seq: 3, updatedAt: PIN_DATE,
      entity: letter("ordinary-letter", PIN_DATE, { threadId: "other", unread: true }) },
  ]);
  const withBoth = mailWidgetRecord(store);
  expect(withBoth.unread).toBe(2);
  expect(withBoth.rows.map(({ id }) => id)).toEqual(["reply-letter", "ordinary-letter"]);
});