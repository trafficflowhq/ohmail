import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  approvals,
  auditAction,
  auditLog,
  drafts,
  folderState,
  mailboxPass,
  mailboxes,
  messageBodies,
  messageStates,
  messageTags,
  messages,
  OwnAddressesPerPass,
  readPassProgress,
  recordChange,
  routingDecisions,
  rules as rulesTbl,
  weAnsweredThisSenderWhere,
  writePassProgress,
  type LedgerTx,
  type Tx,
} from "@trafficflow/db";
import {
  DEFAULT_OHBOX_POLICY,
  asAuthVerdict,
  authScreens,
  authVerdictFromHeaders,
  canonicalDestination,
  dsnVerdict,
  evaluateRules,
  identityOfRow,
  ownedBrand,
  ROWS_PER_TURN,
  screenerAdmits,
  signatureCheckableAge,
  silentLogger,
  turnsEvery,
  WRITES_PER_TURN,
  type Logger,
  type LoopTurn,
  type SweepClearance,
  /* The mail leaf, never the barrel: the local engines bundle this pass (rule-retro.ts says why). */
} from "@trafficflow/core/mail";
import {
  agreeWindowCutoff,
  gateHoldsSender,
  makeDrizzleRepo,
  unscreenedGroups,
  writeScreenerIntents,
  type UnscreenedRow,
} from "@trafficflow/core/adapters/drizzle-repo";
import { carryDialect, dialect, type Dialect } from "@trafficflow/db/dialect";
import { perMailboxAuthservTrust, ruleInputOf, upsertDesired, type RuleInputRow } from "./rule-pass.js";

/* Once the new organizer's rules settle, apply standing sender decisions to arrivals mirrored
   while nobody organized the mailbox. The remaining gap offer still requires a matching press
   before filing or screening anything it counted. */

/* Where a look opens the window: a leaf, so both engines read one arbitration. */
import {
  GAP_CLOCK_ALLOWANCE_MS, gapKeyFrom, gapOpenStart, handBackStart, heldElsewhereUntilOnLeave, instantOf, markOrganizedThrough,
  travellingGapColumns, type TravelledGap,
} from "./gap-window.js";
export {
  GAP_CLOCK_ALLOWANCE_MS, gapKeyFrom, gapOpenStart, handBackStart, heldElsewhereUntilOnLeave, instantOf, markOrganizedThrough,
  travellingGapColumns, type TravelledGap,
};

/** Rows read per page of the walk. */
export const GAP_CATCHUP_BATCH = 100;

/** Pages one window may span. Past it the window ENDS unoffered: no drain walks it again. */
export const GAP_CATCHUP_MAX_PAGES = 20;

/** The clearance of a mailbox nobody evaluated here: its settings folder was not read. */
export const NO_FOLDER_READ: SweepClearance = { kind: "unread", why: "no_folder" };

/** The withheld state last logged per mailbox, so a standing one is said once. */
const withheldSaid = new Map<string, string>();

export interface GapCatchupDeps {
  accountId: string;
  /** Only these mailboxes — the sidecar's organizing set after a quiet drain. Absent ⇒ every one. */
  mailboxIds?: readonly string[];
  log?: Logger;
  batch?: number;
  maxPages?: number;
  /** Per-mailbox authserv trust, REQUIRED for rule-retro's reason (absent ⇒ trust nothing is a choice). */
  trustedAuthservIdsFor: (db: Tx, mailboxId: string) => Promise<ReadonlySet<string>>;
  /**
   * Whether this mailbox's rules are settled — the last read of its settings folder, handed in as
   * data (this pass opens no IMAP). Only `clear` is counted, filed or closed: under `held` (an
   * import question open) or `unread` the window waits. REQUIRED, so no caller forgets the gate.
   */
  clearanceFor: (mailboxId: string) => SweepClearance;
  /** The desktop engine's loop turn: per rows checked and filed, after each page read and each intent write. */
  turn?: LoopTurn;
}

export interface GapCatchupResult {
  /** Offers written: a first count, or a new count after a press whose set had changed. */
  offered: number;
  /** Letters given a desired folder, by a standing rule or a confirmed offer. */
  moved: number;
  /** Windows closed: filed, nothing to offer, or past the page bound. */
  completed: number;
  /** Mailboxes whose standing-rule walk has another page. */
  pending?: string[];
}

