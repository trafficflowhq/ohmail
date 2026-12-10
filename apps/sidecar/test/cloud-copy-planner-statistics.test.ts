import type { MessageDTO, SyncChange, SyncResponse } from "@ohmail/wire";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSidecar, type CloudSidecar } from "../src/cloud-engine.js";
import { STATISTICS_INGEST_ROWS } from "../src/store-statistics.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { freshDataDir } from "./_datadir.js";
import { pgliteOf } from "./_store-client.js";

/**
 * A CLOUD COPY KEEPS ITS PLANNER STATISTICS AS IT TAKES MAIL IN. PGlite has no autovacuum, and the
 * store saves the plan of a foreign-key check after its first few runs, while the copy is still
 * empty. That plan reads the account's letters by their mailbox, so each letter filed afterwards
 * read every letter already held: a first fill slowed with its own size, and a large account's
 * pages each held the store for minutes. Read through the store's own counters, on the door a
 * desktop window is served by: the check a filing runs reads one letter, whatever the copy holds.
 */

const ACCOUNT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** More than one statistics look's worth, so the copy has been asked at least once. */
const LETTERS = STATISTICS_INGEST_ROWS + 500;
const PAGE = 500;
const iso = (): string => new Date().toISOString();

const sidecars: CloudSidecar[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of sidecars.splice(0)) await s.stop().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function letter(id: string, i: number): MessageDTO {
  return {
    id, accountId: ACCOUNT, mailboxId: MAILBOX, threadId: null, messageIdHeader: `<${id}@x.test>`,
    subject: `Letter ${i}`, from: { name: null, address: `sender${i % 7}@birds.test` },
    to: [{ name: null, address: "me@ohmail.test" }], cc: [], arrivedAt: iso(), date: iso(), folder: "INBOX",
    snippet: "a few words", unread: false, lastReadAt: null, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: iso(),
  };
}

/** A hosted account of {@link LETTERS} letters, served a page at a time and oldest first. */
function hostedAccount(): typeof fetch {
  const feed: SyncChange[] = Array.from({ length: LETTERS }, (_, i) => {
    const id = randomUUID();
    return { type: "message", op: "create", id, seq: i + 1, updatedAt: iso(), entity: letter(id, i) };
  });
  const send = (v: unknown, status = 200): Response =>
    new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const cursorOf = (n: number): string => Buffer.from(String(n), "utf8").toString("base64url");
  const seqOf = (raw: string | null): number =>
    raw === null || raw === "0" ? 0 : Number(Buffer.from(raw, "base64url").toString("utf8"));
  return (async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/mailboxes") return send(mailboxList([hostedMailbox(MAILBOX, "me@ohmail.test")]));
    // No opening window: the fill is the feed alone, as a server without the route answers.
    if (url.pathname === "/sync/snapshot") return send({ error: { code: "not_found", message: "no such route" } }, 404);
    if (url.pathname === "/sync") {
      const since = seqOf(url.searchParams.get("since"));
      const rulesOnly = url.searchParams.get("types") === "rule";
      const page = rulesOnly ? [] : feed.slice(since, since + PAGE);
      const at = rulesOnly ? LETTERS : since + page.length;
      const body: SyncResponse = {
        changes: { creates: page, updates: [], moves: [], deletes: [] },
        cursor: cursorOf(at), hasMore: at < LETTERS, serverTime: iso(),
      };
      return send(body);
    }
    if (url.pathname === "/messages/bodies") return send({ items: [], nextCursor: null });
    return send({ error: { code: "not_found", message: "not served here" } }, 404);
  }) as unknown as typeof fetch;
}

/** The index entries the store has read off `messages` in this process, over every index it has. */
const LETTER_INDEX_READS = `
  select coalesce(sum(pg_stat_get_xact_tuples_returned(i.indexrelid)), 0)::int as n
    from pg_index i join pg_class t on t.oid = i.indrelid
   where t.relname = 'messages'`;

describe("a Cloud copy keeps its planner statistics as it takes mail in", () => {
  it("filing one more letter reads that letter, not every letter the copy holds", { timeout: 180_000 }, async () => {
    const dataDir = await freshDataDir("ohmail-copy-statistics-");
    dirs.push(dataDir);
    const sidecar = await createCloudSidecar({
      dataDir, cloudUrl: "https://cloud.test", address: "me@ohmail.test",
      tokens: { accessToken: "a", refreshToken: "r" }, fetchImpl: hostedAccount(), pollIntervalMs: 3_600_000,
    });
    sidecars.push(sidecar);
    await sidecar.start();

    const store = pgliteOf(sidecar.db);
    const held = (await store.query<{ n: number }>(`select count(*)::int as n from messages`)).rows[0]!.n;
    expect(held, "the fill landed").toBe(LETTERS);
    const account = (await store.query<{ id: string }>(`select account_id as id from messages limit 1`)).rows[0]!.id;

    // One more letter and its filing, as a page writes them, and what the filing's own check read.
    let read = -1;
    await store.transaction(async (tx) => {
      const id = randomUUID();
      await tx.query(
        `insert into messages (id, account_id, mailbox_id, message_id_header, body_hash, dedup_key, subject, from_address, date, native_locator)
         values ($1, $2, $3, $4, $4, $4, 'One more', 'sender@birds.test', now(), '{}'::jsonb)`,
        [id, account, MAILBOX, `one-more-${id}`],
      );
      const before = (await tx.query<{ n: number }>(LETTER_INDEX_READS)).rows[0]!.n;
      await tx.query(
        `insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by, reconcile_status)
         values ($1, $2, 'INBOX', 'INBOX', 'external', 'reconciled')`,
        [id, account],
      );
      read = (await tx.query<{ n: number }>(LETTER_INDEX_READS)).rows[0]!.n - before;
      await tx.rollback();
    });
    expect(read, "the filing's check read nothing: the counters are not live in this store").toBeGreaterThanOrEqual(1);
    expect(read, `filing one letter read ${read} index entries of a copy holding ${held} letters`).toBeLessThan(20);
  });
});
