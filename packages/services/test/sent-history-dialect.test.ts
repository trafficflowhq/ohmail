import { createHash } from "node:crypto";
import { dialect } from "@trafficflow/db/dialect";
import {
  accountSettings,
  accounts,
  contacts,
  mailboxes,
  messageInstances,
  messages,
  ruleRemovals,
  upsertDesiredSeen,
  rules,
} from "@trafficflow/db";
import { makeTestDb } from "@trafficflow/db/testing";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";

const ownAddress = "reader@own.invalid";
const connectedAt = new Date(Date.UTC(2024, 0, 1));
const answeredAt = new Date(Date.UTC(2024, 0, 2));
const importedLater = new Date(Date.UTC(2024, 0, 3));

async function fixture() {
  const db = await makeTestDb();
  const [account] = await db.insert(accounts).values({ name: "Sent history" }).returning({ id: accounts.id });
  const accountId = account!.id;
  const [mailbox] = await db
    .insert(mailboxes)
    .values({ accountId, provider: "imap", address: ownAddress, createdAt: connectedAt })
    .returning({ id: mailboxes.id });
  return { db, accountId, mailboxId: mailbox!.id, repo: makeDrizzleRepo(db) };
}

it("learns only new correspondents after the Sent review was answered", async () => {
  const { db, accountId, mailboxId, repo } = await fixture();
  const alias = "alias@letters.invalid";
  const seenInSent = "prior-alias@letters.invalid";
  const seenInSentCopy = "prior-alias-copy@letters.invalid";
  await db.update(mailboxes).set({ sentFolder: "Sent Items" }).where(eq(mailboxes.id, mailboxId));
  const letter = {
    author: ownAddress,
    recipients: [
      seenInSent,
      seenInSentCopy,
      "previous@people.invalid",
      "copied@people.invalid",
      "fresh@people.invalid",
      "known@people.invalid",
      "paused@people.invalid",
      "person@removed.invalid",
    ],
  };
  expect(await repo.learnHistoricCorrespondents(accountId, mailboxId, [letter])).toBe(0);

  await db.insert(accountSettings).values({ accountId, seedConfirmedAt: answeredAt });
  await db.insert(contacts).values({ accountId, address: "known@people.invalid", source: "inferred" });
  await db.insert(rules).values({
    accountId,
    kind: "sender",
    match: " PAUSED@PEOPLE.INVALID ",
    destination: "INBOX",
    enabled: false,
  });
  await db.insert(ruleRemovals).values({
    accountId,
    ruleKey: "removed-domain",
    kind: "domain",
    match: " REMOVED.INVALID ",
    removedAt: answeredAt,
  });
  await db.insert(messages).values([
    {
      accountId,
      mailboxId,
      dedupKey: "previous",
      bodyHash: "previous",
      createdAt: answeredAt,
      fromAddress: ` ${ownAddress.toUpperCase()} `,
      toAddresses: [{ address: "PREVIOUS@PEOPLE.INVALID" }],
      ccAddresses: [{ address: "copied@people.invalid" }],
    },
    {
      accountId,
      mailboxId,
      dedupKey: "later",
      bodyHash: "later",
      createdAt: importedLater,
      fromAddress: ownAddress,
      toAddresses: [{ address: "fresh@people.invalid" }],
    },
  ]);

  const [, copied] = await db.insert(messages).values([
    {
      accountId, mailboxId, dedupKey: "alias-primary", bodyHash: "alias-primary", createdAt: answeredAt,
      fromAddress: alias, toAddresses: [{ address: seenInSent }],
      nativeLocator: { folder: "Sent Items", ref: "1:1" },
    },
    {
      accountId, mailboxId, dedupKey: "alias-copy", bodyHash: "alias-copy", createdAt: answeredAt,
      fromAddress: alias, toAddresses: [{ address: seenInSentCopy }],
      nativeLocator: { folder: "Archive", ref: "1:1" },
    },
    {
      accountId, mailboxId, dedupKey: "unrelated-received", bodyHash: "unrelated-received", createdAt: answeredAt,
      fromAddress: "unrelated@letters.invalid", toAddresses: [{ address: "fresh@people.invalid" }],
      nativeLocator: { folder: "INBOX", ref: "1:1" },
    },
  ]).returning({ id: messages.id });
  await db.insert(messageInstances).values({
    accountId, mailboxId, messageId: copied!.id, folder: "Sent Items", uidvalidity: 1n, uid: 2,
  });

  const accepted = await repo.learnHistoricCorrespondents(accountId, mailboxId, [letter]);
  const stored = await db
    .select({ address: contacts.address, source: contacts.source })
    .from(contacts)
    .where(eq(contacts.accountId, accountId))
    .orderBy(contacts.address);
  expect(stored).toEqual([
    { address: "fresh@people.invalid", source: "person" },
    { address: "known@people.invalid", source: "inferred" },
  ]);
  expect(accepted).toBe(1);
  expect(await repo.learnHistoricCorrespondents(accountId, mailboxId, [
    { author: alias, recipients: ["unproven@letters.invalid"] },
  ])).toBe(0);
});

