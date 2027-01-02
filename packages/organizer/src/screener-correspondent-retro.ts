import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  accountSettings, activeSenderMessageSql, askedAgainSql, contactOnlyHeldWhere, cutlineInstant, hasAdvisoryHoldReason, heldArrivedInsideSql, heldSortKey,
  notHeldForIdentitySql, recordChanges, resolveCutline, senderHasPersonConsentSql,
  hasScreenerReview, auditAction, auditLog, contacts, fencedAccountWrite, folderState, learningSignals, lockAccountRuleKeys, messageBodies,
  messages, notFailedAuthSql, readListAddresses, readOwnAddresses, recordChange, recordRuleDelta, ruleMatchKeySql, rules as rulesTbl,
  SCREENER_FOLDER, admitsDestination, SCREENER_ACT_TRIGGER_PREFIX, type LedgerTx, type Tx, upgradeContactsToPerson, upsertPersonContacts,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import {
  correspondentsAmong, knownByAnswerAlone, makeDrizzleRepo, writePlacementIntents, messagesCitingOwnWriting, notAClaimSql, recipientsOfOwnWriting, sendersAnsweringOwnWriting,
  sendersInConversationsTakenPart, type CorrespondentEvidence,
} from "@trafficflow/core/adapters/drizzle-repo";
import {
  asAuthVerdict, DEFAULT_OHBOX_POLICY, evaluateRules, isDeliveryReportShape, silentLogger, type Logger, type Rule,
} from "@trafficflow/core/mail";
import { ruleMatchKey } from "@trafficflow/core/rule-order";
import { ruleInputOf, upsertDesired } from "./rule-pass.js";
import { writeSenderChecks } from "./sender-check-backfill.js";
import { screenerThreadAdmissionPass } from "./screener-thread-admission.js";
import { knownSenderBackfill, type KnownSenderBackfillDeps, type KnownSenderBackfillResult } from "./known-sender-backfill.js";
/** For the hosts, which import this pass already: the same knowledge, read before the first letter is judged. */
export { learnSentPeople } from "./known-sender-backfill.js";

/* THE SCREENER'S CORRESPONDENT RETRO — what the gate knows at ingest, applied once to what it held
 * before it knew, for somebody this account wrote to after its consent point (`correspondent.ts`):
 * teach `contacts` the recipients of Sent copies ingested before the ingest taught them; release
 * their held mail to the Ohbox (desired state, an audit row with its inverse per message); switch
 * off a spam or screen-out rule the auto-act promoted over them, never one the person made. A held
 * claim (mail 0148) goes with the fact riding, unless the address is one a list posts as (mail
 * 0150), whose claims stay. A citer the copy does not name is a correspondent for the messages
 * that cite it only: never a claim nor a delivery report, and nothing is taught. A row that FAILED
 * authentication is never moved, nor anything in Junk. Counts only.
 *
 * AND THE HELD MAIL OF ANYBODY WHO IS A CONTACT BY NOW ({@link releaseKnownAtGate}), whoever taught
 * them: the Screener's queue leaves a contact out and the Ohbox shows their held letters, so a letter
 * left at the gate would lie on the mail server where no place of the app shows it. */

/** Senders one run may examine in each of its two walks. */
const CORRESPONDENT_RETRO_SENDERS = 50;

/** How often one account is re-examined — the evidence it reads changes when somebody writes. */
export const CORRESPONDENT_RETRO_EVERY_MS = 60 * 60 * 1000;

/** Held letters of known people one step releases: a short transaction, and a few moves per visit. */
export const KNOWN_AT_GATE_BATCH = 100;
/** Senders one step asks about, those with the newest held letters first. */
const KNOWN_AT_GATE_SENDERS = 200;

/** The Ohbox, as the gate's own destination spells it. */
const OHBOX = "INBOX";

