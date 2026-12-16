import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SendNotSubmitted, type OpenSendAdapter } from "@trafficflow/core";
import { changeLog, drafts, mailboxes, outboundSends, outboundSentCopies } from "@trafficflow/db";
import { dbFor, SEND_STALE_AFTER_MS, SendService, type ServiceContext } from "../src/index.js";

type Store = Parameters<typeof dbFor>[0];
type Stop =
  | "before release"
  | "before submission"
  | "after acceptance"
  | "before settlement"
  | "lost reply"
  | "refused"
  | "before append"
  | "after append"
  | "append failed";

// A stopped adapter never returns to the old service. Its caller can still reach
// the attempt ceiling or copy grace period. Only the new service can make progress.
const stopped = () => new Promise<never>(() => {});

async function attempt(db: Store, stop: Stop) {
  const accountId = randomUUID();
  const key = randomUUID();
  const now = new Date();
  const [mailbox] = await db
    .insert(mailboxes)
    .values({
      accountId,
      provider: "imap",
      address: "from@example.test",
    })
    .returning();
  const mailboxId = mailbox!.id;
  const [draft] = await db
    .insert(drafts)
    .values({
      accountId,
      mailboxId,
      subject: "A single delivery",
      body: "words",
      to: [{ name: null, address: "to@example.test" }],
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const draftId = draft!.id;
  const context = (at: Date): ServiceContext => ({
    db: dbFor(db, accountId),
    accountId,
    userId: null,
    requestId: randomUUID(),
    now: () => at,
  });
  const raw = Buffer.from("Subject: A single delivery\r\n\r\nwords");
  const submissions: string[] = [];
  const accepted: string[] = [];
  const probes: string[] = [];
  const sent: string[] = [];
  const copies: Buffer[] = [];
  const adapter =
    (restarted: boolean): OpenSendAdapter =>
    async () => ({
      async send(message, options) {
        const id = message.messageId!;
        submissions.push(id);
        if (!restarted && stop === "before release") return stopped();
        await options?.beforeRelease?.(raw);
        if (!restarted && stop === "refused") throw new SendNotSubmitted("data", { responseCode: 550 });
        accepted.push(id);
        if (!restarted && stop === "after acceptance") return stopped();
        if (!restarted && stop === "lost reply")
          throw Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
        return { providerMessageId: id, unfiledCopy: raw };
      },
      async messageInSent(id) {
        probes.push(id);
        return sent.includes(id);
      },
      async fileSentCopy(bytes, id, options) {
        if (!restarted && stop === "before append") return stopped();
        if (!restarted && stop === "append failed") throw new Error("append failed");
        if (options?.look && sent.includes(id)) return null;
        sent.push(id);
        copies.push(bytes);
        if (!restarted && stop === "after append") return stopped();
        return null;
      },
      async close() {},
    });
  const service = new SendService();
  const settlement = vi.fn(stopped);
  if (stop === "before settlement") Object.assign(service, { finalizeSent: settlement });
  const first = () =>
    service.send(context(now), draftId, key, {
      openSendAdapter: adapter(false),
      holdOffer: () => stop === "before submission",
      attemptCeilingMs: 2000,
      keepOwedCopy: true,
      copyOutlivesAnswer: true,
      copyTiming: { graceMs: 5, waitsMs: [] },
    });
  const later = new Date(now.getTime() + SEND_STALE_AFTER_MS + 1);
  const deps = { openSendAdapter: adapter(true) };
  const replay = (at = later) => new SendService().send(context(at), draftId, key, deps);
  const drain = () => new SendService().fileOwedCopies(context(later), mailboxId, deps);
  const check = async (status: string, draftStatus: string, offerState?: string) => {
    const rows = await db.select().from(outboundSends).where(eq(outboundSends.accountId, accountId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status,
      draftId,
      idempotencyKey: key,
      ...(offerState && { offerState }),
    });
    const [saved] = await db.select().from(drafts).where(eq(drafts.id, draftId));
    expect(saved?.status).toBe(draftStatus);
    return rows[0]!;
  };
  const debt = () =>
    db
      .select({ seq: outboundSentCopies.seq })
      .from(outboundSentCopies)
      .where(eq(outboundSentCopies.accountId, accountId));
  return {
    accountId,
    draftId,
    settlement,
    first,
    replay,
    drain,
    check,
    debt,
    now,
    submissions,
    accepted,
    probes,
    sent,
    copies,
    raw,
  };
}

export function sendRecovery(openStore: () => Promise<Store>) {
  let store: Store;
  beforeAll(async () => {
    store = await openStore();
  });
  describe("replaying Send after a restart", () => {
    it("reclaims an unoffered reservation and submits once", async () => {
      const w = await attempt(store, "before submission");
      await expect(w.first()).rejects.toMatchObject({ code: "upstream_unavailable" });
      await w.check("pending", "sending", "unoffered");
      expect((await w.replay(w.now)).status).toBe("in_flight");
      expect(w.submissions).toHaveLength(0);
      expect((await w.replay()).status).toBe("sent");
      expect((await w.replay()).status).toBe("sent");
      await w.check("sent", "sent");
      expect(w.submissions).toHaveLength(1);
      expect(w.accepted).toEqual(w.submissions);
    });

    it("reclaims an interrupted upload only before its release", async () => {
      const w = await attempt(store, "before release");
      expect((await w.first()).status).toBe("queued");
      await w.check("pending", "sending", "uploading");
      expect((await w.replay(w.now)).status).toBe("in_flight");
      expect(w.accepted).toHaveLength(0);
      expect((await w.replay()).status).toBe("sent");
      expect((await w.replay()).status).toBe("sent");
      await w.check("sent", "sent");
      expect(w.submissions).toHaveLength(2);
      expect(w.accepted).toEqual([w.submissions[1]]);
    });

    it.each([true, false])("recovers acceptance without a saved reply, Sent evidence %s", async (found) => {
      const w = await attempt(store, "after acceptance");
      expect((await w.first()).status).toBe("queued");
      const row = await w.check("pending", "sending", "complete");
      expect(row.providerMessageId).toBeNull();
      expect(w.accepted).toEqual([row.mintedMessageId]);
      if (found) w.sent.push(row.mintedMessageId);
      expect((await w.replay(w.now)).status).toBe("in_flight");
      const status = found ? "sent" : "unverified";
      expect((await w.replay()).status).toBe(status);
      expect((await w.replay()).status).toBe(status);
      await w.check(status, status);
      expect(w.probes).toEqual([row.mintedMessageId]);
      expect(w.submissions).toHaveLength(1);
    });

    it("replays saved acceptance before settlement and files the exact copy once", async () => {
      const w = await attempt(store, "before settlement");
      expect((await w.first()).status).toBe("queued");
      expect(w.settlement).toHaveBeenCalledOnce();
      const row = await w.check("pending", "sending", "complete");
      expect(w.accepted).toEqual([row.mintedMessageId]);
      expect(await w.debt()).toEqual([{ seq: 0 }]);
      expect(w.sent).toEqual([]);

      expect((await w.replay()).status).toBe("sent");
      await w.check("sent", "sent");
      expect(w.probes).toEqual([]);
      expect(w.submissions).toEqual([row.mintedMessageId]);
      expect((await w.drain()).filed).toBe(1);
      expect(await w.debt()).toEqual([]);
      expect((await w.drain()).filed).toBe(0);
      expect(w.sent).toEqual([row.mintedMessageId]);
      expect(w.copies).toEqual([w.raw]);
    });

    it("publishes the affected draft at the unverified response sequence", async () => {
      const w = await attempt(store, "lost reply");
      const answer = await w.first();
      expect(answer.status).toBe("unverified");
      const changes = await store
        .select({
          seq: changeLog.seq,
          entityType: changeLog.entityType,
          entityId: changeLog.entityId,
          op: changeLog.op,
        })
        .from(changeLog)
        .where(eq(changeLog.accountId, w.accountId));
      expect(changes.find((change) => Number(change.seq) === answer.seq)).toMatchObject({
        entityType: "draft",
        entityId: w.draftId,
        op: "update",
      });
    });

    it("keeps a timeout after release visible on the draft and on replay", async () => {
      const w = await attempt(store, "lost reply");
      expect((await w.first()).status).toBe("unverified");
      expect((await w.replay()).status).toBe("unverified");
      const row = await w.check("unverified", "unverified", "complete");
      expect(row.heldAt).not.toBeNull();
      expect(w.accepted).toEqual([row.mintedMessageId]);
      expect(w.probes).toEqual(w.accepted);
      expect(w.submissions).toHaveLength(1);
    });

    it("repeats a permanent refusal and leaves the draft editable", async () => {
      const w = await attempt(store, "refused");
      for (const send of [w.first, w.replay]) {
        await expect(send()).rejects.toMatchObject({ code: "send_refused_by_server" });
      }
      await w.check("failed", "draft");
      expect(w.submissions).toHaveLength(1);
      expect(w.accepted).toHaveLength(0);
    });

    it.each(["before append", "after append", "append failed"] as const)(
      "keeps acceptance and recovers just the Sent copy (%s)",
      async (stop) => {
        const w = await attempt(store, stop);
        expect(await w.first()).toMatchObject({ status: "sent", sentCopy: "pending" });
        const row = await w.check("sent", "sent");
        expect(row.providerMessageId).toBe(w.accepted[0]);
        expect(w.sent).toHaveLength(stop === "after append" ? 1 : 0);
        expect(await w.debt()).toContainEqual({ seq: 0 });
        expect(await w.replay()).toMatchObject({ status: "sent", providerMessageId: row.providerMessageId });
        expect(await w.drain()).toEqual({ filed: 1, failed: 0, dropped: 0 });
        expect(await w.debt()).toEqual([]);
        expect((await w.drain()).filed).toBe(0);
        await w.check("sent", "sent");
        expect(w.sent).toEqual([row.providerMessageId]);
        expect(w.copies).toEqual([w.raw]);
        expect(w.submissions).toHaveLength(1);
      },
    );
  });
}
