import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, ne, notExists, or, sql } from "drizzle-orm";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";
import { LEGACY_NEWS_FOLDER, NEWS_FOLDER } from "./screener-apply.js";
import { upsertDesiredSeen } from "./flag-intent.js";
import { isNeedsActionExcluded, senderAddressOf } from "./needs-action-sender.js";
import { accountSettings, flagState, folderState, messages, messageStates, needsActionExclusions, needsActionLetters } from "./schema-mail.js";

/**
 * ACTION (Needs action in code) — the account's switch, its Excluded list, and one row per letter judged.
 * Every statement leads with `account_id`. A write that opens or closes a lift records the letter's `update`
 * on the change log in the same transaction, so every mirror's `MessageDTO.needsAction` follows
 * (`materialize.ts` reads the lift that is in Action: a yes with no outcome, or `done`).
 */

/** The most senders the Excluded list holds; a person types them one at a time. */
export const NEEDS_ACTION_EXCLUSIONS_MAX = 500;

/** Action settings, settlements and publication for one account share this transaction lock. */
export const NEEDS_ACTION_EXCLUSIONS_LOCK_CLASS = 420_727_022;

function withActionLock<T>(db: Tx, accountId: string, apply: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await dialect(tx).advisoryLock(tx, NEEDS_ACTION_EXCLUSIONS_LOCK_CLASS, accountId);
    return apply(tx as unknown as Tx);
  });
}

async function touchSettings(tx: Tx, accountId: string): Promise<void> {
  await recordChanges(tx as unknown as LedgerTx, [{ accountId, entityType: "settings", entityId: accountId, op: "update" }]);
}

/** A letter's own attempts before it is given up on (`skipped`). */
export const NEEDS_ACTION_ATTEMPTS_MAX = 3;

export interface NeedsActionExclusion {
  value: string;
  /** Added by Not action (the address of the letter pressed), not by hand. */
  learned: boolean;
}

export interface NeedsActionSettings {
  /** On since, or null for off. */
  since: Date | null;
  /** "Also check Screened out" on since, or null for off (the default). */
  screenedSince: Date | null;
  exclusions: NeedsActionExclusion[];
}

const stampOf = (at: unknown): Date | null => (at instanceof Date && Number.isFinite(at.getTime()) ? at : null);

/** When the check was turned on, or null. A failed or missing read is OFF. */
export async function readNeedsActionSince(db: Tx, accountId: string): Promise<Date | null> {
  try {
    const [row] = await db.select({ at: accountSettings.needsActionAt }).from(accountSettings)
      .where(eq(accountSettings.accountId, accountId)).limit(1);
    return stampOf(row?.at);
  } catch {
    return null;
  }
}

export async function readNeedsActionExclusions(db: Tx, accountId: string): Promise<NeedsActionExclusion[]> {
  return db.select({ value: needsActionExclusions.value, learned: needsActionExclusions.learned })
    .from(needsActionExclusions)
    .where(eq(needsActionExclusions.accountId, accountId))
    .orderBy(asc(needsActionExclusions.value));
}

/**
 * When "Also check Screened out" was turned on, or null. Only while the main switch is on: off there, and a
 * failed or missing read, are OFF.
 */
export async function readNeedsActionScreenedSince(db: Tx, accountId: string): Promise<Date | null> {
  try {
    const [row] = await db.select({ at: accountSettings.needsActionScreenedAt, on: accountSettings.needsActionAt })
      .from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
    return stampOf(row?.on) === null ? null : stampOf(row?.at);
  } catch {
    return null;
  }
}

export async function readNeedsActionSettings(db: Tx, accountId: string): Promise<NeedsActionSettings> {
  return {
    since: await readNeedsActionSince(db, accountId),
    screenedSince: await readNeedsActionScreenedSince(db, accountId),
    exclusions: await readNeedsActionExclusions(db, accountId),
  };
}

/**
 * Turn the check on or off. On stamps NOW, which is the watermark: only letters that arrived after it are
 * ever asked about. Turning on again while on keeps the first instant; off clears it.
 */
export async function setNeedsAction(db: Tx, accountId: string, on: boolean, now = new Date()): Promise<Date | null> {
  return withActionLock(db, accountId, async (tx) => {
    const [settings] = await tx.select({ since: accountSettings.needsActionAt, off: accountSettings.needsActionOff })
      .from(accountSettings).where(eq(accountSettings.accountId, accountId));
    const current = stampOf(settings?.since);
    if (on === (current !== null)) return current;
    const priorOff = settings?.off ? Date.parse(settings.off.settledAt) : -Infinity;
    const at = on ? new Date(Math.max(now.getTime(), priorOff + 1)) : null;
    const set = on ? { needsActionAt: at, updatedAt: now } :
      { needsActionAt: null, needsActionScreenedAt: null, needsActionOff: null, updatedAt: now };
    await tx.insert(accountSettings).values({ accountId, needsActionAt: at, updatedAt: now })
      .onConflictDoUpdate({ target: accountSettings.accountId, set });
    await touchSettings(tx, accountId);
    return at;
  });
}

