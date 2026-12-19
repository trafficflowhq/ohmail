import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { UNMETERED_STORAGE_CAP, type Logger, type SendAdapter } from "@trafficflow/core";
import {
  accounts, awayResponders, bindDb, drafts, folderState, mailboxes, messageBodies, messages, outboundSends, outboundSentCopies,
} from "@trafficflow/db";
import { makeOwnedDb, passRosterFor, type OwnedDb, type PassRosterTable } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, realPgAvailable, throwawayDb,
} from "@trafficflow/db/testing";
import { runAwayResponderPass, runOwedSentCopyPass, runScheduledSendPass, SendService } from "../src/index.js";
import { SENT_COPY_TURN_UNIT } from "../src/sent-copy-pass.js";

const up = await realPgAvailable();
const minute = 60_000;
const address = () => `${randomUUID()}@example.test`;

describe.skipIf(!up)("single-role clocks on Postgres", () => {
  // A private queue for each comparison. Connect as the database owner, without the restricted API role.
  const store = throwawayDb("whole_store_passes");
  let owned: OwnedDb;
  let db: OwnedDb["db"];
  let start: number;
  const at = (minutes: number) => new Date(start + minutes * minute);
  const walk = () => bindDb(db, { account: null });
  beforeEach(async () => {
    await store.createFromTemplate();
    owned = makeOwnedDb(store.url);
    db = owned.db;
    start = Date.now();
  }, MIGRATED_DB_SETUP_BUDGET_MS);
  afterEach(async () => {
    await owned?.close();
    await store.drop();
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  async function roster(table: PassRosterTable) {
    const read = await passRosterFor(walk(), table);
    expect(read?.wholeStore).toBe(true);
    return read!;
  }

  async function mailbox() {
    const accountId = randomUUID();
    const mailboxId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: "clock" });
    await db.insert(mailboxes).values({
      id: mailboxId, accountId, address: address(), provider: "imap", status: "connected", organizerRole: "organizer",
    });
    return { accountId, mailboxId };
  }

  type Box = Awaited<ReturnType<typeof mailbox>>;
  async function appointment(box: Box, subject: string, minutes: number, status = "scheduled") {
    await db.insert(drafts).values({
      ...box, subject, body: "words", to: [{ name: null, address: address() }], status,
      sendAt: at(minutes), sendKey: randomUUID(), createdAt: at(minutes - 5), updatedAt: at(minutes - 5),
    });
  }

  async function copy(box: Box, minutes: number) {
    const id = randomUUID();
    const minted = `<${address()}>`;
    await db.insert(outboundSends).values({
      id, accountId: box.accountId, idempotencyKey: randomUUID(), mintedMessageId: minted, providerMessageId: minted, status: "sent",
    });
    await db.insert(outboundSentCopies).values({
      ...box, sendId: id, createdAt: at(minutes), nextAttemptAt: at(minutes),
      rawB64: Buffer.from(`Message-ID: ${minted}\r\n\r\nhello\r\n`).toString("base64"),
    });
    return id;
  }

  function transport() {
    const sent: string[] = [];
    const filed: string[] = [];
    const from: string[] = [];
    const log: Logger = { level: "error", child: () => log, debug() {}, info() {}, warn() {}, error: vi.fn() };
    const openSendAdapter = async (mailboxId: string): Promise<SendAdapter> => ({
      async send(message) {
        sent.push(message.subject);
        from.push(mailboxId);
        return { providerMessageId: message.messageId! };
      },
      async fileSentCopy() { filed.push(mailboxId); return null; },
      async messageInSent() { return false; },
      async close() {},
    });
    const resolveStorageCap = async (): Promise<typeof UNMETERED_STORAGE_CAP> => UNMETERED_STORAGE_CAP;
    const deps = { openSendAdapter, resolveStorageCap, sends: new SendService(), log };
    return { deps, sent, filed, from };
  }

  for (const mode of ["legacy", "roster"] as const) {
    it(`${mode} sends the oldest appointments first, then recovers a stranded draft`, async () => {
      const a = await mailbox();
      const b = await mailbox();
      await appointment(a, "first", -4);
      await appointment(a, "second", -3);
      await appointment(a, "third", -2);
      await appointment(b, "fourth", -1);
      await appointment(b, "stranded", -15, "draft");
      const { deps, sent } = transport();
      const read = mode === "roster" ? await roster("drafts") : undefined;
      const tick = (n: number) => runScheduledSendPass(walk(), { ...deps, roster: read, now: () => at(n) });
      expect(await tick(0)).toMatchObject({ claimed: 3, sent: 3 });
      expect(sent).toEqual(["first", "second", "third"]);
      expect(await tick(1)).toMatchObject({ claimed: 2, sent: 2 });
      expect(sent).toEqual(["first", "second", "third", "fourth", "stranded"]);
    });

    it(`${mode} files overdue copies in order and retries a reconnected mailbox on the next tick`, async () => {
      const a = await mailbox();
      const b = await mailbox();
      const c = await mailbox();
      await db.update(mailboxes).set({ status: "error" }).where(eq(mailboxes.id, b.mailboxId));
      const waiting = await copy(b, -3);
      await copy(c, -1);
      await copy(a, -2);
      const { deps, filed } = transport();
      const read = mode === "roster" ? await roster("outbound_sent_copies") : undefined;
      const tick = (n: number) => runOwedSentCopyPass(walk(), { ...deps, roster: read, now: () => at(n) });
      expect(await tick(0)).toMatchObject({ claimed: 2, filed: 2, remaining: 1 });
      expect(filed).toEqual([a.mailboxId, c.mailboxId]);
      const [row] = await db.select().from(outboundSentCopies).where(eq(outboundSentCopies.sendId, waiting));
      expect(row!.nextAttemptAt).toEqual(at(-3));
      await db.update(mailboxes).set({ status: "connected" }).where(eq(mailboxes.id, b.mailboxId));
      expect(await tick(1)).toMatchObject({ claimed: 1, filed: 1, remaining: 0 });
      expect(filed).toEqual([a.mailboxId, c.mailboxId, b.mailboxId]);
    });

    it(`${mode} gives an untried copy the first turn when two are due together`, async () => {
      const a = await mailbox();
      const b = await mailbox();
      const tried = await copy(a, -3);
      await db.update(outboundSentCopies).set({ attempts: SENT_COPY_TURN_UNIT, nextAttemptAt: at(-1) })
        .where(eq(outboundSentCopies.sendId, tried));
      await copy(b, -1);
      const { deps, filed } = transport();
      const read = mode === "roster" ? await roster("outbound_sent_copies") : undefined;
      const result = await runOwedSentCopyPass(walk(), { ...deps, roster: read, now: () => at(0) });
      expect(result).toMatchObject({ claimed: 2, filed: 2, remaining: 0 });
      expect(filed).toEqual([b.mailboxId, a.mailboxId]);
    });

    it(`${mode} rotates responders in order and answers each arrival once`, async () => {
      const a = await mailbox();
      const b = await mailbox();
      for (const box of [a, b]) {
        await db.insert(awayResponders).values({
          accountId: box.accountId, enabled: true, body: "Back Monday.", audience: "everyone", throttle: "per_message",
          enabledAt: at(-60), lastConsideredAt: at(box === a ? -5 : -10),
        });
        const messageId = randomUUID();
        await db.insert(messages).values({
          ...box, id: messageId, messageIdHeader: `<${address()}>`, bodyHash: randomUUID(), dedupKey: randomUUID(),
          subject: "Hello", fromAddress: address(), date: at(-1), createdAt: at(-1),
        });
        await db.insert(messageBodies).values({ messageId, accountId: box.accountId, text: "Hello", headers: {} });
        await db.insert(folderState).values({
          messageId, accountId: box.accountId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us",
        });
      }
      const { deps, from } = transport();
      const read = mode === "roster" ? await roster("away_responders") : undefined;
      const tick = (n: number) => runAwayResponderPass(walk(), { ...deps, roster: read, now: () => at(n), sendsPerRun: 1 });
      expect(await tick(0)).toMatchObject({ accounts: 1, sent: 1 });
      expect(from).toEqual([b.mailboxId]);
      expect(await tick(1)).toMatchObject({ accounts: 1, sent: 1 });
      expect(await tick(2)).toMatchObject({ sent: 0 });
      expect(from).toEqual([b.mailboxId, a.mailboxId]);
    });
  }

  for (const table of ["drafts", "outbound_sent_copies"] as const) {
    it(`isolates a failed ${table} claim and retries just that account next tick`, async () => {
      const boxes = [await mailbox(), await mailbox(), await mailbox()] as const;
      const [a, b, c] = boxes;
      for (const [i, box] of boxes.entries()) {
        if (table === "drafts") await appointment(box, String(i), i - 3);
        else await copy(box, i - 3);
      }
      const { deps, from, filed } = transport();
      const deliveries = table === "drafts" ? from : filed;
      const read = await roster(table);
      const fault = new Error("claim failed");
      const tick = (n: number) => {
        const options = {
          ...deps, roster: read, now: () => at(n),
          accountEligible: async (id: string) => {
            if (!n && id === b.accountId) throw fault;
            return true;
          },
        };
        return table === "drafts" ? runScheduledSendPass(walk(), options) : runOwedSentCopyPass(walk(), options);
      };
      await expect(tick(0)).rejects.toBe(fault);
      // The failed pass has no result counters. Check both committed claims and the one still due.
      if (table === "drafts") {
        const rows = await db.select().from(drafts);
        expect(rows.filter((r) => r.status === "sent")).toHaveLength(2);
        expect(rows.filter((r) => r.status === "scheduled")).toMatchObject([{ accountId: b.accountId }]);
      } else {
        expect(await db.select().from(outboundSentCopies)).toMatchObject([{ accountId: b.accountId, nextAttemptAt: at(-2) }]);
      }
      expect(deliveries).toEqual([a.mailboxId, c.mailboxId]);
      expect(deps.log.error).toHaveBeenCalledWith(
        table === "drafts" ? "scheduled_send_claim_failed" : "send_sent_copy_claim_failed", { accountId: b.accountId, err: fault },
      );
      expect(await tick(1)).toMatchObject({ claimed: 1 });
      expect(await tick(2)).toMatchObject({ claimed: 0 });
      expect(deliveries).toEqual([a.mailboxId, c.mailboxId, b.mailboxId]);
    });
  }

  it("files an earlier lease before reporting a failed roster page", async () => {
    const online = await mailbox();
    const offline = await mailbox();
    await db.update(mailboxes).set({ status: "error" }).where(eq(mailboxes.id, offline.mailboxId));
    await copy(online, -70);
    for (let i = 0; i < 63; i++) await copy(offline, -64 + i);
    const { deps, filed } = transport();
    const read = await roster("outbound_sent_copies");
    const fault = new Error("page failed");
    const pages = Object.assign(async (limit: number, offset = 0) => {
      if (offset) throw fault;
      return read(limit);
    }, { wholeStore: true });
    await expect(runOwedSentCopyPass(walk(), { ...deps, roster: pages, now: () => at(0) })).rejects.toBe(fault);
    expect(filed).toEqual([online.mailboxId]);
    expect(deps.log.error).toHaveBeenCalledWith("send_sent_copy_roster_failed", { err: fault });
  }, 30_000);

  it.each([0, 1])("pages past unavailable copies with %i earlier leases", async (leased) => {
    const offline = await mailbox();
    const online = await mailbox();
    await db.update(mailboxes).set({ status: "error" }).where(eq(mailboxes.id, offline.mailboxId));
    const first = await mailbox();
    if (leased) await copy(first, -71);
    for (let i = leased; i < 64; i++) await copy(offline, -70 + i);
    await copy(online, -1);
    const { deps, filed } = transport();
    const read = await roster("outbound_sent_copies");
    const result = await runOwedSentCopyPass(walk(), { ...deps, roster: read, now: () => at(0) });
    expect(result).toMatchObject({ claimed: leased + 1, filed: leased + 1, deferred: 0, remaining: 64 - leased });
    expect(filed).toEqual(leased ? [first.mailboxId, online.mailboxId] : [online.mailboxId]);
  }, 30_000);
});