interface CorrespondentRetroDeps {
  accountId: string;
  log?: Logger;
  now?: () => Date;
  /** Test seam. Default {@link CORRESPONDENT_RETRO_SENDERS}. */
  senders?: number;
  /** The tail runner's hook: a fault the known-sender walk contains still reaches the runner. */
  noteFault?: (err: unknown) => void;
  /** Test seam. Default {@link knownSenderBackfill}. */
  walk?: (db: Tx, deps: KnownSenderBackfillDeps) => Promise<KnownSenderBackfillResult>;
  /** Test seam. Default {@link KNOWN_AT_GATE_BATCH}. */
  knownBatch?: number;
  /** False: learn people, and let none of their held letters in ({@link releaseKnownAtGate}); the hosted switch. */
  returnKnown?: boolean;
}

interface CorrespondentRetroResult {
  /** Addresses newly taught to `contacts` from the account's own post-consent writing. */
  learned: number;
  /** Addresses the known-sender walk taught from Sent and Ohbox history (`known-sender-backfill.ts`). */
  known: number;
  /** Held senders asked about. */
  examined: number;
  /** Held messages released to the Ohbox. */
  released: number;
  /** More held letters of known people wait: the host calls {@link releaseKnownAtGate} at its next visit. */
  knownOwed: boolean;
  /** Auto-act rules switched off. */
  retired: number;
  /** Senders who replied into a conversation the person accepted and got their own rule (`screener-thread-admission.ts`). */
  threadRuled: number;
  /** Held letters released to the Ohbox for replying into an accepted conversation. */
  threadReleased: number;
  /** Senders re-held because the conversation they came through is no longer accepted. */
  threadUndone: number;
}

const ledger = (tx: Tx): LedgerTx => tx as unknown as LedgerTx;

/** THE PASS, for ONE account. Idempotent: released mail and retired rules leave its candidates. */
export async function screenerCorrespondentRetroPass(
  db: Tx, deps: CorrespondentRetroDeps,
): Promise<CorrespondentRetroResult> {
  const log = deps.log ?? silentLogger;
  const now = deps.now?.() ?? new Date();
  const limit = deps.senders ?? CORRESPONDENT_RETRO_SENDERS;
  const { accountId } = deps;
  const result: CorrespondentRetroResult = {
    learned: 0, known: 0, examined: 0, released: 0, knownOwed: false, retired: 0, threadRuled: 0, threadReleased: 0, threadUndone: 0,
  };

  // Every write below goes through the erasure fence: a contact is a correspondent's ADDRESS in a
  // table the account's sweep empties, and this pass may be past its reads when the sweep lands.
  const written = await recipientsOfOwnWriting(db, accountId);
  if (written.size > 0) {
    const fresh = [...written.keys()].filter((a) => a.includes("@")).sort();
    result.learned = await fencedAccountWrite(db, { accountId }, async (tx) => {
      let learned = 0;
      for (let i = 0; i < fresh.length; i += 500) {
        const part = fresh.slice(i, i + 500);
        // The account WROTE to them: a person's act (mail 0148).
        learned += await upsertPersonContacts(tx.insert(contacts), accountId, part);
      }
      return learned;
    });
  }

  const held = await heldSenders(db, accountId, limit);
  result.examined = held.length;
  if (held.length > 0) {
    const found = await correspondentsAmong(db, { accountId, senders: held, references: "held" });
    // An answer held under a newer mail of theirs citing nothing: every held message is asked.
    const answering = await sendersAnsweringOwnWriting(db, accountId, held.filter((a) => !found.has(a)));
    /* A letter held in a conversation the person took part in (owner, 21 Dec 2026), read off the
       conversation it is filed in: the gate's conversation route, as the client's waiting set reads it. */
    const conversing = await sendersInConversationsTakenPart(db, accountId,
      held.filter((a) => found.get(a)?.named !== true && answering.get(a)?.named !== true));
    // One read for the run: which of these senders a list posts as (mail 0150).
    const lists = await readListAddresses(db, accountId, held);
    const evidence = new Map<string, CorrespondentEvidence>([...found, ...answering]);
    for (const [address, ev] of conversing) evidence.set(address, ev);
    for (const [address, ev] of evidence) {
      result.released += await release(db, accountId, address, ev, lists.has(address), now);
    }
  }

  result.retired = await retireAutoActRules(db, accountId, limit, now);

  /* The same hour's other half: replies into a conversation the person accepted (owner, 7 Dec 2026),
     after the correspondents, whose evidence is the stronger. */
  const thread = await screenerThreadAdmissionPass(db, { accountId, log, now: () => now });
  result.threadRuled = thread.ruled;
  result.threadReleased = thread.released;
  result.threadUndone = thread.undone;

  /* Last, and on its own: the account's history, a few pages a run (whom it wrote to, whom the person
     placed in the Ohbox). A fault there costs this run's pages, never the releases above; the walk has
     already moved past the page that failed. */
  try {
    result.known = (await (deps.walk ?? knownSenderBackfill)(db, { accountId, now })).learned;
  } catch (err) {
    deps.noteFault?.(err);
    log.warn("known_sender_backfill_failed", {
      accountId, err,
      reason: "the walk passed the page it was reading before it failed; the next run goes on after it, "
        + "and the next daily walk reads that page again",
    });
  }

  // After everything above that teaches a contact, so whoever this run learned is let in by it.
  if (deps.returnKnown !== false) {
    const known = await releaseKnownAtGate(db, { accountId, now, ...(deps.knownBatch !== undefined ? { limit: deps.knownBatch } : {}) });
    result.released += known.released;
    result.knownOwed = known.more;
  }

  if (result.learned + result.known + result.released + result.retired > 0) {
    log.info("screener_correspondent_retro", {
      accountId, learned: result.learned + result.known, examined: result.examined, moved: result.released,
      resolved: result.retired,
      reason: "people this account wrote to are known, their held mail is on its way to the "
        + "Ohbox, and spam rules the Screener promoted over them on its own are switched off",
    });
  }
  return result;
}