/** Give Screened out its own watermark, while the main switch is on. */
export async function setNeedsActionScreened(db: Tx, accountId: string, on: boolean, now = new Date()): Promise<Date | null> {
  return withActionLock(db, accountId, async (tx) => {
    if ((await readNeedsActionSince(tx, accountId)) === null) return null;
    const current = await readNeedsActionScreenedSince(tx, accountId);
    if (on === (current !== null)) return current;
    const at = on ? now : null;
    await tx.update(accountSettings).set({ needsActionScreenedAt: at, updatedAt: now })
      .where(eq(accountSettings.accountId, accountId));
    await touchSettings(tx, accountId);
    return at;
  });
}

/**
 * Add one sender to Excluded. Answers false when the list is full. Idempotent. A learned row names the
 * letter whose rating taught it (`learnedBy`), so that rating's Undo removes this row and no other.
 * The count and the insert hold the account's lock together: two saves at one short of the cap never
 * both pass it.
 */
export async function addNeedsActionExclusion(
  db: Tx, accountId: string, value: string, learned = false, now = new Date(), learnedBy: string | null = null,
): Promise<boolean> {
  return withActionLock(db, accountId, async (tx) => {
    const added = await insertExclusion(tx, accountId, value, learned, now, learnedBy);
    if (added === "added") await touchSettings(tx, accountId);
    return added !== "full";
  });
}

async function insertExclusion(
  tx: Tx, accountId: string, value: string, learned: boolean, now: Date, learnedBy: string | null,
): Promise<"held" | "full" | "added"> {
  const [held] = await tx.select({
    count: sql<number>`count(*)`.mapWith(Number),
    matching: sql<number>`count(case when ${needsActionExclusions.value} = ${value} then 1 end)`.mapWith(Number),
  }).from(needsActionExclusions).where(eq(needsActionExclusions.accountId, accountId));
  if (held && held.matching > 0) return "held";
  if (held && held.count >= NEEDS_ACTION_EXCLUSIONS_MAX) return "full";
  await tx.insert(needsActionExclusions)
    .values({ accountId, value, learned, learnedBy: learned ? learnedBy : null, createdAt: now })
    .onConflictDoNothing();
  return "added";
}

async function deleteExclusion(tx: Tx, accountId: string, value: string): Promise<boolean> {
  const rows = await tx.delete(needsActionExclusions)
    .where(and(eq(needsActionExclusions.accountId, accountId), eq(needsActionExclusions.value, value)))
    .returning({ value: needsActionExclusions.value });
  return rows.length > 0;
}

/** Take one sender off Excluded. Only mail that arrives after it is checked again. */
export async function removeNeedsActionExclusion(db: Tx, accountId: string, value: string): Promise<void> {
  await withActionLock(db, accountId, async (tx) => {
    if (await deleteExclusion(tx, accountId, value)) await touchSettings(tx, accountId);
  });
}

/**
 * THE ONCE-ONLY CLAIM: a `pending` row for the letter, or nothing when it was judged already.
 * Answers whether this caller may ask: a new claim, or a `pending` one left by an attempt that never
 * answered, counted, until {@link NEEDS_ACTION_ATTEMPTS_MAX}.
 */
export async function claimNeedsActionLetter(
  db: Tx, accountId: string, messageId: string, domain: string, matter: string | null = null,
): Promise<boolean> {
  const inserted = await db.insert(needsActionLetters)
    .values({ accountId, messageId, domain, matter: matter === "" ? null : matter, verdict: "pending", attempts: 1 })
    .onConflictDoNothing()
    .returning({ id: needsActionLetters.messageId });
  if (inserted.length > 0) return true;
  const [row] = await db.select({ verdict: needsActionLetters.verdict, attempts: needsActionLetters.attempts })
    .from(needsActionLetters)
    .where(and(eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.messageId, messageId)))
    .limit(1);
  if (row?.verdict !== "pending") return false;
  if (row.attempts >= NEEDS_ACTION_ATTEMPTS_MAX) {
    await recordNeedsActionSkip(db, accountId, messageId, domain);
    return false;
  }
  // A row kept at intake (no attempt yet) is claimed here too: its matter set, its signature spent.
  const bumped = await db.update(needsActionLetters)
    .set({ attempts: row.attempts + 1, checkedAt: new Date(), matter: matter === "" ? null : matter, signature: null })
    .where(and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.messageId, messageId),
      eq(needsActionLetters.verdict, "pending"), eq(needsActionLetters.attempts, row.attempts),
    ))
    .returning({ id: needsActionLetters.messageId });
  return bumped.length > 0;
}

/**
 * THE SIGNATURE KEPT AT INTAKE: the letter's pending row, never attempted, holding its sender's signatures as
 * read before any key lookup. Only the Needs action pass reads it, and clears it when it claims or skips the
 * letter. A row already there is left as it is.
 */
export async function keepNeedsActionSignature(db: Tx, r: {
  accountId: string; messageId: string; domain: string; signature: string;
}): Promise<void> {
  await db.insert(needsActionLetters)
    .values({ accountId: r.accountId, messageId: r.messageId, domain: r.domain, verdict: "pending", attempts: 0, signature: r.signature })
    .onConflictDoNothing();
}

/**
 * GIVE AN ATTEMPT BACK: the spend was refused (no credits, a subscription that may not spend, a ledger
 * fault, another caller holding it), so the model was never asked and the letter waits, its attempts
 * untouched, until credits return.
 */
