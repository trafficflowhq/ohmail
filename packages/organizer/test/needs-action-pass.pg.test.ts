import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull } from "drizzle-orm";
import { brandDialect } from "@trafficflow/db/dialect";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable, journalDrift } from "@trafficflow/db/testing";
import {
  accounts,
  addNeedsActionExclusion,
  changeLog,
  folderState,
  keepNeedsActionSignature,
  mailboxes,
  messageBodies,
  messageStates,
  messages,
  needsActionLetters,
  monthlyAiUses,
  reopenNeedsAction,
  resolveNeedsAction,
  setNeedsAction,
  setNeedsActionScreened,
  threads,
  type Tx,
  excludeNeedsActionSender,
  turnNeedsActionOff,
  undoNeedsActionOff,
  readNeedsActionSince,
} from "@trafficflow/db";
import { schema } from "@trafficflow/db/cloud";
import { ModelDeclinedError } from "@trafficflow/core/mail";
import type { RefundObligation, RefundObligationPort } from "@trafficflow/db";
import type { ClassifierPort, StructuredAskRequest } from "@trafficflow/core";
import { needsActionMeter, needsActionPass, NEEDS_ACTION_BATCH } from "../src/needs-action-pass.js";
import { ClassifierFaultError } from "../src/classifier-fault.js";
import { DatabaseFaultError } from "../src/dead-letter.js";
import { fakeSpendPort, type FakeSpendPort } from "./_spendport.js";

/**
 * ACTION (Needs action in code) — the opt-in pass over new letters in News and Receipts, against REAL POSTGRES: the
 * once-only claim is a primary key and a conditional upsert, and the answer and its change row are one
 * transaction, so a PGlite green would say nothing about either.
 *
 * Mutations that turn these red: drop `if (since === null) return EMPTY()` (an account that never
 * turned it on is charged); bound `selectCandidates` by `created_at` instead of the arrival (old mail
 * stored after the switch is read); move `needsActionGate` below the spend (a failed-authentication letter is
 * charged); drop the claim (the second run asks again); record the answer without `recordChanges` (no
 * device hears about the lift).
 */

const AVAILABLE = await realPgAvailable();
const HOUR = 60 * 60_000;

/** A model double: answers by the subject, and records every question it was sent. */
function model(yesWhen: (subject: string) => boolean = (s) => s.includes("declined")) {
  const asked: StructuredAskRequest[] = [];
  const port: ClassifierPort = {
    classify: async () => {
      throw new Error("not this seam");
    },
    rewriteScreener: async (request) => {
      asked.push(request);
      const subject = String((request.input as { subject?: string }).subject ?? "");
      return yesWhen(subject)
        ? { needsAction: true, reason: "Card declined, update it or the plan stops", deadline: "2026-12-20" }
        : { needsAction: false, reason: "", deadline: "" };
    },
  };
  return { port, asked };
}

interface World {
  accountId: string;
  mailboxId: string;
  gate: FakeSpendPort;
  now: Date;
}

