import type { EmailAddress } from "@ohmail/wire";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray, sql } from "drizzle-orm";
import { brandDialect, dialect } from "@trafficflow/db/dialect";
import { accountPass, accounts, folderState, mailboxes, messageBodies, messages, readPassProgress, writePassProgress } from "@trafficflow/db";
import { schema } from "@trafficflow/db/cloud";
import { runMigrations, ensureSearchExtensions } from "@trafficflow/db/admin";
import { pgTestUrl, MIGRATED_DB_SETUP_BUDGET_MS } from "@trafficflow/db/testing";
import {
  SEARCH_DOCUMENT_SHAPE_AT, SEARCH_FILE_NAMES_SHAPE_AT, searchDocumentOf, searchIndexBackfillPass, searchIndexBuilt, searchIndexOwedAccounts,
  upsertMessageSearch, type MessageSearchInput,
} from "@trafficflow/core/mail";
import { SearchService } from "@trafficflow/services";
import type { ServiceContext } from "@trafficflow/services";

/**
 * WORDS INSIDE ONE TOKEN — real Postgres, whose parser is the question: it keeps an address
 * (`ola.nordmann.ch@post.example`), a host name (`parcels.lindqvist.example`) and a dotted name
 * (`erika.mustermann`) as ONE lexeme, so the two words of a name inside an address in the text were
 * never found by a search for that name. Each such run's parts are words of its document now, and
 * the whole run is still found as typed. Then the documents an earlier writer built: the backfill
 * gives them the parts in bounded, resumable rounds, from the stored vectors alone.
 */
const PG_URL = pgTestUrl(import.meta.url);
const client = postgres(PG_URL, { max: 3, onnotice: () => {} });
const db = brandDialect(drizzle(client, { schema }), "pg");
const svc = new SearchService();
/** The writer's documents, those an earlier writer built, and a long one a refill round gives up on, each in its own account. */
const W = randomUUID();
const B = randomUUID();
const T = randomUUID();
/** The document shape before the parts. */
const PREVIOUS_SHAPE = SEARCH_FILE_NAMES_SHAPE_AT;

interface Letter {
  readonly key: string;
  readonly subject: string;
  readonly from: EmailAddress;
  readonly body: string;
}

const LETTERS: readonly Letter[] = [
  { key: "address", subject: "Ads account access", from: { name: "Ads Desk", address: "desk@ads.example" },
    body: "Access was granted to ola.nordmann.ch@post.example today." },
  { key: "dotted", subject: "Minutes from erika.mustermann", from: { name: "Board", address: "board@club.example" },
    body: "See the minutes." },
  { key: "host", subject: "Shipment tracking", from: { name: "Shop", address: "orders@shop.example" },
    body: "Track it at https://parcels.lindqvist.example/track?id=8812 today." },
  { key: "named", subject: "Your booking", from: { name: "Fjord.Travel Desk", address: "desk@booking.example" },
    body: "The ferry leaves at nine." },
  { key: "decoy", subject: "Ads account access", from: { name: "Ads Desk", address: "desk@ads.example" },
    body: "Access was granted to kari.berg@post.example today." },
  { key: "plain", subject: "Lunch", from: { name: "Kai Brandt", address: "kai@brandt.example" },
    body: "Noon at the harbour." },
];

const ids: Record<string, Record<string, string>> = { [W]: {}, [B]: {}, [T]: {} };

function inputOf(account: string, l: Letter, body = l.body): MessageSearchInput {
  return { accountId: account, subject: l.subject, from: l.from, to: [], cc: [], attachmentNames: [], bodyText: body, source: "text" };
}