export async function unclaimNeedsActionLetter(db: Tx, accountId: string, messageId: string): Promise<void> {
  const [row] = await db.select({ attempts: needsActionLetters.attempts }).from(needsActionLetters)
    .where(and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.messageId, messageId),
      eq(needsActionLetters.verdict, "pending"),
    ))
    .limit(1);
  if (!row || row.attempts <= 0) return;
  await db.update(needsActionLetters).set({ attempts: row.attempts - 1 })
    .where(and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.messageId, messageId),
      eq(needsActionLetters.verdict, "pending"), gt(needsActionLetters.attempts, 0),
      eq(needsActionLetters.attempts, row.attempts),
    ));
}

/** What a skip records as its reason when the letter repeats a standing lift: released once that lift is gone. */
export const NEEDS_ACTION_REPEAT = "repeat";

/**
 * A letter the free gate (or a give-up) answers for: judged once, never asked. A REPEAT of a standing lift
 * (`repeatOf`, its matter) is marked so, and asked after all once no lift of its matter stands
 * ({@link releaseNeedsActionRepeats}).
 */
export async function recordNeedsActionSkip(
  db: Tx, accountId: string, messageId: string, domain: string, repeatOf?: string,
): Promise<void> {
  const repeat = repeatOf === undefined || repeatOf === "" ? {} : { reason: NEEDS_ACTION_REPEAT, matter: repeatOf };
  await db.insert(needsActionLetters)
    .values({ accountId, messageId, domain, verdict: "skipped", ...repeat })
    .onConflictDoUpdate({
      target: needsActionLetters.messageId,
      set: { verdict: "skipped", checkedAt: new Date(), signature: null, ...repeat },
      setWhere: and(eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.verdict, "pending")),
    });
}

const SCREENED_OUT = "ohmail/Screened";
const NEWS_SPELLINGS = [NEWS_FOLDER, LEGACY_NEWS_FOLDER];
const LIFT_FOLDERS = [...NEWS_SPELLINGS, "ohmail/Receipts", SCREENED_OUT];

function folderMatches(origin: string) {
  return origin === NEWS_FOLDER || origin === LEGACY_NEWS_FOLDER
    ? inArray(folderState.desiredFolder, NEWS_SPELLINGS)
    : eq(folderState.desiredFolder, origin);
}

/** Check an answer again after the model call, inside the settings transaction. */
async function canPublishAnswer(
  tx: Tx, accountId: string, messageId: string, place: string | undefined,
  watermark: { since: Date; screenedSince: Date | null; sender: string },
): Promise<boolean> {
  if (place === undefined || !LIFT_FOLDERS.includes(place)) return false;
  const current = await readNeedsActionSince(tx, accountId);
  if (current?.getTime() !== watermark.since.getTime()) return false;
  if (place === SCREENED_OUT) {
    const screened = await readNeedsActionScreenedSince(tx, accountId);
    if (screened === null || screened.getTime() !== watermark.screenedSince?.getTime()) return false;
  }
  const eligible = tx.select({ sender: messages.fromAddress }).from(messages)
    .innerJoin(folderState, and(eq(folderState.messageId, messages.id), eq(folderState.accountId, accountId)))
    .where(and(
      eq(messages.id, messageId), eq(messages.accountId, accountId), isNull(messages.deletedAt),
      folderMatches(place), isNull(folderState.decidedAt), eq(messages.noAi, false),
      or(isNull(messages.unconfirmedHold), eq(messages.unconfirmedHold, false)),
      or(isNull(messages.senderCheck), ne(messages.senderCheck, "impersonation")),
    )).limit(1);
  const [letter] = await dialect(tx).forUpdate(eligible, { of: folderState, mode: "share", skipLocked: true });
  const sender = letter ? senderAddressOf(letter.sender) : null;
  if (sender === null || sender !== senderAddressOf(watermark.sender)) return false;
  const excluded = new Set((await readNeedsActionExclusions(tx, accountId)).map((entry) => entry.value));
  return !isNeedsActionExcluded(sender, excluded);
}

/** The model's answer for a claimed letter. A `yes` opens the lift and tells every mirror. */
export async function recordNeedsActionAnswer(db: Tx, a: {
  accountId: string; messageId: string; yes: boolean; reason: string; deadline: string | null;
  /** Where the letter stood when it was asked about: the lift stands only while it stays there. */
  place?: string;
  /** A dispatched model request must still belong to this opt-in and origin at publication. */
  watermark?: { since: Date; screenedSince: Date | null; sender: string };
}): Promise<boolean> {
  return withActionLock(db, a.accountId, async (tx) => {
    if (a.watermark && !(await canPublishAnswer(tx, a.accountId, a.messageId, a.place, a.watermark))) return false;
    const done = await tx.update(needsActionLetters)
      .set({
        verdict: a.yes ? "yes" : "no",
        reason: a.yes ? a.reason.slice(0, 200) : null,
        deadline: a.yes ? a.deadline : null,
        place: a.yes && a.place ? a.place.slice(0, 200) : null,
        openedAt: a.yes ? new Date() : null,
        checkedAt: new Date(),
      })
      .where(and(
        eq(needsActionLetters.accountId, a.accountId), eq(needsActionLetters.messageId, a.messageId),
        eq(needsActionLetters.verdict, "pending"),
      ))
      .returning({ id: needsActionLetters.messageId });
    if (done.length > 0 && a.yes) await touchLetters(tx as unknown as LedgerTx, a.accountId, [a.messageId]);
    return done.length > 0;
  });
}

