import { expect, it } from "vitest";
import { MemoryMirrorStore, waterlineIdOf } from "@ohmail/client-engine";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import type { EngineMessage } from "../src/state/surface";

const VISIT_DATE = "2026-12-22T10:00:00Z";

const letter = (id: string, folder: string, over: Partial<EngineMessage> = {}): EngineMessage => ({
  id, subject: "A letter", snippet: "A body line", accountId: "acct", mailboxId: "mb",
  threadId: `thread-${id}`, messageIdHeader: null, date: VISIT_DATE, folder, placeDecided: true,
  unread: true, from: { name: "Sender", address: `${id}@example.test` },
  to: [], cc: [], labels: [], triage: null, updatedAt: VISIT_DATE,
  hasAttachments: false, attachmentCount: 0, remoteContent: "none",
  sensitivity: { category: null, sensitive: false, no_ai: false, no_forward: false, no_kb: false, priority: false },
  ...over,
} as EngineMessage);

const seeded = async (): Promise<MemoryMirrorStore> => {
  const store = new MemoryMirrorStore();
  await store.load();
  await store.applyChanges([
    { type: "message", op: "create", id: "news-letter", seq: 1, updatedAt: VISIT_DATE,
      entity: letter("news-letter", "ohmail/News", {
        needsAction: { place: "ohmail/News", reason: "Update card", deadline: null },
      }) },
    { type: "message", op: "create", id: "receipt-letter", seq: 2, updatedAt: VISIT_DATE,
      entity: letter("receipt-letter", "ohmail/Receipts") },
  ]);
  await store.putLocal("view_meta", waterlineIdOf("receipts"), { newestSeenId: "receipt-letter", anchorAt: VISIT_DATE });
  return store;
};

it("counts news and receipts against the mail the widget opens, not the whole pile", async () => {
  const store = await seeded();
  // The lifted news letter and the already-seen receipt are both below the widget's line: zero and zero.
  expect(mailWidgetRecord(store).foot).toEqual({ news: 0, receipts: 0 });

  await store.applyChanges([
    { type: "message", op: "create", id: "fresh-news", seq: 3, updatedAt: VISIT_DATE,
      entity: letter("fresh-news", "ohmail/News") },
  ]);
  expect(mailWidgetRecord(store).foot).toEqual({ news: 1, receipts: 0 });
});