async function seed(account: string, l: Letter, i: number): Promise<string> {
  const [mb] = await db.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.accountId, account)).limit(1);
  const [m] = await db.insert(messages).values({
    accountId: account, mailboxId: mb!.id, bodyHash: "h", dedupKey: `compound:${randomUUID()}`, subject: l.subject,
    fromAddress: l.from.address, fromName: l.from.name, date: new Date(Date.UTC(2026, 2, 5 + i, 9)), unread: false,
    hasAttachments: false, nativeLocator: { folder: "INBOX", ref: `1:${i}` },
  }).returning();
  await db.insert(messageBodies).values({ messageId: m!.id, accountId: account, text: l.body });
  await db.insert(folderState).values({ messageId: m!.id, accountId: account, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us" });
  return m!.id;
}

/**
 * A letter's document as the writer before the parts built it: the subject, the people (each address
 * whole and split at its marks) and the body, each as the parser reads it, dated in that shape. The
 * substring corpus is the one the writer writes now: the parts change none of it.
 */
async function builtBefore(account: string, id: string, l: Letter, body = l.body): Promise<void> {
  const people = [l.from.name ?? "", l.from.address, l.from.address.replace(/[@.+_-]+/g, " ")].join(" ").trim();
  const v = dialect(db).search.document({ subject: l.subject, people, body })!;
  const { terms } = searchDocumentOf(inputOf(account, l, body));
  await db.execute(sql`insert into message_search (message_id, account_id, head_tsv, text_tsv, terms, source, built_at)
    values (${id}, ${account}, ${v.head}, ${v.text}, ${terms}, 'text', ${PREVIOUS_SHAPE.toISOString()}::timestamptz)
    on conflict (message_id) do update set head_tsv = excluded.head_tsv, text_tsv = excluded.text_tsv, built_at = excluded.built_at`);
}

/** The account's marker as the earlier writer left it. */
const markedBefore = (account: string) => writePassProgress(db, accountPass("search_index_backfill", account), { doneAt: PREVIOUS_SHAPE });

const ctx = (account: string): ServiceContext =>
  ({ db, accountId: account, userId: null, now: () => new Date(Date.UTC(2026, 11, 21, 12)), requestId: "compound" }) as never;

/** The letters a query finds in the exact tier, by key. */
async function found(account: string, q: string): Promise<string[]> {
  const r = await svc.search(ctx(account), { q, parts: "page", limit: 50 });
  const keyOf = new Map(Object.entries(ids[account]!).map(([k, id]) => [id, k]));
  return r.tier === "exact" ? r.items.map((m) => keyOf.get(m.id)!).sort() : [];
}

const builtNow = async (account: string): Promise<string[]> => {
  const rows = (await db.execute(sql`select message_id as id from message_search
    where account_id = ${account} and built_at >= ${SEARCH_DOCUMENT_SHAPE_AT.toISOString()}::timestamptz`)) as unknown as Array<{ id: string }>;
  const keyOf = new Map(Object.entries(ids[account]!).map(([k, id]) => [id, k]));
  return rows.map((r) => keyOf.get(r.id)!).sort();
};

describe("words inside an address, a host name or a dotted name (real Postgres)", () => {
  beforeAll(async () => {
    await runMigrations(PG_URL);
    await ensureSearchExtensions(db, { concurrently: false });
    for (const account of [W, B, T]) {
      await db.insert(accounts).values({ id: account, name: "compound" });
      await db.insert(mailboxes).values({ accountId: account, provider: "imap", address: `${account.slice(0, 8)}@tf.example` });
      if (account !== T) for (const [i, l] of LETTERS.entries()) ids[account]![l.key] = await seed(account, l, i);
    }
    for (const l of LETTERS) await upsertMessageSearch(db as never, ids[W]![l.key]!, inputOf(W, l));
    expect((await searchIndexBackfillPass({ db: db as never, accountId: W, refillParts: true })).marked).toBe(true);
  }, MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    for (const account of [W, B, T]) {
      await db.execute(sql`delete from message_search where account_id = ${account}`);
      await db.execute(sql`delete from folder_state where account_id = ${account}`);
      await db.execute(sql`delete from message_bodies where account_id = ${account}`);
      await db.execute(sql`delete from messages where account_id = ${account}`);
      await db.execute(sql`delete from mailboxes where account_id = ${account}`);
      await db.execute(sql`delete from pass_progress where account_id = ${account}`);
      await db.execute(sql`delete from accounts where id = ${account}`);
    }
    await client.end({ timeout: 5 });
  });

  it("a name whose two words sit only inside an address in the text: each word, both, and as a phrase", async () => {
    expect(await found(W, "nordmann")).toEqual(["address"]);
    expect(await found(W, "Ola Nordmann")).toEqual(["address"]);
    expect(await found(W, '"ola nordmann"')).toEqual(["address"]);
  });

  it("the whole address is still found as typed, and only its own letter", async () => {
    expect(await found(W, "ola.nordmann.ch@post.example")).toEqual(["address"]);
    expect(await found(W, "kari.berg@post.example")).toEqual(["decoy"]);
  });

  it("a dotted name in a subject, a host name in a link, a dotted display name", async () => {
    expect(await found(W, "erika mustermann")).toEqual(["dotted"]);
    expect(await found(W, "lindqvist")).toEqual(["host"]);
    expect(await found(W, "lindqvist parcels")).toEqual(["host"]);
    expect(await found(W, "parcels.lindqvist.example")).toEqual(["host"]);
    expect(await found(W, "fjord travel")).toEqual(["named"]);
  });

  it("the document keeps the whole token beside its parts", async () => {
    const [r] = (await db.execute(sql`select text_tsv @@ ${"'ola.nordmann.ch@post.example'"}::tsquery as whole,
      text_tsv @@ to_tsquery('english', 'nordmann') as part from message_search where message_id = ${ids[W]!.address!}`)) as unknown as Array<Record<string, boolean>>;
    expect(r).toEqual({ whole: true, part: true });
  });

  it("an earlier writer's documents: owed only where the refill is switched on, then refilled a fixed window of letters a round, from the stored vectors", async () => {
    for (const l of LETTERS) await builtBefore(B, ids[B]![l.key]!, l);
    await markedBefore(B);
    expect(PREVIOUS_SHAPE.getTime()).toBeLessThan(SEARCH_DOCUMENT_SHAPE_AT.getTime());
    expect(await found(B, "ola nordmann")).toEqual([]);
    expect(await found(B, "lindqvist parcels")).toEqual([]);
    // Switched off, the marker is current as it stands: the account is not owed and nothing is read.
    expect(await searchIndexOwedAccounts(db as never, { limit: 10, shard: inArray(accounts.id, [B]) })).toEqual([]);
    expect(await searchIndexBackfillPass({ db: db as never, accountId: B })).toMatchObject({ ran: false, written: 0 });
    expect(await searchIndexOwedAccounts(db as never, { limit: 10, shard: inArray(accounts.id, [B]), refillParts: true })).toEqual([B]);
    // Switched on: two letters a round, newest first (plain, decoy, named, host, dotted, address, a day apart).
    // Of each window, the documents whose vectors hold a run to split; `plain` holds none and is never rewritten.
    const on = { db: db as never, accountId: B, refillParts: true, batch: 2 };
    expect(await searchIndexBackfillPass({ ...on, rounds: 1 })).toMatchObject({ ran: true, written: 1, rounds: 1, marked: false });
    expect(await builtNow(B)).toEqual(["decoy"]);
    // Resumed after the window it stopped at, kept in the marker's row.
    expect((await readPassProgress(db as never, accountPass("search_index_backfill", B))).cursor).toContain(ids[B]!.decoy!);
    expect(await searchIndexBackfillPass({ ...on, rounds: 1 })).toMatchObject({ ran: true, written: 2, rounds: 1, marked: false });
    expect(await builtNow(B)).toEqual(["decoy", "host", "named"]);
    expect(await found(B, "fjord travel")).toEqual(["named"]);
    expect(await found(B, "ola nordmann")).toEqual([]);
    expect(await searchIndexBackfillPass({ ...on, rounds: 10 })).toMatchObject({ ran: true, written: 2, rounds: 2, marked: true });
    expect(await builtNow(B)).toEqual(["address", "decoy", "dotted", "host", "named"]);
    expect(await searchIndexBuilt(db as never, B)).toBe(true);
    expect((await readPassProgress(db as never, accountPass("search_index_backfill", B))).cursor).toBeNull();
    expect(await searchIndexBackfillPass(on)).toMatchObject({ ran: false, written: 0 });
    // A refilled document finds what the writer's finds; the whole token is still there.
    for (const q of ["nordmann", "Ola Nordmann", '"ola nordmann"', "ola.nordmann.ch@post.example", "kari.berg@post.example", "erika mustermann",
      "lindqvist parcels", "parcels.lindqvist.example", "fjord travel", "harbour"]) {
      expect({ q, keys: await found(B, q) }).toEqual({ q, keys: await found(W, q) });
    }
  });

  it("a withheld body keeps the words its document holds and gains the parts, and a second run appends nothing", async () => {
    const l = LETTERS.find((x) => x.key === "address")!;
    const id = ids[B]![l.key]!;
    await builtBefore(B, id, l, "Lagoon minutes for ola.nordmann.ch@post.example attached.");
    await db.update(messageBodies).set({ text: "", html: null, withheldReason: "storage_cap" }).where(eq(messageBodies.messageId, id));
    await markedBefore(B);
    expect(await searchIndexBackfillPass({ db: db as never, accountId: B, refillParts: true })).toMatchObject({ ran: true, written: 1, marked: true });
    expect(await found(B, "lagoon nordmann")).toEqual(["address"]);
    const size = async () => ((await db.execute(sql`select length(text_tsv) as n from message_search where message_id = ${id}`)) as unknown as Array<{ n: number }>)[0]!.n;
    const before = await size();
    await markedBefore(B);
    expect(await searchIndexBackfillPass({ db: db as never, accountId: B, refillParts: true })).toMatchObject({ ran: true, written: 0, marked: true });
    expect(await size()).toBe(before);
  });

  it("a round past its statement timeout walks past its window, which keeps the words it has, and the walk goes on", async () => {
    // Thousands of distinct words and an address in each of two letters: no round reads their vectors in a millisecond.
    const long = (n: number) => `${Array.from({ length: 6000 }, (_, i) => `w${n}x${i.toString(36)}`).join(" ")} ola.nordmann.ch@post.example`;
    for (const [i, key] of ["older", "newer"].entries()) {
      const l: Letter = { key, subject: `Ledger ${key}`, from: { name: "Desk", address: "desk@ledger.example" }, body: long(i) };
      ids[T]![key] = await seed(T, l, 20 + i);
      await builtBefore(T, ids[T]![key]!, l);
    }
    await markedBefore(T);
    const slow = await searchIndexBackfillPass({ db: db as never, accountId: T, refillParts: true, batch: 1, rounds: 1, statementTimeoutMs: 1 });
    expect(slow).toMatchObject({ ran: true, written: 0, rounds: 1, skipped: 1, marked: false });
    expect(await builtNow(T)).toEqual([]);
    expect(await found(T, "ledger newer")).toEqual(["newer"]);
    // The next run starts after the window given up on.
    expect(await searchIndexBackfillPass({ db: db as never, accountId: T, refillParts: true, batch: 1, rounds: 5 }))
      .toMatchObject({ ran: true, written: 1, marked: true });
    expect(await builtNow(T)).toEqual(["older"]);
    expect(await found(T, "ledger nordmann")).toEqual(["older"]);
  });
});