export type NeedsActionOutcome = "done" | "not_action" | "off" | "moved";

/** A lift that is in Action: a yes with no outcome, or Done (read, under Earlier). The view rule's one clause. */
const inAction = () => and(
  eq(needsActionLetters.verdict, "yes"),
  or(isNull(needsActionLetters.outcome), eq(needsActionLetters.outcome, "done")),
);

/** A letter sent back to its own place by a press: its id and the place it went back to. */
export interface NeedsActionReturned {
  messageId: string;
  place: string | null;
}

export interface NeedsActionResolved {
  /** False: the letter carries no lift this press could close (already closed, or never lifted). */
  resolved: boolean;
  /** After Not action: the address it excluded, or null (already excluded, or the list is full). */
  excluded: string | null;
  /** This settlement's stamp (`resolved_at`), the one its own Undo must name; null when not resolved. */
  settledAt: Date | null;
  /** After Not action: every letter of that address it sent back, the pressed one first. */
  returned: NeedsActionReturned[];
}

/** Record one `update` per letter: every mirror's next `/sync` carries the lift as it now stands. */
async function touchLetters(tx: LedgerTx, accountId: string, messageIds: readonly string[]): Promise<void> {
  if (messageIds.length === 0) return;
  await recordChanges(tx, messageIds.map((entityId) => ({ accountId, entityType: "message" as const, entityId, op: "update" as const })));
}

/**
 * THE LETTERS A SENDER KEY COVERS, as the lift's `domain` (the sender key: the address, a `+tag` dropped)
 * holds them: an address covers itself; a host covers every address at it and at any host under it.
 */
/** Match the sender of the message itself, including on rows keyed before tags were retained. */
async function coveredLetters(
  tx: Tx, accountId: string, value: string, eligible: ReturnType<typeof inAction>, pressed?: string,
) {
  const host = value.slice(value.lastIndexOf("@") + 1).replace(/[%_\\]/g, "");
  const rows = await tx.select({ id: needsActionLetters.messageId, sender: messages.fromAddress })
    .from(needsActionLetters)
    .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
    .where(and(eq(needsActionLetters.accountId, accountId), eligible,
      or(
        like(needsActionLetters.domain, `%@${host}`), like(needsActionLetters.domain, `%@%.${host}`),
        pressed === undefined ? undefined : eq(needsActionLetters.messageId, pressed),
      )));
  const excluded = new Set([value]);
  return rows.filter(({ sender }) => isNeedsActionExcluded(sender, excluded)).map(({ id }) => id);
}

async function closeCovered(tx: Tx, accountId: string, value: string, now: Date, pressed?: string): Promise<NeedsActionReturned[]> {
  const ids = await coveredLetters(tx, accountId, value, inAction(), pressed);
  if (ids.length === 0) return [];
  const rows = await tx.update(needsActionLetters)
    .set({ outcome: "not_action", resolvedAt: now })
    .where(and(eq(needsActionLetters.accountId, accountId), inArray(needsActionLetters.messageId, ids)))
    .returning({ messageId: needsActionLetters.messageId, place: needsActionLetters.place });
  await touchLetters(tx as unknown as LedgerTx, accountId, ids);
  return rows;
}

async function lockLetterForRead(
  tx: Tx, accountId: string, messageId: string,
): Promise<{ unread: boolean; lastReadAt: Date | null } | undefined> {
  const [row] = await dialect(tx).forUpdate(tx.select({
    unread: messages.unread, lastReadAt: messages.lastReadAt,
  }).from(messages).where(and(eq(messages.id, messageId), eq(messages.accountId, accountId), isNull(messages.deletedAt))),
  { mode: "no key update" });
  return row;
}

async function writeActionRead(tx: Tx, accountId: string, messageId: string, unread: boolean, now: Date) {
  await tx.update(messages).set({
    unread, lastReadAt: unread ? null : now, updatedAt: now, ...(unread ? { openReadAt: null } : {}),
  }).where(and(eq(messages.id, messageId), eq(messages.accountId, accountId)));
  await upsertDesiredSeen(tx, messageId, unread, !unread, now);
}

async function undoActionRead(
  tx: Tx, accountId: string, messageId: string, settledAt: Date, now: Date,
  letter: Awaited<ReturnType<typeof lockLetterForRead>>,
): Promise<void> {
  if (!letter || letter.unread || letter.lastReadAt?.getTime() !== settledAt.getTime()) return;
  const [flag] = await tx.select({ decidedAt: flagState.decidedAt, seen: flagState.desiredSeen }).from(flagState)
    .where(and(eq(flagState.accountId, accountId), eq(flagState.messageId, messageId)));
  if (flag?.seen && flag.decidedAt?.getTime() === settledAt.getTime()) {
    await writeActionRead(tx, accountId, messageId, true, now);
  }
}

/**
 * A PRESS ON A LIFTED LETTER, in one transaction:
 * - `done`: Done. The lift stays in Action (under Earlier once the letter is read; the settlement marks it read).
 * - `moved`: Move to its own place (or any move a device reports): it leaves Action, no exclusion.
 * - `not_action`: Not action. The sender's address goes on Excluded (`learned`, naming this letter) and EVERY
 *   lift in Action from that address closes with it, under one stamp, so one Undo takes all of it back.
 */