it("silently learns earlier Sent correspondents from a mailbox connected after the review", async () => {
  const { db, accountId, mailboxId, repo } = await fixture();
  await db.update(mailboxes).set({ createdAt: importedLater, organizeConsentedAt: importedLater })
    .where(eq(mailboxes.id, mailboxId));
  await db.insert(accountSettings).values({ accountId, seedConfirmedAt: answeredAt });
  const allowed = "new@people.invalid";
  const excluded = "ruled@people.invalid";
  await db.insert(rules).values({ accountId, kind: "sender", match: excluded, destination: "ohmail/News" });
  const learned = await repo.learnHistoricCorrespondents(accountId, mailboxId, [
    { author: ownAddress, recipients: [allowed, excluded] },
  ]);
  expect(learned).toBe(1);
  expect(await db.select({ address: contacts.address }).from(contacts).where(eq(contacts.accountId, accountId)))
    .toEqual([{ address: allowed }]);
});

it("reads an inclusive Sent locator range in the exact server epoch", async () => {
  const { db, accountId, mailboxId, repo } = await fixture();
  const [message] = await db
    .insert(messages)
    .values({
      accountId,
      mailboxId,
      dedupKey: "ranged",
      bodyHash: "ranged",
      unread: false,
    })
    .returning({ id: messages.id });
  const epoch = BigInt(Number.MAX_SAFE_INTEGER) + 2n;
  const sent = { accountId, mailboxId, messageId: message!.id, folder: "Sent", uidvalidity: epoch };
  await db
    .insert(messageInstances)
    .values([
      ...[4, 5, 7, 8].map((uid) => ({ ...sent, uid })),
      { ...sent, uidvalidity: epoch - 1n, uid: 6 },
      { ...sent, folder: "INBOX", uid: 6 },
    ]);

  const rows = await repo.listKnownLocatorRange(mailboxId, "Sent", String(epoch), 5, 7, 2);
  expect(rows).toEqual([
    { folder: "Sent", uidValidity: String(epoch), uid: 5, messageId: null, seen: true },
    { folder: "Sent", uidValidity: String(epoch), uid: 7, messageId: null, seen: true },
  ]);
});

it("reads the current Sent exemption and observed flags in the same range statement", async () => {
  const { db, accountId, mailboxId, repo } = await fixture();
  const [other] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "second" }).returning({ id: mailboxes.id });
  const folder = "Posted";
  const [message] = await db.insert(messages).values({
    accountId, mailboxId, dedupKey: "posted", bodyHash: "posted", unread: true,
    nativeLocator: { folder, ref: "1:3" }, messageIdHeader: "x".repeat(1025),
  }).returning({ id: messages.id });
  const messageId = message!.id;
  await db.insert(messageInstances).values({
    accountId, mailboxId, messageId, folder: "INBOX", uidvalidity: 1n, uid: 5, isPrimary: false,
  });
  await upsertDesiredSeen(db, messageId, true, false, connectedAt);
  const read = (id: string) => repo.listKnownLocatorRange(id, "INBOX", "1", 1, 9, 9);
  const visible = [{ folder: "INBOX", uid: 5, uidValidity: "1", messageId: null, seen: true }];
  expect(await read(other!.id)).toEqual([]);
  expect(await read(mailboxId)).toEqual(visible);
  await db.update(mailboxes).set({ sentFolder: folder }).where(eq(mailboxes.id, mailboxId));
  const selects = vi.spyOn(db, "select");
  try {
    expect(await read(mailboxId)).toEqual([]);
    expect(selects).toHaveBeenCalledTimes(1);
  } finally {
    selects.mockRestore();
  }
  await db.update(mailboxes).set({ sentFolder: null }).where(eq(mailboxes.id, mailboxId));
  expect(await read(mailboxId)).toEqual(visible);
});

it("keeps the exact whole-mailbox statement used by the device plan policy", async () => {
  const { db, repo, mailboxId } = await fixture();
  const queries: { query: string; params: unknown[] }[] = [];
  const session = (db as unknown as { session: { logger: { logQuery(query: string, params: unknown[]): void } } }).session;
  session.logger = { logQuery: (query, params) => { queries.push({ query, params }); } };
  await repo.listKnownLocators(mailboxId);
  await repo.listKnownLocators(mailboxId, 100);
  const pages = queries.filter(({ query }) => query.includes('from "message_instances"'));
  expect(pages).toHaveLength(2);
  const digest = createHash("sha256").update(JSON.stringify(pages, (_, value) => {
    if (typeof value === "bigint") return { bigint: String(value) };
    return value === mailboxId ? "mailbox" : value;
  })).digest("hex");
  // Pin the text and ordered bindings, normalizing only the random mailbox id.
  expect(digest).toBe(dialect(db).name === "sqlite"
    ? "f9842f8d7085c70ce8ce32fac293bfa8cb495b6d5529be6228aed7e1a6213a0c"
    : "7a92818ad2d89bc38396e4659e5e5b0694ec0d9996dc5a300a877408f6301c9c");
});
