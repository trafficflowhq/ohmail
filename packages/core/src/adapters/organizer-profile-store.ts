import { and, asc, desc, eq, gt, isNull, like, ne, sql } from "drizzle-orm";
import {
  accountSettings, awayResponders, contacts, idempotencyKeys, mailboxProfileMirror, mailboxes as mailboxesTbl,
  notifyRules as notifyRulesTbl, organizerRequests, rules as rulesTbl, tags as tagsTbl, IDEMPOTENCY_TTL_MS,
  clearRuleRemovals, createPressesSince, endGraduationOfRule, fenceErased, lockAccountRuleKeys, lockSettingsStamp, moveSettingsStamp, newestOwnProfileWriteBefore, newestProfileImport,
  profileImportResolutionExists, readRuleRemovals, recordChanges, recordProfileImportResolution, recordRuleRemovals, rerouteOwnHeldBag,
  resolveImportAsk, ruleDelta, ruleRemovalKey, rulesTheActWrote, RULE_REMOVAL_MAX_AGE_MS,
  adoptPreferences, readPreferences,
  type ChangeInput, type ImportAskRefusal, type LedgerTx, type ProfileFoundMarker, type StoredPreferences, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { billingFilingPolicy } from "../sender-check.js";
import { ruleMatchKey } from "../rule-order.js";
import { canonicalDestination } from "../types.js";
import { DEFAULT_STALE_AFTER_MS, clockSkewBoundMs } from "./organizer-lease.js";
import { DEFAULT_DORMANCY_DAYS } from "../rules.js";
import { AWAY_AUDIENCES, AWAY_THROTTLES, nextEnabledAt, type AwayAudience, type AwayThrottle } from "../away-eligibility.js";
import { awayScopeFitsAudience, isAwayPile, type AwayPile } from "../away-scope.js";
import {
  PROFILE_APPLIED_MAX, PROFILE_LIST_MAX, applicableProfileRule, arrivesDecided, oversizedProfileList, namesProfileCopy,
  profilePayloadAsRead, profileScreenerAddress, readProfilePreferences, signatureReceipt, statesNothing,
  type ApplicableProfileRule, type OrganizerProfileDoc, type OrganizerProfilePayload, type ProfileListCounts, type ProfilePreferences,
  type ProfileLocator, type ProfileReadResult, type ProfileRemovedRule, type ProfileScreening,
} from "./organizer-profile.js";

/**
 * The serializer reads the organizer's configuration into the profile document: screened-in senders (`contacts` — a row there IS the screener's yes; the no
 * travels in `rules` as a `ohmail/Screened` destination), rules by natural keys, notification
 * opt-ins, the single autoresponder row, tag names. The rule's automatic mark travels without its
 * learning records. No credential column appears in any query. It sits below both callers —
 * the organizer's write-behind and the API's import surface — because "is the found document
 * already what the local store says" must be answered from the same serialization both use.
 */
export async function serializeOrganizerProfile(
  db: Tx, accountId: string, mailboxId: string,
): Promise<OrganizerProfilePayload> {
  return (await serializeOrganizerProfileCounted(db, accountId, mailboxId)).payload;
}

/** How many entries of each bounded list stayed out of the document — 0 under the bound. */
export type ProfileLeftOut = Record<keyof typeof PROFILE_LIST_MAX, number>;

/**
 * {@link serializeOrganizerProfile}, with what the list bound left out BESIDE the payload, never
 * in it (the key census pins the document). Each list is read one past its bound, so a list at
 * exactly the bound reads 0 and one past it reads 1. The payload is the store AS A READER READS IT
 * ({@link profilePayloadAsRead}): a row the reader reads otherwise (a priority past the bound, an
 * address with spaces, an empty name) is published as read, never rewritten in the store, and
 * `normalized` counts those entries per list, beside `leftOut`.
 */
export async function serializeOrganizerProfileCounted(
  db: Tx, accountId: string,
  /**
   * The mailbox, and it is why this function stopped being account-scoped (mail 0094). Everything
   * else here belongs to the ACCOUNT; `signature` does not — it is `mailboxes.signature`, the
   * text appended to mail sent from this address, and a person with two mailboxes has two of
   * them: serializing one account-wide would publish one mailbox's sign-off into the other's
   * document. Required rather than optional: an optional mailbox would default to no signature,
   * and a caller that forgot it would publish a document that silently drops the field — the
   * republish then reads as the person having cleared their signature.
   */
  mailboxId: string,
  /**
   * `applied`: also read the request ids this organizer applied ({@link OrganizerProfileDoc.applied}).
   * `removed`: also read the rules removed here ({@link OrganizerProfileDoc.removedRules}), `by` naming this store.
   */
  opts: { applied?: boolean; removed?: { by: string }; now?: Date } = {},
): Promise<{
  payload: OrganizerProfilePayload; leftOut: ProfileLeftOut; normalized: ProfileListCounts; screening: ProfileScreening; applied?: string[];
  removedRules?: ProfileRemovedRule[];
  /** What the account holds stated for every install, as a copy states it; `{}` while nothing is. */
  preferences: ProfilePreferences;
}> {
  // ONE SNAPSHOT, not five. Under READ COMMITTED each statement sees its own snapshot, so a
  // screener decide committing between the contacts read and the rules read would serialize a
  // TORN configuration — the contact without its promoted rule — and the document would say
  // something no store ever held (self-healing one flush later, but "a burst is one write" is
  // the contract, and a torn read is how it becomes two). REPEATABLE READ pins all five reads
  // to one snapshot; PGlite is real Postgres, so the same statement works on both stores.
  const [contactRows, ruleRows, notifyRows, awayRows, tagRows, mailboxRows, screening, appliedRows, removalRows, switchRows, held, automaticRules] = await db.transaction(async (tx) => {
    // Automatic provenance and the portable rule rows describe the same snapshot.
    const ruleRows = await tx.select({
      id: rulesTbl.id, kind: rulesTbl.kind, match: rulesTbl.match, destination: rulesTbl.destination,
      priority: rulesTbl.priority, enabled: rulesTbl.enabled, provenance: rulesTbl.provenance,
      subjectContains: rulesTbl.subjectContains, bodyContains: rulesTbl.bodyContains,
      personDecidedAt: rulesTbl.personDecidedAt, byOhmail: rulesTbl.byOhmail, updatedAt: rulesTbl.updatedAt,
    }).from(rulesTbl).where(eq(rulesTbl.accountId, accountId))
      .orderBy(sql`${rulesTbl.provenance} = 'promoted'`, desc(rulesTbl.createdAt), desc(rulesTbl.id))
      .limit(PROFILE_LIST_MAX.rules + 1);
    return [
      // Each list is the newest PROFILE_LIST_MAX of its kind, so the import on another machine
      // takes what this one publishes; automatic (promoted) rules are the first to stay behind.
      await tx.select({ address: contacts.address, name: contacts.name, source: contacts.source })
        .from(contacts).where(eq(contacts.accountId, accountId))
        .orderBy(desc(contacts.createdAt), desc(contacts.id)).limit(PROFILE_LIST_MAX.screener + 1),
      ruleRows,
      await tx.select({ kind: notifyRulesTbl.kind, target: notifyRulesTbl.target })
        .from(notifyRulesTbl).where(eq(notifyRulesTbl.accountId, accountId))
        .orderBy(desc(notifyRulesTbl.createdAt), desc(notifyRulesTbl.id)).limit(PROFILE_LIST_MAX.notifyRules + 1),
      // `subject` is not selected: the responder is reply-only since 0087 and the column is inert
      // until the 0.15 contract migration drops it. Reading it here would put a dead field back
      // into every published document.
      await tx.select({
        enabled: awayResponders.enabled, body: awayResponders.body,
        startsAt: awayResponders.startsAt, endsAt: awayResponders.endsAt,
        audience: awayResponders.audience, throttle: awayResponders.throttle,
        piles: awayResponders.piles,
      }).from(awayResponders).where(eq(awayResponders.accountId, accountId)),
      await tx.select({ name: tagsTbl.name }).from(tagsTbl).where(eq(tagsTbl.accountId, accountId))
        .orderBy(desc(tagsTbl.createdAt), desc(tagsTbl.id)).limit(PROFILE_LIST_MAX.tagNames + 1),
      // THE SIXTH READ, inside the same snapshot as the other five for the reason the comment
      // above gives: a signature edit committing between two statements would serialize a
      // configuration no store ever held. Scoped by ACCOUNT as well as by mailbox — a predicate
      // on the id alone would serialize whatever row carried that uuid, and the account column is
      // the only thing that makes "this mailbox is ours" a property of the query.
      await tx.select({
        signature: mailboxesTbl.signature,
        // The MARKUP half, in the same statement as the text for the reason the whole snapshot
        // exists: the two columns are written together by `setMailboxSignature` (a markup save
        // derives the text, a plain save clears the markup), so reading them apart could publish
        // a formatted sign-off beside somebody else's words.
        signatureHtml: mailboxesTbl.signatureHtml,
      }).from(mailboxesTbl)
        .where(and(eq(mailboxesTbl.id, mailboxId), eq(mailboxesTbl.accountId, accountId))),
      // THE SEVENTH READ, the window the envelope carries: the same snapshot, so a document never
      // publishes a window from a different instant than its payload.
      await readOrganizerScreening(tx as unknown as Tx, accountId),
      // THE EIGHTH READ: the requests applied in this snapshot, claimed in the apply's own
      // transaction, so a rule change and its request id are published together.
      opts.applied === true
        // Live keys only, before the bound: expired ones would crowd a fresh id out.
        ? await tx.select({ key: idempotencyKeys.key, responseJson: idempotencyKeys.responseJson }).from(idempotencyKeys)
          .where(and(
            eq(idempotencyKeys.accountId, accountId), like(idempotencyKeys.key, `${APPLIED_KEY_PREFIX}%`),
            gt(idempotencyKeys.expiresAt, opts.now ?? new Date()), isNull(idempotencyKeys.erasedAt),
          ))
          .orderBy(desc(idempotencyKeys.createdAt), desc(idempotencyKeys.key)).limit(PROFILE_APPLIED_MAX)
        : null,
      // THE NINTH READ: the rules removed here, in the same snapshot as the rules they must not name.
      opts.removed === undefined ? null : await readRuleRemovals(tx as unknown as Tx, accountId),
      // THE TENTH READ: the impersonation filing's switch (mail 0184), published only while off.
      await tx.select({ offAt: accountSettings.impersonationFilingOffAt }).from(accountSettings)
        .where(eq(accountSettings.accountId, accountId)).limit(1),
      // THE ELEVENTH READ: what the person stated for every install (mail 0210), from the row and from
      // nowhere else. The copy being replaced is never its source: an organizer that does not know the
      // key writes a copy without it, and the row is what states it again.
      await readPreferences(tx as unknown as Tx, accountId),
      await rulesTheActWrote(tx as unknown as Tx, accountId, ruleRows.slice(0, PROFILE_LIST_MAX.rules)),
    ] as const;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const away = awayRows[0];
  const leftOut: ProfileLeftOut = {
    screener: Math.max(0, contactRows.length - PROFILE_LIST_MAX.screener),
    rules: Math.max(0, ruleRows.length - PROFILE_LIST_MAX.rules),
    notifyRules: Math.max(0, notifyRows.length - PROFILE_LIST_MAX.notifyRules),
    tagNames: Math.max(0, tagRows.length - PROFILE_LIST_MAX.tagNames),
  };
  contactRows.splice(PROFILE_LIST_MAX.screener);
  ruleRows.splice(PROFILE_LIST_MAX.rules);
  notifyRows.splice(PROFILE_LIST_MAX.notifyRules);
  tagRows.splice(PROFILE_LIST_MAX.tagNames);
  const stored: OrganizerProfilePayload = {
    // A person's contact says so (NULL is a person's, mail 0148); an inferred one travels unstated.
    screener: contactRows.map((c) => ({
      address: c.address, ...(c.name === null ? {} : { name: c.name }),
      ...(c.source === "person" || c.source === null ? { source: "person" as const } : {}),
    })),
    rules: ruleRows.map((r) => ({
      kind: r.kind, match: r.match, destination: r.destination,
      priority: r.priority, enabled: r.enabled, provenance: r.provenance,
      ...(r.subjectContains === null ? {} : { subjectContains: r.subjectContains }),
      ...(r.bodyContains === null ? {} : { bodyContains: r.bodyContains }),
      ...(r.personDecidedAt === null ? {} : { personDecidedAt: r.personDecidedAt.toISOString() }),
      ...(automaticRules.has(r.id) || (r.personDecidedAt === null && r.destination === "ohmail/Quarantine")
        ? { byOhmail: automaticRules.has(r.id) } : {}),
      // The rule's age travels outside the fingerprint, so the import on another install keeps it.
      updatedAt: r.updatedAt.toISOString(),
    })),
    notifyRules: notifyRows.map((n) => ({ kind: n.kind, target: n.target })),
    awayResponder: away === undefined ? null : {
      enabled: away.enabled,
      body: away.body,
      throttle: away.throttle,
      startsAt: away.startsAt === null ? null : away.startsAt.toISOString(),
      endsAt: away.endsAt === null ? null : away.endsAt.toISOString(),
      audience: away.audience,
      // The row's own scope, so it reaches the person's other computers. `canonicalizeProfilePayload`
      // sorts and dedupes it; this is the stored value.
      piles: [...away.piles],
    },
    tagNames: tagRows.map((t) => t.name),
    // NO ROW READS AS NO SIGNATURE, which is also what a NULL column reads as. They are the same
    // answer here on purpose: a mailbox that is not this account's is not a state this serializer
    // can report on, and its caller has already established the mailbox before asking.
    signature: mailboxRows[0]?.signature ?? null,
    /* PRESENT ONLY WHEN THERE IS MARKUP — the payload's optional key, so a mailbox whose
       signature is plain serializes byte for byte the document this serializer wrote before the
       field existed. `canonicalizeProfilePayload` applies the same rule again and drops markup
       with no text beside it; stating it here keeps the RAW payload the key census reads honest
       about what the store actually holds. */
    ...(mailboxRows[0]?.signatureHtml ? { signatureHtml: mailboxRows[0].signatureHtml } : {}),
    // PRESENT ONLY WHILE OFF: on is the default, and a copy never states it.
    ...((switchRows[0]?.offAt ?? null) !== null ? { impersonationFiling: false as const } : {}),
  };
  const { payload, changed: normalized } = profilePayloadAsRead(stored);
  return {
    payload, leftOut, normalized, screening, ...(appliedRows === null ? {} : appliedOf(appliedRows)),
    ...(removalRows === null || opts.removed === undefined ? {} : removedOf(removalRows, ruleRows, leftOut.rules, opts.removed.by, opts.now ?? new Date())),
    preferences: preferencesOfStore(held),
  };
}

/**
 * THE ROW'S PAIRS AS A COPY STATES THEM: the instant in the form a copy carries, and the whole
 * through the copy's own reader, so a stored word no set has is not published.
 */
export function preferencesOfStore(held: StoredPreferences): ProfilePreferences {
  return readProfilePreferences({
    ...(held.subject === undefined ? {} : { subject: { value: held.subject.value, at: held.subject.at.toISOString() } }),
  });
}

/** What the account holds stated for every install, as a copy would state it now ({@link preferencesOfStore}). */
export async function readStatedPreferences(db: Tx, accountId: string): Promise<ProfilePreferences> {
  return preferencesOfStore(await readPreferences(db, accountId));
}

/**
 * THE MEMBERS A FOUND COPY'S STATEMENT IS TAKEN IN FOR WITH NO QUESTION, a closed list. Only a closed word
 * that any later press of the person outranks may stand here: a member that can change what a notice or
 * a device shows is taken from another install's copy only inside the person's Import answer, so a member
 * not named here is never taken in by this door.
 */
export const PREFERENCES_ADOPTED_FREELY: ReadonlyArray<keyof ProfilePreferences> = ["subject"];

/**
 * The statements of a found copy this clock takes: the copy's key through its reader once more, with
 * the latest instant a statement may carry here, and of its members those on `freely` alone. `{}` when
 * it states nothing a store may take.
 */
export function adoptableProfilePreferences(
  doc: Pick<OrganizerProfileDoc, "preferences">, now: Date,
  freely: ReadonlyArray<keyof ProfilePreferences> = PREFERENCES_ADOPTED_FREELY,
): ProfilePreferences {
  const read = readProfilePreferences(doc.preferences, now.getTime() + clockSkewBoundMs(DEFAULT_STALE_AFTER_MS));
  return Object.fromEntries(freely.filter((m) => read[m] !== undefined).map((m) => [m, read[m]])) as ProfilePreferences;
}

/**
 * WHAT A FOUND COPY STATES FOR EVERY INSTALL, TAKEN INTO THIS STORE WITH NO QUESTION ASKED: the one
 * door both takers use, the organizer at its takeover and the reader at each new copy. The key is
 * outside the payload, so it is no part of any Import. The copy is read again through its reader
 * with this clock: an instant further ahead than the lease lets two clocks differ is not stated.
 * What the copy does not state changes nothing here, and a statement no newer than the held one
 * changes nothing either, nor a member off the closed list ({@link PREFERENCES_ADOPTED_FREELY}, or
 * `freely` where a caller names its own). Inside the caller's transaction. Returns the members that moved.
 */
export async function adoptProfilePreferences(
  tx: LedgerTx,
  o: { accountId: string; doc: Pick<OrganizerProfileDoc, "preferences">; now: Date; freely?: ReadonlyArray<keyof ProfilePreferences> },
): Promise<Array<keyof ProfilePreferences>> {
  const stated = adoptableProfilePreferences(o.doc, o.now, o.freely);
  if (statesNothing(stated)) return [];
  return adoptPreferences(tx, o.accountId, {
    ...(stated.subject === undefined ? {} : { subject: { value: stated.subject.value, at: new Date(stated.subject.at) } }),
  }, o.now);
}

/**
 * The removals a copy publishes: none whose key still has a row (judged against the whole rules read,
 * so nothing when the bound cut it), none older than a year, NULL `by` as this store's id.
 */
function removedOf(
  rows: ReadonlyArray<{ ruleKey: string; kind: string; match: string; subjectContains: string | null; bodyContains: string | null; removedAt: Date; removedBy: string | null }>,
  live: ReadonlyArray<{ kind: string; match: string; subjectContains: string | null; bodyContains: string | null }>,
  rulesLeftOut: number, by: string, now: Date,
): { removedRules?: ProfileRemovedRule[] } {
  if (rulesLeftOut > 0) return {};
  const held = new Set(live.map((r) => ruleKey(r)));
  const oldest = now.getTime() - RULE_REMOVAL_MAX_AGE_MS;
  const removedRules: ProfileRemovedRule[] = [];
  for (const r of rows) {
    if (held.has(r.ruleKey) || r.removedAt.getTime() < oldest) continue;
    if (r.kind !== "sender" && r.kind !== "domain" && r.kind !== "header" && r.kind !== "share") continue;
    removedRules.push({
      kind: r.kind, match: r.match,
      ...(r.subjectContains === null ? {} : { subjectContains: r.subjectContains }),
      ...(r.bodyContains === null ? {} : { bodyContains: r.bodyContains }),
      removedAt: r.removedAt.toISOString(), by: r.removedBy ?? by,
    });
  }
  return { removedRules };
}

const APPLIED_KEY_PREFIX = "meta-request:";

/**
 * The applied ids, newest first; the JSON is read here so the read runs on SQLite too. A read that
 * hit its bound may have left ids out, so it states nothing and a reader falls back.
 */
function appliedOf(rows: ReadonlyArray<{ key: string; responseJson: unknown }>): { applied?: string[] } {
  if (rows.length >= PROFILE_APPLIED_MAX) return {};
  const applied: string[] = [];
  for (const r of rows) {
    const json = r.responseJson as { applied?: unknown } | null;
    if (json?.applied === true) applied.push(r.key.slice(APPLIED_KEY_PREFIX.length));
  }
  return { applied };
}

/**
 * THE ORGANIZER'S SCREENING WINDOW, as the envelope publishes it — `account_settings`, resolved:
 * `dormancyDays` through core's default (a reader must never supply its own), a missing row is the
 * default sliding window. One row serves every mailbox the install organizes.
 */
export async function readOrganizerScreening(db: Tx, accountId: string): Promise<ProfileScreening> {
  const [row] = await db.select({
    baselineAt: accountSettings.screeningBaselineAt,
    dormancyDays: accountSettings.dormancyDays,
    scope: accountSettings.screeningScope,
  }).from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
  const days = row?.dormancyDays;
  return {
    baselineAt: row?.baselineAt == null ? null : new Date(row.baselineAt).toISOString(),
    dormancyDays: typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= 365 ? days : DEFAULT_DORMANCY_DAYS,
    scope: row?.scope === "all_time" ? "all_time" : "window",
  };
}

/**
 * THE TAG STORE'S NAME CEILING — the create refuses over it and the import skips over it. Here,
 * below both, because the organizer applies imports too and may not import the services package.
 */
export const MAX_TAG_NAME_CHARS = 40;

/**
 * The `classid` half of the import's `pg_advisory_xact_lock(int4, int4)`; the second half is
 * `hashtext(account_id)`. The merge reads the account's rule/notify/tag rows and acts on what it
 * read, so two concurrent applies (two tabs, or a press and the organizer's job) would each see
 * the pre-state and each insert. No single row to lock — the interesting case is the ABSENT row —
 * so the mutex is transaction-scoped, per account, taken FIRST, released at commit. No lock is
 * held across a network call: every caller reads the document before its transaction opens.
 */
export const PROFILE_IMPORT_LOCK_CLASS = 420_727_016;

/** What an import brings, in the units the confirm screen speaks. */
export interface ProfileImportCounts {
  screener: number;
  rules: number;
  notifyRules: number;
  tags: number;
  awayResponder: boolean;
  /** An offer: the copy carries a signature. A result: the copy's signature is this mailbox's now. */
  signature: boolean;
  /**
   * An offer, while the copy's signature would replace a DIFFERENT one this mailbox holds: that one's
   * `signatureReceipt`. The card says so, and its press sends it back as the consent to replace it.
   */
  signatureReplaces?: string;
  /** A result: the copy carried a signature, and the different one this mailbox held stayed. */
  signatureKept?: boolean;
  /** An offer: the rule removals the copy records, present only when above 0. */
  removedRules?: number;
}

export interface ProfileImportApplied {
  imported: ProfileImportCounts;
  /** Document rules that failed the product's own validation and were left out. */
  skippedRules: number;
  /** Local rule rows the document does not name, retired as dead on a former reader-only install. */
  retiredRules: number;
  /** The highest change_log seq the apply emitted, or null when everything was already there. */
  seq: number | null;
}

/** An unparseable responder date — the entry is skipped rather than the import refused. */
const INVALID_TERM = Symbol("invalid-term");

/**
 * PostgreSQL text cannot hold a NUL, so a public document's string carrying one would turn the
 * merge into a mid-transaction database error. Checked wherever a document string is stored.
 */
const hasNul = (v: string): boolean => v.includes("\u0000");

/**
 * The natural key a rule is merged under, keyed as every reader keys it (`ruleMatchKey`), so
 * `Alice@Example.com` and ` alice@example.com` are one key. A new row is stored as that key; an
 * existing row keeps its bytes. Terms are never `""` after normalization.
 */
const ruleKey = (r: { kind: string; match: string; subjectContains?: string | null; bodyContains?: string | null }): string => ruleRemovalKey(r);

const removalMargin = 2 * clockSkewBoundMs(DEFAULT_STALE_AFTER_MS);

/**
 * THE LOCAL RULE ROWS A TAKEOVER IMPORT RETIRES, of the ones the document does not name: only a row
 * whose removal the copy records, made after this store last had the rule (the removal less twice the
 * clock-skew bound later than the row's writes, a create pressed under its key, this store's own
 * earlier copy of the mailbox and its earlier Import into it), and none when anything is unknown.
 * Each guard must hold too: this copy (its rules and its removals) was not answered before (a Not now
 * or Replace); it skipped no rule and is under its bound; its instant parses; no other mailbox of the
 * account, removed ones included, is organized here; no copy of another live mailbox read here names
 * the key (and each has one); no applied rule request under the key was decided within the request horizon, unless it went
 * to this mailbox and the document's `applied` list names it.
 */
async function retirableRules(
  tx: LedgerTx, o: { accountId: string; mailboxId: string; doc: OrganizerProfileDoc; fingerprint: string; now: Date }, skippedRules: number,
  unnamed: ReadonlyArray<{
    id: string; kind: string; match: string; subjectContains: string | null; bodyContains: string | null; updatedAt: Date; createdAt: Date;
  }>,
  removedAt: ReadonlyMap<string, number>,
): Promise<string[]> {
  const removed = unnamed.filter((r) => removedAt.has(ruleKey(r)));
  if (removed.length === 0) return [];
  if (skippedRules !== 0 || o.doc.rules.length >= PROFILE_LIST_MAX.rules) return [];
  const docAt = Date.parse(o.doc.updatedAt);
  if (!Number.isFinite(docAt)) return [];
  // Read before this apply records its own answer: an earlier Not now or Replace means rows organized here since.
  if (await profileImportResolutionExists(tx, { accountId: o.accountId, mailboxId: o.mailboxId, fingerprint: o.fingerprint })) return [];
  const all = await tx.select({ id: mailboxesTbl.id, role: mailboxesTbl.organizerRole, status: mailboxesTbl.status })
    .from(mailboxesTbl).where(and(eq(mailboxesTbl.accountId, o.accountId), ne(mailboxesTbl.id, o.mailboxId)));
  // A removed mailbox organized here counts too: its own copy names these rows if it is added back.
  if (all.some((m) => m.role === "organizer")) return [];
  const named = new Set<string>();
  const read = all.filter((m) => m.status !== "disabled");
  if (read.length > 0) {
    const copies = await tx.select({ mailboxId: mailboxProfileMirror.mailboxId, doc: mailboxProfileMirror.doc })
      .from(mailboxProfileMirror).where(eq(mailboxProfileMirror.accountId, o.accountId));
    for (const m of read) {
      const list = (copies.find((c) => c.mailboxId === m.id)?.doc as { rules?: unknown } | null | undefined)?.rules;
      if (!Array.isArray(list)) return [];
      for (const e of list) {
        const k = keyOfEntry(e);
        if (k === null) return [];
        named.add(k);
      }
    }
  }
  const ids = Array.isArray(o.doc.applied) && o.doc.applied.length < PROFILE_APPLIED_MAX ? new Set(o.doc.applied) : null;
  const pressed = await tx.select({ id: organizerRequests.id, mailboxId: organizerRequests.mailboxId, payload: organizerRequests.payload })
    .from(organizerRequests).where(and(
      eq(organizerRequests.accountId, o.accountId), eq(organizerRequests.state, "applied"), like(organizerRequests.kind, "rule.%"),
      gt(organizerRequests.decidedAt, new Date(o.now.getTime() - IDEMPOTENCY_TTL_MS)),
    ));
  for (const p of pressed) {
    if (p.mailboxId === o.mailboxId && ids?.has(p.id)) continue;
    const k = keyOfEntry((p.payload as { key?: unknown } | null)?.key);
    if (k === null) return [];
    named.add(k);
  }

  /* What this store had since: its own copy written well before the imported one, and its earlier Import. A removal
     before either was made before this store last published or took in the rule, so it says nothing about it now. */
  const since = Math.max(
    (await newestOwnProfileWriteBefore(tx, { accountId: o.accountId, mailboxId: o.mailboxId, before: docAt - removalMargin })) ?? -Infinity,
    (await newestProfileImport(tx, { accountId: o.accountId, mailboxId: o.mailboxId })) ?? -Infinity,
  );
  const cutOf = (r: { kind: string; match: string; subjectContains: string | null; bodyContains: string | null }): number =>
    removedAt.get(ruleKey(r))! - removalMargin;
  const created = new Map<string, number>();
  for (const p of await createPressesSince(tx, o.accountId, new Date(Math.min(...removed.map(cutOf))))) {
    const k = ruleKey(p.key);
    created.set(k, Math.max(created.get(k) ?? -Infinity, p.at.getTime()));
  }
  return removed.filter((r) => {
    const cut = cutOf(r);
    return !named.has(ruleKey(r)) && cut > r.updatedAt.getTime() && cut > r.createdAt.getTime() && cut > since
      && !(cut <= (created.get(ruleKey(r)) ?? -Infinity));
  }).map((r) => r.id);
}

/** The newest removal the copy records per key: none after the copy, none ahead of this clock's skew bound. */
function recordedRemovals(doc: OrganizerProfileDoc, now: Date): Map<string, { at: number; e: ProfileRemovedRule }> {
  const docAt = Date.parse(doc.updatedAt);
  const ahead = now.getTime() + clockSkewBoundMs(DEFAULT_STALE_AFTER_MS);
  const out = new Map<string, { at: number; e: ProfileRemovedRule }>();
  for (const e of doc.removedRules ?? []) {
    const at = Date.parse(e.removedAt);
    if (!Number.isFinite(at) || !(at <= docAt) || at > ahead) continue;
    const k = ruleKey(e);
    if (!((out.get(k)?.at ?? -Infinity) >= at)) out.set(k, { at, e });
  }
  return out;
}

/** A rule entry's or a request key's {@link ruleKey}, or null where it does not say what a key says. */
function keyOfEntry(e: unknown): string | null {
  if (e === null || typeof e !== "object") return null;
  const r = e as Record<string, unknown>;
  const term = (v: unknown): string | null | undefined => (v === undefined || v === null ? null : typeof v === "string" ? v : undefined);
  const subjectContains = term(r.subjectContains);
  const bodyContains = term(r.bodyContains);
  if (typeof r.kind !== "string" || typeof r.match !== "string" || subjectContains === undefined || bodyContains === undefined) return null;
  return ruleKey({ kind: r.kind, match: r.match, subjectContains, bodyContains });
}

/** The destinations that screen a sender OUT of sight — where the app presents their held mail. */
const SCREEN_OUT_FOLDERS: ReadonlySet<string> = new Set(["ohmail/Screened", "ohmail/Quarantine"]);

/** A written rule that screens a sender out as a whole: its held bag follows it. */
const screensOut = (r: ApplicableProfileRule): r is ApplicableProfileRule & { kind: "sender" | "domain" } =>
  r.enabled && SCREEN_OUT_FOLDERS.has(r.destination) && (r.kind === "sender" || r.kind === "domain")
  && r.subjectContains === null && r.bodyContains === null;

/**
 * WHY A FRESH READ MAY NOT BE APPLIED UNDER `fingerprint` (its copy key, removals included), or null
 * when it may — the one decision the inline press and the organizer's job both make. The size refusal
 * comes BEFORE the fingerprint: hashing sorts and serializes the whole document, and a ceiling after
 * it bounds nothing but the transaction.
 */
export function importRefusalFor(fresh: ProfileReadResult, fingerprint: string): ImportAskRefusal | null {
  if (fresh.state === "newer") return "newer";
  if (fresh.state === "none") return "gone";
  if (fresh.state === "unreadable") return "unreadable";
  if (oversizedProfileList(fresh.doc)) return "too_large";
  return namesProfileCopy(fingerprint, fresh.doc, fresh.installId) ? null : "changed";
}

/** Locate an offered copy by the marker's writer and second. The body must still match the key. */
export function profileOfferLocator(marker: ProfileFoundMarker | null, fingerprint: string): ProfileLocator | undefined {
  if (marker?.state !== "found" || marker.fingerprint === null
    || typeof marker.installId !== "string" || typeof marker.updatedAt !== "string") return undefined;
  const at = Date.parse(marker.updatedAt);
  if (!Number.isFinite(at)) return undefined;
  const suffix = marker.fingerprint.indexOf("~");
  // A newer organizer can have recorded the same copy under its marked key.
  if (marker.fingerprint !== fingerprint && (suffix < 0 || !fingerprint.endsWith(marker.fingerprint.slice(suffix)))) {
    return undefined;
  }
  return { installId: marker.installId, second: Math.floor(at / 1000), fingerprint };
}

/**
 * THE IMPORT ITSELF — the serializer's inverse: a found document's sections written into the
 * store by natural keys, on the CALLER'S fenced transaction, the lock taken first. The profile
 * wins for every key it names, unnamed local rows stay; idempotent; no retroactive pass; rules
 * through the product's own validation (failures skipped). The resolution that releases the
 * organizer's hold and the ask's answer commit with the sections. Two callers, one merge: the
 * request that read the document in time, and the organizer's job when it did not.
 */
export async function applyOrganizerProfile(
  tx: LedgerTx,
  o: {
    accountId: string; mailboxId: string; doc: OrganizerProfileDoc; fingerprint: string; now: Date;
    /** The receipt of the signature the card said the copy's replaces, sent back by the press. */
    signatureReplaces?: string | null;
  },
): Promise<ProfileImportApplied> {
  // The consent stamp's row before the rule-key lock, left where it stands: the signature below is a consent answer.
  await lockSettingsStamp(tx, o.accountId, o.now);
  // The merge writes contacts and rules: the account's rule-key lock first, as every rules writer
  // takes it, so a Screener decision (rule-key, rules, then contacts) never waits crosswise on it.
  await lockAccountRuleKeys(tx as unknown as Tx, o.accountId);
  // Then, before any read the merge will act on — see {@link PROFILE_IMPORT_LOCK_CLASS}.
  await dialect(tx).advisoryLock(tx, PROFILE_IMPORT_LOCK_CLASS, o.accountId);
  /* Then this mailbox's row FOR UPDATE, before the first write: the merge updates it last, and
     taken there it came after the contacts and held mail it writes, out of every writer's order
     (shared earlier, two appliers would deadlock at that update). Both erasures refuse here too. */
  await fenceErased(tx as unknown as Tx, dialect(tx), {
    accountId: o.accountId, mailboxId: o.mailboxId, mailboxLock: "update",
  });
  const changes: ChangeInput[] = [];
  const now = o.now;

  // ── screener → contacts, keyed by address ──────────────────────────────────────────
  // Last entry wins within the document (the reader does not deduplicate), lowercased as
  // the format specifies; the row becomes the entry, display name included.
  const byAddress = new Map<string, { name: string | null; source: "person" | "inferred" }>();
  for (const s of o.doc.screener) {
    const address = profileScreenerAddress(s);
    if (address === null) continue;
    const name = s.name !== undefined && !hasNul(s.name) ? s.name : null;
    byAddress.set(address, { name, source: s.source === "person" ? "person" : "inferred" });
  }
  for (const address of [...byAddress.keys()].sort()) {
    const { name, source } = byAddress.get(address)!;
    /* The entry's source as the document states it, absent read as inferred (mail 0148): an
       older document fails closed for the identity fact. A document never upgrades a row this
       install holds, so an inferred contact stays inferred whatever a document says. */
    await tx.insert(contacts)
      .values({ accountId: o.accountId, address, name, source })
      .onConflictDoUpdate({
        target: [contacts.accountId, contacts.address],
        set: { name },
      });
  }

  // ── rules, merged per natural key ──────────────────────────────────────────────────
  const applicable: ApplicableProfileRule[] = [];
  let skippedRules = 0;
  for (const r of o.doc.rules) {
    const a = applicableProfileRule(r);
    if (a === null) skippedRules += 1;
    else applicable.push(a);
  }
  const docByKey = new Map<string, ApplicableProfileRule[]>();
  for (const a of applicable) {
    const k = ruleKey(a);
    const group = docByKey.get(k);
    if (group) group.push(a);
    else docByKey.set(k, [a]);
  }
  const localRules = await tx.select({
    id: rulesTbl.id, kind: rulesTbl.kind, match: rulesTbl.match, destination: rulesTbl.destination,
    priority: rulesTbl.priority, enabled: rulesTbl.enabled, provenance: rulesTbl.provenance,
    subjectContains: rulesTbl.subjectContains, bodyContains: rulesTbl.bodyContains,
    personDecidedAt: rulesTbl.personDecidedAt, byOhmail: rulesTbl.byOhmail,
    updatedAt: rulesTbl.updatedAt, createdAt: rulesTbl.createdAt,
  }).from(rulesTbl).where(eq(rulesTbl.accountId, o.accountId)).orderBy(asc(rulesTbl.createdAt), asc(rulesTbl.id));
  const localByKey = new Map<string, typeof localRules>();
  for (const row of localRules) {
    const k = ruleKey(row);
    const group = localByKey.get(k);
    if (group) group.push(row);
    else localByKey.set(k, [row]);
  }
  const screenOuts: ApplicableProfileRule[] = [];
  /* THE AGE THE RULE HAD WHERE IT WAS MADE, so the gap pass counts what it would have filed; an
     age the copy does not carry, or one later than now, is the import's own instant. */
  const ageOf = (w: ApplicableProfileRule): Date =>
    w.updatedAt !== null && w.updatedAt.getTime() <= now.getTime() ? w.updatedAt : now;
  for (const [key, docRows] of docByKey) {
    const localRows = localByKey.get(key) ?? [];
    const n = Math.max(docRows.length, localRows.length);
    for (let i = 0; i < n; i++) {
      const want = docRows[i];
      const have = localRows[i];
      if (want && have) {
        // A person's stamp applies to the destination they chose.
        const keptStamp = canonicalDestination(have.destination) === canonicalDestination(want.destination)
          ? have.personDecidedAt : null;
        const stamp = keptStamp ?? want.personDecidedAt;
        const byOhmail = stamp === null ? want.byOhmail : null;
        const same = have.destination === want.destination && have.priority === want.priority
          && have.enabled === want.enabled && have.provenance === want.provenance && have.byOhmail === byOhmail
          && (stamp === null) === (have.personDecidedAt === null);
        if (same) continue; // already the document's row — no write, no change row
        if (screensOut(want)) screenOuts.push({ ...want, byOhmail });
        await tx.update(rulesTbl).set({
          destination: want.destination, priority: want.priority,
          enabled: want.enabled, provenance: want.provenance, personDecidedAt: stamp, byOhmail, updatedAt: ageOf(want),
          // Deliberately NOT re-requesting the retroactive pass: an import restores
          // configuration; the travelling mailbox's mail was filed by its previous
          // organizer, and a confirm click must not become a bulk re-filing.
        }).where(and(eq(rulesTbl.id, have.id), eq(rulesTbl.accountId, o.accountId)));
        changes.push(ruleDelta(o.accountId, have.id, "update"));
      } else if (want) {
        // An older copy's allow of a sender its own Screener lists arrives as the person's: stamped
        // at the import, provenance kept. A row already held under the key takes the arm above.
        const decided = arrivesDecided(want, { stamped: o.doc.producer.stamped === true, admitted: byAddress });
        const [row] = await tx.insert(rulesTbl).values({
          accountId: o.accountId,
          kind: want.kind, match: want.kind === "header" ? want.match : ruleMatchKey(want.match),
          destination: want.destination,
          priority: want.priority, enabled: want.enabled, provenance: want.provenance,
          subjectContains: want.subjectContains, bodyContains: want.bodyContains,
          personDecidedAt: decided ? o.now : want.personDecidedAt,
          byOhmail: decided ? null : want.byOhmail,
          updatedAt: ageOf(want),
          retroRequestedAt: null,
        }).returning({ id: rulesTbl.id });
        // Made again here under its key: this store's removal of the key ends with it.
        await clearRuleRemovals(tx as unknown as Tx, o.accountId, [want]);
        changes.push(ruleDelta(o.accountId, row!.id, "create"));
        if (screensOut(want)) screenOuts.push(want);
      } else if (have) {
        // A surplus local duplicate of a key the document names — see the merge rule.
        await tx.delete(rulesTbl).where(and(eq(rulesTbl.id, have.id), eq(rulesTbl.accountId, o.accountId)));
        changes.push(ruleDelta(o.accountId, have.id, "delete"));
      }
    }
  }

  /* ── a local row the copy records as removed there, and does not name, is retired ─────
     The person removed it on the install that organized since; kept, it would go on filing here.
     Only when every guard holds ({@link retirableRules}). */
  const removals = recordedRemovals(o.doc, now);
  const retired = await retirableRules(
    tx, o, skippedRules, localRules.filter((r) => !docByKey.has(ruleKey(r))), new Map([...removals].map(([k, v]) => [k, v.at])),
  );
  for (const id of retired) {
    await tx.delete(rulesTbl).where(and(eq(rulesTbl.id, id), eq(rulesTbl.accountId, o.accountId)));
    changes.push(ruleDelta(o.accountId, id, "delete"));
  }
  // The copy's removals of keys with no row left here are this store's too, at their own instant and install.
  const gone = new Set(retired);
  const left = new Set([...docByKey.keys(), ...localRules.filter((r) => !gone.has(r.id)).map((r) => ruleKey(r))]);
  for (const [k, { at, e }] of removals) {
    if (left.has(k)) continue;
    await recordRuleRemovals(tx as unknown as Tx, o.accountId, [e], new Date(at), e.by, now);
  }

  /* ── the mail THIS organizer held at the gate for the senders those rules screen out ──
     The app presents a screened-out sender's held mail on the Screened-out shelf, so without
     this the mailbox would keep at the gate what every surface says is screened out. The
     rules still request no retro: only 'us' rows at the gate move (`rerouteOwnHeldBag`). */
  let rerouteSeq: bigint | null = null;
  for (const r of screenOuts) {
    const moved = await rerouteOwnHeldBag(tx, {
      accountId: o.accountId, kind: r.kind as "sender" | "domain", match: r.match,
      appliedFolder: r.destination, now, automatic: r.byOhmail === true, billingPolicy: billingFilingPolicy,
    });
    if (moved.lastSeq !== null) rerouteSeq = moved.lastSeq;
  }

  // ── notifyRules, keyed by (kind, target); the key is the whole value ───────────────
  const localNotify = await tx.select({ kind: notifyRulesTbl.kind, target: notifyRulesTbl.target })
    .from(notifyRulesTbl).where(eq(notifyRulesTbl.accountId, o.accountId));
  const notifyHave = new Map<string, number>();
  const notifyKey = (kind: string, target: string): string => JSON.stringify([kind, target.toLowerCase()]);
  for (const nr of localNotify) {
    const k = notifyKey(nr.kind, nr.target);
    notifyHave.set(k, (notifyHave.get(k) ?? 0) + 1);
  }
  let notifyApplied = 0;
  for (const nr of o.doc.notifyRules) {
    if (hasNul(nr.kind) || hasNul(nr.target)) continue;
    notifyApplied += 1;
    const k = notifyKey(nr.kind, nr.target);
    const have = notifyHave.get(k) ?? 0;
    if (have > 0) { notifyHave.set(k, have - 1); continue; }
    await tx.insert(notifyRulesTbl).values({
      accountId: o.accountId, kind: nr.kind, target: nr.target, createdAt: now,
    });
  }

  // ── awayResponder — the single per-account row, replaced wholly when the document
  //    carries one. The audience is narrowed, never widened, when unrecognised: a reply to
  //    a stranger cannot be recalled, and `screened_in` is the value the column's own
  //    default writes.
  let awayApplied = false;
  if (o.doc.awayResponder !== null) {
    const a = o.doc.awayResponder;
    const audience = (AWAY_AUDIENCES as readonly string[]).includes(a.audience) ? a.audience : "screened_in";
    const date = (v: string | null): Date | null | typeof INVALID_TERM => {
      if (v === null) return null;
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? INVALID_TERM : d;
    };
    const startsAt = date(a.startsAt);
    const endsAt = date(a.endsAt);
    // The section is applied WHOLE or not at all, under the away service's own rules: an
    // unparseable date silently becoming NULL would turn "away for a week" into an
    // unbounded responder — a widening this import must never be the door for — and a
    // reversed range is the same refusal the PUT gives. NUL-carrying text cannot be stored.
    const valid = startsAt !== INVALID_TERM && endsAt !== INVALID_TERM
      && !(startsAt !== null && endsAt !== null && startsAt.getTime() > endsAt.getTime())
      && !(a.body !== null && hasNul(a.body));
    if (valid) {
      awayApplied = true;
      const enabled = a.enabled === true;
      // The throttle is narrowed the same way the audience is, and for a sharper reason: an
      // unrecognised member here is a document written by a NEWER ohmail than this one, and the
      // safe reading of a rate we do not understand is the default rate rather than the fastest
      // one. `per_day` is the column's default and what 0087 wrote onto every migrated row.
      const throttle = (AWAY_THROTTLES as readonly string[]).includes(a.throttle)
        ? a.throttle as AwayThrottle : "per_day";
      /* THE SAME `nextEnabledAt` THE PUT USES — the one implementation, and this is the second
         writer it exists for. An import that lands on an account whose responder is ALREADY ON
         must not move the floor, or importing settings mid-trip would strand exactly the
         backlog `enabled_at` was added to keep answerable. */
      /* THE SCOPE (mail 0096), and only when the document STATES one. An absent field is a
         document written before the field existed — it says nothing about scope, so the stored
         value is left alone rather than reset to the column's Ohbox default, which would
         narrow the responder on every adoption from an older install. Unrecognised members are
         dropped, on the same argument the audience and throttle are narrowed on: a value this
         build cannot act on must not reach a column whose CHECK refuses it. */
      let piles = a.piles === undefined ? undefined : [...new Set(a.piles.filter(isAwayPile))];
      /* AND THE SCOPE MUST FIT THE AUDIENCE THIS IMPORT IS APPLYING. The Screener pile may only
         be answered with the wider audience, and the PUT enforces that UNGATED BY `enabled` —
         so a row left holding the Screener beside the narrower audience is one the pane cannot
         save at all, including the save that turns the responder OFF. That reaches the kept
         scope too: the document may change the audience while saying nothing about scope.
         Narrowed, as the audience and throttle are, because a document is not a person asking. */
      const keptOrStored = piles ?? (await tx.select({ piles: awayResponders.piles })
        .from(awayResponders).where(eq(awayResponders.accountId, o.accountId)).limit(1))[0]?.piles;
      if (keptOrStored !== undefined && !awayScopeFitsAudience(keptOrStored as AwayPile[], audience as AwayAudience)) {
        piles = (keptOrStored as AwayPile[]).filter((q) => awayScopeFitsAudience([q], audience as AwayAudience));
      }
      const [prevAway] = await tx.select({ enabledAt: awayResponders.enabledAt })
        .from(awayResponders).where(eq(awayResponders.accountId, o.accountId)).limit(1);
      const enabledAt = nextEnabledAt(prevAway?.enabledAt ?? null, enabled, now);
      await tx.insert(awayResponders).values({
        accountId: o.accountId, enabled,
        body: a.body,
        startsAt, endsAt,
        audience, throttle, enabledAt, updatedAt: now,
        ...(piles === undefined ? {} : { piles }),
      }).onConflictDoUpdate({
        target: awayResponders.accountId,
        // `subject` is neither read from the document nor written: the responder is reply-only
        // since 0087. A document produced by an older ohmail still carries one, and it is
        // ignored exactly as the PUT ignores a legacy client's.
        set: {
          enabled, body: a.body,
          startsAt, endsAt, audience, throttle, enabledAt, updatedAt: now,
          ...(piles === undefined ? {} : { piles }),
        },
      });
    }
  }

  // ── tagNames, keyed case-insensitively like the store's own uniqueness ─────────────
  const localTags = await tx.select({ name: tagsTbl.name }).from(tagsTbl)
    .where(eq(tagsTbl.accountId, o.accountId));
  const haveTag = new Set(localTags.map((t) => t.name.toLowerCase()));
  let tagsApplied = 0;
  for (const rawName of o.doc.tagNames) {
    // The tag store's own hygiene, applied to a public document's names: trimmed, bounded
    // by the same ceiling the create refuses over, never a control byte.
    const name = rawName.trim();
    if (name.length === 0 || name.length > MAX_TAG_NAME_CHARS || hasNul(name)) continue;
    tagsApplied += 1;
    if (haveTag.has(name.toLowerCase())) continue;
    haveTag.add(name.toLowerCase());
    const [row] = await tx.insert(tagsTbl).values({
      accountId: o.accountId, name, createdAt: now, updatedAt: now,
    }).returning({ id: tagsTbl.id });
    changes.push({ accountId: o.accountId, entityType: "tag", entityId: row!.id, op: "create", meta: null });
  }

  /**
   * signature — the one PER-MAILBOX field in the document (mail 0094), written to THIS mailbox,
   * scoped by account as well as id. AN IMPORT NEVER LOSES A SIGNATURE TYPED HERE (ruled
   * 2026-11-01): a copy with none leaves this mailbox's; a copy with a DIFFERENT one replaces it
   * only when the press names it by its receipt (the card said so), else it stays and the result
   * says so; a mailbox with none takes the copy's. Text and markup are one value, compared and
   * written together. The hold still ends: the `imported` answer below releases it whether or not
   * the store now says what the copy says (`profileImportWriteReleased`).
   */
  const [held] = await tx.select({ signature: mailboxesTbl.signature, signatureHtml: mailboxesTbl.signatureHtml })
    .from(mailboxesTbl).where(and(eq(mailboxesTbl.id, o.mailboxId), eq(mailboxesTbl.accountId, o.accountId)));
  const liveSignature = signatureReceipt(held?.signature, held?.signatureHtml);
  const copySignature = signatureReceipt(o.doc.signature, o.doc.signatureHtml);
  const signatureHere = copySignature !== null && copySignature === liveSignature;
  const signatureWritten = copySignature !== null && !signatureHere
    && (liveSignature === null || o.signatureReplaces === liveSignature);
  if (signatureWritten) {
    // Both halves: an absent markup key is "no formatting", `null` in the column.
    await tx.update(mailboxesTbl).set({ signature: o.doc.signature, signatureHtml: o.doc.signatureHtml ?? null })
      .where(and(eq(mailboxesTbl.id, o.mailboxId), eq(mailboxesTbl.accountId, o.accountId)));
    // Only a write the consent read answers moves its stamp and appends its settings row.
    await moveSettingsStamp(tx, o.accountId, now);
    changes.push({ accountId: o.accountId, entityType: "settings", entityId: o.accountId, op: "update", meta: null });
  }

  /* THE IMPERSONATION FILING'S OFF CHOICE (mail 0184) carried through an organizer change: a copy
     that says off turns it off here, once; a copy that says nothing changes nothing, so an import
     never turns the filing back on. The settings row was locked first, above. */
  if (o.doc.impersonationFiling === false) {
    await tx.insert(accountSettings).values({ accountId: o.accountId, impersonationFilingOffAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: accountSettings.accountId, set: { impersonationFilingOffAt: now, updatedAt: now },
        setWhere: isNull(accountSettings.impersonationFilingOffAt),
      });
  }

  // One allocation for every change row (contacts/notify/away are REST-only, so only the
  // rule and tag writes wake the mirrors), then the answer itself — in THIS transaction, so
  // the applied sections and the resolution that releases the organizer's hold are one
  // commit. A crash between them cannot leave settings applied with the hold still on.
  const seqs = await recordChanges(tx, changes);
  // Only a key that lost its last local row ends learning. A newer local decision still stands.
  for (const [k, { at, e }] of removals) {
    if (left.has(k) || !localByKey.has(k) || e.subjectContains || e.bodyContains) continue;
    await endGraduationOfRule(tx as unknown as Tx, o.accountId, e, new Date(at - removalMargin));
  }
  const applied: ProfileImportApplied = {
    // What ARRIVED, never what the document claimed: the difference is the skipped entries,
    // and a confirmation that repeated the claim would overstate the restore.
    imported: {
      screener: byAddress.size,
      rules: applicable.length,
      notifyRules: notifyApplied,
      tags: tagsApplied,
      awayResponder: awayApplied,
      signature: signatureWritten || signatureHere,
      ...(copySignature !== null && !signatureWritten && !signatureHere ? { signatureKept: true } : {}),
    },
    skippedRules,
    retiredRules: retired.length,
    seq: seqs.length > 0 ? Number(seqs[seqs.length - 1]) : rerouteSeq === null ? null : Number(rerouteSeq),
  };
  await recordProfileImportResolution(tx, {
    accountId: o.accountId, mailboxId: o.mailboxId, decision: "imported", fingerprint: o.fingerprint,
    result: { imported: applied.imported, skippedRules, retiredRules: retired.length }, at: now,
  });
  // The ask for this document, if one stands, is answered in the same commit (compare-and-set).
  await resolveImportAsk(tx, {
    accountId: o.accountId, mailboxId: o.mailboxId, fingerprint: o.fingerprint, outcome: "imported",
  });
  return applied;
}
