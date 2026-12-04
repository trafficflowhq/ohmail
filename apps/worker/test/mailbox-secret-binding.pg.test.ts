import { describe, expect, it, beforeAll, afterEach, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { loadMailboxCreds } from "../src/mailboxes.js";
import { accounts, mailboxCredentials, UNMETERED_ACCESS, type AccessVerdict, type Tx } from "@trafficflow/db";
import { makeOwnedDb, rotateMailboxOAuthSecret, runKekRewrap } from "@trafficflow/db/cloud";
import { throwawayDb, realPgAvailable, MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS } from "@trafficflow/db/testing";
import {
  decryptMailboxCredential, mailboxCredentialAssociatedData, mailboxCredentialSiteAssociatedData, StaticKeyProvider,
} from "@trafficflow/core/mail";
import { dbFor, makeMailboxService, type ServiceContext } from "@trafficflow/services";

const PG_UP = await realPgAvailable();
const fixture = throwawayDb("mailbox_secret_binding");
const owned = makeOwnedDb(fixture.url);
const db = owned.db;
const keys = StaticKeyProvider.fromSecret(Buffer.alloc(32, 73), 1);
const accessOf = async (): Promise<AccessVerdict> => UNMETERED_ACCESS;
const service = makeMailboxService({ keyProvider: keys, accessOf });
const ctx = (accountId: string): ServiceContext => ({
  db: dbFor(db, accountId), accountId, userId: null,
  now: () => new Date("2026-12-04T00:00:00.000Z"), requestId: randomUUID(),
});

beforeAll(async () => { if (PG_UP) await fixture.createFromTemplate(); }, MIGRATED_DB_SETUP_BUDGET_MS);
afterAll(async () => {
  await owned.close();
  if (PG_UP) await fixture.drop();
}, MIGRATED_DB_TEARDOWN_BUDGET_MS);

const probe = { probe: async () => ({ verdict: "ok" as const }) };
const imap = { host: "incoming.invalid", port: 993, secure: true, user: "mailbox", pass: ["incoming", "fixture"].join("-") };
const smtp = { host: "outgoing.invalid", port: 465, secure: true, user: "submission", pass: ["outgoing", "fixture"].join("-") };

async function createMailbox(withSmtp = false) {
  const [account] = await db.insert(accounts).values({ name: "binding" }).returning();
  const context = ctx(account!.id);
  const mailbox = await service.create(context, {
    provider: "imap", address: [randomUUID(), "example.invalid"].join("@"), imap, ...(withSmtp ? { smtp } : {}),
  }, { ...probe, smtpProbe: probe.probe });
  return { context, mailboxId: mailbox.id };
}

function credential(mailboxId: string, transport = "imap") {
  return and(eq(mailboxCredentials.mailboxId, mailboxId), eq(mailboxCredentials.transport, transport));
}

async function readRow(mailboxId: string, transport = "imap") {
  const [row] = await db.select().from(mailboxCredentials).where(credential(mailboxId, transport));
  if (!row) throw new Error("missing credential fixture");
  return row;
}

describe.skipIf(!PG_UP)("mail credential envelopes are bound to their mailbox connection", () => {
  // Each rewrap scans this fixture database. Keep other cases' deliberately damaged rows out of it.
  afterEach(async () => { await db.delete(mailboxCredentials); });

  it("opens the saved row and refuses the same blob moved to another mailbox", async () => {
    const first = await createMailbox();
    const other = await createMailbox();
    const row = await readRow(first.mailboxId);
    expect((await loadMailboxCreds(db, first.mailboxId, keys))?.imap.auth).toMatchObject({ pass: imap.pass });
    await db.update(mailboxCredentials).set({ secretEnc: row.secretEnc }).where(credential(other.mailboxId));
    await expect(loadMailboxCreds(db, other.mailboxId, keys)).rejects.toThrow();
  });

  it("refuses the same envelope stored for another transport", async () => {
    const { mailboxId } = await createMailbox(true);
    const row = await readRow(mailboxId);
    await db.update(mailboxCredentials).set({ secretEnc: row.secretEnc, meta: row.meta }).where(credential(mailboxId, "smtp"));
    await expect(loadMailboxCreds(db, mailboxId, keys)).rejects.toThrow();
  });

  it("opens a legacy envelope and rebinds it on the next save", async () => {
    const { context, mailboxId } = await createMailbox();
    const old = await keys.encrypt(imap.pass);
    await db.update(mailboxCredentials).set({ secretEnc: old.ciphertext }).where(credential(mailboxId));
    expect((await loadMailboxCreds(db, mailboxId, keys))?.imap.auth).toMatchObject({ pass: imap.pass });
    await service.update(context, mailboxId, { imap: { pass: imap.pass } }, probe);
    expect((await loadMailboxCreds(db, mailboxId, keys))?.imap.auth).toMatchObject({ pass: imap.pass });
    const saved = await readRow(mailboxId);
    await expect(decryptMailboxCredential(keys, { ...saved, transport: "smtp" })).rejects.toThrow();
  });

  it("refuses a bound envelope after the binding flag is stripped", async () => {
    const { mailboxId } = await createMailbox();
    const row = await readRow(mailboxId);
    const envelope = JSON.parse(Buffer.from(row.secretEnc, "base64url").toString("utf8"));
    delete envelope.aad;
    await db.update(mailboxCredentials).set({
      secretEnc: Buffer.from(JSON.stringify(envelope)).toString("base64url"),
    }).where(credential(mailboxId));
    await expect(loadMailboxCreds(db, mailboxId, keys)).rejects.toThrow();
  });

  it("keeps a rotated OAuth token bound to the stored row", async () => {
    const { mailboxId } = await createMailbox();
    await rotateMailboxOAuthSecret(db, {
      mailboxId, now: new Date(), seal: (row) => keys.encrypt("renewed", mailboxCredentialAssociatedData(row)),
    });
    const saved = await readRow(mailboxId);
    expect(await decryptMailboxCredential(keys, { ...saved, transport: "imap" })).toBe("renewed");
    await expect(decryptMailboxCredential(keys, { ...saved, transport: "smtp" })).rejects.toThrow();
  });

  it("keeps a bound row bound through KEK rewrap and binds a legacy row", async () => {
    const bound = await createMailbox();
    const legacy = await createMailbox();
    const old = await keys.encrypt("legacy fixture");
    await db.update(mailboxCredentials).set({ secretEnc: old.ciphertext }).where(credential(legacy.mailboxId));
    const rotated = new StaticKeyProvider({ 1: Buffer.alloc(32, 73), 2: Buffer.alloc(32, 74) });
    const result = await runKekRewrap({ db: db as unknown as Tx, keyProvider: rotated, apply: true, associatedData: mailboxCredentialSiteAssociatedData });
    expect(result).toMatchObject({ rewrapped: 2, failed: 0 });
    for (const [id, expected] of [[bound.mailboxId, imap.pass], [legacy.mailboxId, "legacy fixture"]] as const) {
      const row = await readRow(id);
      expect(row.keyVersion).toBe(2);
      expect((await loadMailboxCreds(db, id, rotated))?.imap.auth).toMatchObject({ pass: expected });
      await expect(decryptMailboxCredential(rotated, { ...row, transport: "smtp" })).rejects.toThrow();
    }
  });

  it("seals a partial SMTP patch with the stored connection when no submission probe is injected", async () => {
    const { context, mailboxId } = await createMailbox(true);
    await service.update(context, mailboxId, { smtp: { host: "changed.invalid", pass: "updated" } }, probe);
    const saved = await loadMailboxCreds(db, mailboxId, keys);
    expect(saved?.smtp).toMatchObject({ host: "changed.invalid", port: smtp.port, secure: smtp.secure, auth: { user: smtp.user, pass: "updated" } });
  });
});
