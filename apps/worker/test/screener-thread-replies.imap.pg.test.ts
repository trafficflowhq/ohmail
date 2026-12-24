import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { dbFor, MessageService, RulesService, ScreenerService, SyncService } from "@trafficflow/services";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { rawClient } from "../../../packages/organizer/test/_workerenv.js";
import { connect } from "node:net";
import { runMigrations } from "@trafficflow/db/admin";
import { realPgAvailable, serviceUp } from "@trafficflow/db/testing";
import {
  accounts, accountSettings, auditLog, applyScreenerDecision, bindDb, contactNotes, contacts, deleteRulesById, flagState, folderState, mailboxes, messageInstances, messages,
  rules, storeScreenerSuggestion, type Tx,
} from "@trafficflow/db";
import { makeOwnedDb, workerHeartbeats } from "@trafficflow/db/cloud";
import {
  conversationStillAccepts, heldLettersReplyingIntoAccepted, makeDrizzleRepo, undoThreadAdmission, undoWithdrawnThreadAdmissions, writePlacementIntent,
} from "@trafficflow/core/adapters/drizzle-repo";
import { screenerAutoActPass } from "@ohmail/organizer/screener-auto-act";
import { screenerImpersonationPass } from "@ohmail/organizer/screener-impersonation";
import { ImapAdapter } from "@trafficflow/core/adapters/imap";
import { runSyncCycle, type SyncWriteFence } from "@ohmail/organizer/sync";
import { ruleRetroPass } from "@ohmail/organizer/rule-retro";
import { makeSyncWriteFence } from "../src/mailboxes.js";
import { screenerCorrespondentRetroPass } from "@ohmail/organizer/screener-correspondent-retro";
import { screenerThreadAdmissionPass } from "../../../packages/organizer/src/screener-thread-admission.js";
import { FIXTURE_DOOR, FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { greenmailPorts } from "../../../packages/organizer/test/_greenmail-ports.js";
import { DB_URL, refuseDriftedSharedDb } from "../../../packages/organizer/test/_workerdb.js";

/**
 * REPLIES IN A CONVERSATION THE PERSON ACCEPTED REACH THE OHBOX — the worker's own sync cycle on real
 * Postgres against a real IMAP server. The report: three new people answered "Re: Cosmiq Universe",
 * whose first letter the person had accepted into the Ohbox, and all three waited in the Screener. A
 * reply into an accepted conversation, authenticated by its provider and named by an accepted letter
 * somebody else wrote, is delivered into that conversation, unread, with no Screener row; each replier
 * gets their own sender rule and contact; changing one leaves the others; taking back the acceptance
 * re-holds those nobody changed since, before and after their rule exists. Every refusal stands:
 * missing or unaligned authentication, a newcomer who only names an accepted author themselves, an
 * identity claim, a hold for want of confirmation, a delivery report, list mail on the reply or anywhere
 * in the conversation, an automatic reply, a conversation that merely sits in INBOX, and a reference
 * into another account. The retro moves only a newcomer's letters of that conversation that pass.
 */

const PG_UP = await realPgAvailable();
const owned = makeOwnedDb(DB_URL);
const db = owned.db as unknown as Tx;
beforeAll(async () => { if (PG_UP) { await refuseDriftedSharedDb(); await runMigrations(DB_URL); } }, 120_000);
afterAll(async () => { await owned.close(); });

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const c of closers.splice(0)) await c().catch(() => undefined); });

const GM = greenmailPorts();
/* The run's one probe (test/setup/services.global.ts), at the address this file dials. */
const GM_UP = serviceUp("greenmail", `${GM.imapHost}:${GM.imapPort}`).up;

/** The provider's own authserv-id: an `Authentication-Results` under it is believed. */
const AUTHSERV = "mx.trafficflow.test";

interface Letter {
  id: string;
  from: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  subject: string;
  inReplyTo?: string;
  references?: string[];
  headers?: string[];
  contentType?: string;
  body?: string;
  /** The provider's stamp: absent, an aligned DKIM pass for the From domain; `null`, none at all. */
  auth?: string | null;
}

const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1);

const eml = (l: Letter): string => [
  ...(l.auth === null ? [] : [l.auth ?? `Authentication-Results: ${AUTHSERV}; dkim=pass header.d=${domainOf(l.from)}`]),
  `Message-ID: <${l.id}>`,
  `From: ${l.fromName ? `"${l.fromName}" ` : ""}<${l.from}>`,
  `To: ${l.to.join(", ")}`,
  ...(l.cc && l.cc.length > 0 ? [`Cc: ${l.cc.join(", ")}`] : []),
  `Subject: ${l.subject}`,
  "Date: Mon, 07 Dec 2026 08:00:00 +0000",
  ...(l.inReplyTo ? [`In-Reply-To: <${l.inReplyTo}>`] : []),
  ...(l.references && l.references.length > 0 ? [`References: ${l.references.map((r) => `<${r}>`).join(" ")}`] : []),
  ...(l.headers ?? []),
  `Content-Type: ${l.contentType ?? "text/plain; charset=utf-8"}`,
  "",
  l.body ?? "Count me in for the next session.",
].join("\r\n");

/**
 * One letter into `to`'s INBOX through the mail server's own SMTP door, as a sender's server would
 * deliver it: the plain dialogue, answered line by line.
 */
async function smtpDeliver(host: string, port: number, to: string, raw: string): Promise<void> {
  const socket = connect({ host, port });
  socket.setEncoding("utf8");
  let buffer = "";
  const waiting: Array<(line: string) => void> = [];
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\r\n"); at >= 0; at = buffer.indexOf("\r\n")) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      // A multi-line reply ("250-…") ends at its last line ("250 …").
      if (/^\d{3} /.test(line)) waiting.shift()?.(line);
    }
  });
  const reply = () => new Promise<string>((resolve) => waiting.push(resolve));
  const say = async (line: string, code: string): Promise<void> => {
    const answer = reply();
    socket.write(`${line}\r\n`);
    const got = await answer;
    if (!got.startsWith(code)) throw new Error(`the mail server answered ${got.slice(0, 3)} to ${line.split(" ")[0]}`);
  };
  try {
    const greeting = await reply();
    if (!greeting.startsWith("220")) throw new Error("the mail server did not greet");
    await say("EHLO thread-replies.test", "250");
    await say("MAIL FROM:<sender@thread-replies.test>", "250");
    await say(`RCPT TO:<${to}>`, "250");
    await say("DATA", "354");
    // Dot-stuffed, as the dialogue requires.
    await say(`${raw.replace(/\r\n\./g, "\r\n..")}\r\n.`, "250");
    await say("QUIT", "221");
  } finally {
    socket.destroy();
  }
}