interface GapRow extends RuleInputRow {
  messageId: string;
  mailboxId: string;
  arrivedAt: Date;
  observedFolder: string;
  desiredFolder: string;
  messageIdHeader: string | null;
  /** `folder_state.decided_at`: a placement somebody decided is never screened. */
  decidedAt: unknown;
  /** 1 when the letter carries a tag. */
  tagged: unknown;
  /** `coalesce(date, created_at)`, as the store answers it. */
  at: unknown;
  /** `messages.auth_verdict`, the ingest's: its signature check is in it. */
  authVerdict: string | null;
  /** `messages.created_at`: the ingest's clock, which judged the letter's age for that check. */
  recordedAt: Date;
}

interface GapPlacement {
  c: GapRow;
  to: string;
  ruleId: string;
}

interface GapSet {
  file: GapPlacement[];
  screen: GapRow[];
  /** Of `screen`, the letters the gate holds for want of confirmation (`unconfirmed_hold`). */
  unconfirmed: ReadonlySet<string>;
}

export async function gapCatchupPass(
  db: Tx,
  deps: GapCatchupDeps,
  now: Date = new Date(),
): Promise<GapCatchupResult> {
  const result: GapCatchupResult = { offered: 0, moved: 0, completed: 0 };
  if (deps.mailboxIds !== undefined && deps.mailboxIds.length === 0) return result;
  /* THE OWED SET: an open window on a mailbox this install organizes, not yet counted or pressed.
     An offer waiting for the person costs nothing here. */
  const owed = await db.select({ id: mailboxes.id }).from(mailboxes).where(and(
    eq(mailboxes.accountId, deps.accountId),
    sql`${mailboxes.status} <> 'disabled'`,
    eq(mailboxes.organizerRole, "organizer"),
    isNotNull(mailboxes.gapSince),
    or(isNull(mailboxes.gapLetters), isNotNull(mailboxes.gapPressedAt)),
    ...(deps.mailboxIds !== undefined ? [inArray(mailboxes.id, [...deps.mailboxIds])] : []),
  )).orderBy(asc(mailboxes.id));
  /* ONLY SETTLED RULES DECIDE: a mailbox whose import question is open, or whose settings were not
     read, has rules that may be about to change, so nothing is counted, filed or closed. No lock, no
     write; the window and any press stay for a later pass. */
  const settled = owed.filter((mb) => {
    const c = deps.clearanceFor(mb.id);
    if (c.kind === "clear") { withheldSaid.delete(mb.id); return true; }
    const why = c.kind === "unread" ? c.why : null;
    const state = `${c.kind}:${why ?? ""}`;
    if (withheldSaid.get(mb.id) !== state) {
      withheldSaid.set(mb.id, state);
      (deps.log ?? silentLogger).info("gap_catchup_withheld", {
        mailboxId: mb.id, accountId: deps.accountId, outcome: c.kind, why,
        reason: "the mailbox's rules are not settled (an import question is open, or its settings were not read), "
          + "so the letters that arrived while nothing organized it wait in their window",
      });
    }
    return false;
  });
  if (settled.length === 0) return result;

  const trustFor = perMailboxAuthservTrust(db, deps.trustedAuthservIdsFor);
  const own = (await db.select({ address: mailboxes.address }).from(mailboxes)
    .where(eq(mailboxes.accountId, deps.accountId))).map((r) => r.address.toLowerCase());
  const ownSet = await new OwnAddressesPerPass().ownAddresses(db, deps.accountId);

  for (const mb of settled) {
    await db.transaction(async (txRaw) => {
      const tx = carryDialect(db, txRaw as object) as typeof txRaw;
      const close = { gapSince: null, gapLetters: null, gapPressedAt: null, gapStrangers: null };
      const here = and(
        eq(mailboxes.id, mb.id),
        eq(mailboxes.organizerRole, "organizer"),
        sql`${mailboxes.status} <> 'disabled'`,
      );
      /* THE MAILBOX ROW FIRST, in the writers' lock order (the mailbox row, then folder_state). The
         press door takes the same lock, so a press and this pass serialize. */
      const [row] = await dialect(tx).forUpdate(
        tx
          .select({
            since: mailboxes.gapSince,
            letters: mailboxes.gapLetters,
            pressedAt: mailboxes.gapPressedAt,
            strangers: mailboxes.gapStrangers,
            promotedAt: mailboxes.organizerEventAt,
            heldElsewhereUntil: mailboxes.heldElsewhereUntil,
          })
          .from(mailboxes)
          .where(here),
      );
      if (row === undefined || row.since === null) return;
      const pressed = row.pressedAt !== null && row.letters !== null;
      if (row.letters !== null && !pressed) return;
      const decisions = await gapDecisions(tx, deps, ownSet, trustFor);
      const written = turnsEvery(WRITES_PER_TURN, deps.turn);
      if (!pressed && row.promotedAt !== null && row.promotedAt >= row.since) {
        const pass = mailboxPass("gap_catchup", deps.accountId, mb.id);
        const progress = await readPassProgress(tx, pass);
        const sameTenure = progress.startedAt?.getTime() === row.promotedAt.getTime();
        if (!(sameTenure && progress.doneAt !== null) && decisions.standing.size > 0) {
          const limit = deps.batch ?? GAP_CATCHUP_BATCH;
          const page = await selectGapCandidates(tx, {
            accountId: deps.accountId,
            mailboxId: mb.id,
            ownAddresses: own,
            limit,
            afterId: sameTenure ? progress.cursor : null,
            mirroredBy: row.promotedAt,
            formerHolderUntil: row.heldElsewhereUntil,
          });
          if (deps.turn) await deps.turn();
          const checked = turnsEvery(ROWS_PER_TURN, deps.turn);
          for (const c of page) {
            await checked();
            const placement = decisions.placement(c, await decisions.evaluate(c), "standing");
            if (placement === null || !decisions.standing.has(placement.ruleId)) continue;
            await written();
            await writeGapPlacement(tx, deps.accountId, placement, now);
            result.moved++;
          }
          const more = page.length === limit;
          await writePassProgress(
            tx,
            pass,
            {
              startedAt: row.promotedAt,
              doneAt: more ? null : now,
              cursor: more ? page[page.length - 1]!.messageId : null,
            },
            { now },
          );
          if (more) {
            (result.pending ??= []).push(mb.id);
            return;
          }
        }
      }
      const set = await gapSet(tx, deps, mb.id, own, ownSet, decisions, now);
      if (set === null) {
        (deps.log ?? silentLogger).warn("gap_catchup_truncated", {
          mailboxId: mb.id,
          accountId: deps.accountId,
          maxPages: deps.maxPages ?? GAP_CATCHUP_MAX_PAGES,
          reason: "the window outgrew its page bound and ended unoffered",
        });
      }
      if (set === null || (set.file.length === 0 && set.screen.length === 0)) {
        if (set !== null) await sayUnarrived(tx, deps, mb.id);
        await tx.update(mailboxes).set(close).where(here);
        result.completed++;
        return;
      }
      /* Offer the remaining work. A press must still match both counts. */
      if (!pressed || set.file.length !== row.letters || set.screen.length !== (row.strangers ?? 0)) {
        await tx
          .update(mailboxes)
          .set({ gapLetters: set.file.length, gapStrangers: set.screen.length, gapPressedAt: null })
          .where(here);
        result.offered++;
        return;
      }
      for (const placement of set.file) {
        await written();
        await writeGapPlacement(tx, deps.accountId, placement, now);
      }
      if (set.screen.length > 0) {
        const res = await writeScreenerIntents(tx, tx as unknown as LedgerTx, {
          accountId: deps.accountId, rows: set.screen.map(unscreenedRowOf), now, via: "gap", groups: "shown",
          ...(deps.turn !== undefined ? { turn: deps.turn } : {}),
        });
        // The groups were bounded when counted, so all of them move; anything else rolls back.
        if (res.total !== set.screen.length) {
          throw new Error(`gap strangers: screened ${res.total} of ${set.screen.length} counted`);
        }
        const held = set.screen.filter((c) => set.unconfirmed.has(c.messageId)).map((c) => c.messageId);
        for (let i = 0; i < held.length; i += UNCONFIRMED_MARK_SLICE) {
          await tx.update(messages).set({ unconfirmedHold: true })
            .where(and(eq(messages.accountId, deps.accountId), inArray(messages.id, held.slice(i, i + UNCONFIRMED_MARK_SLICE))));
        }
      }
      await tx.update(mailboxes).set(close).where(here);
      result.moved += set.file.length + set.screen.length;
      result.completed++;
    });
  }
  return result;
}