describe.skipIf(!AVAILABLE)("NEEDS ACTION — the pass", () => {
  let db: Tx;

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    const drift = await journalDrift(PG_TEST_URL);
    if (drift !== null) throw new Error(`refusing a drifted database: ${drift}`);
    const sql = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    db = brandDialect(drizzle(sql, { schema }), "pg") as unknown as Tx;
  }, 120_000);

  async function world(o: { on?: boolean; credits?: number } = {}): Promise<World> {
    const accountId = randomUUID();
    await db.insert(accounts).values({ id: accountId, name: `na-${accountId.slice(0, 8)}`, aiEnabled: true });
    const [mb] = await db
      .insert(mailboxes)
      .values({
        accountId,
        provider: "imap",
        address: `me-${accountId.slice(0, 8)}@home.example`,
      })
      .returning();
    const now = new Date();
    if (o.on !== false) await setNeedsAction(db, accountId, true, new Date(now.getTime() - 2 * HOUR));
    const gate = fakeSpendPort();
    gate.exclusive();
    gate.budget(o.credits ?? 100);
    return { accountId, mailboxId: mb!.id, gate, now };
  }

  async function letter(
    w: World,
    o: {
      from?: string;
      subject?: string;
      folder?: string;
      auth?: string | null;
      senderCheck?: string;
      hoursAgo?: number;
      /** When the server received it, if not {@link hoursAgo}; null for an adapter that could not say. */
      arrivedHoursAgo?: number | null;
      decided?: boolean;
      threadId?: string;
      /** The stored headers of its body. */
      headers?: Record<string, string[]>;
    } = {},
  ): Promise<string> {
    const folder = o.folder ?? "ohmail/Receipts";
    const [m] = await db
      .insert(messages)
      .values({
        accountId: w.accountId,
        mailboxId: w.mailboxId,
        bodyHash: randomUUID(),
        dedupKey: `na:${randomUUID()}`,
        // Each letter its own matter unless a case names one: a word of letters only, which the matter key keeps.
        subject: o.subject ?? `Your payment was declined ${randomUUID().replace(/[^a-f]/g, "")}`,
        ...(o.threadId ? { threadId: o.threadId } : {}),
        fromAddress: o.from ?? "billing@mail.paperbird.example",
        snippet: "We could not charge your card.",
        authVerdict: o.auth === undefined ? "pass" : o.auth,
        ...(o.senderCheck ? { senderCheck: o.senderCheck } : {}),
        createdAt: new Date(w.now.getTime() - (o.hoursAgo ?? 1) * HOUR),
        date: new Date(w.now.getTime() - (o.arrivedHoursAgo ?? o.hoursAgo ?? 1) * HOUR),
        arrivedAt:
          o.arrivedHoursAgo === null
            ? null
            : new Date(w.now.getTime() - (o.arrivedHoursAgo ?? o.hoursAgo ?? 1) * HOUR),
        nativeLocator: { folder, ref: `1:${Math.floor(Math.random() * 1e6)}` },
      })
      .returning();
    await db.insert(folderState).values({
      messageId: m!.id,
      accountId: w.accountId,
      desiredFolder: folder,
      observedFolder: folder,
      lastSetBy: "us",
      reconcileStatus: "reconciled",
      conflict: false,
      ...(o.decided ? { decidedAt: w.now } : {}),
    });
    await db.insert(messageBodies).values({
      messageId: m!.id,
      accountId: w.accountId,
      text: "We could not charge your card. Update it within a week.",
      ...(o.headers ? { headers: o.headers } : {}),
    });
    return m!.id;
  }

  const run = (w: World, port: ClassifierPort, extra: Partial<Parameters<typeof needsActionPass>[1]> = {}) =>
    needsActionPass(db, {
      accountId: w.accountId,
      classifier: port,
      credits: w.gate,
      now: () => w.now,
      ...extra,
    });

  async function rowOf(w: World, messageId: string) {
    const [row] = await db
      .select()
      .from(needsActionLetters)
      .where(and(eq(needsActionLetters.accountId, w.accountId), eq(needsActionLetters.messageId, messageId)));
    return row;
  }

  const charged = (w: World) => w.gate.spends.filter((s) => s.outcome.verdict === "ok");

  it("off by default: an account that never turned it on is never read, asked or charged", async () => {
    const w = await world({ on: false });
    await letter(w);
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ ran: false, asked: 0 });
    expect(m.asked).toHaveLength(0);
    expect(w.gate.spends).toHaveLength(0);
  });

  it("a yes lifts the letter, books one classify_ingest under the letter's own key, and tells every device", async () => {
    const w = await world();
    const id = await letter(w);
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ ran: true, asked: 1, lifted: 1 });
    expect(await rowOf(w, id)).toMatchObject({
      verdict: "yes",
      reason: "Card declined, update it or the plan stops",
      deadline: "2026-12-20",
      outcome: null,
    });
    expect(charged(w).map((s) => [s.action, s.attemptKey])).toEqual([
      ["classify_ingest", `needs-action:${id}`],
    ]);
    // The claim is handed back once the answer is stored, keeping the charge.
    expect(w.gate.releases.map((r) => [r.attemptKey, r.refund])).toEqual([[`needs-action:${id}`, false]]);
    const changes = await db
      .select()
      .from(changeLog)
      .where(and(eq(changeLog.accountId, w.accountId), eq(changeLog.entityId, id)));
    expect(changes.map((c) => c.op)).toEqual(["update"]);
    // Its own place never changes.
    const [fs] = await db
      .select({ f: folderState.desiredFolder })
      .from(folderState)
      .where(eq(folderState.messageId, id));
    expect(fs!.f).toBe("ohmail/Receipts");
  });

  it("a no does not lift, and marketing urgency is answered by the model, not by the subject", async () => {
    const w = await world();
    const id = await letter(w, {
      subject: "Last chance: action required to keep your discount",
      folder: "ohmail/News",
    });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 0 });
    expect(await rowOf(w, id)).toMatchObject({ verdict: "no", outcome: null });
  });

  it("a letter whose sender did not pass authentication, or claims another's name, is never sent or charged", async () => {
    const w = await world();
    const failed = await letter(w, { auth: "fail", folder: "ohmail/News" });
    const unknown = await letter(w, { auth: null });
    const fake = await letter(w, { senderCheck: "impersonation" });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 0, skipped: 3 });
    expect(m.asked).toHaveLength(0);
    expect(w.gate.spends).toHaveLength(0);
    for (const id of [failed, unknown, fake]) expect((await rowOf(w, id))!.verdict).toBe("skipped");
  });

  it("only new mail: a letter stored before the switch is never read", async () => {
    const w = await world();
    const old = await letter(w, { hoursAgo: 5 });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 0, skipped: 0 });
    expect(await rowOf(w, old)).toBeUndefined();
  });

  it("only new mail: old mail stored after the switch (an import, a resync, a mailbox added) is never read", async () => {
    const w = await world();
    // Stored an hour ago, after the switch; it arrived at its server a month ago.
    const imported = await letter(w, { hoursAgo: 1, arrivedHoursAgo: 30 * 24 });
    // An adapter that could not say when it arrived: the sender's own date decides, and it is old too.
    const undated = await letter(w, { hoursAgo: 1, arrivedHoursAgo: null });
    await db
      .update(messages)
      .set({ date: new Date(w.now.getTime() - 30 * 24 * HOUR) })
      .where(eq(messages.id, undated));
    // Arrived before the switch, stored after it.
    const late = await letter(w, { hoursAgo: 1, arrivedHoursAgo: 3 });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 0, skipped: 0 });
    expect(m.asked).toHaveLength(0);
    expect(w.gate.spends).toHaveLength(0);
    for (const id of [imported, undated, late]) expect(await rowOf(w, id)).toBeUndefined();
  });

  it("asks once per letter: the second run asks nothing and charges nothing", async () => {
    const w = await world();
    await letter(w);
    const m = model();
    await run(w, m.port);
    expect(await run(w, m.port)).toMatchObject({ asked: 0 });
    expect(m.asked).toHaveLength(1);
    expect(w.gate.spends).toHaveLength(1);
  });

  it("leaves the Screener's waiting letters, a person's own placements and excluded senders alone", async () => {
    const w = await world();
    const waiting = await letter(w, { folder: "ohmail/Screener" });
    const placed = await letter(w, { decided: true });
    await addNeedsActionExclusion(db, w.accountId, "paperbird.example");
    const byDomain = await letter(w, { from: "alerts@paperbird.example" });
    await addNeedsActionExclusion(db, w.accountId, "one@other.example");
    const byAddress = await letter(w, { from: "one@other.example" });
    const asked = await letter(w, { from: "two@other.example" });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 1, skipped: 3 });
    for (const id of [placed, byDomain, byAddress]) expect((await rowOf(w, id))!.verdict).toBe("skipped");
    // Waiting is not final: unclaimed, nothing recorded.
    expect(await rowOf(w, waiting)).toBeUndefined();
    expect((await rowOf(w, asked))!.verdict).toBe("yes");
  });

  it("a letter seen waiting in the Screener is read once a later cycle files it outside the Ohbox", async () => {
    const w = await world();
    await setNeedsActionScreened(db, w.accountId, true, new Date(w.now.getTime() - 2 * HOUR));
    const id = await letter(w, { folder: "ohmail/Screener" });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 0 });
    // The act files the sender a cycle later, the way `rerouteHeldBag` does: no person's placement.
    await db
      .update(folderState)
      .set({ desiredFolder: "ohmail/Screened", observedFolder: "ohmail/Screened" })
      .where(eq(folderState.messageId, id));
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
    expect(await rowOf(w, id)).toMatchObject({ verdict: "yes", place: "ohmail/Screened" });
  });

  it("Screened out is off by default: a letter there is never asked, charged or claimed", async () => {
    const w = await world();
    const screened = await letter(w, { folder: "ohmail/Screened" });
    const news = await letter(w, { folder: "ohmail/News", hoursAgo: 0.5 });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ ran: true, asked: 1, lifted: 1 });
    expect(await rowOf(w, screened)).toBeUndefined();
    expect((await rowOf(w, news))!.verdict).toBe("yes");
    expect(charged(w).map((s) => s.attemptKey)).toEqual([`needs-action:${news}`]);
    expect(charged(w)[0]?.meta).toMatchObject({ actionCategory: "streams" });
  });

  it("with Also check Screened out on, only Screened out letters that arrived after it are asked", async () => {
    const w = await world();
    const before = await letter(w, { folder: "ohmail/Screened", hoursAgo: 1 });
    // Turned on half an hour ago: no back-scan of what was already there.
    await setNeedsActionScreened(db, w.accountId, true, new Date(w.now.getTime() - 0.5 * HOUR));
    const after = await letter(w, { folder: "ohmail/Screened", hoursAgo: 0.25 });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
    expect(await rowOf(w, before)).toBeUndefined();
    expect(await rowOf(w, after)).toMatchObject({ verdict: "yes", place: "ohmail/Screened" });
    expect(charged(w).map((s) => s.attemptKey)).toEqual([`needs-action:${after}`]);
    expect(charged(w)[0]?.meta).toMatchObject({ actionCategory: "screened" });
    // Off again: a new Screened out letter is left alone.
    await setNeedsActionScreened(db, w.accountId, false, w.now);
    const later = await letter(w, { folder: "ohmail/Screened", hoursAgo: 0.1 });
    expect(await run(w, m.port)).toMatchObject({ asked: 0 });
    expect(await rowOf(w, later)).toBeUndefined();
  });

  it("an empty balance stops before the model; the claim waits and is asked once credits return", async () => {
    const w = await world({ credits: 0 });
    const id = await letter(w);
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: 0, stopped: "out_of_credits" });
    expect(m.asked).toHaveLength(0);
    expect((await rowOf(w, id))!.verdict).toBe("pending");
    w.gate.budget(5);
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
  });

  it("refused spends never use up a letter's attempts: many empty cycles, then a top-up, and it is asked", async () => {
    const w = await world({ credits: 0 });
    const id = await letter(w, { hoursAgo: 1.5 });
    const behind = await letter(w, { from: "alerts@second.example" });
    const m = model();
    for (let cycle = 0; cycle < 5; cycle++) {
      expect(await run(w, m.port)).toMatchObject({ asked: 0, stopped: "out_of_credits" });
    }
    expect(await rowOf(w, id)).toMatchObject({ verdict: "pending", attempts: 0 });
    expect(await rowOf(w, behind)).toBeUndefined();
    // A ledger fault and another caller holding the claim give the attempt back too.
    w.gate.answerOnce({ verdict: "fault" });
    expect(await run(w, m.port)).toMatchObject({ stopped: "spend_unavailable" });
    w.gate.answerOnce({ verdict: "inflight", source: "elsewhere" });
    await run(w, m.port);
    expect(await rowOf(w, id)).toMatchObject({ verdict: "pending", attempts: 0 });
    w.gate.budget(5);
    expect(await run(w, m.port)).toMatchObject({ asked: 2, lifted: 2 });
  });

  it("a letter whose question is too large is skipped free and never holds back the letters behind it", async () => {
    const w = await world();
    const huge = await letter(w, { subject: '"'.repeat(4096), hoursAgo: 1.5 });
    const next = await letter(w, { from: "alerts@second.example" });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1, skipped: 1 });
    expect((await rowOf(w, huge))!.verdict).toBe("skipped");
    expect((await rowOf(w, next))!.verdict).toBe("yes");
    expect(w.gate.spends.map((s) => s.attemptKey)).toEqual([`needs-action:${next}`]);
  });

  it("a resumed check on a previous run's open paid attempt gives that charge back when no answer is stored", async () => {
    const w = await world();
    const id = await letter(w);
    // An interrupted worker left the letter pending and its debit open: the port answers `duplicate`.
    await db
      .insert(needsActionLetters)
      .values({ accountId: w.accountId, messageId: id, domain: "x", verdict: "pending", attempts: 1 });
    w.gate.answerOnce({ verdict: "duplicate", charged: false, attempt: "attempt-interrupted" });
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      rewriteScreener: async () => {
        throw new ModelDeclinedError("refusal", null);
      },
    };
    await run(w, port);
    expect((await rowOf(w, id))!.verdict).toBe("skipped");
    expect(w.gate.releases.map((r) => [r.attemptKey, r.refund, r.attempt])).toEqual([
      [`needs-action:${id}`, true, "attempt-interrupted"],
    ]);
  });

  it("reports a refund-store failure and still gives the charge back", async () => {
    const w = await world();
    await letter(w);
    const fault = new Error("Refund store unavailable");
    const reported: unknown[] = [];
    const obligations: RefundObligationPort = {
      owe: async () => {
        throw fault;
      },
      settle: async () => {},
    };
    await run(
      w,
      {
        classify: async () => {
          throw new Error("Unexpected classifier call");
        },
        rewriteScreener: async () => {
          throw new ModelDeclinedError("refusal", null);
        },
      },
      { obligations, noteFault: (err) => reported.push(err) },
    );
    expect(w.gate.releases.map((release) => release.refund)).toEqual([true]);
    expect(reported).toEqual([fault]);
  });

  it("only a stored answer keeps the charge: a decline gives it back, in the ledger, for the attempt charged", async () => {
    const w = await world();
    const id = await letter(w);
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      rewriteScreener: async () => {
        throw new ModelDeclinedError("refusal", null);
      },
    };
    const owed: RefundObligation[] = [];
    const settled: string[] = [];
    const obligations: RefundObligationPort = {
      owe: async (o) => void owed.push(o),
      settle: async (_account, attempt) => void settled.push(attempt),
    };
    await run(w, port, { obligations });
    expect((await rowOf(w, id))!.verdict).toBe("skipped");
    expect(charged(w)).toHaveLength(1);
    const attempt = (charged(w)[0]!.outcome as { attempt: string }).attempt;
    // The reversal names the very attempt the spend answered: the debt is written, the program releases
    // it as a refund, and the debt is marked paid.
    expect(w.gate.releases.map((r) => [r.attemptKey, r.refund, r.attempt])).toEqual([
      [`needs-action:${id}`, true, attempt],
    ]);
    expect(owed).toEqual([
      expect.objectContaining({
        accountId: w.accountId,
        action: "classify_ingest",
        attemptKey: `needs-action:${id}`,
        attempt,
        reason: "drafter_failed",
      }),
    ]);
    expect(settled).toEqual([attempt]);
  });

  it("a sender excluded while the run is out is never asked: rechecked before each dispatch, charge given back", async () => {
    const w = await world();
    const first = await letter(w, { subject: "Your payment was declined", hoursAgo: 1.5 });
    const second = await letter(w, { subject: "Second reminder: declined" });
    const m = model();
    // The person excludes the sender in Settings right after the first letter was paid for, before it leaves.
    const spend = w.gate.spend.bind(w.gate);
    let excludedNow = false;
    w.gate.spend = async (...args) => {
      const out = await spend(...args);
      if (!excludedNow) {
        excludedNow = true;
        await addNeedsActionExclusion(db, w.accountId, "paperbird.example");
      }
      return out;
    };
    const r = await run(w, m.port);
    expect(m.asked).toEqual([]);
    expect(r).toMatchObject({ asked: 0, lifted: 0 });
    expect((await rowOf(w, first))!.verdict).toBe("skipped");
    expect((await rowOf(w, second))!.verdict).toBe("skipped");
    // The one charge made was given back; the second letter was never charged.
    expect(charged(w)).toHaveLength(1);
    expect(w.gate.releases.map((x) => [x.attemptKey, x.refund])).toEqual([[`needs-action:${first}`, true]]);
  });

  it("a transport retry after the sender was excluded does not send again", async () => {
    const w = await world();
    const id = await letter(w);
    let sends = 0;
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      // A transport that retries once, re-running the check before each attempt as the real client does.
      rewriteScreener: async (_request, options) => {
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          await options?.beforeDispatch?.();
          sends++;
          if (attempt === 1) await addNeedsActionExclusion(db, w.accountId, "mail.paperbird.example");
        }
        return { needsAction: true, reason: "Pay", deadline: "" };
      },
    };
    await run(w, port);
    expect(sends).toBe(1);
    expect((await rowOf(w, id))!.verdict).toBe("skipped");
    expect(w.gate.releases.map((x) => x.refund)).toEqual([true]);
  });

  it("a letter given up on after repeated faults cost nothing", async () => {
    const w = await world();
    const id = await letter(w);
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      rewriteScreener: async () => {
        throw new Error("model 503");
      },
    };
    for (let i = 0; i < 4; i++) await run(w, port);
    expect((await rowOf(w, id))!.verdict).toBe("skipped");
    expect(charged(w).length).toBeGreaterThan(0);
    // Every charge was given back: as many refunds as charges, no release that kept one.
    expect(w.gate.releases.filter((r) => r.refund).length).toBe(charged(w).length);
    expect(w.gate.releases.filter((r) => !r.refund)).toEqual([]);
  });

  it("a provider socket failure refunds the pending letter without reporting a database fault", async () => {
    const w = await world();
    const id = await letter(w);
    const reported: unknown[] = [];
    let fail = true;
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      rewriteScreener: async (r) => {
        if (fail) {
          throw new ClassifierFaultError(
            Object.assign(new Error("Model connection reset"), { code: "ECONNRESET" }),
          );
        }
        return model().port.rewriteScreener!(r);
      },
    };
    expect(await run(w, port, { noteFault: (err) => reported.push(err) })).toMatchObject({
      stopped: "model_unavailable",
    });
    expect((await rowOf(w, id))!.verdict).toBe("pending");
    fail = false;
    expect(await run(w, port)).toMatchObject({ asked: 1, lifted: 1 });
    // Two charges, the first given back: the letter cost one, for the answer stored.
    expect(charged(w)).toHaveLength(2);
    expect(w.gate.releases.map((r) => r.refund)).toEqual([true, false]);
    expect(reported).toEqual([]);
  });

  it("a database fault during a retry consent check is reported and prevents dispatch", async () => {
    const w = await world();
    const id = await letter(w);
    const fault = Object.assign(new Error("Database connection reset"), { code: "ECONNRESET" });
    const reported: unknown[] = [];
    let dispatched = false;
    const port: ClassifierPort = {
      ...model().port,
      rewriteScreener: async (request, call) => {
        const select = vi.spyOn(db, "select").mockImplementationOnce(() => {
          throw fault;
        });
        try {
          await call!.beforeDispatch!();
          dispatched = true;
        } finally {
          select.mockRestore();
        }
        return model().port.rewriteScreener!(request);
      },
    };
    expect(await run(w, port, { noteFault: (err) => reported.push(err) })).toMatchObject({
      stopped: "consent",
    });
    expect(dispatched).toBe(false);
    expect((await rowOf(w, id))!.verdict).toBe("pending");
    expect(w.gate.releases.map((release) => release.refund)).toEqual([true]);
    expect(reported).toEqual([fault]);
  });

  it("a failed answer transaction reaches the tail as a database fault and refunds the charge", async () => {
    const w = await world();
    const id = await letter(w);
    const fault = Object.assign(new Error("Answer transaction connection reset"), { code: "ECONNRESET" });
    const transaction = vi.spyOn(db, "transaction");
    const port: ClassifierPort = {
      ...model().port,
      rewriteScreener: async () => {
        transaction.mockRejectedValueOnce(fault);
        return { needsAction: true, reason: "Pay", deadline: "" };
      },
    };
    try {
      await expect(run(w, port)).rejects.toMatchObject({ name: DatabaseFaultError.name, cause: fault });
    } finally {
      transaction.mockRestore();
    }
    expect((await rowOf(w, id))!.verdict).toBe("pending");
    expect(w.gate.releases.map((release) => release.refund)).toEqual([true]);
  });

  it("one lift per matter: a true repeat is not asked while its lift stands, and is asked once it is done", async () => {
    const w = await world();
    const feed = "feeds@shop.paperbird.example";
    const first = await letter(w, {
      from: feed,
      subject: "Feed rejected: fix the file",
      hoursAgo: 1.5,
      folder: "ohmail/News",
    });
    // The same alert word for word, and a reply in its conversation: true repeats.
    const repeat = await letter(w, {
      from: feed,
      subject: "Feed  REJECTED: fix the file",
      hoursAgo: 1.2,
      folder: "ohmail/News",
    });
    const reply = await letter(w, {
      from: feed,
      subject: "Re: Feed rejected: fix the file",
      hoursAgo: 1.15,
      folder: "ohmail/News",
    });
    // Another matter of the same sender, and the same words from another sender, are asked.
    const other = await letter(w, { from: feed, subject: "Your card was declined", hoursAgo: 1.1 });
    const elsewhere = await letter(w, {
      from: "feeds@other.example",
      subject: "Feed rejected: fix the file",
      hoursAgo: 1,
    });
    const m = model((s) => /rejected|declined/i.test(s));
    expect(await run(w, m.port)).toMatchObject({ asked: 3, lifted: 3, skipped: 2 });
    for (const id of [repeat, reply]) expect(await rowOf(w, id)).toMatchObject({ verdict: "skipped" });
    for (const id of [first, other, elsewhere]) expect((await rowOf(w, id))!.verdict).toBe("yes");
    expect(
      charged(w)
        .map((c) => c.attemptKey)
        .sort(),
    ).toEqual([first, other, elsewhere].map((id) => `needs-action:${id}`).sort());
    // Done on the standing lift: the repeats are letters again, asked, and the first of them lifted; the second
    // repeats that new lift.
    await resolveNeedsAction(db, w.accountId, first, "done");
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1, skipped: 1 });
    expect((await rowOf(w, repeat))!.verdict).toBe("yes");
    expect((await rowOf(w, reply))!.verdict).toBe("skipped");
    // A lift whose letter left its place no longer stands either: its repeat is asked.
    await db.update(folderState).set({ desiredFolder: "Trash" }).where(eq(folderState.messageId, repeat));
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
    expect((await rowOf(w, reply))!.verdict).toBe("yes");
  });

  it("different numbers are different matters: two invoices and two incidents are each asked", async () => {
    const w = await world();
    const ids = [
      await letter(w, { from: "billing@paperbird.example", subject: "Overdue invoice 14829", hoursAgo: 1.5 }),
      await letter(w, { from: "billing@paperbird.example", subject: "Overdue invoice 53202", hoursAgo: 1.4 }),
      await letter(w, {
        from: "security@paperbird.example",
        subject: "Security alert for device 123",
        hoursAgo: 1.3,
      }),
      await letter(w, {
        from: "security@paperbird.example",
        subject: "Security alert for device 987",
        hoursAgo: 1.2,
      }),
    ];
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ asked: 4, lifted: 4, skipped: 0 });
    for (const id of ids) expect((await rowOf(w, id))!.verdict).toBe("yes");
  });

  it("a conversation's letter with a subject of its own is its own matter", async () => {
    const w = await world();
    const [thread] = await db.insert(threads).values({ accountId: w.accountId, subject: "s" }).returning();
    const first = await letter(w, {
      subject: "Your payment was declined",
      threadId: thread!.id,
      hoursAgo: 1.5,
    });
    const another = await letter(w, {
      subject: "Second notice: suspension on the way",
      threadId: thread!.id,
      hoursAgo: 1,
    });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ asked: 2, lifted: 2, skipped: 0 });
    for (const id of [first, another]) expect((await rowOf(w, id))!.verdict).toBe("yes");
  });

  it("after Not action, the repeats of that matter stay unasked: the address is excluded", async () => {
    const w = await world();
    const first = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Disk almost full",
      hoursAgo: 1.5,
    });
    const repeat = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Disk almost full",
      hoursAgo: 1,
    });
    const m = model(() => true);
    await run(w, m.port);
    await resolveNeedsAction(db, w.accountId, first, "not_action");
    expect(await run(w, m.port)).toMatchObject({ asked: 0 });
    expect((await rowOf(w, repeat))!.verdict).toBe("skipped");
  });

  it("only an UNREAD lift holds a repeat back: once the lift is read, the repeat is asked and lifted as new", async () => {
    const w = await world();
    const first = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Disk almost full",
      hoursAgo: 1.5,
    });
    const repeat = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Disk almost full",
      hoursAgo: 1,
    });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1, skipped: 1 });
    expect((await rowOf(w, repeat))!.verdict).toBe("skipped");
    // Read, not Done: the person saw it; a new letter of the same matter is news again.
    await db.update(messages).set({ unread: false }).where(eq(messages.id, first));
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
    expect((await rowOf(w, repeat))!.verdict).toBe("yes");
    // The read lift stays in Action (no outcome), beside the new one.
    expect((await rowOf(w, first))!.outcome).toBeNull();
  });

  it("a lift whose letter left its own place a while ago is closed as moved; a recent move can still be undone", async () => {
    const w = await world();
    const gone = await letter(w, {
      from: "billing@paperbird.example",
      subject: "Card declined",
      folder: "ohmail/News",
    });
    const recent = await letter(w, {
      from: "billing@other.example",
      subject: "Card declined",
      folder: "ohmail/News",
    });
    const m = model(() => true);
    expect(await run(w, m.port)).toMatchObject({ lifted: 2 });
    const before = (await db.select().from(changeLog).where(eq(changeLog.entityId, gone))).length;
    // To Ohbox an hour ago, and a move a minute ago.
    await db
      .update(folderState)
      .set({ desiredFolder: "INBOX", updatedAt: new Date(w.now.getTime() - HOUR) })
      .where(eq(folderState.messageId, gone));
    await db
      .update(folderState)
      .set({ desiredFolder: "INBOX", updatedAt: new Date(w.now.getTime() - 60_000) })
      .where(eq(folderState.messageId, recent));
    await run(w, m.port);
    expect(await rowOf(w, gone)).toMatchObject({ outcome: "moved" });
    expect((await db.select().from(changeLog).where(eq(changeLog.entityId, gone))).length).toBe(before + 1);
    expect((await rowOf(w, recent))!.outcome).toBeNull();
    // Moved back by the move's own Undo: still in Action.
    await db
      .update(folderState)
      .set({ desiredFolder: "ohmail/News", updatedAt: new Date(w.now.getTime() - HOUR) })
      .where(eq(folderState.messageId, recent));
    await run(w, m.port);
    expect((await rowOf(w, recent))!.outcome).toBeNull();
  });

  it("an Undo never leaves two open lifts of one matter: the newer lift stands for it", async () => {
    const w = await world();
    const first = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Site is down",
      hoursAgo: 1.5,
    });
    const repeat = await letter(w, {
      from: "alerts@paperbird.example",
      subject: "Site is down",
      hoursAgo: 1,
    });
    const m = model(() => true);
    await run(w, m.port);
    const settled = await resolveNeedsAction(db, w.accountId, first, "done");
    await run(w, m.port);
    expect((await rowOf(w, repeat))!.verdict).toBe("yes");
    await reopenNeedsAction(db, w.accountId, first, settled.settledAt!);
    const open = await db
      .select({ id: needsActionLetters.messageId })
      .from(needsActionLetters)
      .where(
        and(
          eq(needsActionLetters.accountId, w.accountId),
          eq(needsActionLetters.verdict, "yes"),
          isNull(needsActionLetters.outcome),
        ),
      );
    expect(open.map((r) => r.id)).toEqual([repeat]);
  });

  it("reports the first switch read failure once and never asks", async () => {
    const w = await world();
    await letter(w);
    const m = model();
    const fault = new Error("switch read failed");
    const select = vi.spyOn(db, "select").mockImplementationOnce(() => {
      throw fault;
    });
    try {
      await expect(run(w, m.port)).rejects.toBeInstanceOf(DatabaseFaultError);
      expect(select).toHaveBeenCalledTimes(1);
    } finally {
      select.mockRestore();
    }
    expect(m.asked).toEqual([]);
    await turnNeedsActionOff(db, w.accountId);
    expect(await run(w, m.port)).toMatchObject({ ran: false });
  });

  it("checks the remaining budget before the first question", async () => {
    const w = await world();
    await letter(w);
    const m = model();
    expect(await run(w, m.port, { until: () => true })).toMatchObject({ asked: 0 });
    expect(m.asked).toEqual([]);
    expect(charged(w)).toEqual([]);
  });

  const evidence = JSON.stringify([
    { d: "paperbird.example", s: "mail", a: "rsa-sha256", sub: false, h: "AA==", b: "AA==" },
  ]);

  async function retained(w: World) {
    const id = await letter(w, { auth: "unavailable" });
    await keepNeedsActionSignature(db, {
      accountId: w.accountId,
      messageId: id,
      domain: "paperbird.example",
      signature: evidence,
    });
    return id;
  }

  for (const reason of ["credits", "outage"]) {
    it("rechecks retained evidence after " + reason + " and charges only the stored answer", async () => {
      const w = await world({ credits: reason === "credits" ? 0 : 5 });
      const id = await retained(w);
      const m = model();
      const signatures = {
        cycleBudget: () => ({ remainingMs: 10 }),
        verifyPrepared: vi.fn(async () => ({ verdict: "pass" as const, reason: "pass" as const })),
      };
      const unavailable = {
        ...m.port,
        rewriteScreener: async () => {
          throw new Error("offline");
        },
      };
      expect((await run(w, unavailable, { signatures })).stopped).toBe(
        reason === "credits" ? "out_of_credits" : "model_unavailable",
      );
      expect(await rowOf(w, id)).toMatchObject({ verdict: "pending", signature: evidence });
      w.gate.budget(5);
      expect(await run(w, m.port, { signatures })).toMatchObject({ asked: 1, lifted: 1 });
      expect(await run(w, m.port, { signatures })).toMatchObject({ asked: 0 });
      expect(signatures.verifyPrepared).toHaveBeenCalledTimes(2);
      expect(await rowOf(w, id)).toMatchObject({ verdict: "yes", signature: null });
      expect(charged(w).length - w.gate.releases.filter((r) => r.refund).length).toBe(1);
      expect((await db.select().from(messages).where(eq(messages.id, id)))[0]!.authVerdict).toBe(
        "unavailable",
      );
    });
  }

  it("clears retained evidence on the last failed attempt", async () => {
    const w = await world();
    const id = await retained(w);
    const signatures = {
      cycleBudget: () => ({ remainingMs: 10 }),
      verifyPrepared: async () => ({ verdict: "pass" as const, reason: "pass" as const }),
    };
    const unavailable = {
      ...model().port,
      rewriteScreener: async () => {
        throw new Error("offline");
      },
    };
    for (let i = 0; i < 3; i++)
      expect((await run(w, unavailable, { signatures })).stopped).toBe("model_unavailable");
    expect(await rowOf(w, id)).toMatchObject({ signature: null, verdict: "skipped" });
    expect(w.gate.releases.filter((r) => !r.refund)).toEqual([]);
  });

  for (const missing of ["switch", "model", "meter"]) {
    it("expires evidence after an outage without the " + missing, async () => {
      const w = await world();
      const id = await retained(w);
      const m = model();
      const signatures = {
        cycleBudget: () => ({ remainingMs: 10 }),
        verifyPrepared: vi.fn(async () => ({ verdict: "pass" as const, reason: "pass" as const })),
      };
      const down = {
        ...m.port,
        rewriteScreener: async () => {
          throw new Error("offline");
        },
      };
      expect((await run(w, down, { signatures })).stopped).toBe("model_unavailable");
      expect(await rowOf(w, id)).toMatchObject({ signature: evidence, verdict: "pending" });
      if (missing === "switch") await turnNeedsActionOff(db, w.accountId);
      w.now = new Date(w.now.getTime() + 80 * HOUR);
      const result = await run(w, m.port, {
        signatures,
        ...(missing === "meter" ? { credits: undefined } : {}),
        ...(missing === "model" ? { classifier: undefined } : {}),
      });
      expect(result).toMatchObject({ ran: false, asked: 0 });
      expect(m.asked).toHaveLength(0);
      expect(signatures.verifyPrepared).toHaveBeenCalledTimes(1);
      expect(w.gate.releases.map((r) => r.refund)).toEqual([true]);
      expect(await rowOf(w, id)).toMatchObject({ signature: null });
    });
  }

  it("returns the charge and attempt when the budget ends during spend", async () => {
    const w = await world();
    const id = await letter(w);
    const m = model();
    let sends = 0;
    const port: ClassifierPort = {
      ...m.port,
      rewriteScreener: async (request, options) => {
        await options?.beforeDispatch?.();
        sends++;
        return m.port.rewriteScreener!(request);
      },
    };
    expect((await run(w, port, { until: () => charged(w).length > 0 })).asked).toBe(0);
    expect(sends).toBe(0);
    expect(await rowOf(w, id)).toMatchObject({ verdict: "pending", attempts: 0 });
    expect(w.gate.releases.map((r) => r.refund)).toEqual([true]);
    expect((await run(w, port)).asked).toBe(1);
    expect(sends).toBe(1);
  });

  it("clears aged pending evidence without dispatch", async () => {
    const w = await world();
    const id = await retained(w);
    w.now = new Date(w.now.getTime() + 80 * HOUR);
    expect(await run(w, model().port)).toMatchObject({ asked: 0 });
    expect(await rowOf(w, id)).toMatchObject({ signature: null });
  });

  it("where the provider said nothing, the signature kept at intake is looked up by the pass and used for its question alone", async () => {
    const w = await world();
    const unsigned = await letter(w, {
      auth: "unavailable",
      subject: "Your payment was declined 1",
      hoursAgo: 1.5,
    });
    const signed = await letter(w, {
      auth: "unavailable",
      subject: "Your payment was declined 2",
      hoursAgo: 1.2,
    });
    const late = await letter(w, {
      auth: "unavailable",
      subject: "Your payment was declined 3",
      hoursAgo: 1,
    });
    const kept = JSON.stringify([
      { d: "paperbird.example", s: "s1", a: "rsa-sha256", sub: false, h: "AA==", b: "AA==" },
    ]);
    for (const id of [signed, late]) {
      await keepNeedsActionSignature(db, {
        accountId: w.accountId,
        messageId: id,
        domain: "billing@mail.paperbird.example",
        signature: kept,
      });
    }
    const looked: string[] = [];
    const signatures = {
      cycleBudget: () => ({ remainingMs: 1 }),
      verifyPrepared: async (_p: unknown, budget?: { remainingMs: number }) => {
        looked.push("lookup");
        if (budget!.remainingMs <= 0)
          return { verdict: "unavailable" as const, reason: "key_budget" as const };
        budget!.remainingMs = 0;
        return { verdict: "pass" as const, reason: "pass" as const };
      },
    };
    const m = model(() => true);
    expect(await run(w, m.port, { signatures })).toMatchObject({ asked: 1, lifted: 1, skipped: 1 });
    expect(await rowOf(w, unsigned)).toMatchObject({ verdict: "skipped" });
    expect(await rowOf(w, signed)).toMatchObject({ verdict: "yes", signature: null });
    // The allowance ran out before the third: it waits, unjudged, for the next run.
    expect(await rowOf(w, late)).toMatchObject({ verdict: "pending", attempts: 0 });
    // Never a verdict for anyone else: the letter's stored authentication is what the provider said.
    const [row] = await db
      .select({ auth: messages.authVerdict })
      .from(messages)
      .where(eq(messages.id, signed));
    expect(row!.auth).toBe("unavailable");
    // Without a resolver the kept signature proves nothing.
    expect(await run(w, m.port)).toMatchObject({ asked: 0, skipped: 1 });
    expect(await rowOf(w, late)).toMatchObject({ verdict: "skipped" });
  });

  it("Spam is never read: a letter there is never asked, claimed or charged, whatever its sender's history", async () => {
    const w = await world();
    // The same address has an authenticated letter in News: still never asked in Spam.
    await letter(w, {
      from: "security@id.paperbird.example",
      subject: "Your monthly summary",
      folder: "ohmail/News",
      hoursAgo: 1.8,
      headers: {},
    });
    const spam = await letter(w, {
      from: "security@id.paperbird.example",
      subject: "Your payment was declined",
      folder: "ohmail/Quarantine",
    });
    const m = model((s) => s.includes("declined"));
    await run(w, m.port);
    expect(m.asked.map((r) => (r.input as { subject?: string }).subject)).not.toContain(
      "Your payment was declined",
    );
    expect(await rowOf(w, spam)).toBeUndefined();
    expect(w.gate.spends.map((c) => c.attemptKey)).not.toContain(`needs-action:${spam}`);
  });

  it("tells the model the day the letter arrived and retains the normalized repeat sender key", async () => {
    const w = await world();
    const id = await letter(w, { from: "Billing+7f3a@Mail.Paperbird.example", hoursAgo: 1 });
    const m = model();
    await run(w, m.port);
    const arrived = new Date(w.now.getTime() - HOUR).toISOString().slice(0, 10);
    expect((m.asked[0]!.input as { arrived?: string }).arrived).toBe(arrived);
    expect((await rowOf(w, id))!.domain).toBe("billing@mail.paperbird.example");
  });

  it("asks at most a batch per run", async () => {
    const w = await world();
    for (let i = 0; i < NEEDS_ACTION_BATCH + 2; i++) await letter(w, { from: `n${i}@shop${i}.example` });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ asked: NEEDS_ACTION_BATCH });
    expect(await run(w, m.port)).toMatchObject({ asked: 2 });
  });

  it("counts one completed check after folder contention", async () => {
    const w = await world();
    const messageId = await letter(w);
    const m = model();
    const pass = () =>
      needsActionPass(db, {
        accountId: w.accountId,
        classifier: m.port,
        now: () => w.now,
        unmetered: true,
      });
    await db.transaction(async (tx) => {
      await tx.select().from(folderState).where(eq(folderState.messageId, messageId)).for("update");
      expect(await pass()).toMatchObject({ asked: 1, lifted: 0 });
      const [row] = await tx
        .select()
        .from(needsActionLetters)
        .where(eq(needsActionLetters.messageId, messageId));
      expect(row?.verdict).toBe("pending");
    });
    expect(await pass()).toMatchObject({ asked: 1, lifted: 1 });
    expect(m.asked).toHaveLength(2);
    const counts = await monthlyAiUses(db, w.accountId, w.now);
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1);
    expect(counts).toEqual({ actionStreams: 1 });
  });

  it("a self-hosted server with a model and no ledger runs it, unmetered", async () => {
    const w = await world();
    await letter(w);
    const m = model();
    expect(needsActionMeter(undefined)).toEqual({ unmetered: true });
    expect(
      await needsActionPass(db, {
        accountId: w.accountId,
        classifier: m.port,
        now: () => w.now,
        ...needsActionMeter(undefined),
      }),
    ).toMatchObject({ asked: 1, lifted: 1 });
    expect(needsActionMeter(w.gate as never)).toEqual({ credits: w.gate, access: w.gate });
  });

  it("unmetered, a transport retry after the account's AI was switched off does not send again", async () => {
    const w = await world();
    const id = await letter(w);
    let sends = 0;
    const port: ClassifierPort = {
      classify: async () => {
        throw new Error("not this seam");
      },
      // A transport that retries once, re-running the check before each attempt as the real client does.
      rewriteScreener: async (_request, options) => {
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          await options?.beforeDispatch?.();
          sends++;
          if (attempt === 1)
            await db.update(accounts).set({ aiEnabled: false }).where(eq(accounts.id, w.accountId));
        }
        return { needsAction: true, reason: "Pay", deadline: "" };
      },
    };
    expect(
      await needsActionPass(db, {
        accountId: w.accountId,
        classifier: port,
        unmetered: true,
        now: () => w.now,
      }),
    ).toMatchObject({ stopped: "consent" });
    expect(sends).toBe(1);
    expect((await rowOf(w, id))!.verdict).toBe("pending");
  });

  it("unmetered, an account whose AI is off is not asked at all", async () => {
    const w = await world();
    await letter(w);
    await db.update(accounts).set({ aiEnabled: false }).where(eq(accounts.id, w.accountId));
    const m = model();
    await needsActionPass(db, {
      accountId: w.accountId,
      classifier: m.port,
      unmetered: true,
      now: () => w.now,
    });
    expect(m.asked).toHaveLength(0);
  });

  it("without a meter it runs only where the host declares it unmetered", async () => {
    const w = await world();
    await letter(w);
    const m = model();
    expect(
      await needsActionPass(db, { accountId: w.accountId, classifier: m.port, now: () => w.now }),
    ).toMatchObject({ ran: false });
    expect(
      await needsActionPass(db, {
        accountId: w.accountId,
        classifier: m.port,
        unmetered: true,
        now: () => w.now,
      }),
    ).toMatchObject({ asked: 1, lifted: 1 });
  });
  for (const change of ["Off", "Exclude", "Move"] as const) {
    it(`${change} wins over an outstanding model response`, async () => {
      const w = await world();
      const id = await letter(w);
      let sent!: () => void;
      let release!: () => void;
      const dispatched = new Promise<void>((r) => {
        sent = r;
      });
      const answerGate = new Promise<void>((r) => {
        release = r;
      });
      const pending = run(w, {
        ...model().port,
        rewriteScreener: async (_request, call) => {
          await call?.beforeDispatch?.();
          sent();
          await answerGate;
          return { needsAction: true, reason: "Update payment", deadline: "" };
        },
      });
      await Promise.race([
        dispatched,
        pending.then(() => {
          throw new Error("model was not dispatched");
        }),
      ]);
      try {
        if (change === "Move") {
          await db.update(folderState).set({ desiredFolder: "INBOX" }).where(eq(folderState.messageId, id));
        } else {
          const changed =
            change === "Off"
              ? await turnNeedsActionOff(db, w.accountId)
              : await excludeNeedsActionSender(db, w.accountId, "paperbird.example");
          expect(changed.returned).toHaveLength(0);
        }
      } finally {
        release();
      }
      expect(await pending).toMatchObject({ asked: 1, lifted: 0 });
      expect((await rowOf(w, id))?.verdict).not.toBe("yes");
      expect(w.gate.releases.map(({ refund }) => refund)).toEqual([true]);
    });
  }

  it("unread letter in Parked does not suppress a new Action check", async () => {
    const w = await world();
    const subject = "Your payment was declined for this workspace";
    const first = await letter(w, { subject, hoursAgo: 1.5 });
    const m = model();
    expect(await run(w, m.port)).toMatchObject({ lifted: 1 });
    await db.insert(messageStates).values({ accountId: w.accountId, messageId: first, state: "set_aside" });
    const repeat = await letter(w, { subject });
    expect(await run(w, m.port)).toMatchObject({ asked: 1, lifted: 1 });
    expect((await rowOf(w, repeat))?.verdict).toBe("yes");
  });

  it("Not action excludes the exact address", async () => {
    const w = await world();
    const address = (tag: string) =>
      ["billing+" + tag, "mail.paperbird.example"].join(String.fromCharCode(64));
    const first = await letter(w, {
      from: address("first"),
      hoursAgo: 1.5,
      subject: "First payment declined",
    });
    const second = await letter(w, { from: address("second"), subject: "Second payment declined" });
    expect(await run(w, model().port)).toMatchObject({ lifted: 2 });
    const result = await resolveNeedsAction(db, w.accountId, first, "not_action");
    expect(result.excluded).toBe(address("first"));
    expect(result.returned.map(({ messageId }) => messageId)).toEqual([first]);
    expect((await rowOf(w, second))?.outcome).toBeNull();
    const excluded = await letter(w, { from: address("first"), subject: "Third payment declined" });
    const checked = await letter(w, { from: address("second"), subject: "Fourth payment declined" });
    expect(await run(w, model().port)).toMatchObject({ asked: 1, skipped: 1, lifted: 1 });
    expect((await rowOf(w, excluded))?.verdict).toBe("skipped");
    expect((await rowOf(w, checked))?.verdict).toBe("yes");
  });

  it("an earlier Off cannot be undone after a later On and Off", async () => {
    const w = await world();
    const original = await letter(w);
    expect(await run(w, model().port)).toMatchObject({ lifted: 1 });
    const t = w.now.getTime();
    const first = await turnNeedsActionOff(db, w.accountId, new Date(t + 1_000));
    await setNeedsAction(db, w.accountId, true, new Date(t + 2_000));
    await turnNeedsActionOff(db, w.accountId, new Date(t + 3_000));
    expect(await readNeedsActionSince(db, w.accountId)).toBeNull();
    const revived = await undoNeedsActionOff(
      db,
      w.accountId,
      {
        settledAt: first.settledAt,
        since: first.since!,
        screenedSince: first.screenedSince,
      },
      new Date(t + 4_000),
    );
    expect(revived).toBeNull();
    expect((await rowOf(w, original))?.outcome).toBe("off");
  });
});