let nextFixtureShard = 0;
async function world(options: { fenced?: boolean; lockTimeout?: string; accountId?: string; skipAdmissionRecheck?: boolean } = {}) {
  const p = greenmailPorts();
  const tag = randomUUID().slice(0, 8);
  const me = `t-${tag}@trafficflow.test`;
  const cfg = { host: p.imapHost, port: p.imapPort, secure: false, auth: { user: me, pass: "test" } };

  const accountId = options.accountId ?? randomUUID();
  if (!options.accountId) {
    await db.insert(accounts).values({ id: accountId, name: `thread-replies-${tag}` });
    await db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
  }
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: me, status: "connected", createdAt: new Date(Date.UTC(2026, 10, 1)),
  }).returning();
  const mailboxId = mb!.id;
  let afterEvidence: (() => Promise<void>) | null = null;
  const base = makeDrizzleRepo(bindDb(db, { account: accountId }) as unknown as Tx);
  /* A seam on the plan's own read of the thread arm's evidence: the commit reads it again through the
     transaction's repo, which this does not wrap. */
  let afterCommitEvidence: (() => Promise<void>) | null = null;
  /* A seam on the commit's own read, inside the ingest's transaction, before it commits. */
  const inner = (txRepo: typeof base): typeof base => new Proxy(txRepo, {
    get(target, key, receiver) {
      if (key === "acceptedConversation") {
        return async (...args: Parameters<NonNullable<typeof base.acceptedConversation>>) => {
          const got = await target.acceptedConversation!(...args);
          if (afterCommitEvidence) await afterCommitEvidence();
          return got;
        };
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const repo = new Proxy(base, {
    get(target, key, receiver) {
      if (key === "undoThreadAdmissions" && options.skipAdmissionRecheck) return async () => 0;
      if (key === "acceptedConversation") {
        return async (...args: Parameters<NonNullable<typeof base.acceptedConversation>>) => {
          const got = await target.acceptedConversation!(...args);
          if (afterEvidence) await afterEvidence();
          return got;
        };
      }
      if (key === "transaction") {
        return <T>(fn: (r: typeof base) => Promise<T>) => target.transaction((r) => fn(inner(r as typeof base)));
      }
      return Reflect.get(target, key, receiver);
    },
  });
  let fence: SyncWriteFence | undefined;
  const fenceApp = `thread-ingest-${tag}`;
  if (options.fenced) {
    const url = new URL(DB_URL);
    url.searchParams.set("application_name", fenceApp);
    if (options.lockTimeout) url.searchParams.set("lock_timeout", options.lockTimeout);
    const connection = makeOwnedDb(url.toString());
    closers.push(() => connection.close());
    const leader = { shardIndex: nextFixtureShard++, instanceId: randomUUID() };
    const beat = {
      ...leader, leader: true, shards: 1, mailboxes: 1, expected: 1, accounts: 1,
      quarantined: 0, degraded: false, startedAt: new Date(), beatAt: new Date(),
    };
    await db.insert(workerHeartbeats).values(beat).onConflictDoUpdate({
      target: workerHeartbeats.shardIndex, set: beat,
    });
    const productionFence = makeSyncWriteFence(connection.db, mailboxId, leader);
    fence = {
      ...productionFence,
      transaction: (fn) => productionFence.transaction((txRepo) => fn(inner(txRepo))),
    };
  }
  const interceptEvidence = (hook: () => Promise<void>) => { afterEvidence = hook; };
  const interceptCommitEvidence = (hook: () => Promise<void>) => { afterCommitEvidence = hook; };
  let holds = 0;

  const drain = async (): Promise<void> => {
    const adapter = new ImapAdapter(cfg);
    await adapter.connect();
    closers.push(() => adapter.close());
    await adapter.ensureFolders(FIXTURE_DOOR);
    try {
      for (let i = 0; i < 10; i++) {
        const out = await runSyncCycle({
          repo, adapter, accountId, mailboxId, role: "organizer", writeAuthority: FIXTURE_LEASE,
          storageCap: UNMETERED_STORAGE_CAP, trustedAuthservIds: new Set([AUTHSERV]),
          onScreenerHold: () => { holds++; },
          ...(fence === undefined ? {} : { fence }),
        });
        if (!out.hasBacklog && !out.owesFiling) return;
      }
      throw new Error("the drain did not settle in 10 cycles");
    } finally { await adapter.close().catch(() => undefined); }
  };
  const deliver = async (...letters: Letter[]): Promise<void> => {
    for (const l of letters) await smtpDeliver(p.smtpHost, p.smtpPort, me, eml(l));
    await drain();
  };
  const row = async (mid: string) => {
    const [r] = await db.select({
      id: messages.id, desired: folderState.desiredFolder, threadId: messages.threadId, seen: flagState.desiredSeen, locator: messages.nativeLocator,
    }).from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .leftJoin(flagState, eq(flagState.messageId, messages.id))
      .where(and(eq(messages.mailboxId, mailboxId), eq(messages.messageIdHeader, mid)));
    if (!r) throw new Error(`no letter ${mid}`);
    return { ...r, unread: r.seen !== true };
  };
  const ruleOf = async (address: string) => (await db.select({
    id: rules.id, kind: rules.kind, destination: rules.destination, admittedThreadId: rules.admittedThreadId,
  }).from(rules).where(and(eq(rules.accountId, accountId), eq(rules.match, address))))[0] ?? null;
  const contactOf = async (address: string) => (await db.select({ id: contacts.id, source: contacts.source }).from(contacts)
    .where(and(eq(contacts.accountId, accountId), eq(contacts.address, address))))[0] ?? null;
  const decide = async (address: string, decision: "yes" | "no") => {
    await db.transaction(async (tx) => {
      await applyScreenerDecision(tx as unknown as Tx, {
        accountId, scope: "sender", address, appliedFolder: decision === "yes" ? "INBOX" : "ohmail/Quarantine", decision,
        triggeringActionId: `screener:test-${randomUUID()}`, now: new Date(), overExisting: "converge", decidedBy: "person",
      });
    });
    await drain();
  };
  const retro = () => screenerCorrespondentRetroPass(bindDb(db, { account: accountId }) as unknown as Tx, { accountId });
  return {
    me, tag, cfg, accountId, mailboxId, deliver, drain, row, ruleOf, contactOf, decide, retro, interceptEvidence,
    interceptCommitEvidence, fenceApp, holds: () => holds,
  };
}

type World = Awaited<ReturnType<typeof world>>;

/** The Cosmiq conversation: Xenia writes to the person and three people, from two domains. */
function cosmiq(w: World) {
  const people = {
    xenia: `xenia-${w.tag}@cosmiq.test`,
    diana: `diana-${w.tag}@achermann.test`,
    martina: `martina-${w.tag}@franck.test`,
    gerrit: `gerrit-${w.tag}@achermann.test`,
  };
  const first: Letter = {
    id: `first-${w.tag}@cosmiq.test`, from: people.xenia, to: [w.me],
    cc: [people.diana, people.martina, people.gerrit], subject: "Cosmiq Universe",
  };
  const reply = (who: keyof typeof people, extra: Partial<Letter> = {}): Letter => ({
    id: `${who}-${randomUUID().slice(0, 8)}@reply.test`, from: people[who], to: [people.xenia],
    cc: [w.me], subject: "Re: Cosmiq Universe", inReplyTo: first.id, references: [first.id], ...extra,
  });
  return { people, first, reply };
}

/** A letter that poses as a company and presses for a bill. */
const BILLING_CLAIM = { fromName: "PostFinance Billing", subject: "Final reminder: Your payment method expired" };

/** A world whose Cosmiq conversation the person accepted by screening Xenia in. */
async function accepted(options?: Parameters<typeof world>[0]) {
  const w = await world(options);
  const c = cosmiq(w);
  await w.deliver(c.first);
  expect((await w.row(c.first.id)).desired, "the first letter waits for the person").toBe("ohmail/Screener");
  await w.decide(c.people.xenia, "yes");
  expect((await w.row(c.first.id)).desired, "the person accepted it into the Ohbox").toBe("INBOX");
  return { w, c };
}

/** Take back the acceptance that let the conversation in: Xenia's rule goes. */
async function takeBack(w: World, xenia: string): Promise<void> {
  const rule = await w.ruleOf(xenia);
  await db.transaction(async (tx) => { await deleteRulesById(tx as unknown as Tx, w.accountId, [rule!.id]); });
}

async function adviseSpam(w: World, letter: Letter, senderReason = "none"): Promise<string> {
  return storeScreenerSuggestion(db, {
    accountId: w.accountId, messageId: (await w.row(letter.id)).id,
    destination: "ohmail/Quarantine", confidence: 0.99, rationale: "", spam: true, senderReason,
  });
}

async function expectReheld(w: World, address: string, reply: Letter, holdsBefore: number, inbox = w) {
  const stored = await inbox.row(reply.id);
  expect(stored.desired).toBe("ohmail/Screener");
  expect(stored.unread).toBe(true);
  expect(await w.contactOf(address)).toBeNull();
  expect(w.holds()).toBe(holdsBefore + 1);
  const audits = await db.select({ action: auditLog.action, payload: auditLog.payload }).from(auditLog)
    .where(eq(auditLog.accountId, w.accountId));
  expect(audits.filter((a) => a.action === "screener.thread_admitted" && a.payload?.messageId === stored.id)).toHaveLength(1);
  expect(audits.filter((a) => a.action === "screener.thread_admission_undone"
    && Array.isArray(a.payload?.messageIds) && a.payload.messageIds.includes(stored.id))).toHaveLength(1);
}

function act(w: World) {
  return screenerAutoActPass(bindDb(db, { account: w.accountId }) as unknown as Tx, {
    accountId: w.accountId, consent: { stillGiven: async () => true },
  });
}

describe.skipIf(!PG_UP || !GM_UP)("replies in a conversation the person accepted (worker cycle, Postgres, IMAP)", () => {
  describe("a newcomer continuing an accepted exchange", () => {
    const subject = "Autumn workshop";
    const body = "I have reserved the upstairs room for the pottery workshop on Thursday.";
    const root = Buffer.alloc(22, 1);
    const index = (bytes: Buffer) => "Thread-Index: " + bytes.toString("base64");
    const child = index(Buffer.concat([root, Buffer.alloc(5, 2)]));

    async function exchange() {
      const w = await world();
      const first: Letter = {
        id: `workshop-${w.tag}@ceramics.test`, from: `mira-${w.tag}@ceramics.test`, to: [w.me],
        subject, body, headers: [index(root)],
      };
      await w.deliver(first);
      await w.decide(first.from, "yes");
      const original = await w.row(first.id);
      expect(original.desired).toBe("INBOX");
      const reply: Letter = {
        id: `reply-${w.tag}@craft.test`, from: `nora-${w.tag}@craft.test`, to: [w.me],
        subject: "AW: " + subject, references: [first.id],
      };
      return { w, first, reply, threadId: original.threadId };
    }

    it("follows References across mailboxes without accepting unrelated mail", async () => {
      const { w, reply, threadId } = await exchange();
      const second = await world({ accountId: w.accountId });
      await second.deliver({ ...reply, to: [second.me] });
      expect(await second.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
      await second.retro();
      expect(await second.ruleOf(reply.from)).toBeNull();
      expect(await second.contactOf(reply.from)).toBeNull();
      const other = { ...reply, id: `other-${w.tag}@craft.test`, to: [second.me], references: [] };
      await second.deliver(other);
      expect((await second.row(other.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("follows only a child Outlook Thread-Index under an AW subject", async () => {
      const { w, reply, threadId } = await exchange();
      const stranger = { ...reply, id: `guess-${w.tag}@craft.test`, references: [],
        headers: [index(Buffer.alloc(27, 3))] };
      await w.deliver(stranger, { ...reply, references: [], headers: [child] });
      expect((await w.row(stranger.id)).desired).toBe("ohmail/Screener");
      expect(await w.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
      const follow = { ...reply, id: `follow-${w.tag}@craft.test`, references: [reply.id] };
      await w.deliver(follow);
      expect(await w.row(follow.id)).toMatchObject({ desired: "INBOX", threadId });
    }, 180_000);

    it("recognizes a reply with the mailbox in Cc", async () => {
      const { w, first, reply, threadId } = await exchange();
      await w.deliver({ ...reply, to: [first.from], cc: [w.me], references: [], inReplyTo: first.id });
      expect(await w.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
    }, 180_000);

    it("admits a colleague on the mailbox domain only in the referenced conversation", async () => {
      const { w, first, reply, threadId } = await exchange();
      const colleague = { ...reply, from: `liv-${w.tag}@${domainOf(w.me)}`, cc: [first.from] };
      const guess = { ...colleague, id: `guess-${w.tag}@craft.test`, references: [] };
      await w.deliver(guess, colleague);
      expect((await w.row(guess.id)).desired).toBe("ohmail/Screener");
      expect(await w.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
    }, 180_000);

    it.each(["quote", "index"])("holds a copied Outlook %s without the mailbox in To or Cc", async (evidence) => {
      const { w, first, reply } = await exchange();
      await w.deliver({
        ...reply, to: [first.from], references: [],
        ...(evidence === "index" ? { headers: [child] } : {
          body: [`Von: Mira <${first.from}>`, `An: ${w.me}`, `Betreff: ${subject}`, "", body].join("\r\n"),
        }),
      });
      expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("returns a continuation to the Screener when the accepted letter is quarantined", async () => {
      const { w, first, reply, threadId } = await exchange();
      await w.deliver(reply);
      await w.retro();
      expect(await w.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
      expect(await w.ruleOf(reply.from)).toBeNull();
      expect(await w.contactOf(reply.from)).toBeNull();
      const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
        now: () => new Date(), requestId: w.tag };
      await new MessageService().move(ctx, (await w.row(first.id)).id, { folder: "ohmail/Quarantine" });
      expect((await w.row(first.id)).desired).toBe("ohmail/Quarantine");
      expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("checks a quoted Outlook original against the received words when References were rewritten", async () => {
      const { w, first, reply, threadId } = await exchange();
      const quote = ["See you there.", "", `Von: Mira <${first.from}>`, "Gesendet: Montag, 7. Dezember 2026",
        `An: ${w.me}`, `Betreff: ${subject}`, ""].join("\r\n") + "\r\n";
      const next = { ...reply, subject: "AW: WG: Re: " + subject, references: [`changed-${w.tag}@craft.test`] };
      const fake = { ...next, id: `fake-${w.tag}@craft.test`, body: quote + "Invented text." };
      await w.deliver(fake, { ...next, body: quote + body });
      expect((await w.row(fake.id)).desired).toBe("ohmail/Screener");
      expect(await w.row(reply.id)).toMatchObject({ desired: "INBOX", threadId });
    }, 180_000);
  });

  it("three newcomers from two domains reach the conversation in the Ohbox, unread, each an accepted sender of their own", async () => {
    const { w, c } = await accepted();
    const replies = [c.reply("diana"), c.reply("martina"), c.reply("gerrit")];
    await w.deliver(...replies);
    const thread = (await w.row(c.first.id)).threadId;
    for (const r of replies) {
      const got = await w.row(r.id);
      expect(got.desired, `${r.from} is in the Ohbox`).toBe("INBOX");
      expect(got.threadId, `${r.from} joins the conversation`).toBe(thread);
      expect(got.unread, `${r.from} is unread`).toBe(true);
    }
    await w.retro();
    for (const who of ["diana", "martina", "gerrit"] as const) {
      const rule = await w.ruleOf(c.people[who]);
      expect(rule, `${who} has a rule of their own`).toMatchObject({ kind: "sender", destination: "INBOX", admittedThreadId: thread });
      expect(await w.contactOf(c.people[who]), `${who} is a taught contact`).toMatchObject({ source: "thread_admission" });
    }
    expect(await w.ruleOf("achermann.test"), "never a domain rule").toBeNull();
  }, 180_000);

  it("changing one participant leaves the others, and taking back the acceptance re-holds the rest", async () => {
    const { w, c } = await accepted();
    const replies = { diana: c.reply("diana"), martina: c.reply("martina"), gerrit: c.reply("gerrit") };
    await w.deliver(...Object.values(replies));
    await w.retro();
    const before = { martina: await w.ruleOf(c.people.martina), gerrit: await w.ruleOf(c.people.gerrit) };

    await w.decide(c.people.diana, "no");
    expect((await w.ruleOf(c.people.diana))?.destination, "Diana is screened out").toBe("ohmail/Quarantine");
    expect(await w.ruleOf(c.people.martina), "Martina's rule is untouched").toEqual(before.martina);
    expect(await w.ruleOf(c.people.gerrit), "Gerrit's rule is untouched").toEqual(before.gerrit);
    expect((await w.row(replies.martina.id)).desired).toBe("INBOX");

    await takeBack(w, c.people.xenia);
    await w.retro();
    for (const who of ["martina", "gerrit"] as const) {
      expect(await w.ruleOf(c.people[who]), `${who}'s rule goes with the acceptance`).toBeNull();
      expect(await w.contactOf(c.people[who]), `${who}'s contact goes with it`).toBeNull();
      expect((await w.row(replies[who].id)).desired, `${who} waits in the Screener again`).toBe("ohmail/Screener");
    }
    expect((await w.ruleOf(c.people.diana))?.destination, "Diana keeps what the person chose").toBe("ohmail/Quarantine");
  }, 180_000);

  it("taking back the acceptance before any rule was written re-holds the replies and removes their contacts", async () => {
    const { w, c } = await accepted();
    const replies = { diana: c.reply("diana"), martina: c.reply("martina") };
    await w.deliver(...Object.values(replies));
    expect((await w.row(replies.diana.id)).desired, "the gate let Diana in").toBe("INBOX");
    expect(await w.contactOf(c.people.diana), "the gate made her a contact").not.toBeNull();
    await takeBack(w, c.people.xenia);
    await w.retro();
    for (const who of ["diana", "martina"] as const) {
      expect(await w.ruleOf(c.people[who]), `${who} gets no rule`).toBeNull();
      expect(await w.contactOf(c.people[who]), `${who}'s contact goes`).toBeNull();
      expect((await w.row(replies[who].id)).desired, `${who} waits in the Screener again`).toBe("ohmail/Screener");
    }
  }, 180_000);

  it("a note the person wrote keeps the contact, while the rule goes and the reply waits again", async () => {
    const { w, c } = await accepted();
    const reply = c.reply("martina");
    await w.deliver(reply);
    await w.retro();
    const contact = await w.contactOf(c.people.martina);
    await db.insert(contactNotes).values({ accountId: w.accountId, contactId: contact!.id, body: "Met at the planetarium." });
    await takeBack(w, c.people.xenia);
    await w.retro();
    // A note is about the person, not a decision about the rule this arm wrote.
    expect(await w.contactOf(c.people.martina), "the noted contact stays").not.toBeNull();
    expect(await w.ruleOf(c.people.martina), "the rule goes with the acceptance").toBeNull();
    expect((await w.row(reply.id)).desired, "the reply waits in the Screener again").toBe("ohmail/Screener");
  }, 180_000);

  it("an accepted letter behind many newer letters of the conversation still accepts the people it named", async () => {
    const { w, c } = await accepted();
    const reply = c.reply("diana");
    await w.deliver(reply);
    const first = await w.row(c.first.id);
    // Sixty newer letters of the conversation from somebody nobody accepted.
    const later = Date.now() + 60_000;
    for (let n = 0; n < 60; n++) {
      await db.insert(messages).values({
        accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: `later-${n}`, dedupKey: `later:${w.tag}:${n}`,
        subject: "Re: Cosmiq Universe", fromAddress: `chatter-${w.tag}@elsewhere.test`,
        messageIdHeader: `later-${n}-${w.tag}@elsewhere.test`, threadId: first.threadId,
        nativeLocator: { folder: "ohmail/Screener", ref: `9:${900 + n}` }, createdAt: new Date(later + n),
      });
    }
    await w.retro();
    expect((await w.ruleOf(c.people.diana))?.admittedThreadId, "Diana is an accepted sender").toBe(first.threadId);
    expect((await w.row(reply.id)).desired, "and her reply stays in the Ohbox").toBe("INBOX");
  }, 180_000);

  it("a rule the person wrote since, matching a held reply's own text, keeps it held", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana", { body: "Two planetarium tickets left, grab them now.", headers: ["X-Campaign: cosmiq"] });
    await w.deliver(c.first, reply);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    // A header rule narrowed by the text: only the letter's own headers and body can match it.
    await db.insert(rules).values({
      accountId: w.accountId, kind: "header", match: "x-campaign", destination: "ohmail/Quarantine",
      bodyContains: "planetarium tickets", provenance: "manual",
    });
    await w.decide(c.people.xenia, "yes");
    await w.retro();
    expect((await w.row(reply.id)).desired, "the retro does not move it past the rule").toBe("ohmail/Screener");
    expect(await w.ruleOf(c.people.diana), "and writes no rule for her").toBeNull();
  }, 180_000);

  it("CONTROL: with no such rule the same held reply moves", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana", { body: "Two planetarium tickets left, grab them now.", headers: ["X-Campaign: cosmiq"] });
    await w.deliver(c.first, reply);
    await w.decide(c.people.xenia, "yes");
    await w.retro();
    expect((await w.row(reply.id)).desired).toBe("INBOX");
  }, 180_000);

  it("a consent taken back between the gate's read and the commit admits nobody", async () => {
    const { w, c } = await accepted();
    const reply = c.reply("diana");
    let reads = 0;
    // The plan reads the evidence; the acceptance goes before the commit reads it again.
    w.interceptEvidence(async () => {
      if (++reads === 1) await takeBack(w, c.people.xenia);
    });
    const heldBefore = w.holds();
    await w.deliver(reply);
    expect(reads, "the commit read it again").toBeGreaterThanOrEqual(1);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect(await w.contactOf(c.people.diana), "nothing is taught").toBeNull();
    expect(w.holds(), "the hold the commit made is told to the scheduler").toBeGreaterThan(heldBefore);
  }, 180_000);

  it("withdrawal after the fenced read re-holds the reply in the same cycle (two sessions)", async () => {
    const { w, c } = await accepted({ fenced: true });
    const xenia = (await w.ruleOf(c.people.xenia))!;
    const removalUrl = new URL(DB_URL);
    removalUrl.searchParams.set("lock_timeout", "700ms");
    const remover = makeOwnedDb(removalUrl.toString());
    closers.push(() => remover.close());
    let removed = false;
    w.interceptCommitEvidence(async () => {
      if (removed) return;
      await new RulesService().remove({
        db: dbFor(remover.db, w.accountId), accountId: w.accountId, userId: null,
        now: () => new Date(), requestId: w.tag,
      }, xenia.id);
      removed = true;
    });
    const reply = c.reply("diana");
    const before = w.holds();
    await w.deliver(reply);
    expect(removed).toBe(true);
    await expectReheld(w, c.people.diana, reply, before);
  }, 180_000);

  it("advice about another letter never files a reply the conversation lets in", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    const other: Letter = { id: `other-${w.tag}@reply.test`, from: c.people.diana, to: [w.me], subject: "Win a prize" };
    await w.deliver(c.first, reply, other);
    await w.decide(c.people.xenia, "yes");
    const otherRow = await w.row(other.id);
    // Standing Spam advice on Diana's other letter, the one the act reads for her.
    await storeScreenerSuggestion(db, {
      accountId: w.accountId, messageId: otherRow.id, destination: "ohmail/Quarantine", confidence: 0.99,
      rationale: "", spam: true, senderReason: "none",
    });
    await screenerAutoActPass(bindDb(db, { account: w.accountId }) as unknown as Tx, {
      accountId: w.accountId, consent: { stillGiven: async () => true },
    });
    expect((await w.row(reply.id)).desired, "the reply is not filed with her other letter").toBe("ohmail/Screener");
    expect((await w.ruleOf(c.people.diana))?.destination, "no standing rule screens her out").not.toBe("ohmail/Quarantine");
    await w.retro();
    expect((await w.row(reply.id)).desired, "and the retro lets it in").toBe("INBOX");
  }, 180_000);

  it("an older held reply protects itself from advice about a newer unrelated letter", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    const unrelated = Array.from({ length: 22 }, (_, i) =>
      c.reply("diana", { subject: `Offer ${i}`, inReplyTo: undefined, references: undefined }));
    await w.deliver(c.first, reply, ...unrelated);
    await w.decide(c.people.xenia, "yes");
    const replyRow = await w.row(reply.id);
    await db.update(messages).set({ date: new Date(Date.UTC(2026, 11, 1)) }).where(eq(messages.id, replyRow.id));
    const advised = unrelated.at(-1)!;
    await adviseSpam(w, advised);

    await act(w);

    expect((await w.row(advised.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    await w.retro();
    expect((await w.row(reply.id)).desired).toBe("INBOX");
  }, 180_000);

  it("files every independently advised letter and leaves the eligible reply for retro", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    const unrelated = ["First offer", "Second offer", "Unadvised"].map((subject) =>
      c.reply("diana", { subject, inReplyTo: undefined, references: undefined }));
    await w.deliver(c.first, reply, ...unrelated);
    await w.decide(c.people.xenia, "yes");
    await adviseSpam(w, unrelated[0]!);
    await adviseSpam(w, unrelated[1]!);
    await adviseSpam(w, reply);
    await act(w);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    await w.retro();
    for (let i = 0; i < 3; i++) await act(w);

    expect((await w.row(reply.id)).desired).toBe("INBOX");
    expect((await w.row(unrelated[0]!.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.row(unrelated[1]!.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.row(unrelated[2]!.id)).desired).toBe("ohmail/Screener");
  }, 180_000);

  it("files independent advice after retro has already admitted the sender", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    const unrelated = ["First offer", "Second offer", "Unadvised"].map((subject) =>
      c.reply("diana", { subject, inReplyTo: undefined, references: undefined }));
    await w.deliver(c.first, reply, ...unrelated);
    await w.decide(c.people.xenia, "yes");
    await adviseSpam(w, unrelated[0]!);
    await adviseSpam(w, unrelated[1]!);
    await adviseSpam(w, reply);

    await w.retro();
    expect((await w.ruleOf(c.people.diana))?.admittedThreadId).toBe((await w.row(reply.id)).threadId);
    const filed = await screenerAutoActPass(bindDb(db, { account: w.accountId }) as unknown as Tx, {
      accountId: w.accountId, limit: 1, consent: { stillGiven: async () => true },
    });
    expect(filed.crowdDenies).toBe(2);

    expect((await w.row(reply.id)).desired).toBe("INBOX");
    expect((await w.row(unrelated[0]!.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.row(unrelated[1]!.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.row(unrelated[2]!.id)).desired).toBe("ohmail/Screener");
    expect((await w.ruleOf(c.people.diana))?.destination).toBe("INBOX");
  }, 180_000);

  it("consent and phishing: both automatic acts protect a reply while urgent billing advice files on its own", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    // Letters of their own: inside the accepted conversation a claim waits, as the next case says.
    const impersonation = c.reply("diana", { ...BILLING_CLAIM, inReplyTo: undefined, references: undefined });
    const automaticClaim = { ...impersonation, id: c.reply("diana").id };
    await w.deliver(c.first, reply, impersonation, automaticClaim);
    await w.decide(c.people.xenia, "yes");
    await adviseSpam(w, reply);

    await act(w);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");

    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    // Nothing is filed as an impersonation while a mailbox's first import still runs.
    await db.update(mailboxes).set({ initialImportCompletedAt: new Date() }).where(eq(mailboxes.id, w.mailboxId));
    await screenerImpersonationPass(scoped, {
      accountId: w.accountId, mailboxIds: [w.mailboxId], lettersPerRun: 1,
    });
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    const claims = await Promise.all([impersonation, automaticClaim].map(async (letter) => ({
      letter, desired: (await w.row(letter.id)).desired,
    })));
    expect(claims.map((claim) => claim.desired).sort()).toEqual(["ohmail/Quarantine", "ohmail/Screener"]);
    const waiting = claims.find((claim) => claim.desired === "ohmail/Screener")!.letter;

    await w.retro();
    await adviseSpam(w, waiting, "impersonation");
    await act(w);

    expect((await w.row(reply.id)).desired).toBe("INBOX");
    expect((await w.row(waiting.id)).desired).toBe("ohmail/Quarantine");
    expect((await w.ruleOf(c.people.diana))?.destination).toBe("INBOX");
  }, 180_000);

  it("consent and phishing: a claim inside an accepted conversation waits, the same claim on its own is filed", async () => {
    const { w, c } = await accepted();
    const inside = c.reply("diana", BILLING_CLAIM);
    const alone = c.reply("diana", { ...BILLING_CLAIM, inReplyTo: undefined, references: undefined });
    await w.deliver(inside, alone);
    await db.update(mailboxes).set({ initialImportCompletedAt: new Date() }).where(eq(mailboxes.id, w.mailboxId));

    const pass = await screenerImpersonationPass(bindDb(db, { account: w.accountId }) as unknown as Tx, {
      accountId: w.accountId, mailboxIds: [w.mailboxId],
    });
    expect(pass).toMatchObject({ filed: 1, kept: { conversation: 1 }, failed: 0 });
    expect((await w.row(inside.id)).desired).toBe("ohmail/Screener");
    expect((await w.row(alone.id)).desired).toBe("ohmail/Quarantine");
  }, 180_000);

  it("consent and phishing: advisory billing replies wait at ingest and retro even with a thread rule", async () => {
    const w = await world();
    const c = cosmiq(w);
    const advisory = {
      fromName: "Orchidvale Billing", subject: "Final reminder: Your payment method expired",
    };
    const older = c.reply("diana", advisory);
    await w.deliver(c.first, older);
    await w.decide(c.people.xenia, "yes");
    const plain = c.reply("diana");
    const newClaim = c.reply("diana", advisory);
    await w.deliver(plain, newClaim);
    await w.retro();
    expect((await w.row(plain.id)).desired).toBe("INBOX");
    expect((await w.row(older.id)).desired).toBe("ohmail/Screener");
    expect((await w.row(newClaim.id)).desired).toBe("ohmail/Screener");

    const routedByThreadRule = c.reply("diana", advisory);
    await w.deliver(routedByThreadRule);
    expect((await w.row(routedByThreadRule.id)).desired).toBe("ohmail/Screener");
    const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
      now: () => new Date(), requestId: w.tag };
    const waiting = await new ScreenerService({}).list(ctx, {});
    expect(waiting.items.some((item) => item.sender.address === c.people.diana)).toBe(true);
  }, 180_000);

  it("consent and phishing: an advisory reply stays held before the admission is promoted", async () => {
    const { w, c } = await accepted();
    const plain = c.reply("diana");
    await w.deliver(plain);
    expect((await w.row(plain.id)).desired).toBe("INBOX");
    expect(await w.ruleOf(c.people.diana)).toBeNull();

    const advisory = c.reply("diana", {
      fromName: "Orchidvale Billing", subject: "Final reminder: Your payment method expired",
    });
    await w.deliver(advisory);
    expect((await w.row(advisory.id)).desired).toBe("ohmail/Screener");
  }, 180_000);

  it.each(["service filing", "provider filing"])(
    "keeps advisory replies in Waiting after %s of the reply that taught the contact",
    async (filing) => {
      const { w, c } = await accepted({ fenced: true });
      const plain = c.reply("diana");
      const advisory = () => c.reply("diana", {
        fromName: "Orchidvale Billing", subject: "Final reminder: Your payment method expired",
      });
      await w.deliver(plain);
      const admitted = await w.row(plain.id);
      expect(admitted.desired).toBe("INBOX");
      const contact = await w.contactOf(c.people.diana);
      expect(contact).not.toBeNull();
      expect(await w.ruleOf(c.people.diana)).toBeNull();
      const beforeFiling = advisory();
      await w.deliver(beforeFiling);
      expect((await w.row(beforeFiling.id)).desired).toBe("ohmail/Screener");

      const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
        now: () => new Date(), requestId: w.tag };
      if (filing === "service filing") {
        await new MessageService().move(ctx, admitted.id, { folder: "ohmail/Receipts" });
      } else {
        const raw = await rawClient(w.cfg);
        closers.push(() => raw.logout());
        const uid = Number(admitted.locator!.ref.split(":")[1]);
        const copy = await raw.getMailboxLock("INBOX");
        try { await raw.messageCopy([uid], "ohmail.Receipts", { uid: true }); }
        finally { copy.release(); }
        await w.drain();
        const inbox = await raw.getMailboxLock("INBOX");
        try { await raw.messageDelete([uid], { uid: true }); }
        finally { inbox.release(); }
        await w.drain();
      }

      expect((await w.row(plain.id)).desired).toBe("ohmail/Receipts");
      await w.retro();
      expect(await w.contactOf(c.people.diana)).toEqual(contact);
      expect(await w.ruleOf(c.people.diana)).toBeNull();
      const history = await db.select({ action: auditLog.action, payload: auditLog.payload }).from(auditLog)
        .where(eq(auditLog.accountId, w.accountId));
      expect(history.filter((event) => event.action === "screener.thread_admitted"
        && event.payload?.messageId === admitted.id)).toHaveLength(1);
      expect(history.some((event) => event.action === "screener.thread_admission_undone")).toBe(false);
      const afterFiling = advisory();
      await w.deliver(afterFiling);
      expect((await w.row(afterFiling.id)).desired).toBe("ohmail/Screener");
      const waiting = await new ScreenerService({}).list(ctx, {});
      expect(waiting.items.some((item) => item.sender.address === c.people.diana)).toBe(true);
    },
    180_000,
  );

  it("keeps the person's own acceptance when the contact was previously taught by a reply", async () => {
    const { w, c } = await accepted();
    const plain = c.reply("diana");
    await w.deliver(plain);
    expect((await w.row(plain.id)).desired).toBe("INBOX");
    await w.decide(c.people.diana, "yes");
    expect(await w.contactOf(c.people.diana)).toMatchObject({ source: "person" });
    await takeBack(w, c.people.diana);
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    const advisory = c.reply("diana", {
      fromName: "Orchidvale Billing", subject: "Final reminder: Your payment method expired",
    });
    await w.deliver(advisory);
    expect((await w.row(advisory.id)).desired).toBe("INBOX");
  }, 180_000);

  it("consent and phishing: a decided sender's older held reply keeps its evidence without more suggestions", async () => {
    const w = await world();
    const c = cosmiq(w);
    const older = c.reply("diana");
    await w.deliver(c.first, older);
    const adviceId = await adviseSpam(w, older);
    const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
      now: () => new Date(), requestId: w.tag };
    const sync = new SyncService();
    const filter = { types: ["screener_suggestion" as const] };
    const before = await sync.getChanges(ctx, filter);
    expect(before.changes.creates).toContainEqual(expect.objectContaining({ id: adviceId }));

    await w.decide(c.people.xenia, "yes");
    const newer = c.reply("diana");
    await w.deliver(newer);
    expect((await w.row(newer.id)).desired).toBe("INBOX");
    const classify = vi.fn(async () => { throw new Error("A decided sender needs no new suggestion"); });
    const service = new ScreenerService({ classifier: { classify } });
    expect((await service.suggest(ctx, { senders: [c.people.diana] })).suggestions).toHaveLength(0);
    expect(classify).not.toHaveBeenCalled();
    // A fresh replay projects the original suggestion change using the sender's current decision.
    const { changes } = await sync.getChanges(ctx, filter);
    const adviceChanges = [...changes.creates, ...changes.updates, ...changes.moves, ...changes.deletes]
      .filter(({ id }) => id === adviceId);
    expect(adviceChanges.map(({ op }) => op)).toEqual(["delete"]);

    await w.retro();
    expect((await w.ruleOf(c.people.diana))?.admittedThreadId).toBe((await w.row(older.id)).threadId);
    expect((await w.row(older.id)).desired).toBe("INBOX");
  }, 180_000);

  it("the rule retro page and fenced ingest both commit when they need the same conversation", async () => {
    const { w, c } = await accepted({ fenced: true });
    const sibling = c.reply("xenia");
    await w.deliver(sibling);
    const siblingRow = await w.row(sibling.id);
    expect(siblingRow.threadId).toBe((await w.row(c.first.id)).threadId);
    await db.update(folderState).set({ desiredFolder: "ohmail/Screener" }).where(eq(folderState.messageId, siblingRow.id));
    const accepting = (await w.ruleOf(c.people.xenia))!;
    await db.update(rules).set({ retroRequestedAt: new Date(), retroDoneAt: null }).where(eq(rules.id, accepting.id));

    const url = new URL(DB_URL);
    const app = `thread-retro-${w.tag}`;
    url.searchParams.set("application_name", app);
    const runner = makeOwnedDb(url.toString());
    closers.push(() => runner.close());
    const waitOnLock = (applicationName: string) => expect.poll(async () => {
      const rows = await db.execute(sql`select 1 from pg_stat_activity
        where application_name = ${applicationName} and wait_event_type = 'Lock'`);
      return rows.length;
    }, { timeout: 10_000 }).toBe(1);

    const reply = c.reply("diana");
    const { retro } = await db.transaction(async (holder) => {
      await holder.select({ id: rules.id }).from(rules).where(eq(rules.id, accepting.id)).for("update");
      const retro = ruleRetroPass(bindDb(runner.db, { account: w.accountId }) as unknown as Tx, {
        accountId: w.accountId, trustedAuthservIdsFor: async () => new Set([AUTHSERV]),
      });
      void retro.catch(() => undefined);
      await waitOnLock(app);
      // Ingest can finish while retro is still queued on the rule row.
      await w.deliver(reply);
      expect((await w.row(reply.id)).desired).toBe("INBOX");
      return { retro };
    });
    const codes = (await Promise.allSettled([Promise.resolve(), retro])).map((outcome) =>
      outcome.status === "fulfilled" ? "committed" : outcome.reason?.code ?? outcome.reason?.cause?.code ?? outcome.reason?.name);
    expect(codes, "the ingest and rule retro page both committed").toEqual(["committed", "committed"]);
    expect((await w.row(reply.id)).desired).toBe("INBOX");
    expect((await w.row(sibling.id)).desired).toBe("INBOX");
  }, 180_000);

  it.each([true, false])("provider filing of the citation re-holds the reply (during ingest=%s)", async (duringIngest) => {
    const { w, c } = await accepted({ fenced: true });
    const incoming = await world({ fenced: true, accountId: w.accountId, lockTimeout: "700ms" });
    const first = await w.row(c.first.id);
    const uid = Number(first.locator!.ref.split(":")[1]);
    const raw = await rawClient(w.cfg);
    closers.push(() => raw.logout());
    const copy = await raw.getMailboxLock("INBOX");
    try { await raw.messageCopy([uid], "ohmail.Receipts", { uid: true }); }
    finally { copy.release(); }
    await w.drain();
    expect((await w.row(c.first.id)).desired).toBe("INBOX");
    expect((await db.select().from(messageInstances).where(eq(messageInstances.messageId, first.id))).length).toBe(2);

    const withdraw = async () => {
      const inbox = await raw.getMailboxLock("INBOX");
      try { await raw.messageDelete([uid], { uid: true }); }
      finally { inbox.release(); }
      await w.drain();
      expect((await w.row(c.first.id)).desired).toBe("ohmail/Receipts");
    };
    const reply = c.reply("diana");
    const holdsBefore = (duringIngest ? incoming : w).holds();
    if (duringIngest) incoming.interceptCommitEvidence(withdraw);
    await incoming.deliver(reply);
    if (!duringIngest) {
      expect((await incoming.row(reply.id)).desired).toBe("INBOX");
      await withdraw();
    }
    await expectReheld(duringIngest ? incoming : w, c.people.diana, reply, holdsBefore, incoming);
  }, 180_000);

  it.each(["filing", "rule removal"])("the public %s sweep undoes an admission already committed", async (withdrawal) => {
    const { w, c } = await accepted({ fenced: true });
    const incoming = await world({ fenced: true, accountId: w.accountId, lockTimeout: "700ms" });
    const reply = c.reply("diana");
    await incoming.deliver(reply);
    expect((await incoming.row(reply.id)).desired).toBe("INBOX");
    const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
      now: () => new Date(), requestId: w.tag };
    if (withdrawal === "filing") {
      await new MessageService().move(ctx, (await w.row(c.first.id)).id, { folder: "ohmail/Receipts" });
    } else {
      await new RulesService().remove(ctx, (await w.ruleOf(c.people.xenia))!.id);
    }
    expect((await incoming.row(reply.id)).desired).toBe("ohmail/Screener");
    expect(await incoming.contactOf(c.people.diana)).toBeNull();
  }, 180_000);

  it("promotes a later eligible author past a full page covered by a domain rule", async () => {
    const { w, c } = await accepted({ fenced: true });
    const reply = c.reply("martina");
    await w.deliver(reply);
    const admitted = await w.row(reply.id);
    expect(admitted.desired).toBe("INBOX");
    expect(await w.ruleOf(c.people.martina)).toBeNull();

    await db.insert(rules).values({
      accountId: w.accountId, kind: "domain", match: domainOf(c.people.diana), destination: "INBOX",
      provenance: "manual", enabled: true,
    });
    const blockers = Array.from({ length: 200 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${w.tag}${(i + 1).toString(16).padStart(4, "0")}`,
      accountId: w.accountId, mailboxId: w.mailboxId, threadId: admitted.threadId,
      fromAddress: c.people.diana, subject: "Earlier reply",
      bodyHash: `blocked-${i}`, dedupKey: `blocked-${i}`,
      nativeLocator: { folder: "INBOX", ref: `9:${2000 + i}` },
    }));
    expect(blockers.at(-1)!.id < admitted.id).toBe(true);
    await db.insert(messages).values(blockers);
    await db.insert(folderState).values(blockers.map(({ id }) => ({
      accountId: w.accountId, messageId: id, admissionThreadId: admitted.threadId,
      desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us",
    })));
    await db.insert(auditLog).values(blockers.map(({ id }) => ({
      accountId: w.accountId, action: "screener.thread_admitted",
      payload: { messageId: id, threadId: admitted.threadId, contactCreated: false },
    })));

    for (let pass = 0; pass < 4; pass++) await w.retro();
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    expect((await w.ruleOf(c.people.martina))?.admittedThreadId).toBe(admitted.threadId);
    const following = c.reply("martina", { subject: "A separate conversation", inReplyTo: undefined, references: undefined });
    await w.deliver(following);
    expect((await w.row(following.id)).desired).toBe("INBOX");

    const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
      now: () => new Date(), requestId: w.tag };
    await new RulesService().remove(ctx, (await w.ruleOf(c.people.xenia))!.id);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect((await w.row(following.id)).desired).toBe("ohmail/Screener");
    expect(await w.contactOf(c.people.martina)).toBeNull();
  }, 180_000);

  it("a rule withdrawal finds an admission behind newer unrelated history", async () => {
    const { w, c } = await accepted({ fenced: true });
    const reply = c.reply("diana");
    await w.deliver(reply);
    expect((await w.row(reply.id)).desired).toBe("INBOX");
    expect(await w.contactOf(c.people.diana)).not.toBeNull();
    expect(await w.ruleOf(c.people.diana)).toBeNull();

    await db.execute(sql`insert into audit_log (account_id, action, payload, created_at)
      select ${w.accountId}, 'screener.thread_admission_undone',
        jsonb_build_object('threadId', gen_random_uuid(), 'messageIds', jsonb_build_array(gen_random_uuid())),
        now() + interval '1 minute'
      from generate_series(1, 1100)`);
    const ctx = { db: dbFor(owned.db, w.accountId), accountId: w.accountId, userId: null,
      now: () => new Date(), requestId: w.tag };
    await new RulesService().remove(ctx, (await w.ruleOf(c.people.xenia))!.id);
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect((await w.row(reply.id)).unread).toBe(true);
    expect(await w.contactOf(c.people.diana)).toBeNull();
  }, 180_000);

  it("undo keeps the rule and contact across capped batches and the next cycle drains the rest", async () => {
    const { w, c } = await accepted({ fenced: true });
    const reply = c.reply("diana");
    await w.deliver(reply);
    await w.retro();
    const admitted = await w.row(reply.id);
    const admissionRule = await w.ruleOf(c.people.diana);
    expect(admitted.desired).toBe("INBOX");
    expect(admissionRule?.admittedThreadId).toBe(admitted.threadId);
    expect(await w.contactOf(c.people.diana)).not.toBeNull();

    const later = Array.from({ length: 1004 }, (_, i) => ({
      id: randomUUID(), accountId: w.accountId, mailboxId: w.mailboxId,
      fromAddress: c.people.diana, subject: "Later letter", bodyHash: `later-${i}`, dedupKey: `later-${i}`,
      nativeLocator: { folder: "INBOX", ref: `9:${2000 + i}` },
    }));
    for (let at = 0; at < later.length; at += 200) {
      const batch = later.slice(at, at + 200);
      await db.insert(messages).values(batch);
      await db.insert(folderState).values(batch.map(({ id }) => ({
        accountId: w.accountId, messageId: id, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "us",
      })));
    }

    const placements = async () => {
      const rows = await db.select({ folder: folderState.desiredFolder })
        .from(folderState).innerJoin(messages, eq(messages.id, folderState.messageId))
        .where(and(eq(messages.accountId, w.accountId), eq(messages.fromAddress, c.people.diana)));
      return {
        held: rows.filter(({ folder }) => folder === "ohmail/Screener").length,
        ohbox: rows.filter(({ folder }) => folder === "INBOX").length,
      };
    };
    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    const undo = () => undoWithdrawnThreadAdmissions(scoped, w.accountId, { threadId: admitted.threadId! });
    await takeBack(w, c.people.xenia);
    await undo();
    expect(await placements()).toEqual({ held: 501, ohbox: 504 });
    expect(await w.ruleOf(c.people.diana)).toEqual(admissionRule);
    expect(await w.contactOf(c.people.diana)).not.toBeNull();

    await undo();
    expect(await placements()).toEqual({ held: 1002, ohbox: 3 });
    expect(await w.ruleOf(c.people.diana)).toEqual(admissionRule);
    expect(await w.contactOf(c.people.diana)).not.toBeNull();

    await w.retro();
    expect(await placements()).toEqual({ held: 1005, ohbox: 0 });
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    expect(await w.contactOf(c.people.diana)).toBeNull();
    const undos = await db.select({ payload: auditLog.payload }).from(auditLog)
      .where(and(eq(auditLog.accountId, w.accountId), eq(auditLog.action, "screener.thread_admission_undone")));
    expect(undos).toHaveLength(1);
    expect(undos[0]?.payload).toMatchObject({ contactRemoved: true, threadId: admitted.threadId });
    expect(await undo()).toBe(0);
  }, 180_000);

  it.each([false, true])("an arrival during the last undo batch is re-held (Undo sweep alone=%s)", async (undoAlone) => {
    const { w, c } = await accepted({ fenced: true });
    const incoming = await world({ fenced: true, accountId: w.accountId, lockTimeout: "700ms",
      skipAdmissionRecheck: undoAlone });
    const reply = c.reply("diana");
    await w.deliver(reply);
    await w.retro();
    const initial = await w.row(reply.id);
    const rule = await w.ruleOf(c.people.diana);
    expect(rule?.admittedThreadId).toBe(initial.threadId);
    const late = c.reply("diana", { subject: "A later conversation", inReplyTo: undefined, references: undefined });
    await takeBack(w, c.people.xenia);
    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    let delivered = false;
    const undone = await undoWithdrawnThreadAdmissions(scoped, w.accountId, {
      threadId: initial.threadId!,
      apply: (handle, accountId, admission, now) => undoThreadAdmission(handle, accountId, admission, now, {
        wroteTo: false,
        writePlacement: async (tx, row) => {
          if (!delivered) {
            delivered = true;
            await incoming.deliver(late);
            expect((await incoming.row(late.id)).desired).toBe(undoAlone ? "INBOX" : "ohmail/Screener");
          }
          await writePlacementIntent(tx, row, "ohmail/Screener", now);
        },
      }),
    });
    expect(undone).toBe(1);
    expect(delivered).toBe(true);
    expect(await w.ruleOf(c.people.diana)).toBeNull();
    expect(await w.contactOf(c.people.diana)).toBeNull();
    expect((await w.row(reply.id)).desired).toBe("ohmail/Screener");
    expect((await incoming.row(late.id)).desired).toBe("ohmail/Screener");
    const stored = await incoming.row(late.id);
    expect(stored.unread).toBe(true);
    await w.retro();
    expect(await undoWithdrawnThreadAdmissions(scoped, w.accountId, { threadId: initial.threadId! })).toBe(0);
    const audit = await db.select({ action: auditLog.action, payload: auditLog.payload })
      .from(auditLog).where(eq(auditLog.accountId, w.accountId));
    expect(audit.filter((a) => a.action === "screener.thread_rule_routed"
      && a.payload?.messageId === stored.id && a.payload.ruleId === rule?.id)).toHaveLength(1);
    expect(audit.filter((a) => a.action === "screener.thread_admission_undone"
      && Array.isArray(a.payload?.messageIds) && a.payload.messageIds.includes(stored.id))).toHaveLength(1);
  }, 180_000);

  it("an idle undo pass reads at most one page with 120 completed threads", async () => {
    const w = await world();
    await db.execute(sql`with history as materialized (
      select gen_random_uuid() as thread_id, gen_random_uuid() as message_id from generate_series(1, 120)
    )
    insert into audit_log (account_id, action, payload, created_at)
    select ${w.accountId}::uuid, 'screener.thread_admitted',
      jsonb_build_object('threadId', thread_id, 'messageId', message_id), now() - interval '2 minutes'
    from history
    union all
    select ${w.accountId}::uuid, 'screener.thread_admission_undone',
      jsonb_build_object('threadId', thread_id, 'messageIds', jsonb_build_array(message_id)),
      now() - interval '1 minute'
    from history`);
    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    let reads = 0;
    const observed = new Proxy(scoped, {
      get(target, key, receiver) {
        if (key !== "select" && key !== "selectDistinct") return Reflect.get(target, key, receiver);
        return (...args: unknown[]) => {
          const selection = Reflect.apply(target[key], target, args) as { from(table: unknown): unknown };
          return new Proxy(selection, {
            get(query, method, selectionReceiver) {
              if (method !== "from") return Reflect.get(query, method, selectionReceiver);
              return (table: unknown) => {
                reads++;
                return query.from(table);
              };
            },
          });
        };
      },
    });
    for (let i = 0; i < 2; i++) {
      reads = 0;
      expect(await screenerThreadAdmissionPass(observed, { accountId: w.accountId, page: 10 }))
        .toEqual({ ruled: 0, released: 0, undone: 0 });
      expect(reads).toBeLessThanOrEqual(10);
    }
  }, 180_000);

  it.each([false, true])("another mailbox's filing does not delay ingest (reply=%s)", async (isReply) => {
    const { w, c } = await accepted({ fenced: true });
    const incoming = await world({ fenced: true, accountId: w.accountId, lockTimeout: "350ms" });
    const letter = isReply ? c.reply("diana") : c.reply("diana", { inReplyTo: undefined, references: undefined });
    await db.transaction(async (writer) => {
      // The old account lock namespace and, for the reply case, the filing service's mailbox row.
      await writer.execute(sql`select pg_advisory_xact_lock(420727022, hashtext(${w.accountId}))`);
      if (isReply) await writer.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, w.mailboxId)).for("share");
      await incoming.deliver(letter);
      expect((await incoming.row(letter.id)).desired).toBe(isReply ? "INBOX" : "ohmail/Screener");
      expect((await incoming.row(letter.id)).unread).toBe(true);
    });
  }, 180_000);

  it("rule retro reads provider trust with every other worker-pool connection occupied", async () => {
    const { w, c } = await accepted({ fenced: true });
    const sibling = c.reply("xenia");
    await w.deliver(sibling);
    await db.update(folderState).set({ desiredFolder: "ohmail/Screener" }).where(eq(folderState.messageId, (await w.row(sibling.id)).id));
    await db.update(rules).set({ retroRequestedAt: new Date(), retroDoneAt: null }).where(eq(rules.id, (await w.ruleOf(c.people.xenia))!.id));

    const workerPool = makeOwnedDb(DB_URL);
    closers.push(() => workerPool.close());
    const occupied: Promise<unknown>[] = [];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    try {
      for (let i = 0; i < 4; i++) {
        let ready!: () => void;
        const started = new Promise<void>((resolve) => { ready = resolve; });
        occupied.push(workerPool.db.transaction(async (tx) => {
          await tx.execute(sql`select 1`);
          ready();
          await wait;
        }));
        await started;
      }
      const retro = ruleRetroPass(bindDb(workerPool.db, { account: w.accountId }) as unknown as Tx, {
        accountId: w.accountId, trustedAuthservIdsFor: async (connection) => {
          await connection.execute(sql`select 1`);
          return new Set([AUTHSERV]);
        },
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([retro, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("retro waited for a second pool connection")), 4_000);
        })]);
      } finally { clearTimeout(timer); }
      expect((await w.row(sibling.id)).desired).toBe("INBOX");
    } finally {
      release();
      await Promise.all(occupied);
    }
  }, 180_000);

  it("a held reply a person's rule claims is no evidence for the advice, and its sibling still is", async () => {
    const w = await world();
    const c = cosmiq(w);
    const claimed = c.reply("diana", { body: "Two planetarium tickets left, grab them now.", headers: ["X-Campaign: cosmiq"] });
    const plain = c.reply("diana", { headers: ["X-Campaign: cosmiq"] });
    await w.deliver(c.first, claimed, plain);
    await db.insert(rules).values({
      accountId: w.accountId, kind: "header", match: "x-campaign", destination: "ohmail/Quarantine",
      bodyContains: "planetarium tickets", provenance: "manual",
    });
    await w.decide(c.people.xenia, "yes");
    const ids = [(await w.row(claimed.id)).id, (await w.row(plain.id)).id];
    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    const evidence = await heldLettersReplyingIntoAccepted(
      scoped, w.accountId, ids, await makeDrizzleRepo(scoped).listRules(w.accountId),
    );
    expect(evidence.has(ids[0]!), "the claimed reply is none").toBe(false);
    expect(evidence.has(ids[1]!), "its sibling is").toBe(true);
  }, 180_000);

  it("a conversation read stops at its bound: 500 letters admit, 501 refuse", async () => {
    const { w, c } = await accepted();
    const first = await w.row(c.first.id);
    const filler = async (n: number, from: number) => {
      const rows = Array.from({ length: n }, (_, k) => ({
        accountId: w.accountId, mailboxId: w.mailboxId, bodyHash: `fill-${from + k}`, dedupKey: `fill:${w.tag}:${from + k}`,
        subject: "Re: Cosmiq Universe", fromAddress: `chatter-${w.tag}@elsewhere.test`,
        messageIdHeader: `fill-${from + k}-${w.tag}@elsewhere.test`, threadId: first.threadId,
        nativeLocator: { folder: "ohmail/Screener", ref: `9:${2000 + from + k}` },
      }));
      for (let at = 0; at < rows.length; at += 200) await db.insert(messages).values(rows.slice(at, at + 200));
    };
    const scoped = bindDb(db, { account: w.accountId }) as unknown as Tx;
    const ask = () => conversationStillAccepts(scoped, w.accountId, first.threadId!, c.people.diana);
    await filler(499, 0); // with the first letter: 500
    expect(await ask(), "500 letters are read whole").toBe(true);
    await filler(1, 499);
    expect(await ask(), "past the bound the conversation accepts nobody").toBe(false);
  }, 180_000);


  it("the retro moves only a newcomer's letters of the conversation that pass, nothing else of theirs", async () => {
    const w = await world();
    const c = cosmiq(w);
    const reply = c.reply("diana");
    const elsewhere: Letter = { id: `other-${w.tag}@reply.test`, from: c.people.diana, to: [w.me], subject: "Something else" };
    const automatic = c.reply("diana", { headers: ["Auto-Submitted: auto-replied"], subject: "Out of office: Cosmiq Universe" });
    await w.deliver(c.first, reply, elsewhere, automatic);
    for (const l of [reply, elsewhere, automatic]) expect((await w.row(l.id)).desired, "held first").toBe("ohmail/Screener");
    await w.decide(c.people.xenia, "yes");
    await w.retro();
    expect((await w.row(reply.id)).desired, "her reply moved on its own").toBe("INBOX");
    expect((await w.ruleOf(c.people.diana))?.admittedThreadId).toBe((await w.row(c.first.id)).threadId);
    expect((await w.row(elsewhere.id)).desired, "her other letter stays where it waits").toBe("ohmail/Screener");
    expect((await w.row(automatic.id)).desired, "her automatic reply stays where it waits").toBe("ohmail/Screener");
  }, 180_000);

  describe("every refusal of the gate stands", () => {
    it("a newcomer who only names an accepted author in their own letter waits", async () => {
      const { w, c } = await accepted();
      const r: Letter = { ...c.reply("diana"), from: `kai-${w.tag}@elsewhere.test`, to: [w.me], cc: [c.people.xenia] };
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired, "and the retro agrees").toBe("ohmail/Screener");
    }, 180_000);

    it("a reply its provider did not authenticate waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { auth: null });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      expect(await w.contactOf(c.people.diana), "nothing is taught").toBeNull();
    }, 180_000);

    it("a reply signed by another domain than its From waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { auth: `Authentication-Results: ${AUTHSERV}; dkim=pass header.d=achermann-mail.test` });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("a reply that failed authentication waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { auth: `Authentication-Results: ${AUTHSERV}; dkim=fail header.d=achermann.test; dmarc=fail` });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      expect(await w.ruleOf(c.people.diana)).toBeNull();
    }, 180_000);

    it("a reply under a company's name it does not own waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { fromName: "PayPal Service" });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
      await w.retro();
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
    }, 180_000);

    it("a company's own address nothing confirmed waits", async () => {
      const w = await world();
      const c = cosmiq(w);
      await w.deliver({ ...c.first, cc: ["service@paypal.com"] });
      await w.decide(c.people.xenia, "yes");
      const r: Letter = { ...c.reply("diana"), from: "service@paypal.com", auth: null };
      await w.deliver(r);
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
      await w.retro();
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
    }, 180_000);

    it("a delivery report waits", async () => {
      const { w, c } = await accepted();
      // A person-shaped address: only the report's own shape holds it.
      const r = c.reply("diana", {
        subject: "Undelivered Mail Returned to Sender",
        contentType: 'multipart/report; report-type=delivery-status; boundary="b1"',
        body: ["--b1", "Content-Type: text/plain", "", "Could not be delivered.", "--b1--"].join("\r\n"),
      });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
      await w.retro();
      expect((await w.row(r.id)).desired).not.toBe("INBOX");
    }, 180_000);

    it("an automatic reply waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { headers: ["Auto-Submitted: auto-replied"] });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("list mail on the reply waits", async () => {
      const { w, c } = await accepted();
      const r = c.reply("diana", { headers: [`List-Id: <cosmiq.lists.achermann.test>`, `List-Post: <mailto:${c.people.diana}>`] });
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("bulk mail anywhere in the conversation keeps every newcomer out", async () => {
      const { w, c } = await accepted();
      const blast: Letter = {
        id: `blast-${w.tag}@cosmiq.test`, from: `news-${w.tag}@cosmiq.test`, to: [w.me], subject: "Re: Cosmiq Universe",
        inReplyTo: c.first.id, references: [c.first.id], headers: ["Feedback-ID: 1:cosmiq:campaign"],
      };
      await w.deliver(blast);
      const r = c.reply("diana");
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("a reply to a letter merely sitting in INBOX, which the person never accepted, waits", async () => {
      const w = await world();
      const c = cosmiq(w);
      // Xenia is known only by inference: her letter lands in INBOX without the person's acceptance.
      await db.insert(contacts).values({ accountId: w.accountId, address: c.people.xenia, source: "inferred" });
      await w.deliver(c.first);
      expect((await w.row(c.first.id)).desired).toBe("INBOX");
      const r = c.reply("diana");
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);

    it("a reply filed into another conversation than the accepted one waits, so admission and filing agree", async () => {
      const { w, c } = await accepted();
      // A stranger's held letter of its own conversation, which the reply answers first.
      const other: Letter = { id: `other-${w.tag}@stranger.test`, from: `kai-${w.tag}@elsewhere.test`, to: [w.me], subject: "Planets" };
      await w.deliver(other);
      const r = c.reply("diana", { inReplyTo: other.id, references: [c.first.id, other.id] });
      await w.deliver(r);
      expect((await w.row(r.id)).threadId, "filing adopts the nearest parent").toBe((await w.row(other.id)).threadId);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      expect(await w.ruleOf(c.people.diana)).toBeNull();
    }, 180_000);

    it("a reference naming another account's accepted letter admits nobody", async () => {
      const theirs = await accepted();
      const w = await world();
      const r: Letter = { ...theirs.c.reply("diana"), to: [w.me], cc: [theirs.c.people.xenia] };
      await w.deliver(r);
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
      await w.retro();
      expect((await w.row(r.id)).desired).toBe("ohmail/Screener");
    }, 180_000);
  });
});
