import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { folderState, mailboxes, messageInstances, messages } from "./schema-mail.js";
import { recordChange, type LedgerTx, type Tx } from "./change-log.js";
import type { Dialect } from "./dialect/index.js";
import { CUTLINE_GATE_FOLDER, mailboxCountsAsOwn, mailboxCountsAsOwnSql } from "./screener-cutline.js";
import { ruleMatchKey, ruleNamesSenderSql } from "./rule-match-sql.js";
import { authScreensSql } from "./screening-verdicts.js";

/**
 * THE ACCOUNT'S OWN ADDRESSES, AS THE ORGANIZER READS THEM — its mailboxes neither erased nor removed
 * (`mailboxCountsAsOwnSql`, the one definition), case-folded: the set {@link senderIsOwnSql} tests in
 * SQL, read whole for the router's gate, which decides in memory (`core/rules.ts#evaluateRules`).
 */
export async function readOwnAddresses(db: Tx, accountId: string): Promise<Set<string>> {
  const rows = await db.select({ address: mailboxes.address }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, accountId), mailboxCountsAsOwnSql(mailboxes)));
  return new Set(rows.map((r) => r.address.toLowerCase()).filter((a) => a !== ""));
}

/** Sender addresses the account has used, including restored history from removed mailboxes. */
export async function readHistoricalOwnAddresses(db: Tx, accountId: string): Promise<Set<string>> {
  const rows = await db.select({ address: mailboxes.address }).from(mailboxes)
    .where(eq(mailboxes.accountId, accountId));
  return new Set(rows.map(({ address }) => address.trim().toLowerCase()));
}

/** Whether a message in the joined mailbox has a copy in the folder the adapter resolved as Sent. */
export function messageInResolvedSentSql(): SQL<boolean> {
  return sql<boolean>`(
    coalesce(${messages.nativeLocator}->>'folder' = ${mailboxes.sentFolder}, false)
    or exists (
      select 1 from ${messageInstances}
      where ${messageInstances.messageId} = ${messages.id}
        and ${messageInstances.accountId} = ${messages.accountId}
        and ${messageInstances.mailboxId} = ${messages.mailboxId}
        and ${messageInstances.folder} = ${mailboxes.sentFolder}
    )
  )`;
}

/**
 * THE ACCOUNT'S REMOVED MAILBOXES — erased, or removed with the copy kept: the ones
 * `mailboxCountsAsOwnSql` says are no longer the account's (a stood-down mailbox still is). Their
 * mail asks no Screener decision (`notGoneSql`). Ids, sorted.
 */
export async function readGoneMailboxIds(db: Tx, accountId: string): Promise<string[]> {
  const rows = await db.select({ id: mailboxes.id }).from(mailboxes)
    .where(and(eq(mailboxes.accountId, accountId), sql`not ${mailboxCountsAsOwnSql(mailboxes)}`));
  return rows.map((r) => r.id).sort();
}

/** An account's mailbox row as a pass already read it, with the three columns the own test reads. */
export interface OwnMailboxRow {
  address: string; status: string; disabledReason: string | null; erasureDoneAt: Date | string | null;
}

/**
 * THE ONE SET, READ ONCE PER ACCOUNT PER PASS. A pass makes one at its entry and drops it at its end:
 * never module-level, so no pass decides under another pass's read, and keyed by account, so one
 * account's set never decides another's. A mailbox removed mid-pass stays own until the pass ends,
 * as if the removal had committed a moment later: own mail is the branch no rule moves, and the
 * removed mailbox's rows are guarded by their own status and the erasure fence, never by this set.
 */
export class OwnAddressesPerPass {
  readonly #byAccount = new Map<string, ReadonlySet<string>>();

  /** Seeded from rows the pass already read, so the set costs no statement of its own. */
  static fromRows(accountId: string, rows: readonly OwnMailboxRow[]): OwnAddressesPerPass {
    const pass = new OwnAddressesPerPass();
    const own = rows.filter(mailboxCountsAsOwn).map((r) => r.address.toLowerCase()).filter((a) => a !== "");
    pass.#byAccount.set(accountId, new Set(own));
    return pass;
  }

  async ownAddresses(db: Tx, accountId: string): Promise<ReadonlySet<string>> {
    const held = this.#byAccount.get(accountId);
    if (held !== undefined) return held;
    const read = await readOwnAddresses(db, accountId);
    this.#byAccount.set(accountId, read);
    return read;
  }
}

/**
 * DOES THIS RULE KEY NAME THE ACCOUNT ITSELF — a sender rule whose match is one of the account's
 * own addresses ({@link readOwnAddresses}; the account sends only as its mailboxes). Every door
 * that keys a rule on a press refuses it as `own_address`: the router lets a rule naming the author
 * win over its own-mail branch, so such a rule would file or hold the person's own mail. A domain
 * rule names other people too, and a header rule names nobody, so neither is this.
 */