/** Distinct held senders on mailboxes this install organizes, oldest first. */
async function heldSenders(db: Tx, accountId: string, limit: number): Promise<string[]> {
  const rows = await db.selectDistinct({ address: sql<string>`lower(${messages.fromAddress})` })
    .from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .where(and(...heldWhere(db, accountId)))
    .orderBy(asc(sql`lower(${messages.fromAddress})`))
    .limit(limit);
  return rows.map((r) => r.address).filter((a) => a.includes("@"));
}

/**
 * Held by the gate here, not moved on, not a tombstone, on a mailbox this install organizes — and
 * not a FAILED authentication: the provider's own report says that mail is not its author's, so
 * having written to the address it names proves nothing about it (the gate's own term).
 */
function heldWhere(db: Tx, accountId: string): SQL[] {
  return [
    ...atGateHere(accountId),
    eq(folderState.lastSetBy, "us"),
    notFailedAuthSql(messages),
    // Back to Waiting stands even for somebody we wrote to. Recheck it under the rule lock.
    sql`not ${askedAgainSql(dialect(db), accountId, sql`lower(${messages.fromAddress})`, true)}`,
    sql`not ${hasScreenerReview(messages.accountId, messages.id)}`,
  ];
}

/** Desired at the gate, live, on a mailbox this install organizes. */
function atGateHere(accountId: string): SQL[] {
  return [
    eq(messages.accountId, accountId),
    eq(folderState.desiredFolder, SCREENER_FOLDER),
    isNull(messages.deletedAt),
    sql`not exists (
      select 1 from mailboxes mb
       where mb.id = ${messages.mailboxId}
         and (mb.status = 'disabled' or mb.organizer_role <> 'organizer')
    )`,
  ];
}

/**
 * One sender's held mail to the Ohbox, in one transaction, guarded by the lock on each row. The
 * rule-key lock first, then the contact, then the rows: a Screener decision about the same sender
 * takes that lock, records its rule, and only then reaches `contacts` and the held bag, so a release
 * holding the rows while it waits on the contact (or the change-log sequence) deadlocked with it.
 * A named correspondent is taught as a contact even when the gate no longer holds their mail.
 */
