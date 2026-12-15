import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { eq } from "drizzle-orm";
import {
  accounts, accountPass, mailboxes, messageBodies, messages, recordChange, writePassProgress,
} from "@trafficflow/db";
import { htmlWordsBackfillPass, htmlWordsOwedAccounts } from "@ohmail/organizer/html-words-backfill";
import { bridgeTx, dbFor, type Db } from "../../../packages/services/src/context.js";
import { SyncService } from "../../../packages/services/src/sync-service.js";
import { ClientMirror } from "../../../packages/services/test/_apply-harness.js";

export async function checkPreviewSync(db: Db) {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: accountId });
  const [box] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: "post@parcel.example",
  }).returning();
  const ctx = { db: dbFor(db, accountId), accountId, userId: null, now: () => new Date(), requestId: "preview" };
  const store = bridgeTx(ctx.db);
  const text = `<!doctype html><style>${".banner {}".repeat(40)}</style><p>Parcel &amp; label</p>`;
  const snippet = text.slice(0, 200);
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    const [row] = await db.insert(messages).values({
      accountId, mailboxId: box!.id, bodyHash: "hash", dedupKey: randomUUID(), snippet,
      nativeLocator: { folder: "INBOX", ref: String(i) },
    }).returning();
    const id = row!.id;
    ids.push(id);
    await db.insert(messageBodies).values({ accountId, messageId: id, text });
    await db.transaction(async (tx) => {
      await recordChange(tx, { accountId, entityType: "message", entityId: id, op: "create", meta: null });
    });
  }
  await writePassProgress(store, accountPass("html_words_backfill", accountId), { doneAt: new Date() });
  const sync = new SyncService();
  const mirror = new ClientMirror();
  const base = await sync.getChanges(ctx, { limit: 10 });
  // The device took its copy before previews were repaired.
  mirror.applyChanges(base.changes.creates.map((change) => ({ ...change, entity: { snippet } })));
  expect(mirror.snapshot().get(`message:${ids[0]}`)).toMatchObject({ snippet });
  expect(await htmlWordsOwedAccounts(store, { limit: 100 })).toContain(accountId);
  const pass = () => htmlWordsBackfillPass(store, { accountId, scanRows: 1 });
  expect(await pass()).toMatchObject({ marked: false, filled: 1 });
  const page = await sync.getChanges(ctx, { since: base.cursor, limit: 10 });
  expect(page.changes.updates).toHaveLength(1);
  mirror.applyResponse(page);
  expect(await pass()).toMatchObject({ filled: 1 });
  const next = await sync.getChanges(ctx, { since: page.cursor, limit: 10 });
  expect(next.changes.updates).toHaveLength(1);
  mirror.applyResponse(next);
  for (const id of ids) {
    expect(mirror.snapshot().get(`message:${id}`)).toMatchObject({ snippet: "Parcel & label" });
  }
  expect(await pass()).toMatchObject({ marked: true });
  expect(await pass()).toMatchObject({ ran: false });
  expect(await htmlWordsOwedAccounts(store, { limit: 100 })).not.toContain(accountId);
  const bodies = await db.select().from(messageBodies).where(eq(messageBodies.accountId, accountId));
  expect(bodies.map((body) => body.text)).toEqual([text, text]);
}
