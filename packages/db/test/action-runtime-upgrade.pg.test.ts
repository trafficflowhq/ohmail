import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { readJournalOf } from "../src/baseline.js";
import { describe, expect, it } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { drizzle } from "drizzle-orm/postgres-js";
import { readMigrationFiles, type MigrationConfig, type MigrationMeta } from "drizzle-orm/migrator";
import {
  accounts, addNeedsActionExclusion, bindDb, changeLog, claimNeedsActionLetter, folderState, mailboxes, messages,
  openNeedsActionLifts, readNeedsActionSettings, recordNeedsActionAnswer, setNeedsAction, type Tx,
} from "../src/index.js";
import { API_ROLE, makeOwnedDb, passRosterFor, WORKER_ROLE } from "../src/cloud.js";
import { deleteAccount } from "../src/account-deletion-service.js";
import { JOURNALS, MAIL_JOURNAL } from "../src/journal-specs.js";
import { ensureSearchExtensions } from "../src/search-setup.js";
import { MIGRATOR_ROLE, ownServersAvailable, startLockGround, type LockGround } from "../src/testing.js";

// Use the shipped entries with their real timestamps and hashes, stopping before the named change.
async function previous(ground: LockGround, before: string) {
  const client = ground.connectAs("mail");
  try {
    const db = brandDialect(drizzle(client), "pg");
    const runner = db as unknown as {
      dialect: { migrate(entries: MigrationMeta[], session: unknown, config: MigrationConfig): Promise<void> };
      session: unknown;
    };
    for (const spec of JOURNALS) {
      const config = { migrationsFolder: spec.dir, migrationsSchema: spec.migrationsSchema };
      const entries = readMigrationFiles(config);
      if (spec === MAIL_JOURNAL) {
        const end = readJournalOf(spec).findIndex((entry) => entry.tag === before);
        expect(end).toBeGreaterThan(0);
        entries.splice(end);
      }
      await runner.dialect.migrate(entries, runner.session, config);
    }
    await ensureSearchExtensions(db);
    const [row] = await client`select to_regclass('needs_action_letters') is null as before_action,
      not exists (select from information_schema.columns where table_name = 'outbound_sends' and column_name = 'held_at') as before_hold`;
    expect(row).toMatchObject({ before_action: true, before_hold: true });
  } finally {
    await client.end();
  }
}

async function exercise(ground: LockGround) {
  const api = makeOwnedDb(ground.urlAs("mail", API_ROLE), { role: "api" });
  const worker = makeOwnedDb(ground.urlAs("mail", WORKER_ROLE), { role: "worker" });
  const admin = makeOwnedDb(ground.urlAs("mail", MIGRATOR_ROLE));
  const migrator = ground.connectAs("mail", MIGRATOR_ROLE);
  const actionMarkers = async () => {
    const door = bindDb(api.db, { account: null });
    const [columns] = await door.execute(sql`
      select count(*)::int as found from information_schema.columns where table_schema = 'public'
      and (table_name, column_name) in (('needs_action_letters', 'verdict'), ('needs_action_exclusions', 'learned'),
        ('account_settings', 'needs_action_at'), ('needs_action_letters', 'signature'),
        ('account_settings', 'needs_action_screened_at'), ('account_settings', 'needs_action_off'))`);
    expect(columns?.found).toBe(6);
  };
  try {
    await actionMarkers();
    const accountId = randomUUID();
    await admin.db.insert(accounts).values({ id: accountId, name: "Upgrade", aiEnabled: true });
    const [box] = await admin.db.insert(mailboxes).values({
      accountId, provider: "imap", status: "connected", address: ["letter", "example.test"].join(String.fromCharCode(64)),
    }).returning();
    // An older service omits both new fields. Its stale reservation must reach the installed roster.
    const legacy = randomUUID();
    const draft = randomUUID();
    await migrator`insert into drafts (account_id, mailbox_id, id, status) values (${accountId}, ${box!.id}, ${draft}, 'sending')`;
    const [old] = await migrator`insert into outbound_sends
      (account_id, draft_id, id, idempotency_key, minted_message_id, created_at)
      values (${accountId}, ${draft}, ${legacy}, ${randomUUID()}, ${randomUUID()}, now() - interval '1 hour')
      returning held_at, rechecked_at`;
    expect(old).toMatchObject({ held_at: null, rechecked_at: null });
    const roster = await passRosterFor(bindDb(api.db, { account: null }), "outbound_sends");
    expect(await roster?.(1)).toEqual([{ id: legacy, accountId }]);
    const place = "ohmail/News";
    const [letter] = await admin.db.insert(messages).values({
      accountId, mailboxId: box!.id, bodyHash: randomUUID(), dedupKey: randomUUID(), nativeLocator: { folder: place, ref: "1:1" },
    }).returning();
    const messageId = letter!.id;
    await admin.db.insert(folderState).values({
      accountId, messageId, desiredFolder: place, observedFolder: place, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    const bound = bindDb(api.db, { account: accountId }) as unknown as Tx;
    const job = bindDb(worker.db, { account: accountId }) as unknown as Tx;
    expect(await setNeedsAction(bound, accountId, true)).toBeInstanceOf(Date);
    expect(await addNeedsActionExclusion(bound, accountId, "other.example")).toBe(true);
    const claim = () => claimNeedsActionLetter(job, accountId, messageId, "example.test");
    expect(await claim()).toBe(true);
    expect(await recordNeedsActionAnswer(job, { accountId, messageId, yes: true, reason: "Payment failed", deadline: null, place })).toBe(true);
    const changes = await bound.select().from(changeLog).where(eq(changeLog.accountId, accountId));
    expect(changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: "settings", entityId: accountId }),
      expect.objectContaining({ entityType: "message", entityId: messageId }),
    ]));
    expect((await readNeedsActionSettings(bound, accountId)).exclusions).toHaveLength(1);
    expect(await openNeedsActionLifts(bound, accountId)).toEqual([messageId]);
    await migrator`revoke insert on needs_action_letters from ohmail_worker`;
    await actionMarkers();
    await expect(claim()).rejects.toMatchObject({ code: "42501" });
    await ground.runRolesScript("mail");
    const erased = await deleteAccount({ db: bound, accountId, now: () => new Date() });
    expect(erased.deleted).toMatchObject({ needs_action_letters: 1, needs_action_exclusions: 1 });
  } finally {
    await Promise.all([api.close(), worker.close(), admin.close(), migrator.end()]);
  }
}

describe.skipIf(!ownServersAvailable("action-runtime-upgrade.pg.test.ts"))("runtime roles after a mail upgrade", () => {
  it("publishes Action changes and erases them after upgrading a store from before Action", async () => {
    const ground = await startLockGround(16, "action_upgrade", "mail");
    try {
      await previous(ground, "0249_needs_action");
      await ground.makeRoles("mail");
      expect((await ground.setup("mail", MIGRATOR_ROLE, { lock: "apply" })).lock?.state).toBe("locked");
      await ground.runRolesScript("mail");
      await exercise(ground);
    } finally {
      ground.stop();
    }
  }, 120_000);
});
