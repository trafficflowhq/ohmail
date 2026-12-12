import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { migrateSqlite } from "../src/sqlite-migrate.js";
import { brandDialect } from "../src/dialect/index.js";
import {
  accounts,
  mailboxes,
  messages,
  needsActionLetters,
  changeLog,
  folderState,
  messageStates,
} from "../src/schema-mail.js";
import {
  excludeNeedsActionSender,
  includeNeedsActionSender,
  resolveNeedsAction,
  readNeedsActionExclusions,
  readStandingNeedsActionLifts,
  reopenNeedsAction,
  setNeedsAction,
  turnNeedsActionOff,
  undoNeedsActionOff,
} from "../src/needs-action.js";
import { statePreference } from "../src/preferences.js";
import type { Tx, LedgerTx } from "../src/change-log.js";

vi.mock("../src/schema-mail.js", () => import("../src/schema-mail-sqlite.js"));

it("pages sender and Off settlements on the device and restores only eligible lifts after restart", async () => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const path = join(tmpdir(), randomUUID() + ".sqlite");
  const raw = new DatabaseSync(path);
  let maximum = 0;
  const connect = async () => {
    await migrateSqlite({
      run: async (statement) => {
        raw.exec(statement);
      },
      all: async <T>(statement: string) => raw.prepare(statement).all() as T[],
    });
    return brandDialect(
      drizzle(async (query, params, method) => {
        maximum = Math.max(maximum, params.length);
        const statement = raw.prepare(query);
        if (method === "run") {
          statement.run(...params);
          return { rows: [] };
        }
        const columns = statement.columns();
        const rows = statement.all(...params).map((row) => columns.map((c) => row[c.name]));
        return { rows: method === "get" ? (rows[0] ?? []) : rows };
      }),
      "sqlite",
    ) as unknown as Tx;
  };
  try {
    let db = await connect();
    const accountId = randomUUID();
    const mailboxId = randomUUID();
    const host = "studio.example.invalid";
    const sender = ["billing", host].join(String.fromCharCode(64));
    await db.insert(accounts).values({ id: accountId, name: "device" });
    await db.insert(mailboxes).values({ accountId, id: mailboxId, provider: "imap", address: sender });
    const now = new Date();
    await setNeedsAction(db, accountId, true, now);
    const initial = await excludeNeedsActionSender(db, accountId, host, now);
    await includeNeedsActionSender(db, accountId, host);
    await db.transaction((tx) =>
      statePreference(tx as unknown as LedgerTx, accountId, "subject", "head", now),
    );
    const replacement = await excludeNeedsActionSender(db, accountId, host, now);
    raw.close();
    raw.open();
    db = await connect();
    await includeNeedsActionSender(db, accountId, host, initial.settledAt);
    expect.soft(await readNeedsActionExclusions(db, accountId)).toHaveLength(1);
    await includeNeedsActionSender(db, accountId, host, replacement.settledAt);
    const ids = Array.from({ length: 225 }, () => randomUUID()).sort();
    const pressed = ids.at(-1)!;
    await db.transaction(async (tx) => {
      for (const id of ids) {
        await tx.insert(messages).values({
          id,
          accountId,
          mailboxId,
          bodyHash: id,
          dedupKey: id,
          fromAddress: sender,
          subject: "Invoice",
          snippet: "",
          unread: true,
        });
        await tx.insert(needsActionLetters).values({
          messageId: id,
          accountId,
          domain: sender,
          verdict: "yes",
          place: id === pressed ? "ohmail/Receipts" : "ohmail/News",
        });
      }
    });
    await resolveNeedsAction(db, accountId, ids[0]!, "done", now);
    const summary = vi.fn();
    const compact = { limit: 3, summary };
    const result = await resolveNeedsAction(db, accountId, pressed, "not_action", now, compact);
    expect(result.returned).toHaveLength(3);
    expect(result.returned[0]!.messageId).toBe(pressed);
    expect(summary).toHaveBeenCalledWith({
      count: ids.length,
      places: expect.arrayContaining(["ohmail/News", "ohmail/Receipts"]),
    });
    const receipt = result.settledAt!.toISOString();
    raw.close();
    raw.open();
    db = await connect();
    expect(await reopenNeedsAction(db, accountId, pressed, new Date(receipt), now, compact)).toHaveLength(3);
    const manual = await excludeNeedsActionSender(db, accountId, host, now, compact);
    expect(manual.returned).toHaveLength(3);
    expect(await includeNeedsActionSender(db, accountId, host, manual.settledAt, now, compact)).toHaveLength(
      3,
    );
    const parked = ids[1]!;
    const standing = ids[2]!;
    const matter = "billing";
    for (const messageId of [parked, standing]) {
      await db.update(needsActionLetters).set({ matter }).where(eq(needsActionLetters.messageId, messageId));
      await db.insert(folderState).values({
        accountId,
        messageId,
        desiredFolder: "ohmail/News",
        observedFolder: "ohmail/News",
        lastSetBy: "us",
      });
    }
    await db.insert(messageStates).values({ accountId, messageId: parked, state: "set_aside" });
    const off = await turnNeedsActionOff(db, accountId, now, compact);
    expect(off.returned).toHaveLength(3);
    raw.close();
    raw.open();
    db = await connect();
    expect(await undoNeedsActionOff(db, accountId, { ...off, since: off.since! }, now)).toHaveLength(
      ids.length,
    );
    expect(
      (await readStandingNeedsActionLifts(db, accountId, { messageId: randomUUID(), matter })).map(
        (r) => r.messageId,
      ),
    ).toEqual([standing]);
    const next = await turnNeedsActionOff(db, accountId, now);
    expect(next.returned).toHaveLength(ids.length);
    await excludeNeedsActionSender(db, accountId, host, now);
    expect(await undoNeedsActionOff(db, accountId, { ...next, since: next.since! }, now)).toEqual([]);
    expect(await db.select().from(changeLog).where(eq(changeLog.entityId, pressed))).toHaveLength(7);
    expect(maximum).toBeLessThan(999);
  } finally {
    raw.close();
    unlinkSync(path);
  }
}, 30000);
