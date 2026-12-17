import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { accounts, mailboxes, type Tx } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { throwawayDb } from "@trafficflow/db/testing";
import { bindWorker } from "../src/start/bind.js";
import { readVisit } from "../src/start/visit-reads.js";
import { syncKickPass } from "../src/sync-kick.js";

it("batches visit reads under one binding and observes work on the next visit", async () => {
  const fixture = throwawayDb("visit_reads");
  await fixture.createFromTemplate();
  const owned = makeOwnedDb(fixture.url);
  try {
    const { db } = owned;
    const accountId = randomUUID();
    const mailboxId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "Visit" });
    await db.insert(mailboxes).values({
      id: mailboxId, accountId, provider: "imap", address: randomUUID(), status: "connected",
    });
    const binding = bindWorker(db);
    const bound = binding.forAccount(accountId).db;
    const transaction = vi.spyOn(bound, "transaction");
    expect(await readVisit(bound, accountId, mailboxId)).toMatchObject({
      folders: [], failures: [], sweep: false, operations: false, rescues: false, requests: false, imported: false,
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    const now = new Date();
    await db.update(mailboxes).set({ junkSweepRequestedAt: now, initialImportCompletedAt: now })
      .where(eq(mailboxes.id, mailboxId));
    expect(await readVisit(bound, accountId, mailboxId)).toMatchObject({ sweep: true, imported: true });
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(await readVisit(bound, accountId, randomUUID())).toBeUndefined();

    const roster = vi.spyOn(binding.roster, "select");
    const check = vi.spyOn(binding.roster, "execute");
    const requestRoster = vi.fn();
    const askedFor = new Map([[mailboxId, "prior"]]);
    const scan = () => syncKickPass({
      db: db as unknown as Tx, rosterDb: binding.roster, served: () => [], kick: vi.fn(), requestRoster, askedFor,
    });
    await scan();
    expect(check).toHaveBeenCalledOnce();
    expect(roster).not.toHaveBeenCalled();
    expect(askedFor.size).toBe(0);
    await db.update(mailboxes).set({ syncRequestedAt: now }).where(eq(mailboxes.id, mailboxId));
    await scan();
    expect(requestRoster).toHaveBeenCalledTimes(1);
  } finally {
    await owned.close();
    await fixture.drop();
  }
});