async function release(
  db: Tx, accountId: string, address: string, evidence: CorrespondentEvidence, isList: boolean, now: Date,
): Promise<number> {
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    await lockAccountRuleKeys(tx, accountId);
    /* A copy written TO them is the person writing, whichever arm found it (`via` says how): a
       person's contact, and their held mail released, a claim included with the fact riding — the
       gate holds a claim at ingest, and this releases it within the hour. A list address's claims
       stay: the rows are checked first and only what is no claim goes. An answer from an address
       the copy does not name is released message by message: only what itself cites an own copy,
       never a claim (unchecked rows are checked first) nor a report, and nothing is taught. */
    let cleared: ReadonlySet<string> | null = null;
    if (evidence.named) {
      await tx.insert(contacts).values({ accountId, address, source: "person" })
        .onConflictDoNothing({ target: [contacts.accountId, contacts.address] });
      await upgradeContactsToPerson(tx, accountId, [address]);
      if (isList) await checkHeldOf(tx, accountId, address);
    } else {
      const ct = dialect(tx).jsonGet(messageBodies.headers, "content-type");
      const held = await tx.select({
        id: messages.id, fromName: messages.fromName, fromAddress: messages.fromAddress,
        subject: messages.subject, senderCheck: messages.senderCheck, unconfirmedHold: messages.unconfirmedHold,
        // Aliased: the device store returns rows positionally and refuses two same-named columns.
        contentType: sql<unknown>`${ct}`.as("cr_content_type"),
      }).from(folderState)
        .innerJoin(messages, eq(messages.id, folderState.messageId))
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(...heldWhere(tx, accountId), eq(sql`lower(${messages.fromAddress})`, address)));
      const citing = await messagesCitingOwnWriting(tx, accountId, held.map((r) => r.id));
      const candidates = held.filter((r) => citing.has(r.id)
        && !isDeliveryReportShape(r.fromAddress, headerText(r.contentType)));
      const marked = new Set((await writeSenderChecks(tx, accountId, candidates.filter((r) => r.senderCheck === null)
        .map((r) => ({ id: r.id, fromName: r.fromName, fromAddress: r.fromAddress, subject: r.subject }))))
        .map((r) => r.id));
      // A letter held for want of confirmation (mail 0176) is no answer either: nobody consented to the address.
      cleared = new Set(candidates.filter((r) => r.unconfirmedHold !== true
        && (r.senderCheck === "none" || (r.senderCheck === null && !marked.has(r.id))))
        .map((r) => r.id));
      if (cleared.size === 0) return 0;
    }
    const locked = await dialect(tx).forUpdate(tx.select({
      messageId: messages.id, mailboxId: messages.mailboxId, observedFolder: folderState.observedFolder,
    }).from(folderState)
      .innerJoin(messages, eq(messages.id, folderState.messageId))
      .where(and(...heldWhere(tx, accountId), eq(sql`lower(${messages.fromAddress})`, address),
        ...(isList ? [notAClaimSql(messages)] : []))));
    const rows = cleared === null ? locked : locked.filter((r) => cleared.has(r.messageId));
    if (rows.length === 0) return 0;
    for (const r of rows) {
      await upsertDesired(tx, r, OHBOX, now);
      // An answer released for itself alone is decided for that letter, as the ingest's reply arm
      // stamps it: a later letter from the address never pulls it back.
      if (cleared !== null) {
        await tx.update(folderState).set({ decidedAt: now }).where(eq(folderState.messageId, r.messageId));
      }
      await recordChange(ledger(tx), {
        accountId, entityType: "message", entityId: r.messageId, op: "move",
        meta: { from: SCREENER_FOLDER, to: OHBOX },
      });
      await tx.insert(auditLog).values({
        accountId, action: auditAction("screener.correspondent_admitted"),
        payload: {
          mailboxId: r.mailboxId, messageId: r.messageId, via: evidence.via, named: evidence.named,
          sentAt: evidence.sentAt.toISOString(), from: SCREENER_FOLDER, to: OHBOX,
        },
        inverse: { messageId: r.messageId, from: OHBOX, to: SCREENER_FOLDER },
      });
    }
    return rows.length;
  });
}

