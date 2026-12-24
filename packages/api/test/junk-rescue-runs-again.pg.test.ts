import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { accounts, accountSettings, contacts, junkRescues, mailboxes, rules } from "@trafficflow/db";
import { makeOwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { dbFor } from "@trafficflow/services/mail";
import { rescueJunk } from "../src/junk-window.js";
import type { ApiDeps } from "../src/deps.js";

/**
 * "NOT JUNK, ALWAYS ALLOW" RUNS AGAIN WHEN POSTGRES KILLS IT — on real Postgres, with the
 * decision file's plant.
 *
 * The rescue switches the sender's spam rule off — its change rows take the account's counter —
 * and writes the contact after it; a send that is done writes the same contact the other way
 * round, and the send never waits. The first try is killed as a deadlock's victim and rolled
 * back whole; the second runs. What lands: one rescue row, the spam rule off, the allow
 * standing, one contact of the person's, one line. The convergence is the product's own — the
 * spam row under the sender's key BECOMES the allow — so what stands is one enabled rule into
 * the Ohbox and no rule of the Quarantine, and the press reports the row it switched off.
 */
const PG_UP = await realPgAvailable();
const NOW = new Date("2026-11-02T09:00:00.000Z");
const DEADLOCK = "40P01";
const JUNK = "Junk";
const QUARANTINE = "ohmail/Quarantine";

const codeOf = (e: unknown): string => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(x?.code ?? x?.cause?.code ?? x?.message ?? e);
};

/**
 * The decision file's party: a pool of the factory's under its own application name, every error
 * a transaction of it ended on, and a plant — while `plant.armed`, each of its next `plant.left`
 * transactions runs its whole body and is then killed by the server with the code a deadlock's
 * victim gets, raised through the real driver.
 */
function party(name: string) {
  const app = `${name}-${randomUUID().slice(0, 8)}`;
  const address = new URL(PG_TEST_URL);
  address.searchParams.set("application_name", app);
  const pool = makeOwnedDb(address.toString());
  const db = pool.db;
  const ended: string[] = [];
  const plant: { armed: boolean; left: number; fired: number; onDead?: () => Promise<void> } = { armed: false, left: 0, fired: 0 };
  type Body = (tx: { execute: (q: unknown) => Promise<unknown> }, ...more: unknown[]) => Promise<unknown>;
  const h = db as unknown as { transaction: (fn: Body, ...rest: unknown[]) => Promise<unknown> };
  const inner = h.transaction;
  Object.defineProperty(h, "transaction", {
    configurable: true, writable: true,
    value(this: unknown, fn: Body, ...rest: unknown[]) {
      return inner.call(this, async (tx, ...more) => {
        const out = await fn(tx, ...more);
        if (plant.armed && plant.left > 0) {
          plant.left -= 1;
          plant.fired += 1;
          await tx.execute(sql`do $$ begin raise exception 'planted: this transaction is the deadlock victim' using errcode = '40P01'; end $$`);
        }
        return out;
      }, ...rest).catch(async (e: unknown) => {
        ended.push(codeOf(e));
        if (codeOf(e) === DEADLOCK && plant.onDead) await plant.onDead();
        throw e;
      });
    },
  });
  return { app, pool, db, ended, plant };
}

/** Every log line captured so far, and the ones for `event` on this account. */
const lines: string[] = [];
const linesFor = (accountId: string, event: string) =>
  lines.filter((l) => l.includes(`"event":"${event}"`) && l.includes(accountId));

beforeAll(async () => { if (PG_UP) await runMigrations(PG_TEST_URL); }, 120_000);