export async function resolveNeedsAction(
  db: Tx, accountId: string, messageId: string, outcome: Exclude<NeedsActionOutcome, "off">, now = new Date(),
): Promise<NeedsActionResolved> {
  const none: NeedsActionResolved = { resolved: false, excluded: null, settledAt: null, returned: [] };
  return withActionLock(db, accountId, async (tx) => {
    const own = and(eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.messageId, messageId));
    // Done closes only a lift not yet Done; the others close any lift still in Action.
    const open = outcome === "done"
      ? and(eq(needsActionLetters.verdict, "yes"), isNull(needsActionLetters.outcome))
      : inAction();
    if (outcome !== "not_action") {
      const letter = outcome === "done" ? await lockLetterForRead(tx, accountId, messageId) : undefined;
      if (outcome === "done" && !letter) return none;
      const [row] = await tx.update(needsActionLetters).set({ outcome, resolvedAt: now }).where(and(own, open))
        .returning({ messageId: needsActionLetters.messageId, place: needsActionLetters.place });
      if (!row) return none;
      if (letter?.unread) await writeActionRead(tx, accountId, messageId, false, now);
      await touchLetters(tx as unknown as LedgerTx, accountId, [messageId]);
      return { resolved: true, excluded: null, settledAt: now, returned: outcome === "moved" ? [row] : [] };
    }
    const [row] = await tx.select({ sender: messages.fromAddress }).from(needsActionLetters)
      .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
      .where(and(own, open)).limit(1);
    if (!row) return none;
    const sender = senderAddressOf(row.sender);
    const added = sender !== null && (await insertExclusion(tx, accountId, sender, true, now, messageId)) === "added";
    const returned = sender !== null
      ? await closeCovered(tx, accountId, sender, now, messageId)
      : await tx.update(needsActionLetters).set({ outcome: "not_action", resolvedAt: now }).where(and(own, open))
        .returning({ messageId: needsActionLetters.messageId, place: needsActionLetters.place });
    if (sender === null) await touchLetters(tx as unknown as LedgerTx, accountId, [messageId]);
    if (added) await touchSettings(tx, accountId);
    const pressed = returned.filter((r) => r.messageId === messageId);
    return {
      resolved: true, excluded: added ? sender : null, settledAt: now,
      returned: [...pressed, ...returned.filter((r) => r.messageId !== messageId)],
    };
  });
}

/**
 * UNDO of ONE press, named by its stamp (`settledAt`, what the press was answered): the lift is in Action
 * again, with a new `opened_at`. A settlement made on another device carries another stamp and is never
 * reopened. For Not action: every letter that press sent back reopens, and the exclusion it added (`learned_by`
 * this letter) goes. One lift per matter: when a newer letter of the same matter was lifted since, that lift
 * stands for the matter and this one stays settled. Answers the letters reopened (none: nothing to undo).
 */
export async function reopenNeedsAction(
  db: Tx, accountId: string, messageId: string, settledAt: Date, now = new Date(),
): Promise<string[] | false> {
  return withActionLock(db, accountId, async (tx) => {
    const named = and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.verdict, "yes"),
      isNotNull(needsActionLetters.outcome), eq(needsActionLetters.resolvedAt, settledAt),
    );
    const [row] = await tx.select({
      matter: needsActionLetters.matter, outcome: needsActionLetters.outcome, sender: messages.fromAddress,
    }).from(needsActionLetters)
      .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
      .where(and(named, eq(needsActionLetters.messageId, messageId))).limit(1);
    if (!row || row.outcome === "off") return false;
    let reopened: string[] = [];
    if (row.outcome === "not_action") {
      const sender = senderAddressOf(row.sender);
      const settled = and(named, eq(needsActionLetters.outcome, "not_action"));
      const ids = sender === null ? [messageId] : await coveredLetters(tx, accountId, sender, settled, messageId);
      reopened = (await tx.update(needsActionLetters).set({ outcome: null, resolvedAt: null, openedAt: now })
        .where(and(settled, inArray(needsActionLetters.messageId, ids)))
        .returning({ id: needsActionLetters.messageId })).map((r) => r.id);
      const removed = await tx.delete(needsActionExclusions).where(and(
        eq(needsActionExclusions.accountId, accountId), eq(needsActionExclusions.learned, true),
        eq(needsActionExclusions.learnedBy, messageId), eq(needsActionExclusions.createdAt, settledAt),
      )).returning({ value: needsActionExclusions.value });
      if (removed.length > 0) await touchSettings(tx, accountId);
    } else {
      // ONE OPEN LIFT PER MATTER: when a newer letter of the same matter was lifted since, that lift stands for
      // it, and this one stays settled.
      const newer = row.matter
        ? await readStandingNeedsActionLifts(tx as unknown as Tx, accountId, { messageId, matter: row.matter })
        : [];
      if (newer.length === 0) {
        const letter = row.outcome === "done" ? await lockLetterForRead(tx, accountId, messageId) : undefined;
        reopened = (await tx.update(needsActionLetters).set({ outcome: null, resolvedAt: null, openedAt: now })
          .where(and(named, eq(needsActionLetters.messageId, messageId)))
          .returning({ id: needsActionLetters.messageId })).map((r) => r.id);
        if (row.outcome === "done" && reopened.length > 0) {
          await undoActionRead(tx, accountId, messageId, settledAt, now, letter);
        }
      }
    }
    await touchLetters(tx as unknown as LedgerTx, accountId, reopened.length > 0 ? reopened : [messageId]);
    return reopened;
  });
}