/**
 * ONE STEP OF LETTING IN THE HELD MAIL OF PEOPLE THE ACCOUNT KNOWS: up to `limit` letters, the newest
 * first, whose sender is a person's contact with no rule about them (`contactOnlyHeldWhere`), desired
 * where the gate files a known person's letter today ({@link placeOf}); the visit's reconciler moves
 * them. A contact is often learned after the letter was held: their Sent letter is imported later, or
 * the history walk reaches it later.
 *
 * Only what the app shows outside the Screener now: a letter older than the screening window stands in
 * History and stays where it is. Never one the person placed at the gate where this install saw it
 * happen (`decided_at`, or an outside move's `external`), an unconfirmed hold, a held review or a failed
 * authentication, nor a company claim unless a person consented to its address, as at the gate, nor a
 * letter gone from the server. A row the identity check never reached is checked first. Nobody known
 * through an automatic answer alone (`knownByAnswerAlone`).
 *
 * An install that first meets a letter in the Screener folder cannot tell a person's hand from another
 * organizer's filing, so it lets that letter in once; put back, it carries the person's stamp and stays.
 * Never twice otherwise: the gate and every sweep know its sender by now. A row the reconciler had not
 * moved yet simply stays in INBOX.
 */
export async function releaseKnownAtGate(
  db: Tx, o: { accountId: string; now?: Date; limit?: number },
): Promise<{ released: number; more: boolean }> {
  const { accountId } = o;
  const now = o.now ?? new Date();
  const limit = o.limit ?? KNOWN_AT_GATE_BATCH;
  const d = dialect(db);
  const sender = sql<string>`lower(${messages.fromAddress})`;
  const at = heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` });
  const [settings] = await db.select({
    baselineAt: accountSettings.screeningBaselineAt, dormancyDays: accountSettings.dormancyDays, scope: accountSettings.screeningScope,
  }).from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
  const window = resolveCutline({ ...settings, now });
  const where = and(
    ...atGateHere(accountId),
    inArray(folderState.lastSetBy, ["us", "peer"]),
    isNull(folderState.decidedAt),
    isNull(messages.serverMissingAt),
    sql`(${notHeldForIdentitySql({ senderCheck: messages.senderCheck, unconfirmed: messages.unconfirmedHold })}
      or (${messages.unconfirmedHold} is not true
        and ${senderHasPersonConsentSql(d, accountId, sender, sql`${messages.senderCheckBrand}`)}))`,
    sql`not ${hasAdvisoryHoldReason()}`,
    // Having answered them is one more reason to let them in, so no own reply is excluded here.
    ...contactOnlyHeldWhere(d, { ownAddresses: [] }),
    // Known by the person's own doing: a contact an automatic pass inferred lets nothing old in.
    sql`exists (select 1 from ${contacts} kc where kc.account_id = ${messages.accountId} and lower(kc.address) = ${sender}
      and (kc.source is null or kc.source = 'person'))`,
    sql`(${activeSenderMessageSql(d, window, {
      at: cutlineInstant({ date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` }),
      unread: sql`${messages.unread}`, mailboxId: sql`${messages.mailboxId}`,
    })} or ${heldArrivedInsideSql(d, {
      folder: sql`${folderState.desiredFolder}`, deletedAt: sql`${messages.deletedAt}`, date: sql`${messages.date}`,
      arrivedAt: sql`${messages.arrivedAt}`, recordedAt: sql`${messages.createdAt}`, mailboxId: sql`${messages.mailboxId}`,
    }, window)})`,
  );
  // Read first without a transaction: a settled account pays two statements and takes no lock.
  const senders = (await db.select({ sender }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId)).where(where)
    .groupBy(sender).orderBy(desc(sql`max(${at})`)).limit(KNOWN_AT_GATE_SENDERS)).map((r) => r.sender);
  const strangers = senders.length === 0 ? new Set<string>() : await knownByAnswerAlone(db, accountId, senders);
  const letIn = senders.filter((s) => !strangers.has(s));
  if (letIn.length === 0) return { released: 0, more: false };
  // A sender or domain rule keeps a letter out of the page; a rule about a header still files it.
  const rules = (await makeDrizzleRepo(db as never).listRules(accountId)).filter((r) => r.enabled && r.kind === "header");
  const needsText = rules.some((r) => (r.bodyContains ?? "") !== "");
  const own = await readOwnAddresses(db, accountId);
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    // The order every release keeps: the rule-key lock, then the rows, then the change log.
    await lockAccountRuleKeys(tx, accountId);
    const page = await dialect(tx).forUpdate(tx.select({
      id: messages.id, mailboxId: messages.mailboxId, observedFolder: folderState.observedFolder,
      fromName: messages.fromName, fromAddress: messages.fromAddress, subject: messages.subject,
      senderCheck: messages.senderCheck, auth: messages.authVerdict, sensitivity: messages.sensitivityCategory,
      headers: messageBodies.headers, text: needsText ? messageBodies.text : sql<string>`''`.as("rk_text"),
    }).from(folderState)
      .innerJoin(messages, eq(messages.id, folderState.messageId))
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(where, inArray(sender, letIn)))
      .orderBy(desc(at), desc(messages.id))
      .limit(limit), { of: folderState });
    // A claim found only now carries its mark and leaves the next step's selection, or comes back with consent.
    const marked = new Set((await writeSenderChecks(tx, accountId, page.filter((r) => r.senderCheck === null))).map((r) => r.id));
    const moving = page.filter((r) => !marked.has(r.id))
      .flatMap((r) => { const to = placeOf(r, rules, own); return to === null ? [] : [{ ...r, to }]; });
    for (const to of new Set(moving.map((r) => r.to))) {
      await writePlacementIntents(tx, moving.filter((r) => r.to === to)
        .map((r) => ({ messageId: r.id, observedFolder: r.observedFolder })), to, now);
    }
    await recordChanges(ledger(tx), moving.map((r) => ({
      accountId, entityType: "message" as const, entityId: r.id, op: "move" as const, meta: { from: SCREENER_FOLDER, to: r.to },
    })));
    if (moving.length > 0) {
      await tx.insert(auditLog).values(moving.map((r) => ({
        accountId, action: auditAction("screener.correspondent_admitted"),
        payload: { mailboxId: r.mailboxId, messageId: r.id, via: "contact", named: true, from: SCREENER_FOLDER, to: r.to },
        inverse: { messageId: r.id, from: r.to, to: SCREENER_FOLDER },
      })));
    }
    return { released: moving.length, more: moving.length > 0 && (page.length >= limit || senders.length >= KNOWN_AT_GATE_SENDERS) };
  });
}

/**
 * Where the gate files this letter now that its author is known: the Inbox, or News and Receipts for a
 * list's or a shop's mail, or where a rule about a header says; null when that is the Screener.
 * A letter with a code in it stays where a person looks first, as at the gate.
 */
function placeOf(
  r: { fromAddress: string; fromName: string | null; subject: string; auth: string | null; sensitivity: string | null; headers: unknown; text: string | null },
  rules: readonly Rule[],
  ownAddresses: ReadonlySet<string>,
): string | null {
  const author = r.fromAddress.trim().toLowerCase();
  const decision = evaluateRules({
    msg: ruleInputOf({
      fromAddress: author, fromName: r.fromName, subject: r.subject, headers: headerMap(r.headers), bodyText: r.text ?? "",
      senderCheck: null, senderCheckBrand: null,
    }),
    rules: rules as Rule[], knownSenders: { addresses: new Set([author]), inferred: new Set(), lists: new Map() },
    auth: asAuthVerdict(r.auth) ?? "unavailable", ohboxPolicy: DEFAULT_OHBOX_POLICY, ownAddresses, identity: null,
  });
  // A rule that says the Screener leaves it there, or every step would let it in again and write.
  if (decision.source === "screener" || decision.destination === SCREENER_FOLDER) return null;
  return r.sensitivity !== null && decision.source !== "rule" ? OHBOX : decision.destination ?? OHBOX;
}

/** A stored header map: JSON on the server, JSON text on the device store. */
function headerMap(value: unknown): Record<string, string[]> {
  let v = value;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return {}; }
  }
  return v !== null && typeof v === "object" ? v as Record<string, string[]> : {};
}

