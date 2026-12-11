import { describe, it, expect, beforeAll, afterEach } from "vitest";
import net from "node:net";
import { and, eq, sql } from "drizzle-orm";
import { bindDb, mailboxFolders, messageFailures, messageInstances, messages } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { createLogger } from "@trafficflow/core";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { KnownSetBudget, KnownSetCache, KNOWN_COLD_PROJECTION_ROWS } from "@ohmail/organizer/known-set";
import { makeHarness, rawClient, emlOf, imapCfg, dbUrlFor } from "../../../packages/organizer/test/_workerenv.js";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";

const DB_URL = dbUrlFor(import.meta.url);

/**
 * ONE LETTER THE SERVER WILL NOT SERVE MUST NOT HOLD ITS FOLDER.
 *
 * Shaped like the Exchange mailbox that stopped importing: no CONDSTORE, more known rows than the
 * cold projection holds (so every folder is read in UID windows), INBOX and Sent with their first
 * window owed (`scan_next_uid` 1, `uidnext` 0), the first import still pending, and one letter in
 * each window that the server refuses or that cannot be read. Before the fix every pass failed
 * the whole folder on that letter, wrote no cursor and imported nothing, for ever.
 */

type Refusal = "body" | "envelope" | "unavailable";

/** A relay in front of GreenMail that refuses a FETCH naming a poisoned letter of the selected folder. */
async function poisonRelay(target: { host: string; port: number }) {
  /** Per folder: the one letter refused, or every letter ("all"). */
  const poison = new Map<string, number | "all">();
  let refusal: Refusal = "body";
  let refused = 0;
  const live = new Set<net.Socket>();
  const inSet = (set: string, uid: number): boolean => set.split(",").some((part) => {
    const [a, b] = part.split(":");
    const lo = a === "*" ? Infinity : Number(a);
    const hi = b === undefined ? lo : b === "*" ? Infinity : Number(b);
    return uid >= Math.min(lo, hi) && uid <= Math.max(lo, hi);
  });
  const srv = net.createServer((client) => {
    live.add(client);
    const server = net.connect(target.port, target.host);
    let selected = "";
    let pending = Buffer.alloc(0);
    let literal = 0;
    const onLine = (line: string): boolean => {
      const select = /^\S+ (?:SELECT|EXAMINE) (?:"((?:[^"\\]|\\.)*)"|(\S+))/i.exec(line);
      if (select) selected = select[1] ?? select[2] ?? "";
      const fetch = /^(\S+) (?:UID )?FETCH (\S+) (.*)$/i.exec(line);
      const uid = poison.get(selected.toUpperCase() === "INBOX" ? "INBOX" : selected);
      if (!fetch || uid === undefined || (uid !== "all" && !inSet(fetch[2]!, uid))) return false;
      const asks = refusal === "envelope"
        ? /\bENVELOPE\b/i.test(fetch[3]!)
        : /BODY(?:\.PEEK)?\[|BINARY(?:\.PEEK)?\[|\bRFC(?:822)\b(?!\.SIZE)/i.test(fetch[3]!);
      if (!asks) return false;
      refused += 1;
      client.write(refusal === "unavailable"
        ? `${fetch[1]} NO [UNAVAILABLE] Server is unavailable. Try again later.\r\n`
        : `${fetch[1]} NO The requested message could not be converted to an RFC-822 compatible format.\r\n`);
      return true;
    };
    client.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (literal > 0) {
          const take = Math.min(literal, pending.length);
          if (take === 0) return;
          server.write(pending.subarray(0, take));
          pending = pending.subarray(take);
          literal -= take;
          continue;
        }
        const end = pending.indexOf("\r\n");
        if (end < 0) return;
        const line = pending.subarray(0, end).toString("latin1");
        const whole = pending.subarray(0, end + 2);
        pending = pending.subarray(end + 2);
        const size = /\{(\d+)\+?\}$/.exec(line);
        if (size) literal = Number(size[1]);
        if (!onLine(line)) server.write(whole);
      }
    });
    server.on("data", (d) => client.write(d));
    const end = (): void => { live.delete(client); client.destroy(); server.destroy(); };
    for (const s of [client, server]) { s.on("close", end); s.on("error", end); }
  });
  const port = await new Promise<number>((r) => srv.listen(0, "127.0.0.1", () => r((srv.address() as net.AddressInfo).port)));
  return {
    port,
    poison: (folder: string, uid: number | "all", how: Refusal) => { poison.set(folder, uid); refusal = how; },
    heal: () => poison.clear(),
    refused: () => refused,
    close: () => { for (const c of live) c.destroy(); srv.close(); },
  };
}