async function writeGapPlacement(tx: Tx, accountId: string, { c, to, ruleId }: GapPlacement, now: Date) {
  await upsertDesired(tx, c, to, now);
  await tx.insert(routingDecisions).values({
    accountId,
    messageId: c.messageId,
    inputProvenance: "rule",
    matchedRuleId: ruleId,
    destination: to,
    status: "auto_applied",
  });
  await recordChange(tx as unknown as LedgerTx, {
    accountId,
    entityType: "message",
    entityId: c.messageId,
    op: "move",
    meta: { from: c.desiredFolder, to },
  });
  await tx.insert(auditLog).values({
    accountId,
    action: auditAction("gap_catchup_move"),
    payload: { mailboxId: c.mailboxId, messageId: c.messageId, from: c.desiredFolder, to, ruleId },
    inverse: { messageId: c.messageId, from: to, to: c.desiredFolder },
  });
}

/** Ids per statement marking screened letters held for want of confirmation. */
const UNCONFIRMED_MARK_SLICE = 500;

/**
 * Letters taken in inside the window with no arrival time: the walk cannot see them (a phone stored
 * every letter that way before it read INTERNALDATE by hand). Said, never filed; the window closes.
 */
async function sayUnarrived(tx: Tx, deps: GapCatchupDeps, mailboxId: string): Promise<void> {
  const [r] = await tx.select({ n: sql<number>`count(*)` }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .where(and(
      eq(messages.accountId, deps.accountId),
      eq(messages.mailboxId, mailboxId),
      eq(folderState.lastSetBy, "peer"),
      eq(folderState.observedFolder, "INBOX"),
      isNull(messages.arrivedAt),
      takenInInside(dialect(tx)),
    ));
  const count = Number(r?.n ?? 0);
  if (count > 0) {
    (deps.log ?? silentLogger).warn("gap_catchup_unarrived", {
      mailboxId, accountId: deps.accountId, count,
      reason: "letters taken in while nothing organized this mailbox carry no arrival time, so the window "
        + "could not offer them; it closes, and they stay in the inbox",
    });
  }
}

/**
 * TAKEN IN INSIDE THE WINDOW, read off the row: at or after its start, or within the clock allowance
 * before it (the start may be on the server's clock, intake is on the store's), but never by the last
 * instant the row said another install held the mailbox (mail 0169). A letter taken in while held
 * predates the window, so it is never gap mail (review HIGH-1).
 */
function takenInInside(d: Dialect): SQL {
  const since = sql`(select mb.gap_since from ${mailboxes} mb where mb.id = ${messages.mailboxId})`;
  const held = sql`(select mb.held_elsewhere_until from ${mailboxes} mb where mb.id = ${messages.mailboxId})`;
  return sql`(${messages.createdAt} >= ${since} or (${messages.createdAt} >= ${since} - ${d.interval(GAP_CLOCK_ALLOWANCE_MS)}
    and (${held} is null or ${messages.createdAt} > ${held})))`;
}

/** A gap row in the shape the Screener's writes and groups read. */
function unscreenedRowOf(c: GapRow): UnscreenedRow {
  return {
    messageId: c.messageId, fromAddress: c.fromAddress, subject: c.subject, bodyText: c.bodyText,
    headers: c.headers, observedFolder: c.observedFolder, messageIdHeader: c.messageIdHeader,
    at: instantOf(c.at) ?? c.arrivedAt, arrivedAt: c.arrivedAt,
  };
}

/** Both walks use the account's rule order, the mailbox's trust and the rule's age at delivery. */
async function gapDecisions(
  tx: Tx,
  deps: GapCatchupDeps,
  ownSet: Awaited<ReturnType<OwnAddressesPerPass["ownAddresses"]>>,
  trustFor: (mailboxId: string, connection: Tx) => Promise<ReadonlySet<string>>,
) {
  const repo = makeDrizzleRepo(tx as unknown as Parameters<typeof makeDrizzleRepo>[0]);
  const rules = await repo.listRules(deps.accountId);
  const known = await repo.knownSenders(deps.accountId);
  const ruleTimes = new Map(
    (
      await tx
        .select({
          id: rulesTbl.id,
          personDecidedAt: rulesTbl.personDecidedAt,
          routeUpdatedAt: rulesTbl.routeUpdatedAt,
          updatedAt: rulesTbl.updatedAt,
        })
        .from(rulesTbl)
        .where(eq(rulesTbl.accountId, deps.accountId))
    ).map((r) => [r.id, r]),
  );
  const standing = new Set(
    rules
      .filter(
        (r) =>
          r.enabled &&
          r.kind === "sender" &&
          r.byOhmail !== true &&
          (r.personDecided === true || r.provenance === "manual" || r.provenance === "migrated"),
      )
      .map((r) => r.id),
  );

  const evaluate = async (c: GapRow) => {
    const msg = ruleInputOf(c);
    if (dsnVerdict(msg) !== null) return null;
    const storedAuth = asAuthVerdict(c.authVerdict);
    const auth =
      storedAuth !== null && (authScreens(storedAuth) || storedAuth === "pass")
        ? storedAuth
        : authVerdictFromHeaders(c.headers, c.fromAddress, await trustFor(c.mailboxId, tx));
    return evaluateRules({
      msg,
      rules,
      knownSenders: known,
      ownAddresses: ownSet,
      identity: identityOfRow(c),
      auth,
      ohboxPolicy: DEFAULT_OHBOX_POLICY,
      ownedUnconfirmed:
        ownedBrand(c.fromAddress) !== undefined &&
        auth !== "pass" &&
        signatureCheckableAge(c.arrivedAt, c.recordedAt),
    });
  };
  const placement = (
    c: GapRow,
    decision: Awaited<ReturnType<typeof evaluate>>,
    mode: "standing" | "offer" = "offer",
  ): GapPlacement | null => {
    if (decision?.source !== "rule" || decision.destination === null || decision.matchedRuleId === null)
      return null;
    const times = ruleTimes.get(decision.matchedRuleId);
    // The route's effective time survives edits that leave its scope and destination intact.
    // For legacy rows, the last edit is the conservative bound for automatic filing.
    const age =
      times?.routeUpdatedAt ??
      (mode === "standing" ? times?.updatedAt : (times?.personDecidedAt ?? times?.updatedAt));
    if (
      age === undefined ||
      age > c.arrivedAt ||
      canonicalDestination(decision.destination) === canonicalDestination(c.desiredFolder)
    )
      return null;
    return { c, to: decision.destination, ruleId: decision.matchedRuleId };
  };
  return { repo, rules, known, standing, evaluate, placement };
}

/** Count the remaining decisions and first-time senders the offer can move. */
async function gapSet(
  tx: Tx,
  deps: GapCatchupDeps,
  mailboxId: string,
  own: readonly string[],
  ownSet: Awaited<ReturnType<OwnAddressesPerPass["ownAddresses"]>>,
  decisions: Awaited<ReturnType<typeof gapDecisions>>,
  now: Date,
): Promise<GapSet | null> {
  const { repo, rules, known, evaluate, placement } = decisions;
  const cutoff = await agreeWindowCutoff(tx, deps.accountId, now);
  const screen: GapRow[] = [];
  const unconfirmed = new Set<string>();
  const file: GapPlacement[] = [];
  const batch = deps.batch ?? GAP_CATCHUP_BATCH;
  let afterId: string | null = null;
  const checked = turnsEvery(ROWS_PER_TURN, deps.turn);
  for (let pages = 0; ; pages++) {
    if (pages >= (deps.maxPages ?? GAP_CATCHUP_MAX_PAGES)) return null;
    const page = await selectGapCandidates(tx, {
      accountId: deps.accountId,
      mailboxId,
      ownAddresses: own,
      limit: batch,
      afterId,
    });
    if (deps.turn) await deps.turn();
    for (const c of page) {
      await checked();
      const d = await evaluate(c);
      if (d?.source === "screener") {
        // A hold for want of confirmation is the gate's own, not a stranger's: the window alone decides it.
        if (
          c.decidedAt === null &&
          Number(c.tagged) === 0 &&
          (d.unconfirmed === true
            ? screenerAdmits({ arrivedAt: c.arrivedAt, cutoff, source: d.source, authFailed: false })
            : await gateHoldsSender(unscreenedRowOf(c), {
                rules,
                known,
                own: ownSet,
                cutoff,
                ask: repo,
                accountId: deps.accountId,
              }))
        ) {
          screen.push(c);
          if (d.unconfirmed === true) unconfirmed.add(c.messageId);
        }
        continue;
      }
      const move = placement(c, d);
      if (move !== null) file.push(move);
    }
    if (page.length < batch) {
      const shown = new Set(unscreenedGroups(screen.map((c) => unscreenedRowOf(c))).map((g) => g.address));
      return { file, screen: screen.filter((c) => shown.has(c.fromAddress.toLowerCase())), unconfirmed };
    }
    afterId = page[page.length - 1]!.messageId;
  }
}

/**
 * ONE PAGE OF GAP MAIL, locked FOR UPDATE OF folder_state, oldest id first: what a reader adopted
 * at the inbox and nothing has moved since (`'peer'`, observed and desired both INBOX), that
 * arrived and was taken in inside the window, past the existing user-intent exclusions.
 * A standing sender decision can file sensitive mail, as at ordinary intake.
 */
async function selectGapCandidates(
  t: Tx,
  o: {
    accountId: string;
    mailboxId: string;
    ownAddresses: readonly string[];
    limit: number;
    afterId: string | null;
    mirroredBy?: Date;
    formerHolderUntil?: Date | null;
  },
): Promise<GapRow[]> {
  const d = dialect(t);
  const since = sql`(select mb.gap_since from ${mailboxes} mb where mb.id = ${messages.mailboxId})`;
  /* INSIDE THE WINDOW, read off the row itself: a NULL arrival or a closed window matches nothing.
     INTAKE TOO, whatever the arrival says ({@link takenInInside}). */
  const filters = [
    eq(messages.accountId, o.accountId),
    eq(messages.mailboxId, o.mailboxId),
    eq(folderState.lastSetBy, "peer"),
    eq(folderState.observedFolder, "INBOX"),
    eq(folderState.desiredFolder, "INBOX"),
    sql`${messages.arrivedAt} >= ${since}`,
    takenInInside(d),
    ...(o.mirroredBy === undefined
      ? [isNull(messages.sensitivityCategory), eq(messages.noAi, false)]
      : [
          isNull(folderState.decidedAt),
          sql`${messages.createdAt} <= ${d.ts(o.mirroredBy)}`,
          ...(o.formerHolderUntil == null ? [] : [gt(messages.createdAt, o.formerHolderUntil)]),
        ]),
    isNull(messages.deletedAt),
    isNull(messages.serverMissingAt),
    sql`not exists (
      select 1 from ${mailboxes} mb
       where mb.id = ${messages.mailboxId}
         and (mb.status = 'disabled' or mb.organizer_role <> 'organizer')
    )`,
    sql`not exists (
      select 1 from ${messageStates} ms
       where ms.message_id = ${messages.id} and ms.state <> 'none'
    )`,
    sql`not exists (
      select 1 from ${drafts} dr where dr.in_reply_to_message_id = ${messages.id}
    )`,
    sql`not exists (
      select 1 from ${approvals} a
       where a.message_id = ${messages.id} and a.status <> 'pending'
    )`,
    sql`not ${weAnsweredThisSenderWhere(d, {
      accountId: messages.accountId as unknown as SQL,
      threadId: messages.threadId as unknown as SQL,
      fromAddress: messages.fromAddress as unknown as SQL,
      ownAddresses: o.ownAddresses,
    })}`,
  ];
  if (o.afterId !== null) filters.push(gt(messages.id, d.castUuid(o.afterId)));

  const rows = await d.forUpdate(t.select({
    messageId: messages.id,
    mailboxId: messages.mailboxId,
    fromAddress: messages.fromAddress,
    subject: messages.subject,
    fromName: messages.fromName,
    senderCheck: messages.senderCheck,
    senderCheckBrand: messages.senderCheckBrand,
    arrivedAt: messages.arrivedAt,
    observedFolder: folderState.observedFolder,
    desiredFolder: folderState.desiredFolder,
    headers: messageBodies.headers,
    bodyText: messageBodies.text,
    messageIdHeader: messages.messageIdHeader,
    authVerdict: messages.authVerdict,
    recordedAt: messages.createdAt,
    decidedAt: folderState.decidedAt,
    tagged: sql<number>`case when exists (select 1 from ${messageTags} mt where mt.message_id = ${messages.id}) then 1 else 0 end`,
    at: sql<unknown>`coalesce(${messages.date}, ${messages.createdAt})`,
  }).from(folderState)
    .innerJoin(messages, eq(messages.id, folderState.messageId))
    .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(...filters))
    .orderBy(asc(messages.id))
    .limit(o.limit), { of: folderState });

  // The selector excludes a NULL arrival; asserted rather than defaulted.
  return rows.map((r) => ({
    ...r,
    arrivedAt: r.arrivedAt as Date,
    bodyText: r.bodyText ?? "",
    headers: (r.headers as Record<string, string[]> | null) ?? {},
  }));
}
