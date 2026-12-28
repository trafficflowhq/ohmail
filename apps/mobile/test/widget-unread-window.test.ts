import { expect, it } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import { readMailWidgetRecord } from "../src/calendar/mail-widget-record";
import type { EngineMessage } from "../src/state/surface";

// Eight letters of one thread, seeded oldest first.
const dates = [
  "2026-12-20T10:00:00Z", "2026-12-21T10:00:00Z", "2026-12-22T10:00:00Z", "2026-12-23T10:00:00Z",
  "2026-12-24T10:00:00Z", "2026-12-25T10:00:00Z", "2026-12-26T10:00:00Z", "2026-12-27T10:00:00Z",
];

const seeded = async (unreadIds: string[]): Promise<MemoryMirrorStore> => {
  const store = new MemoryMirrorStore();
  await store.load();
  const updatedAt = "2026-12-25T09:00:00Z";
  await store.applyChanges(
    dates.map((date, i) => {
      const id = `m${i}`;
      return {
        type: "message", op: "create", id, seq: i + 1, updatedAt,
        entity: {
          id, subject: "A letter", snippet: "A body line", accountId: "acct", mailboxId: "mb",
          threadId: "thread-one", messageIdHeader: null, date, folder: "INBOX", placeDecided: true,
          unread: unreadIds.includes(id), from: { name: "Studio", address: "member@example.test" },
          to: [], cc: [], labels: [], triage: null, updatedAt,
          hasAttachments: false, attachmentCount: 0, remoteContent: "none",
          sensitivity: { category: null, sensitive: false, no_ai: false, no_forward: false, no_kb: false, priority: false },
        } as EngineMessage,
      };
    }),
  );
  return store;
};

it("keeps the only unread mark, older than the newest seven, inside the seven squares", async () => {
  const store = await seeded(["m0"]);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(1);
  expect(projected.rows).toHaveLength(1);
  expect(projected.rows[0]?.squares).toBe("urrrrrr");
  expect(readMailWidgetRecord(projected)).toEqual(projected);
});

it("leaves the seven squares as they are when the newest seven already carry an unread", async () => {
  const store = await seeded(["m0", "m7"]);
  const projected = mailWidgetRecord(store);
  expect(projected.unread).toBe(2);
  expect(projected.rows).toHaveLength(1);
  expect(projected.rows[0]?.squares).toBe("rrrrrru");
});