describe.skipIf(!PG_UP)("the junk rescue runs again when the database gives way", () => {
  beforeEach(() => {
    lines.length = 0;
    vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("an allow killed on its first try runs again: one rescue row, the spam rule off, one allow, one contact, one line", async () => {
    const sender = `rescued-${randomUUID().slice(0, 8)}@junk.test`;
    const p = party("junk-rescue");
    try {
      const accountId = randomUUID();
      await p.db.insert(accounts).values({ id: accountId, name: `rescue-${accountId.slice(0, 8)}` });
      await p.db.insert(accountSettings).values({ accountId, foldersEnabledAt: NOW });
      const [mb] = await p.db.insert(mailboxes).values({
        accountId, provider: "imap", address: `junk-${accountId.slice(0, 8)}@example.invalid`, junkFolder: JUNK,
      }).returning();
      // The sender's spam rule: the Quarantine destination the rescue's first statement looks for.
      const [spam] = await p.db.insert(rules).values({
        accountId, kind: "sender", match: sender, destination: QUARANTINE,
        priority: 0, enabled: true, provenance: "promoted",
      }).returning();
      const deps = { db: p.db, now: () => NOW } as unknown as ApiDeps;
      const ctx = { accountId, db: dbFor(p.db, accountId), now: () => NOW } as unknown as Parameters<typeof rescueJunk>[1];
      p.plant.armed = true;
      p.plant.left = 1;
      const out = await rescueJunk(deps, ctx, { mailboxId: mb!.id, uid: 42, uidValidity: "7", allow: { sender } });
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the rescue").toBe(1);
      expect(p.ended.filter((c) => c === DEADLOCK), "the first try died as the victim").toHaveLength(1);
      expect(out.status).toBe("queued");
      const rows = await p.db.select().from(junkRescues).where(eq(junkRescues.accountId, accountId));
      expect(rows, "one rescue row").toHaveLength(1);
      expect(rows[0]).toMatchObject({ mailboxId: mb!.id, folder: JUNK, uid: 42, status: "pending" });
      expect(out.rescueId, "the answer names the command").toBe(rows[0]!.id);
      expect(out.allowed?.disabledRuleIds, "the press reports the spam rule it switched off").toEqual([spam!.id]);
      const standing = await p.db.select().from(rules).where(eq(rules.accountId, accountId));
      expect(standing, "one rule stands: the allow, out of the Quarantine").toHaveLength(1);
      expect(standing[0]).toMatchObject({ id: spam!.id, destination: "INBOX", enabled: true });
      const known = await p.db.select().from(contacts).where(eq(contacts.accountId, accountId));
      expect(known, "one contact, the person's").toHaveLength(1);
      expect(known[0]).toMatchObject({ address: sender, source: "person" });
      expect(linesFor(accountId, "junk_rescue_retried")).toHaveLength(1);
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("a mailbox that found another organizer between the tries takes no rule and no rescue from here", async () => {
    const sender = `handed-${randomUUID().slice(0, 8)}@junk.test`;
    const p = party("junk-handed");
    try {
      const accountId = randomUUID();
      await p.db.insert(accounts).values({ id: accountId, name: `handed-${accountId.slice(0, 8)}` });
      await p.db.insert(accountSettings).values({ accountId, foldersEnabledAt: NOW });
      const [mb] = await p.db.insert(mailboxes).values({
        accountId, provider: "imap", address: `junk-${accountId.slice(0, 8)}@example.invalid`, junkFolder: JUNK,
      }).returning();
      const deps = { db: p.db, now: () => NOW } as unknown as ApiDeps;
      const ctx = { accountId, db: dbFor(p.db, accountId), now: () => NOW } as unknown as Parameters<typeof rescueJunk>[1];
      p.plant.onDead = async () => {
        await p.db.update(mailboxes).set({ organizerRole: "reader", organizerState: "held" }).where(eq(mailboxes.id, mb!.id));
      };
      p.plant.armed = true;
      p.plant.left = 1;
      await expect(rescueJunk(deps, ctx, { mailboxId: mb!.id, uid: 42, uidValidity: "7", allow: { sender } }))
        .rejects.toMatchObject({ code: "organized_elsewhere" });
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the rescue").toBe(1);
      expect(await p.db.select().from(junkRescues).where(eq(junkRescues.accountId, accountId))).toEqual([]);
      expect(await p.db.select().from(rules).where(eq(rules.accountId, accountId))).toEqual([]);
      expect(await p.db.select().from(contacts).where(eq(contacts.accountId, accountId))).toEqual([]);
    } finally {
      await p.pool.close();
    }
  }, 60_000);
});