/**
 * EXCLUDE A SENDER BY HAND: the domain or address goes on Excluded and, in the same transaction, every lift in
 * Action it covers goes back to its own place (`not_action`, one stamp). Answers false when the list is full.
 */
export async function excludeNeedsActionSender(
  db: Tx, accountId: string, value: string, now = new Date(),
): Promise<{ added: boolean; settledAt: Date; returned: NeedsActionReturned[] }> {
  return withActionLock(db, accountId, async (tx) => {
    const added = await insertExclusion(tx, accountId, value, false, now, null);
    if (added === "full") return { added: false, settledAt: now, returned: [] };
    const returned = await closeCovered(tx, accountId, value, now);
    if (added === "added") await touchSettings(tx, accountId);
    return { added: true, settledAt: now, returned };
  });
}

/**
 * TAKE A SENDER OFF EXCLUDED; with `settledAt` (the Undo of an exclusion by hand), every lift that exclusion sent
 * back is in Action again. Answers the letters reopened.
 */
export async function includeNeedsActionSender(
  db: Tx, accountId: string, value: string, settledAt: Date | null = null, now = new Date(),
): Promise<string[]> {
  return withActionLock(db, accountId, async (tx) => {
    const removed = await deleteExclusion(tx, accountId, value);
    if (settledAt === null) {
      if (removed) await touchSettings(tx, accountId);
      return [];
    }
    const eligible = and(eq(needsActionLetters.verdict, "yes"),
      eq(needsActionLetters.outcome, "not_action"), eq(needsActionLetters.resolvedAt, settledAt));
    const covered = await coveredLetters(tx, accountId, value, eligible);
    const ids = (await tx.update(needsActionLetters).set({ outcome: null, resolvedAt: null, openedAt: now })
      .where(and(eq(needsActionLetters.accountId, accountId), eligible, inArray(needsActionLetters.messageId, covered)))
      .returning({ id: needsActionLetters.messageId })).map((r) => r.id);
    await touchLetters(tx as unknown as LedgerTx, accountId, ids);
    if (removed) await touchSettings(tx, accountId);
    return ids;
  });
}

/** What turning Action off closed, and what its one Undo needs back. */
export interface NeedsActionOff {
  settledAt: Date;
  /** The switches' stamps as they stood: Undo restores them (On's watermark is kept, not moved). */
  since: Date | null;
  screenedSince: Date | null;
  /** Every lift that was in Action, each sent back to `place`. */
  returned: NeedsActionReturned[];
}

/**
 * TURN ACTION OFF, in ONE transaction: both switches off, and every lift in Action closes with `off` under one
 * stamp, each letter touched so every device's mirror drops it at once. Nothing moves on the server. The
 * stamps are answered for the Undo. Off already: nothing closes.
 */
export async function turnNeedsActionOff(db: Tx, accountId: string, now = new Date()): Promise<NeedsActionOff> {
  return withActionLock(db, accountId, async (tx) => {
    const [settings] = await tx.select().from(accountSettings).where(eq(accountSettings.accountId, accountId));
    const since = stampOf(settings?.needsActionAt);
    const screenedSince = since === null ? null : stampOf(settings?.needsActionScreenedAt);
    const latestOff = settings?.needsActionOff;
    const settledAt = new Date(Math.max(now.getTime(), since?.getTime() ?? 0, screenedSince?.getTime() ?? 0,
      latestOff ? Date.parse(latestOff.settledAt) + 1 : 0));
    if (since !== null) {
      await tx.update(accountSettings).set({
        needsActionAt: null, needsActionScreenedAt: null, updatedAt: now,
        needsActionOff: { settledAt: settledAt.toISOString(), since: since.toISOString(), screenedSince: screenedSince?.toISOString() ?? null },
      }).where(eq(accountSettings.accountId, accountId));
    }
    const returned = await tx.update(needsActionLetters).set({ outcome: "off", resolvedAt: settledAt })
      .where(and(eq(needsActionLetters.accountId, accountId), inAction()))
      .returning({ messageId: needsActionLetters.messageId, place: needsActionLetters.place });
    await touchLetters(tx as unknown as LedgerTx, accountId, returned.map((r) => r.messageId));
    if (since !== null) await touchSettings(tx, accountId);
    return { settledAt, since, screenedSince, returned };
  });
}

