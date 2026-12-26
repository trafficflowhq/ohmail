import { expect, it } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import { readMailWidgetRecord } from "../src/calendar/mail-widget-record";
import type { EngineMessage } from "../src/state/surface";

const seeded = async (letters: { id: string; date: string }[]): Promise<MemoryMirrorStore> => {
  const store = new MemoryMirrorStore();
  await store.load();
  const updatedAt = "2026-12-25T09:00:00Z";
  await store.applyChanges(
    letters.map(({ id, date }, i) => ({
      type: "message", op: "create", id, seq: i + 1, updatedAt,
      entity: {
        id, subject: "A letter", snippet: "A body line", accountId: "acct", mailboxId: "mb",
        threadId: `thread-${id}`, messageIdHeader: null, date, folder: "INBOX", placeDecided: true,
        unread: true, from: { name: "Studio", address: `member-${i}@example.test` },
        to: [], cc: [], labels: [], triage: null, updatedAt,
        hasAttachments: false, attachmentCount: 0, remoteContent: "none",
        sensitivity: { category: null, sensitive: false, no_ai: false, no_forward: false, no_kb: false, priority: false },
      } as EngineMessage,
    })),
  );
  return store;
};

it("keeps a pre-epoch letter at zero and the whole snapshot readable", async () => {
  const store = await seeded([
    { id: "old-letter", date: "1969-12-31T23:59:00Z" },
    { id: "new-letter", date: "2026-12-01T00:00:00Z" },
  ]);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(2);
  expect(projected.rows.map(({ id }) => id).sort()).toEqual(["new-letter", "old-letter"]);
  const old = projected.rows.find(({ id }) => id === "old-letter");
  expect(old?.at).toBe(0);
  expect(readMailWidgetRecord(projected)).toEqual(projected);
});

it("keeps the later letter's timestamp and squares with no details on either row", async () => {
  const store = await seeded([
    { id: "old-letter", date: "1969-12-31T23:59:00Z" },
    { id: "new-letter", date: "2026-12-01T00:00:00Z" },
  ]);
  const projected = mailWidgetRecord(store);
  const fresh = projected.rows.find(({ id }) => id === "new-letter");
  expect(fresh?.at).toBe(1796083200000);
  expect(fresh?.squares).toBe("u");
  for (const row of projected.rows) expect(row).not.toHaveProperty("details");
});