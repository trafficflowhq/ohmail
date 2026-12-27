import { randomUUID } from "node:crypto";
import { fixturePassword } from "../../../test/support/fixture-credentials.js";
import { describe, expect, it } from "vitest";
import { makeTestDb } from "@trafficflow/db/testing";
import { accounts } from "@trafficflow/db";
import { StaticKeyProvider } from "@trafficflow/core";
import { dbFor, makeMailboxService, type ServiceContext } from "@trafficflow/services";

/**
 * WHICH OF A MAILBOX'S SERVERS ARE REACHED WITHOUT ENCRYPTION, on its row: what the last proof stored, per server, and
 * nothing a port, a request or a refusal suggests. The edit form asks for the permission again on it from the start.
 */

const NOW = new Date(Date.UTC(2026, 8, 29, 1));
const svc = makeMailboxService({
  keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 9), 1), allowance: async () => { /* unmetered here */ },
});
const pass = fixturePassword("mailbox-plaintext-servers");
const IMAP = { host: "mail.home.arpa", port: 1143, user: "u", pass };
const SMTP = { host: "mail.home.arpa", port: 1025, user: "u", pass };

type Db = Awaited<ReturnType<typeof makeTestDb>>;
async function account(db: Db): Promise<ServiceContext> {
  const [a] = await db.insert(accounts).values({ name: "plain" }).returning();
  return { db: dbFor(db, a!.id), accountId: a!.id, userId: null, now: () => NOW, requestId: randomUUID() };
}
const proof = (port: number, insecure: boolean) => async () =>
  ({ verdict: "ok" as const, proven: { port, secure: !insecure, ...(insecure ? { insecure: true } : {}) } });
const opts = (imap: boolean, smtp: boolean) => ({ probe: proof(1143, imap), smtpProbe: proof(1025, smtp) });
const row = async (ctx: ServiceContext, id: string) => (await svc.list(ctx)).find((m) => m.id === id)!;

describe("the servers of a mailbox reached without encryption", () => {
  it("are named by the proof of each, on the answer of the write and on the list", async () => {
    const db = await makeTestDb();
    const ctx = await account(db);
    const add = (address: string, imap: boolean, smtp: boolean) =>
      svc.create(ctx, { provider: "imap", address, imap: IMAP, smtp: SMTP }, opts(imap, smtp));
    const both = await add("both@trafficflow.test", true, true);
    const sending = await add("sending@trafficflow.test", false, true);
    const none = await add("none@trafficflow.test", false, false);
    expect(both.plaintextServers).toEqual(["imap", "smtp"]);
    expect((await row(ctx, both.id)).plaintextServers).toEqual(["imap", "smtp"]);
    expect((await row(ctx, sending.id)).plaintextServers).toEqual(["smtp"]);
    expect(await row(ctx, none.id), "a mailbox with none carries a field about it").not.toHaveProperty("plaintextServers");
    expect(JSON.stringify(await row(ctx, both.id)), "the row names the server").not.toContain("home.arpa");
  });

  it("a request's own word is no proof", async () => {
    const db = await makeTestDb();
    const ctx = await account(db);
    const made = await svc.create(ctx, {
      provider: "imap", address: "claimed@trafficflow.test", imap: { ...IMAP, allowInsecure: true }, smtp: { ...SMTP, allowInsecure: true },
    }, opts(false, false));
    expect(await row(ctx, made.id)).not.toHaveProperty("plaintextServers");
  });

  it("goes with the proof that the server encrypts now", async () => {
    const db = await makeTestDb();
    const ctx = await account(db);
    const made = await svc.create(ctx, { provider: "imap", address: "later@trafficflow.test", imap: IMAP, smtp: SMTP }, opts(true, true));
    await svc.update(ctx, made.id, { imap: { pass } }, opts(false, false));
    expect((await row(ctx, made.id)).plaintextServers).toEqual(["smtp"]);
  });
});