/** A list author's held rows the check never reached get the fact first, so a claim among them stays. */
async function checkHeldOf(tx: Tx, accountId: string, address: string): Promise<void> {
  const unchecked = await tx.select({
    id: messages.id, fromName: messages.fromName, fromAddress: messages.fromAddress, subject: messages.subject,
  }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .where(and(...heldWhere(tx, accountId), eq(sql`lower(${messages.fromAddress})`, address), isNull(messages.senderCheck)));
  if (unchecked.length > 0) await writeSenderChecks(tx, accountId, unchecked);
}

/** A stored header's values joined, as the shape test reads them — JSON text on the device store. */
function headerText(value: unknown): string {
  let v = value;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return v as string; }
  }
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").join(" ") : "";
}

/**
 * The auto-act's own denials over a correspondent. A promoted denying SENDER rule counts only
 * when every Screener decision on record about that sender came from the act itself
 * (`screener:auto:`) — a rule the person made by pressing is theirs and stands. The act records
 * the rule's own spelling as the signal's sender, so both sides are keyed as `ruleMatchKey` keys.
 */
async function retireAutoActRules(db: Tx, accountId: string, limit: number, now: Date): Promise<number> {
  const denying = await db.select({ id: rulesTbl.id, match: rulesTbl.match, destination: rulesTbl.destination })
    .from(rulesTbl)
    .where(and(
      eq(rulesTbl.accountId, accountId),
      eq(rulesTbl.kind, "sender"),
      eq(rulesTbl.provenance, "promoted"),
      eq(rulesTbl.enabled, true),
      sql`exists (
        select 1 from ${learningSignals} ls
         where ls.account_id = ${rulesTbl.accountId}
           and ls.kind = 'screener'
           and ${ruleMatchKeySql(sql`ls.sender_address`)} = ${ruleMatchKeySql(rulesTbl.match)}
           and ls.triggering_action_id like ${`${SCREENER_ACT_TRIGGER_PREFIX}%`}
      )`,
      sql`not exists (
        select 1 from ${learningSignals} ls
         where ls.account_id = ${rulesTbl.accountId}
           and ls.kind = 'screener'
           and ${ruleMatchKeySql(sql`ls.sender_address`)} = ${ruleMatchKeySql(rulesTbl.match)}
           and ls.triggering_action_id not like ${`${SCREENER_ACT_TRIGGER_PREFIX}%`}
      )`,
    ))
    .limit(limit);
  const candidates = denying.filter((r) => !admitsDestination(r.destination));
  if (candidates.length === 0) return 0;
  const found = await correspondentsAmong(db, {
    accountId, senders: candidates.map((r) => r.match), references: new Map(),
  });
  const retire = candidates.filter((r) => found.has(ruleMatchKey(r.match)));
  if (retire.length === 0) return 0;
  return fencedAccountWrite(db, { accountId }, async (tx) => {
    // A rules writer: the account's rule-key lock before its first `rules` statement.
    await lockAccountRuleKeys(tx, accountId);
    const off = await tx.update(rulesTbl).set({ enabled: false, updatedAt: now })
      .where(and(eq(rulesTbl.accountId, accountId), eq(rulesTbl.enabled, true),
        inArray(rulesTbl.id, retire.map((r) => r.id))))
      .returning({ id: rulesTbl.id });
    if (off.length === 0) return 0;
    await recordRuleDelta(ledger(tx), accountId, off.map((r) => r.id), "update");
    await tx.insert(auditLog).values(off.map((r) => ({
      accountId, action: auditAction("screener.correspondent_rule_retired"),
      payload: { ruleId: r.id }, inverse: { ruleId: r.id, enabled: true },
    })));
    return off.length;
  });
}
