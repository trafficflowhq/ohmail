import { randomUUID } from "node:crypto";
import { accounts, mailboxes, messageBodies } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { pgTestUrl, realPgAvailable } from "@trafficflow/db/testing";
import { expect, it } from "vitest";
import { dbFor, makePrivacyService, syncService } from "../src/index.js";
import { seedMessage } from "./helpers.js";

const url = pgTestUrl(import.meta.url);
const available = await realPgAvailable(url);

it.skipIf(!available).each([false, true])("publishes one account-scoped consent change for concurrent presses (previously allowed: %s)", async (loadedRemoteContent) => {
  const { db, close } = makeOwnedDb(url);
  try {
    const accountId = randomUUID();
    const other = randomUUID();
    await db.insert(accounts).values([{ id: accountId, name: "Reader" }, { id: other, name: "Another reader" }]);
    const [mailbox] = await db.insert(mailboxes)
      .values({ accountId, provider: "imap", address: "fixture@example.test" }).returning();
    const messageId = await seedMessage(db, accountId, mailbox!.id, { folder: "INBOX" });
    await db.insert(messageBodies).values({ accountId, messageId, text: "Survey notes", loadedRemoteContent });
    const context = (scope: string) => ({
      db: dbFor(db, scope), accountId: scope, userId: null, now: () => new Date(), requestId: "reader",
    });
    const owner = context(accountId);
    const stranger = context(other);
    const service = makePrivacyService({
      resolver: { resolve: async () => [] },
      remote: { fetch: async () => { throw new Error("Unexpected image request"); } },
    });
    await expect(service.loadRemote(stranger, messageId)).rejects.toMatchObject({ httpStatus: 404 });
    const before = await syncService.getChanges(owner, { since: "0" });
    await Promise.all([service.loadRemote(owner, messageId), service.loadRemote(owner, messageId)]);
    const after = await syncService.getChanges(owner, { since: before.cursor });
    expect(after.changes.updates.filter((change) => change.type === "message")).toEqual([
      expect.objectContaining({ id: messageId, entity: expect.objectContaining({ remoteContent: "loaded" }) }),
    ]);
    const foreign = await syncService.getChanges(stranger, { since: "0" });
    expect(foreign.changes.updates.filter((change) => change.type === "message")).toEqual([]);
  } finally {
    await close();
  }
});
