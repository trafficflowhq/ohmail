import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll } from "vitest";
import { apiRoutes, type ApiDeps } from "@trafficflow/api";
import { UNMETERED_STORAGE_CAP, commitChange, planChange, type Change } from "@trafficflow/core";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { accounts, folderState, mailboxes } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { MessageService, RulesService, ScreenerService, dbFor } from "@trafficflow/services";

export const PG_UP = await realPgAvailable();
export const sender = "writer@example.test";

/** A walk over TWO mailboxes of one account: an account-wide rule has to be read in both of them. */
export interface WorldOptions {
  secondMailbox?: boolean;
}

async function world(owned: OwnedDb, options: WorldOptions = {}) {
  const accountId = randomUUID();
  await owned.db.insert(accounts).values({ id: accountId, name: "Screener filing test" });
  const [mailbox] = await owned.db.insert(mailboxes).values({
    accountId, provider: "imap", address: "reader@example.test", organizerRole: "organizer", status: "connected",
  }).returning({ id: mailboxes.id });
  const mailboxId = mailbox!.id;
  const addresses = new Map([[mailboxId, "reader@example.test"]]);
  const mailboxTwo = options.secondMailbox
    ? (await owned.db.insert(mailboxes).values({
      accountId, provider: "imap", address: "reader-two@example.test", organizerRole: "organizer", status: "connected",
    }).returning({ id: mailboxes.id }))[0]!.id
    : undefined;
  if (mailboxTwo) addresses.set(mailboxTwo, "reader-two@example.test");
  const db = dbFor(owned.db, accountId);
  /* One locator counter per mailbox: the two INBOXes of one account are not one numbering. */
  const uids = new Map<string, number>();
  let now = new Date("2026-10-22T10:00:00.000Z");

  const press = (pattern: string, method: string, id: string, body: unknown, key = randomUUID()) => {
    now = new Date(now.getTime() + 1000);
    const route = apiRoutes.find((r) => r.pattern === pattern && r.method === method)!;
    const request = new Request("http://localhost" + pattern.replace(":id", id), {
      method, headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    const deps = {
      db, session: { accountId, userId: null, sessionId: null },
      now: () => now, requestId: randomUUID(),
      services: { message: new MessageService(), rules: new RulesService(), screener: new ScreenerService({}) },
    } as ApiDeps;
    return route.handler(request, deps, { id });
  };

  const placed = async (id: string): Promise<string> => {
    const [row] = await db.select({ folder: folderState.desiredFolder }).from(folderState).where(and(
      eq(folderState.messageId, id), eq(folderState.accountId, accountId),
    ));
    return row!.folder;
  };

  const ingest = async (address = sender, targetMailboxId = mailboxId) => {
    const uid = (uids.get(targetMailboxId) ?? 0) + 1;
    uids.set(targetMailboxId, uid);
    const change: Change = {
      type: "create", locator: { folder: "INBOX", ref: `1:${uid}` }, internalDate: now,
      raw: Buffer.from([
        `Message-ID: <${randomUUID()}@example.test>`,
        `From: ${address}`,
        `To: ${addresses.get(targetMailboxId) ?? "reader@example.test"}`,
        "Subject: A letter",
        "",
        "A note from the sender.",
      ].join("\r\n")),
    };
    const scope = { accountId, mailboxId: targetMailboxId };
    const plan = await planChange(change, { ...scope, repo: makeDrizzleRepo(db) });
    const written = await db.transaction((tx) => commitChange(plan, {
      ...scope, repo: makeDrizzleRepo(tx as never), storageCap: UNMETERED_STORAGE_CAP,
    }));
    return { id: written.messageId, folder: await placed(written.messageId) };
  };

  /* The unbound handle: a caller that stands an API up over this account seeds its own session on it. */
  return { db, accountId, mailboxId, mailboxTwo, owned: owned.db, press, placed, ingest };
}

export function releaseWorlds() {
  let owned: OwnedDb;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
  }, 180_000);

  afterAll(async () => { await owned?.close(); });

  return (options?: WorldOptions) => world(owned, options);
}