export async function ruleKeyIsOwnAddress(
  db: Tx, accountId: string, key: { kind: string; match: string }, pass?: OwnAddressesPerPass,
): Promise<boolean> {
  if (key.kind !== "sender") return false;
  const match = ruleMatchKey(key.match);
  const own = pass ? await pass.ownAddresses(db, accountId) : await readOwnAddresses(db, accountId);
  for (const a of own) if (ruleMatchKey(a) === match) return true;
  return false;
}

/**
 * NOT A FAILED AUTHENTICATION: the provider's own report did not say this mail is not its author's
 * (NULL is a row older than the column). Asked by every door that lets held mail through on evidence
 * about its AUTHOR, as the gate asks it (`core/rules.ts`): the own-mail release below, the
 * correspondent retro's held set, and the held mail whose references the reply arm reads.
 */
export function notFailedAuthSql(m: typeof messages): SQL {
  return sql`(not ${authScreensSql(sql`${m.authVerdict}`)})`;
}

/** Own-address rows released per call — one page, bounded like `GATE_RELEASE_BATCH`. */
export const OWN_MAIL_RELEASE_BATCH = 100;

/**
 * THE ONE-TIME REPAIR: own-address mail an organizer filed into `ohmail/Screener` before the gate
 * skipped it is desired back into INBOX; the visit's reconciler makes the move. Only rows settled at
 * the gate (desired = observed) that this install placed (`us`) or met there on its first read as
 * another install's placement (`peer` — the previous organizer's filing, which no organizer would
 * otherwise release); a move a person made while this install watched (`external`) is never
 * selected. Excluded as the router would decide them: a failed authentication (still screened) and
 * a sender/domain rule naming the author. Plus the three user-intent exclusions `gate-release.ts`
 * keeps. Idempotent: a released row is no longer at the gate.
 */
export async function releaseOwnMailAtGate(
  tx: LedgerTx, d: Dialect, o: { accountId: string; mailboxId: string; limit: number; now?: Date },
): Promise<number> {
  const t = tx as unknown as Tx;
  const own = [...await readOwnAddresses(t, o.accountId)];
  if (own.length === 0) return 0;
  const from = sql`lower(${messages.fromAddress})`;
  const page = t.select({ messageId: messages.id }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .where(and(
      // Driven by `messages_account_from_addr_idx` — the account's own addresses, read whole.
      eq(messages.accountId, o.accountId),
      inArray(from, own),
      eq(messages.mailboxId, o.mailboxId),
      isNull(messages.deletedAt),
      inArray(folderState.lastSetBy, ["us", "peer"]),
      eq(folderState.desiredFolder, CUTLINE_GATE_FOLDER),
      eq(folderState.observedFolder, CUTLINE_GATE_FOLDER),
      notFailedAuthSql(messages),
      sql`not exists (
        select 1 from mailboxes mb
         where mb.id = ${messages.mailboxId}
           and (mb.status = 'disabled' or mb.organizer_role <> 'organizer')
      )`,
      sql`not exists (
        select 1 from rules rg
         where rg.account_id = ${messages.accountId}
           and rg.enabled
           and ${ruleNamesSenderSql(d, { kind: sql`rg.kind`, match: sql`rg.match`, destination: sql`rg.destination` }, from)}
      )`,
      sql`not exists (select 1 from message_states ms where ms.message_id = ${messages.id} and ms.state <> 'none')`,
      sql`not exists (select 1 from drafts dr where dr.in_reply_to_message_id = ${messages.id})`,
      sql`not exists (select 1 from approvals ap where ap.message_id = ${messages.id} and ap.status <> 'pending')`,
    ))
    .orderBy(asc(messages.id))
    .limit(o.limit);
  const rows = await d.forUpdate(page, { of: folderState });

  const now = o.now ?? new Date();
  for (const r of rows) {
    await t.update(folderState)
      .set({ desiredFolder: "INBOX", lastSetBy: "us", reconcileStatus: "pending", updatedAt: now })
      .where(and(eq(folderState.messageId, r.messageId), eq(folderState.desiredFolder, CUTLINE_GATE_FOLDER)));
    // `meta.from` is the true previous desire, as `gate-release`/`rule-retro` record it: the undo.
    await recordChange(tx, {
      accountId: o.accountId, entityType: "message", entityId: r.messageId, op: "move",
      meta: { from: CUTLINE_GATE_FOLDER, to: "INBOX" },
    });
  }
  return rows.length;
}
