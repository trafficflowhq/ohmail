import { expect, it } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import { readMailWidgetRecord } from "../src/calendar/mail-widget-record";
import type { EngineMessage } from "../src/state/surface";

const seeded = async (
  letters: { id: string; threadId: string; date: string }[],
): Promise<MemoryMirrorStore> => {
  const store = new MemoryMirrorStore();
  await store.load();
  const updatedAt = "2026-12-25T09:00:00Z";
  await store.applyChanges(
    letters.map(({ id, threadId, date }, i) => ({
      type: "message", op: "create", id, seq: i + 1, updatedAt,
      entity: {
        id, subject: "A letter", snippet: "A body line", accountId: "acct", mailboxId: "mb",
        threadId, messageIdHeader: null, date, folder: "INBOX", placeDecided: true,
        unread: true, from: { name: "Studio", address: "member@example.test" },
        to: [], cc: [], labels: [], triage: null, updatedAt,
        hasAttachments: false, attachmentCount: 0, remoteContent: "none",
        sensitivity: { category: null, sensitive: false, no_ai: false, no_forward: false, no_kb: false, priority: false },
      } as EngineMessage,
    })),
  );
  return store;
};

// Two letters of one conversation, and one lone letter of its own.
const pair = [
  { id: "pair-early", threadId: "thread-pair", date: "2026-12-21T09:00:00Z" },
  { id: "pair-late", threadId: "thread-pair", date: "2026-12-22T09:00:00Z" },
];
const solo = { id: "solo-letter", threadId: "thread-solo", date: "2026-12-23T09:00:00Z" };

it("counts both unread letters of one conversation and keeps a single row", async () => {
  const store = await seeded(pair);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(2);
  expect(projected.rows).toHaveLength(1);
  expect(projected.rows[0]?.squares).toBe("uu");
  expect(readMailWidgetRecord(projected)).toEqual(projected);
});

it("counts the lone letter with the pair as three across two rows", async () => {
  const store = await seeded([...pair, solo]);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(3);
  expect(projected.rows).toHaveLength(2);
  expect(projected.rows.map(({ squares }) => squares).sort()).toEqual(["u", "uu"]);
});

it("keeps a lone conversation at one unread and one u row", async () => {
  const store = await seeded([solo]);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(1);
  expect(projected.rows).toHaveLength(1);
  expect(projected.rows[0]?.squares).toBe("u");
});