import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS, auditLog, mailboxes, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { DrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { DB_URL, imapCfg, makeHarness, rawClient } from "../../../packages/organizer/test/_workerenv.js";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";

import { ingestRunRepository } from "../src/ingest-run.js";
import { PgDialect } from "drizzle-orm/pg-core";

let h: Awaited<ReturnType<typeof makeHarness>>;
const boxes: Array<{
  adapter: ImapAdapter;
  client: Awaited<ReturnType<typeof rawClient>>;
  mailboxId: string;
  me: string;
}> = [];
beforeAll(async () => {
  await runMigrations(DB_URL);
  h = await makeHarness();
  for (let i = 0; i < 9; i++) {
    const cfg = i ? imapCfg() : h.cfg;
    const me = cfg.auth.user;
    const client = await rawClient(cfg);
    await client.mailboxCreate("Sent Messages");
    const adapter = i ? new ImapAdapter(cfg) : h.adapter;
    const mailboxId = i
      ? (
          await h.db
            .insert(mailboxes)
            .values({
              accountId: h.accountId,
              provider: "imap",
              address: me,
            })
            .returning()
        )[0]!.id
      : h.mailboxId;
    boxes.push({ client, adapter, me, mailboxId });
    if (i) await adapter.connect();
    await adapter.ensureFolders(FIXTURE_DOOR);
  }
});
afterAll(async () => {
  for (const box of boxes) {
    await box.adapter.close();
    await box.client.logout();
  }
});

it.each(["direct", "missing root"])("eight mailbox cycles plus history (%s)", measure, 180000);

async function measure(shape: string) {
  const id = () => randomUUID() + "@" + h.cfg.sentDomain;
  const peer = id();
  const before = await h.db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.accountId, h.accountId));
  const chains = boxes.slice(0, 8).map(() => ({ root: id(), parent: id(), child: id(), answer: id() }));
  const previous = await h.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.accountId, h.accountId), eq(auditLog.action, "thread.merged")));
  const repo = ingestRunRepository(h.repo);
  const scan = async (n: number) => {
    const { adapter, mailboxId } = boxes[n]!;
    return runSyncCycle({
      repo,
      adapter,
      accountId: h.accountId,
      mailboxId,
      role: "organizer",
      storageCap: UNMETERED_STORAGE_CAP,
      writeAuthority: FIXTURE_LEASE,
      ...(n === 8 ? { ingestRuns: { maxMembers: 100, maxBodyBytes: 8 * 1024 * 1024, maxAgeMs: 10000 } } : {}),
    });
  };
  const append = async (i: number, own: string, from: string, refs: string[], j: number) => {
    const { client, me } = boxes[i]!;
    await client.append(
      "INBOX",
      [
        "Message-ID: <" + own + ">",
        "X-Mailer: Apple Mail",
        "From: " + from,
        "To: " + me,
        ...(refs.length
          ? ["References: " + refs.map((r) => "<" + r + ">").join(" "), "In-Reply-To: <" + refs.at(-1) + ">"]
          : []),
        "Date: " + new Date(Date.UTC(i === 8 ? 2022 : 2026, 8, 15, 12, j)).toUTCString(),
        "Subject: Note " + i + " " + j,
        "Content-Type: text/plain",
        "",
        "note " + j + " " + "x".repeat(i === 8 ? 60000 : 800),
      ].join("\r\n"),
    );
  };
  // Each late parent will bridge two mailboxes. The peer has already replied again.
  await Promise.all(
    chains.map(async ({ root, child, parent }, i) => {
      await append(i, root, peer, [], 0);
      await append(
        (i + 1) % 8,
        child,
        randomUUID() + "@" + "another.invalid",
        shape === "direct" ? [parent] : [id(), parent],
        1,
      );
    }),
  );
  await Promise.all(chains.map((_, i) => scan(i)));
  await Promise.all(
    chains.map(({ root, parent, child, answer }, i) =>
      append((i + 1) % 8, answer, peer, [root, parent, child], 2),
    ),
  );
  await Promise.all(chains.map((_, i) => scan(i)));
  await Promise.all(
    boxes.map(async (_, i) => {
      for (let j = 0; j < (i === 8 ? 100 : 10); j++) {
        const late = j === 0 ? chains[i] : undefined;
        await append(i, late?.parent ?? id(), peer, late ? [late.root] : [], j + 3);
      }
    }),
  );
  const waits: number[] = [],
    holds: number[] = [],
    batches: number[] = [];
  const original = DrizzleRepo.prototype.transaction;
  const pg = new PgDialect();
  const instrument = vi.spyOn(DrizzleRepo.prototype, "transaction").mockImplementation(async function (
    this: DrizzleRepo,
    fn,
  ) {
    let acquired = 0;
    try {
      return await original.call(this, async (repo) => {
        // Measure the advisory lock itself, then the remaining time through commit.
        const db = DrizzleRepo.handleOf(repo).db as unknown as { execute(q: SQL): Promise<unknown> };
        const execute = db.execute.bind(db);
        db.execute = async (q) => {
          const shape = pg.sqlToQuery(q);
          if (
            !shape.sql.includes("pg_advisory_xact_lock") ||
            Number(shape.params[0]) !== ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS
          )
            return execute(q);
          const start = performance.now();
          const r = await execute(q);
          acquired = performance.now();
          waits.push(acquired - start);
          return r;
        };
        const r = await fn(repo);
        if (r && typeof r === "object" && "persisted" in r) batches.push(Number(r.persisted));
        return r;
      });
    } finally {
      if (acquired) holds.push(performance.now() - acquired);
    }
  });
  try {
    await Promise.all(boxes.map((_, i) => scan(i)));
  } finally {
    instrument.mockRestore();
  }
  const rows = await h.db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.accountId, h.accountId));
  waits.sort((a, b) => a - b);
  const p95 = waits[Math.ceil(waits.length * 0.95) - 1]!,
    maximum = Math.max(...holds);
  console.info(
    "Mailbox structure locks (ms)",
    JSON.stringify({
      rows: rows.length - before.length,
      batches,
      waits: waits.length,
      holds: holds.length,
      p95,
      maximum,
      maxWait: Math.max(...waits),
    }),
  );
  expect(rows).toHaveLength(before.length + 204);
  const merges = await h.db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.accountId, h.accountId), eq(auditLog.action, "thread.merged")));
  expect(merges).toHaveLength(previous.length + 8);
  for (const chain of chains) {
    const members = await h.db
      .select({ thread: messages.threadId })
      .from(messages)
      .where(
        and(eq(messages.accountId, h.accountId), inArray(messages.messageIdHeader, Object.values(chain))),
      );
    expect(members).toHaveLength(4);
    expect(members[0]!.thread).not.toBeNull();
    expect(new Set(members.map((row) => row.thread)).size).toBe(1);
  }
  expect(waits.length).toBeGreaterThanOrEqual(81);
  expect(batches).toContain(100);
  expect(p95).toBeLessThan(250);
  expect(maximum).toBeLessThan(2000);
}