/** Restore the watermarks and letters of the current Off operation. */
export async function undoNeedsActionOff(db: Tx, accountId: string, o: {
  settledAt: Date; since: Date; screenedSince: Date | null;
}, now = new Date()): Promise<string[] | null> {
  return withActionLock(db, accountId, async (tx) => {
    const [settings] = await tx.select().from(accountSettings).where(eq(accountSettings.accountId, accountId));
    const off = settings?.needsActionOff;
    if (settings?.needsActionAt !== null || !off || off.settledAt !== o.settledAt.toISOString() ||
      off.since !== o.since.toISOString() || off.screenedSince !== (o.screenedSince?.toISOString() ?? null)) return null;
    await tx.update(accountSettings).set({
      needsActionAt: new Date(off.since), needsActionScreenedAt: off.screenedSince === null ? null : new Date(off.screenedSince),
      updatedAt: now,
    }).where(eq(accountSettings.accountId, accountId));
    const ids = (await tx.update(needsActionLetters).set({ outcome: null, resolvedAt: null, openedAt: now })
      .where(and(
        eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.verdict, "yes"),
        eq(needsActionLetters.outcome, "off"), eq(needsActionLetters.resolvedAt, o.settledAt),
      ))
      .returning({ id: needsActionLetters.messageId })).map((r) => r.id);
    await touchLetters(tx as unknown as LedgerTx, accountId, ids);
    await touchSettings(tx, accountId);
    return ids;
  });
}

/** A lift in Action, where it was lifted from and where its letter stands now, and since when. */
export interface NeedsActionLiftPlace {
  messageId: string;
  place: string | null;
  folder: string;
  /** When the letter's place last changed (`folder_state.updated_at`). */
  at: Date;
}

/**
 * THE LIFTS IN ACTION WHOSE LETTER'S PLACE LAST CHANGED BEFORE `before`: what the pass reads to close, as
 * `moved`, a lift whose letter left its own place a while ago (the caller judges "left" by
 * `needsActionLiftStands`). The account's lifts in Action are few.
 */
export async function readNeedsActionLiftPlaces(db: Tx, accountId: string, before: Date, limit = 200): Promise<NeedsActionLiftPlace[]> {
  const d = dialect(db);
  return db.select({
    messageId: needsActionLetters.messageId, place: needsActionLetters.place, folder: folderState.desiredFolder,
    at: folderState.updatedAt,
  })
    .from(needsActionLetters)
    .innerJoin(folderState, eq(folderState.messageId, needsActionLetters.messageId))
    .where(and(eq(needsActionLetters.accountId, accountId), inAction(), sql`${folderState.updatedAt} < ${d.ts(before)}`))
    .limit(limit);
}

/** Close the named lifts still in Action as `moved` (their letters left their own place), telling every mirror. */
export async function closeMovedNeedsActionLifts(
  db: Tx, accountId: string, messageIds: readonly string[], now = new Date(),
): Promise<number> {
  if (messageIds.length === 0) return 0;
  return withActionLock(db, accountId, async (tx) => {
    const ids = (await tx.update(needsActionLetters).set({ outcome: "moved", resolvedAt: now })
      .where(and(eq(needsActionLetters.accountId, accountId), inAction(), inArray(needsActionLetters.messageId, [...messageIds])))
      .returning({ id: needsActionLetters.messageId })).map((r) => r.id);
    await touchLetters(tx as unknown as LedgerTx, accountId, ids);
    return ids.length;
  });
}

/** An open lift as the repeat check reads it: where it was lifted from, and where its letter stands now. */
export interface StandingNeedsActionLift {
  messageId: string;
  place: string | null;
  folder: string;
}

/** The SQL form of a standing lift: in its origin and in none of the bottom piles. */
function standingLift(tx: Tx, accountId: string) {
  return and(
    inArray(folderState.desiredFolder, LIFT_FOLDERS),
    or(
      isNull(needsActionLetters.place), eq(needsActionLetters.place, ""),
      eq(folderState.desiredFolder, needsActionLetters.place),
      and(inArray(folderState.desiredFolder, NEWS_SPELLINGS), inArray(needsActionLetters.place, NEWS_SPELLINGS)),
    ),
    notExists(tx.select({ id: messageStates.id }).from(messageStates).where(and(
      eq(messageStates.accountId, accountId), eq(messageStates.messageId, needsActionLetters.messageId),
      inArray(messageStates.state, ["reply_later", "set_aside", "bubbled_up"]),
    ))),
  );
}

function unreadStandingLifts(tx: Tx, accountId: string) {
  return tx.select({ messageId: needsActionLetters.messageId, place: needsActionLetters.place, folder: folderState.desiredFolder })
    .from(needsActionLetters)
    .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
    .innerJoin(folderState, and(eq(folderState.messageId, needsActionLetters.messageId), eq(folderState.accountId, accountId)));
}

/** The message ids a windowed snapshot carries beyond the usual window. */
export function unreadNeedsActionTail(tx: Tx, accountId: string) {
  return unreadStandingLifts(tx, accountId).where(and(
    eq(needsActionLetters.accountId, accountId), inAction(),
    eq(messages.unread, true), isNull(messages.deletedAt), standingLift(tx, accountId),
  ));
}

const OPEN_LIFTS_READ = 20;

/**
 * THE OPEN LIFTS A NEW LETTER MAY REPEAT: of the same matter (`matter`), never the letter itself, and only while
 * UNREAD and not Done: a lift the person read, or closed, holds no repeat back, so the new letter is asked about
 * and lifted as new. Whether one still STANDS (its letter still where it was lifted from) is the caller's rule
 * (`needsActionLiftStands`), read off `place` and `folder`, the same pair `MessageDTO.needsAction` is shown by;
 * the read already leaves out a lift whose letter was moved, so old moved lifts never crowd a standing one out of
 * the limit. One indexed read, the account's matter index.
 */