describe("a refused letter in a UID window (GreenMail + Postgres)", () => {
  beforeAll(async () => { await runMigrations(DB_URL); });
  const closers: Array<() => Promise<void> | void> = [];
  afterEach(async () => { for (const c of closers.splice(0).reverse()) await c(); });

  /** INBOX letters 1..9 and Sent letters 1..6; the mailbox has read letter 1 of each before the stall. */
  async function stalledMailbox(stalled = true) {
    const real = imapCfg();
    const relay = await poisonRelay({ host: real.host, port: real.port });
    closers.push(() => relay.close());
    const cfg = { ...real, host: "127.0.0.1", port: relay.port };
    const h = await makeHarness(cfg);
    closers.push(() => h.adapter.close());
    const c = await rawClient(real);
    try {
      await c.mailboxCreate("Sent");
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 1", messageId: "in-1@x.example" }));
      await c.append("Sent", emlOf({ from: "mila@lichtgrat.example", subject: "out 1", messageId: "out-1@x.example" }));
    } finally { await c.logout(); }
    const deps = {
      repo: h.repo, adapter: h.adapter, accountId: h.accountId, mailboxId: h.mailboxId,
      role: "reader" as const, storageCap: UNMETERED_STORAGE_CAP, writeAuthority: FIXTURE_LEASE,
    };
    await runSyncCycle(deps);
    const more = await rawClient(real);
    try {
      for (let i = 2; i <= 9; i++) {
        await more.append("INBOX", emlOf({ from: "anna@x.example", subject: `in ${i}`, messageId: `in-${i}@x.example` }));
      }
      for (let i = 2; i <= 6; i++) {
        await more.append("Sent", emlOf({ from: "mila@lichtgrat.example", subject: `out ${i}`, messageId: `out-${i}@x.example` }));
      }
    } finally { await more.logout(); }
    // The stalled rows: the first window owed, no arrival watermark yet.
    if (stalled) await h.db.execute(sql`
      update mailbox_folders set uidnext = 0, scan_next_uid = 1
      where mailbox_id = ${h.mailboxId} and folder in ('INBOX', 'Sent')`);
    // Stored history past the cold projection, so the known set is read in pages and every
    // folder in windows. The coordinates sit above anything the server answers.
    if (stalled) await h.db.execute(sql`
      insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid)
      select mi.account_id, mi.mailbox_id, mi.message_id, mi.folder, mi.uidvalidity, g
      from (select * from message_instances where mailbox_id = ${h.mailboxId} and folder = 'INBOX' limit 1) mi
      cross join generate_series(100000, ${100_000 + KNOWN_COLD_PROJECTION_ROWS + 10}::int) g`);
    // A fresh attachment, as after a deploy, with the first import still pending.
    const adapter = new ImapAdapter(cfg);
    await adapter.connect();
    closers.push(() => adapter.close());
    adapter.setFirstImportPending(stalled);
    const events: Array<Record<string, unknown>> = [];
    const log = createLogger({ service: "worker", level: "info", sink: (line) => { events.push(JSON.parse(line)); } });
    const cache = new KnownSetCache(h.mailboxId, new KnownSetBudget(128 * 1024 * 1024));
    closers.push(() => cache.drop("test completed"));
    const cycle = () => runSyncCycle({ ...deps, adapter, knownSet: cache, log });
    const row = async (folder: string) => (await h.db.select().from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, h.mailboxId), eq(mailboxFolders.folder, folder))))[0]!;
    const held = async (prefix: string) => (await h.db.select({ mid: messages.messageIdHeader }).from(messages)
      .where(eq(messages.mailboxId, h.mailboxId))).map((r) => r.mid ?? "").filter((m) => m.startsWith(prefix)).sort();
    const failures = async () => (await h.db.select().from(messageFailures)
      .where(eq(messageFailures.mailboxId, h.mailboxId))).map((f) => ({ folder: f.folder, uid: f.uid, code: f.code }));
    const open = async () => (await failures()).length;
    return { h, real, relay, adapter, cycle, row, held, failures, open, events, cache };
  }

  const inbox = (...n: number[]) => n.map((i) => `in-${i}@x.example`).sort();
  const sent = (...n: number[]) => n.map((i) => `out-${i}@x.example`).sort();

  it.each(["body", "envelope"] as const)(
    "reads the rest of each window and writes the refused letter off when its %s is refused",
    async (how) => {
      const m = await stalledMailbox();
      m.relay.poison("INBOX", 4, how);
      m.relay.poison("Sent", 3, how);
      for (let i = 0; i < 3; i++) await m.cycle();
      expect(m.cache.paged).toBe(true);
      expect(m.relay.refused()).toBeGreaterThan(0);

      expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 5, 6, 7, 8, 9));
      expect(await m.held("out-")).toEqual(sent(1, 2, 4, 5, 6));
      expect((await m.failures()).sort((a, b) => a.folder.localeCompare(b.folder))).toEqual([
        { folder: "INBOX", uid: 4, code: "unclassified" },
        { folder: "Sent", uid: 3, code: "unclassified" },
      ]);
      // Each letter held once: nothing was imported twice while the window was split.
      const instances = (await m.h.db.select({ id: messageInstances.messageId, uid: messageInstances.uid })
        .from(messageInstances).where(eq(messageInstances.mailboxId, m.h.mailboxId))).filter((r) => r.uid < 100_000);
      expect(new Set(instances.map((r) => r.id)).size).toBe(instances.length);
      // The windows completed and the arrival watermark is set, so new mail flows again.
      const inRow = await m.row("INBOX");
      expect(Number(inRow.scanNextUid)).not.toBe(1);
      expect(Number(inRow.uidnext)).toBe(10);
      expect(Number((await m.row("Sent")).scanNextUid)).not.toBe(1);
      const failed = m.events.filter((e) => e.event === "sync_uid_unanswered");
      expect(failed.map((e) => e.kind)).toContain("fetch_no");

      const c = await rawClient(m.real);
      try { await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 10", messageId: "in-10@x.example" })); }
      finally { await c.logout(); }
      await m.cycle();
      expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 5, 6, 7, 8, 9, 10));
      expect(m.events.filter((e) => e.event === "sync_folder_read_incomplete").length).toBe(0);
    },
    90_000,
  );

  it("isolates a letter whose answer cannot be read, with the error's class and no server text", async () => {
    const m = await stalledMailbox();
    type Rows = (...args: unknown[]) => AsyncIterable<{ uid: number; source?: unknown }>;
    const client = (m.adapter as unknown as { client: { fetch: Rows; mailbox: false | { path: string } } }).client;
    const fetch = client.fetch.bind(client);
    // Our reading of one letter's answer fails, as a decode error on its structure would.
    client.fetch = async function* (...args: unknown[]) {
      for await (const row of fetch(...args)) {
        if (client.mailbox && client.mailbox.path === "INBOX" && row.uid === 6 && row.source) {
          throw new TypeError("unreadable structure");
        }
        yield row;
      }
    };
    for (let i = 0; i < 3; i++) await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 7, 8, 9));
    expect(await m.held("out-")).toEqual(sent(1, 2, 3, 4, 5, 6));
    expect(await m.failures()).toEqual([{ folder: "INBOX", uid: 6, code: "unclassified" }]);
    expect(m.events.filter((e) => e.event === "sync_uid_unanswered").map((e) => e.kind))
      .toContain("error_TypeError");
    expect(Number((await m.row("INBOX")).uidnext)).toBe(10);
  }, 90_000);

  it("does not write a letter off for a provider-wide refusal, and says which read failed", async () => {
    const m = await stalledMailbox();
    m.relay.poison("INBOX", 4, "unavailable");
    for (let i = 0; i < 2; i++) await m.cycle().catch(() => undefined);
    expect(m.relay.refused()).toBeGreaterThan(0);
    expect(await m.failures()).toEqual([]);
    expect(await m.held("in-")).not.toContain("in-4@x.example");
    expect(Number((await m.row("INBOX")).scanNextUid)).toBe(1);
    const reasons = m.events.filter((e) => e.event === "sync_folder_read_incomplete").map((e) => e.kind);
    expect(reasons.length).toBeGreaterThan(0);
    expect(reasons.every((r) => typeof r === "string" && /^[a-z_A-Z]+$/.test(r) && r !== "unstated")).toBe(true);
    expect(reasons).toContain("stopped_provider_refusal");
  }, 90_000);

  /**
   * A refusal that is not one letter's: every content FETCH in INBOX answered with a plain NO, as an
   * account or session in trouble answers. Nothing may be written off, and the folders after INBOX
   * must still be read in the same passes.
   */
  it("writes nothing off when every letter of a folder is refused, and still reads the folders after it", async () => {
    const m = await stalledMailbox();
    m.relay.poison("INBOX", "all", "body");
    for (let i = 0; i < 4; i++) await m.cycle();
    expect(await m.failures()).toEqual([]);
    expect(await m.held("in-")).toEqual(inbox(1));
    expect(Number((await m.row("INBOX")).scanNextUid)).toBe(1);
    expect(await m.held("out-")).toEqual(sent(1, 2, 3, 4, 5, 6));
    expect(m.events.filter((e) => e.event === "sync_folder_read_incomplete").map((e) => e.kind)).toContain("read_fetch_no");
    m.relay.heal();
    for (let i = 0; i < 3; i++) await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9));
    expect(await m.failures()).toEqual([]);
  }, 90_000);

  it("does not write new mail off on one passing refusal; it arrives on the next pass", async () => {
    const m = await stalledMailbox(false);
    await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9));
    const c = await rawClient(m.real);
    try {
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 10", messageId: "in-10@x.example" }));
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 11", messageId: "in-11@x.example" }));
    } finally { await c.logout(); }
    m.relay.poison("INBOX", "all", "body");
    await m.cycle();
    expect(await m.failures()).toEqual([]);
    expect(m.events.filter((e) => e.event === "sync_folder_read_incomplete").map((e) => e.kind))
      .toContain("read_fetch_no");
    m.relay.heal();
    await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11));
    expect(await m.failures()).toEqual([]);
  }, 90_000);

  it("writes nothing off when the session breaks in the middle of a fetch", async () => {
    const m = await stalledMailbox();
    type Rows = (...args: unknown[]) => AsyncIterable<{ uid: number }>;
    const client = (m.adapter as unknown as { client: { fetch: Rows } }).client;
    const fetch = client.fetch.bind(client);
    let rows = 0;
    let broken = false;
    let healed = false;
    // Exchange's answer once a session has lost its backend: a BAD with no response code.
    const notConnected = () => Object.assign(new Error("Command failed"), {
      responseStatus: "BAD", executedCommand: "x1 UID FETCH 1:9 (UID BODY.PEEK[])",
    });
    client.fetch = async function* (...args: unknown[]) {
      const query = (args[1] ?? {}) as Record<string, unknown>;
      const content = !!(query.source || query.envelope || query.bodyParts || query.headers);
      if (broken && !healed && content) throw notConnected();
      for await (const row of fetch(...args)) {
        if (!healed && query.source && ++rows === 2) { broken = true; throw notConnected(); }
        yield row;
      }
    };
    await m.cycle();
    expect(await m.failures()).toEqual([]);
    expect((await m.held("in-")).length).toBeGreaterThan(1);
    healed = true;
    for (let i = 0; i < 3; i++) await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9));
    expect(await m.held("out-")).toEqual(sent(1, 2, 3, 4, 5, 6));
    expect(await m.failures()).toEqual([]);
  }, 90_000);

  it("re-reads the other owed letters when one letter of the retry is refused", async () => {
    const m = await stalledMailbox(false);
    const c = await rawClient(m.real);
    try {
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 10", messageId: "in-10@x.example" }));
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 11", messageId: "in-11@x.example" }));
    } finally { await c.logout(); }
    const [inboxRow] = await m.h.db.select().from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, m.h.mailboxId), eq(mailboxFolders.folder, "INBOX")));
    // Two owed letters, due now: 10 the server will hand over, 11 it refuses for good.
    for (const uid of [10, 11]) {
      await m.h.repo.recordMessageFailure(m.h.mailboxId, {
        accountId: m.h.accountId, folder: "INBOX", uidValidity: String(inboxRow!.uidvalidity), uid,
        code: "unclassified", version: "test", nextAttemptAt: new Date(Date.now() - 60_000),
      });
    }
    m.relay.poison("INBOX", 11, "body");
    await m.cycle();
    expect(await m.held("in-")).toContain("in-10@x.example");
    expect(await m.held("in-")).not.toContain("in-11@x.example");
    const open = (await m.h.db.select().from(messageFailures).where(eq(messageFailures.mailboxId, m.h.mailboxId)))
      .filter((f) => f.resolvedAt === null).map((f) => f.uid);
    expect(open).toEqual([11]);
  }, 90_000);

  /**
   * A completed mailbox whose newest letter is refused for good, body and headers alike. A pass
   * that settles nothing must not report a backlog, or the mailbox is re-run at once, every pass.
   */
  it("writes off a newest letter refused for good once a letter it already holds still answers, without re-running", async () => {
    const m = await stalledMailbox(false);
    await m.cycle();
    const c = await rawClient(m.real);
    try { await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 10", messageId: "in-10@x.example" })); }
    finally { await c.logout(); }
    m.relay.poison("INBOX", 10, "body");
    const outcomes = [];
    for (let i = 0; i < 3; i++) outcomes.push(await m.cycle());
    expect(outcomes.map((o) => o.hasBacklog)).toEqual([false, false, false]);
    expect(await m.failures()).toEqual([{ folder: "INBOX", uid: 10, code: "unclassified" }]);
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9));
  }, 90_000);

  it("waits for the next poll, with nothing written off, while a folder hands over no letter at all", async () => {
    const m = await stalledMailbox(false);
    await m.cycle();
    const c = await rawClient(m.real);
    try { await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "in 10", messageId: "in-10@x.example" })); }
    finally { await c.logout(); }
    m.relay.poison("INBOX", "all", "body");
    const outcomes = [];
    for (let i = 0; i < 3; i++) outcomes.push(await m.cycle());
    expect(outcomes.map((o) => o.hasBacklog)).toEqual([false, false, false]);
    expect(await m.failures()).toEqual([]);
    expect(m.events.filter((e) => e.event === "sync_folder_read_incomplete").map((e) => e.kind))
      .toEqual(["read_fetch_no", "read_fetch_no", "read_fetch_no"]);
    m.relay.heal();
    await m.cycle();
    expect(await m.held("in-")).toEqual(inbox(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    expect(await m.failures()).toEqual([]);
  }, 90_000);

  it.each(["healed history", "a second arrival"])("keeps a new arrival and returns to isolated history with %s", async (recovery) => {
    const real = imapCfg();
    const relay = await poisonRelay({ host: real.host, port: real.port });
    closers.push(() => relay.close());
    const cfg = { ...real, host: "127.0.0.1", port: relay.port };
    const h = await makeHarness(cfg);
    closers.push(() => h.adapter.close());
    const writer = await rawClient(real);
    const message = (name: string) => emlOf({
      from: "anna@x.example", subject: name, messageId: name + "@x.example",
    });
    try {
      await writer.append("INBOX", message("split-history"));
      const gap = message("split-gap");
      for (let n = 2; n < 519; n++) await writer.append("INBOX", gap);
      await writer.append("INBOX", message("split-later-history"));
      await writer.append("INBOX", message("split-stored"));
      const lock = await writer.getMailboxLock("INBOX");
      try { await writer.messageDelete("2:518", { uid: true }); } finally { lock.release(); }
      relay.poison("INBOX", 1, "body");
      // Match the worker's account binding for the history pacing writes.
      const repo = makeDrizzleRepo(bindDb(h.db, { account: h.accountId }));
      const deps = {
        repo, accountId: h.accountId, mailboxId: h.mailboxId,
        role: "reader" as const, storageCap: UNMETERED_STORAGE_CAP, writeAuthority: FIXTURE_LEASE,
      };
      await runSyncCycle({ ...deps, adapter: h.adapter, batchMessages: 1 });
      await writer.append("INBOX", message("split-arrival"));
      await h.db.execute(sql`
        update mailbox_folders set uidnext = 521, scan_next_uid = 1
        where mailbox_id = ${h.mailboxId} and folder = 'INBOX'`);

      const adapter = new ImapAdapter(cfg);
      await adapter.connect();
      closers.push(() => adapter.close());
      const cache = new KnownSetCache(h.mailboxId);
      cache.paged = true;
      closers.push(() => cache.drop("test completed"));
      const cycle = () => runSyncCycle({ ...deps, adapter, knownSet: cache, startHistorySweep: false });
      const held = async () => (await h.db.select({ uid: messageInstances.uid }).from(messageInstances)
        .where(eq(messageInstances.mailboxId, h.mailboxId))).map(({ uid }) => Number(uid)).sort((a, b) => a - b);
      expect(await held()).toEqual([520]);
      const first = await cycle();
      expect(await held()).toEqual([520, 521]);
      expect(first.hasBacklog).toBe(false);
      const readCursor = async () => (await h.db.select().from(mailboxFolders)
        .where(and(eq(mailboxFolders.mailboxId, h.mailboxId), eq(mailboxFolders.folder, "INBOX"))))[0];
      const cursor = await readCursor();
      expect(Number(cursor?.uidnext)).toBe(522);
      expect(Number(cursor?.scanNextUid)).toBe(1);
      expect((await cycle()).hasBacklog).toBe(false);
      const failures = () => h.db.select().from(messageFailures).where(eq(messageFailures.mailboxId, h.mailboxId));
      expect(await failures()).toEqual([]);
      if (recovery === "healed history") {
        relay.heal();
        await cycle();
        expect(await held()).toEqual([1, 520, 521]);
        return;
      }
      await writer.append("INBOX", message("split-next-arrival"));
      await cycle();
      expect(await held()).toEqual([520, 521, 522]);
      expect((await failures()).map(({ folder, uid }) => [folder, Number(uid)])).toEqual([["INBOX", 1]]);
      expect(Number((await readCursor())?.scanNextUid)).toBe(513);
      await cycle();
      expect(await held()).toEqual([519, 520, 521, 522]);
    } finally { await writer.logout(); }
  }, 90_000);

  /**
   * Letters received while the first window was owed sit above the letters already stored. When
   * that window completes they must arrive on the next pass, not at the end of the history sweep.
   */
  it("reads mail received during the stall as arrivals once the first window completes", async () => {
    const cfg = imapCfg();
    const h = await makeHarness(cfg);
    closers.push(() => h.adapter.close());
    const c = await rawClient(cfg);
    try {
      await c.append("INBOX", emlOf({ from: "anna@x.example", subject: "old", messageId: "old-1@x.example" }));
      for (let i = 2; i <= 1500; i++) {
        await c.append("INBOX", emlOf({ from: "anna@x.example", subject: `top ${i}`, messageId: `top-${i}@x.example` }));
      }
      const lock = await c.getMailboxLock("INBOX");
      try { await c.messageDelete("2:1490", { uid: true }); } finally { lock.release(); }
    } finally { await c.logout(); }
    const deps = {
      repo: h.repo, adapter: h.adapter, accountId: h.accountId, mailboxId: h.mailboxId,
      role: "reader" as const, storageCap: UNMETERED_STORAGE_CAP, writeAuthority: FIXTURE_LEASE,
    };
    await runSyncCycle(deps);
    const held = async () => (await h.db.select({ mid: messages.messageIdHeader }).from(messages)
      .where(eq(messages.mailboxId, h.mailboxId))).map((r) => r.mid ?? "").sort();
    expect(await held()).toHaveLength(11);
    const late = await rawClient(cfg);
    try {
      await late.append("INBOX", emlOf({ from: "anna@x.example", subject: "stall 1", messageId: "stall-1@x.example" }));
      await late.append("INBOX", emlOf({ from: "anna@x.example", subject: "stall 2", messageId: "stall-2@x.example" }));
    } finally { await late.logout(); }
    // The stalled row and stored history past the cold projection, as on the Exchange mailbox.
    await h.db.execute(sql`
      update mailbox_folders set uidnext = 0, scan_next_uid = 1 where mailbox_id = ${h.mailboxId} and folder = 'INBOX'`);
    await h.db.execute(sql`
      insert into message_instances (account_id, mailbox_id, message_id, folder, uidvalidity, uid)
      select mi.account_id, mi.mailbox_id, mi.message_id, mi.folder, mi.uidvalidity, g
      from (select * from message_instances where mailbox_id = ${h.mailboxId} and folder = 'INBOX' limit 1) mi
      cross join generate_series(100000, ${100_000 + KNOWN_COLD_PROJECTION_ROWS + 10}::int) g`);
    const adapter = new ImapAdapter(cfg);
    await adapter.connect();
    closers.push(() => adapter.close());
    const cache = new KnownSetCache(h.mailboxId, new KnownSetBudget(128 * 1024 * 1024));
    closers.push(() => cache.drop("test completed"));
    const cycle = () => runSyncCycle({ ...deps, adapter, knownSet: cache });
    const inboxRow = async () => (await h.db.select().from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, h.mailboxId), eq(mailboxFolders.folder, "INBOX"))))[0]!;

    await cycle();
    expect(cache.paged).toBe(true);
    // The first window completed; the watermark sits above the stored letters, not at UIDNEXT.
    expect(Number((await inboxRow()).uidnext)).toBe(1501);
    await cycle();
    expect(await held()).toEqual(expect.arrayContaining(["stall-1@x.example", "stall-2@x.example"]));
    // Read as arrivals: the history sweep is still far below them.
    expect(Number((await inboxRow()).scanNextUid)).toBeLessThan(1501);
    expect(Number((await inboxRow()).uidnext)).toBe(1503);
    // Nothing read twice.
    const instances = (await h.db.select({ id: messageInstances.messageId, uid: messageInstances.uid })
      .from(messageInstances).where(eq(messageInstances.mailboxId, h.mailboxId))).filter((r) => r.uid < 100_000);
    expect(instances).toHaveLength(13);
    expect(new Set(instances.map((r) => r.id)).size).toBe(13);
  }, 120_000);
});