export async function readStandingNeedsActionLifts(db: Tx, accountId: string, o: {
  messageId: string; matter: string;
}): Promise<StandingNeedsActionLift[]> {
  if (o.matter === "") return [];
  return unreadStandingLifts(db, accountId)
    .where(and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.verdict, "yes"),
      isNull(needsActionLetters.outcome), ne(needsActionLetters.messageId, o.messageId), isNull(messages.deletedAt),
      eq(messages.unread, true), eq(needsActionLetters.matter, o.matter), standingLift(db, accountId),
    ))
    .limit(OPEN_LIFTS_READ);
}

/** A repeat skipped while a lift of its matter stood. */
export interface NeedsActionRepeat {
  messageId: string;
  matter: string;
}

/** The repeats of letters that arrived after `after`: the ones a release may give back. */
export async function readNeedsActionRepeats(db: Tx, accountId: string, after: Date, limit = 200): Promise<NeedsActionRepeat[]> {
  const d = dialect(db);
  const rows = await db.select({ messageId: needsActionLetters.messageId, matter: needsActionLetters.matter })
    .from(needsActionLetters)
    .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
    .where(and(
      eq(needsActionLetters.accountId, accountId), eq(needsActionLetters.verdict, "skipped"),
      eq(needsActionLetters.reason, NEEDS_ACTION_REPEAT), isNotNull(needsActionLetters.matter),
      sql`coalesce(${messages.arrivedAt}, ${messages.date}) > ${d.ts(after)}`,
    ))
    .limit(limit);
  return rows.flatMap((r) => (r.matter ? [{ messageId: r.messageId, matter: r.matter }] : []));
}

/**
 * GIVE REPEATS BACK: their rows go, and the next pass reads them as letters never judged, asked about like any
 * other new letter. Only rows still marked as repeats.
 */
export async function releaseNeedsActionRepeats(db: Tx, accountId: string, messageIds: readonly string[]): Promise<void> {
  if (messageIds.length === 0) return;
  await db.delete(needsActionLetters).where(and(
    eq(needsActionLetters.accountId, accountId), inArray(needsActionLetters.messageId, [...messageIds]),
    eq(needsActionLetters.verdict, "skipped"), eq(needsActionLetters.reason, NEEDS_ACTION_REPEAT),
  ));
}

/** The senders most recently checked (newest first), not excluded: the Excluded list's picks. */
export async function recentNeedsActionDomains(db: Tx, accountId: string, limit = 6): Promise<string[]> {
  const rows = await db.select({ domain: needsActionLetters.domain, sender: messages.fromAddress }).from(needsActionLetters)
    .innerJoin(messages, and(eq(messages.id, needsActionLetters.messageId), eq(messages.accountId, accountId)))
    .where(and(
      eq(needsActionLetters.accountId, accountId), ne(needsActionLetters.domain, ""),
      // A row only kept at intake was not checked.
      or(ne(needsActionLetters.verdict, "pending"), gt(needsActionLetters.attempts, 0)),
    ))
    .orderBy(desc(needsActionLetters.checkedAt))
    .limit(60);
  const held = new Set((await readNeedsActionExclusions(db, accountId)).map((e) => e.value));
  const out: string[] = [];
  for (const { domain, sender } of rows) {
    const value = domain.includes("@") ? senderAddressOf(sender) : domain;
    if (value === null || held.has(value) || isNeedsActionExcluded(sender, held) || out.includes(value)) continue;
    out.push(value);
    if (out.length === limit) break;
  }
  return out;
}

/** The account's lifts in Action (no outcome, or Done), for an account's erasure count and the tests: ids only. */
export async function openNeedsActionLifts(db: Tx, accountId: string): Promise<string[]> {
  const rows = await db.select({ id: needsActionLetters.messageId }).from(needsActionLetters)
    .where(and(eq(needsActionLetters.accountId, accountId), inAction()));
  return rows.map((r) => r.id);
}

/**
 * A PAIRED INSTALL'S COPY of the hosted lift: written from `MessageDTO.needsAction` on every record,
 * and gone when a later record carries none, so the local door re-emits what Cloud shows. `domain` is
 * a sender key for the host lookup. Address exclusions read the message sender itself.
 */
export async function putNeedsActionCopy(
  tx: Tx, of: { accountId: string; messageId: string; domain: string },
  field: { reason: string; deadline: string | null; place?: string; openedAt?: string } | null | undefined,
): Promise<void> {
  const where = and(eq(needsActionLetters.accountId, of.accountId), eq(needsActionLetters.messageId, of.messageId));
  if (!field) {
    await tx.delete(needsActionLetters).where(where);
    return;
  }
  const row = {
    verdict: "yes" as const, reason: field.reason.slice(0, 200), deadline: field.deadline,
    place: field.place ? field.place.slice(0, 200) : null, outcome: null, resolvedAt: null,
    openedAt: field.openedAt && Number.isFinite(Date.parse(field.openedAt)) ? new Date(field.openedAt) : null,
  };
  await tx.insert(needsActionLetters).values({ accountId: of.accountId, messageId: of.messageId, domain: of.domain, ...row })
    .onConflictDoUpdate({ target: needsActionLetters.messageId, set: row });
}
