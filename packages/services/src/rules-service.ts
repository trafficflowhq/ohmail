import { undoWithdrawnThreadAdmissions, type ThreadAdmissionRuleScope } from "@trafficflow/core/adapters/drizzle-repo";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  rules, messages, recordScreenerChoice, reviseScreenerDecision, recordRuleDelta, claimIdempotencyKey, RESTORABLE_PROVENANCE, restoredProvenanceSql, ruleMatchKeySql,
  ruleCreatePayload, reconcileRuleCreate, convergeRuleKey, lockAccountRuleKeys, endGraduationOfRule, endOwedWalk,
  ruleKeyIsOwnAddress, owesWholeWalk, pendingRefileFrom, clearRuleRemovals, recordRuleRemovals, rulesTheActWrote,
  type FoundRule, type OrganizedBy, type RuleKey, type Tx,
} from "@trafficflow/db";
import type { Destination } from "@trafficflow/core/mail";
import { canonicalDestination } from "@trafficflow/core/mail";
import {
  MAX_BODY_CONTAINS_CHARS, MAX_SUBJECT_CONTAINS_CHARS, PUBLISHED_RULE_ID, RULE_PRIORITY_MAX, compareTwins,
  effectForDestination, ruleMatchKey, sharedProviderAllowRefusal,
} from "@trafficflow/core/rule-order";
import type { RequestKind } from "@trafficflow/core/adapters/organizer-lease";
import { dialect } from "@trafficflow/db/dialect";
import { bridgeTx, bridgeDb, withAccountTx, type Db, type ServiceContext } from "./context.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import { mailboxProfileRowToDTO, mailboxProfileRows, materializeRule, ruleRowToDTO } from "./dto/materialize.js";
import {
  lockFanOutTargets, planAccountFanOut, writeReaderRequest, type AccountFanOut, type FanOutRefusal,
} from "./reader-request.js";
import type { CreateRuleBody, Folder, PatchRuleBody, RuleDTO } from "@ohmail/wire";

/** Materialize inside the ambient tx (reads its uncommitted writes) — same query surface as Db. */
const asDb = (tx: Tx): Db => bridgeDb(tx);

function screenerReference(value: unknown): string | null {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : null;
}

const KINDS = new Set(["sender", "domain", "header"]);
/** The six canonical folders a rule may route to (core `Destination`). */
const FOLDERS: Destination[] = [
  "INBOX", "ohmail/Screener", "ohmail/News",
  "ohmail/Receipts", "ohmail/Screened", "ohmail/Quarantine",
];
const FOLDER_SET = new Set<string>(FOLDERS);

/**
 * The term ceilings, mirroring the `rules_*_contains_nonempty` CHECKs (mail 0050, 0052). Both
 * layers, deliberately: the CHECK holds for every writer, and this turns a violation into a 400
 * instead of a 500 from a constraint the API never mentioned. Defined beside `RULE_PRIORITY_MAX`
 * so the profile import's converter in core reads the same numbers.
 */
export { MAX_SUBJECT_CONTAINS_CHARS, MAX_BODY_CONTAINS_CHARS };

/** The bodies of a rule's create and of its patch: declared with the wire's vocabulary. */

/**
 * Idempotency handle threaded in by the route; the row is written IN the create tx.
 *
 * `POST /rules` needs one for its ANSWER: a second create of one rule key answers the existing
 * rule at 200, so only the key can hand a retry of the press that made it its own 201 back.
 */
export interface RuleIdempotency {
  key: string;
  requestHash: string;
}

/** One held mailbox that took the edit as a request. */
export interface RuleRequestSent {
  mailboxId: string;
  requestId: string;
  holder: OrganizedBy;
}

/**
 * WHERE ONE RULE EDIT WENT, MAILBOX BY MAILBOX (mail 0094, ruling 6).
 *
 * A rule belongs to the ACCOUNT and TRAVELS in the organizer's profile document, and an account may
 * hold several mailboxes with different roles. So one press is a local write for the mailboxes this
 * install organizes AND a request to each install holding one of the others — at once. Reporting
 * that as a single "saved" is the false state the ruling is about: on a mixed account the old
 * behaviour wrote locally, told the person it was saved, and the install actually organizing the
 * other mailbox never heard about the rule.
 */
export interface RuleTravel {
  /** Mailboxes this install organizes — the local row IS their rule. */
  appliedLocally: string[];
  /** One request per held mailbox whose holder advertises `rules`. */
  pending: RuleRequestSent[];
  /** Held by an install that will not take a `rule.*` request, and why. */
  refused: FanOutRefusal[];
}

/**
 * A mutation's result: the DTO plus the change_log seq to echo as `X-Sync-Seq`.
 *
 * `travel` is present only when at least one live mailbox is held elsewhere — so an ordinary
 * one-install account's answer is unchanged, byte for byte.
 */
export interface RuleMutation {
  rule: RuleDTO;
  seq: number;
  travel?: RuleTravel;
}

/**
 * A create's result. `created` is false when the key already had a rule here: that rule is the
 * answer, reconciled to the request, and `seq` is `null` when nothing about it changed.
 */
export interface RuleCreation {
  rule: RuleDTO;
  seq: number | null;
  created: boolean;
  travel?: RuleTravel;
}

/**
 * THE EDIT WROTE NOTHING HERE — every live mailbox is organized by another install; the account's
 * own row is untouched and the edit waits on those installs. `pending: true` is the discriminator
 * the route switches its 202 on, the shape `MessageService.move` and `ScreenerService.decide`
 * use. `rule` is the UNCHANGED local row for `update`/`remove` — the person is looking at it and
 * it has not changed yet — and absent for `create`, where no row exists here until every holder
 * the press went to has applied it and the reader's cycle reads those acks (`settleReaderRuleRows`).
 */
export interface RuleRequestResult {
  pending: true;
  travel: RuleTravel;
  rule?: RuleDTO;
}

/**
 * A delete that REMOVED THE ROW HERE. `seq` is the emitted `delete` change; `travel` rides beside
 * it on a mixed account, where the row is gone here AND the same edit is in flight to the installs
 * holding the other mailboxes.
 *
 * The queued half — every live mailbox organized elsewhere, so nothing was removed — is a
 * {@link RuleRequestResult} and not a `seq: null` shaped like a removal. Two states wearing one
 * type is how the door came to answer "it is gone" for a rule still running: the caller had to
 * re-derive which one it held, and its idempotent replay re-derived it wrong.
 */
export interface RuleRemoval {
  seq: number | null;
  travel?: RuleTravel;
}

/**
 * RulesService — user-authored routing rules CRUD. Every
 * client-visible mutation runs ONE `db.transaction` that writes the `rules` row
 * AND appends a `rule` change through the `change_log` seam SyncService reads
 * (in-tx). Every query is scoped to `ctx.accountId`; a cross-account id
 * is indistinguishable from a missing one → 404.
 */
/**
 * THE WORD A RULE'S DESTINATION TRAVELS AS — never an IMAP path. Same closed table a
 * `message.move` request uses, for `request-apply.ts`'s reason: a request is a message in a
 * mailbox anyone with the password can append to, and an install able to name an arbitrary folder
 * could file mail outside the tree this product manages. `trash` is in that table for moves and
 * REFUSED here: a rule is account-scoped, Trash is discovered per mailbox, and "file every
 * message from this sender to Trash" is delete-on-arrival under a different name — no door offers
 * it.
 */
const RULE_DESTINATION_WORDS: ReadonlyMap<string, string> = new Map([
  ["INBOX", "inbox"],
  ["ohmail/Screener", "screener"],
  ["ohmail/News", "reads"],
  ["ohmail/Receipts", "receipts"],
  ["ohmail/Screened", "screened"],
  ["ohmail/Quarantine", "quarantine"],
]);

function ruleDestinationWord(folder: string): string {
  // A rule stored before the 0.22 rename says `ohmail/Reads`; its word is the News pile's.
  const word = RULE_DESTINATION_WORDS.get(canonicalDestination(folder));
  if (word === undefined) {
    // Unreachable from a validated request — `validDestination` admits exactly these six. A throw
    // rather than a fallback for `destinationWord`'s reason: the fallback would put whatever
    // string arrived into the record, which is the raw-path case the closed set exists to make
    // unrepresentable, and it would do it silently the day a seventh folder is added here.
    throw new ServiceError(
      "validation_failed", 400,
      `a rule filing to ${folder} cannot travel to the install that organizes this mailbox`,
    );
  }
  return word;
}

/** The four fields that identify "the same rule" on both installs. */
interface RuleKeyFields {
  kind: string;
  match: string;
  subjectContains: string | null;
  bodyContains: string | null;
}

/**
 * THE NATURAL KEY A `rule.*` REQUEST TRAVELS UNDER — FOUR fields, not two. Not the id: two
 * installs have separate databases and primary keys, so an id names nothing on the other side.
 * NOT `(kind, match)` either — no unique index on it, and no oversight: two rules on one sender
 * differing only by a narrowing term are DIFFERENT rules filing to different places. A two-field
 * key collapses them, so the applier would look up one and act on the other, every guard green.
 * `{ kind, match }` with both terms null is the BARE (promoted-rule) case of this key. ONE PLACE:
 * the payload is defined by the drain that applies it; an update or a delete is composed here, and
 * a create's flat shape by `ruleCreatePayload`, beside the validator that reads it.
 */
function ruleRequestPayload(
  key: RuleKeyFields,
  set?: Record<string, unknown>,
  applyRetro?: boolean,
  keepProvenance?: boolean,
  restoreProvenance?: string,
  refile?: boolean,
): Record<string, unknown> {
  return {
    key: {
      kind: key.kind, match: key.match,
      subjectContains: key.subjectContains, bodyContains: key.bodyContains,
    },
    ...(set === undefined ? {} : { set }),
    ...(applyRetro === undefined ? {} : { applyRetro }),
    ...(keepProvenance === true ? { keepProvenance: true } : {}),
    ...(restoreProvenance === undefined ? {} : { restoreProvenance }),
    ...(refile === true ? { refile: true } : {}),
  };
}

/**
 * A `rule.update` MAY NOT CHANGE WHAT A RULE MATCHES — refused WHOLE, never partly applied. The
 * four key fields identify the rule to the other install; a `set` naming one would ask the
 * applier to find a rule by a key and then change that key — an UPDATE here, "no such rule" (or a
 * collision) there. Changing what a rule matches is a delete plus a create, and saying so is more
 * honest than accepting a request whose halves diverge. Refused whole rather than filtered:
 * silently dropping key fields from `set` would apply the REST of a mixed patch and report
 * success — the destination change lands, the match change vanishes, nothing said.
 */
const RULE_KEY_FIELDS = ["kind", "match", "subjectContains", "bodyContains"] as const;

/** The four-field key as `findRulesByKey` compares it. */
function keyFields(r: { kind: string; match: string; subjectContains: string | null; bodyContains: string | null }): RuleKey {
  return { kind: r.kind, match: ruleMatchKey(r.match), subjectContains: r.subjectContains, bodyContains: r.bodyContains };
}

/** Every row under a key whose `match` is already folded (`ruleMatchKeySql`'s spelling), terms equal. */
function underKey(accountId: string, before: RuleKey) {
  return and(
    eq(rules.accountId, accountId), eq(rules.kind, before.kind), sql`${ruleMatchKeySql(rules.match)} = ${before.match}`,
    before.subjectContains === null ? isNull(rules.subjectContains) : eq(rules.subjectContains, before.subjectContains),
    before.bodyContains === null ? isNull(rules.bodyContains) : eq(rules.bodyContains, before.bodyContains),
  );
}

function sameRuleKey(a: RuleKey, b: RuleKey): boolean {
  return a.kind === b.kind && a.match === b.match && a.subjectContains === b.subjectContains && a.bodyContains === b.bodyContains;
}

/**
 * THE PUBLISHED RULE UNDER A KEY: among the entries of every organizer copy this install reads
 * (account-scoped on both tables), the first in twin order. Its spelling is what travels.
 */
async function publishedRuleUnderKey(db: Db, accountId: string, key: RuleKeyFields): Promise<RuleDTO | null> {
  const want = keyFields(key);
  const found: RuleDTO[] = [];
  for (const row of await mailboxProfileRows(db, accountId)) {
    for (const r of mailboxProfileRowToDTO(row)?.rules ?? []) {
      const k = keyFields({ ...r, subjectContains: r.subjectContains ?? null, bodyContains: r.bodyContains ?? null });
      if (sameRuleKey(k, want)) found.push(r);
    }
  }
  const ordered = (r: RuleDTO) => ({ ...r, effect: effectForDestination(canonicalDestination(r.destination)) });
  found.sort((a, b) => compareTwins(ordered(a), ordered(b)));
  return found[0] ?? null;
}

/** A key press where this install organizes a mailbox: its rows are the rule, so the id door is the one. */
function ruleRunsHere(): ServiceError {
  return new ServiceError("rule_runs_here", 409, "this install organizes a mailbox of the account; change the rule by its id");
}

/**
 * A PERSON'S PAUSE OR REMOVAL UNDER A SENDER'S BARE KEY IS THE UNDO (graduation is undoable):
 * every graduation of that sender ends, from zero, in every place it learned, whoever wrote the
 * row. Called after the press's own delta: every other writer of a graduation's row (an approval,
 * a move that overrides a route, the decision) takes the change-log counter before it.
 */
async function endLearnedRoutes(tx: Tx, accountId: string, key: RuleKey): Promise<void> {
  if (key.subjectContains !== null || key.bodyContains !== null) return;
  await endGraduationOfRule(tx, accountId, { kind: key.kind, match: key.match });
}

/**
 * A row that absorbs its twins keeps the highest priority among them unless the PATCH names one:
 * the Screener's lift over a domain rule may live on a collapsed twin, and a pause or a retarget
 * must not drop the sender's rule back under its domain's.
 */
function liftPriority(set: Record<string, unknown>, survivor: { priority: number }, collapsed: readonly FoundRule[]): void {
  if (set.priority !== undefined) return;
  const top = Math.max(survivor.priority, ...collapsed.map((t) => t.priority));
  if (top > survivor.priority) set.priority = top;
}

function assertSetIsNotAKeyChange(set: Record<string, unknown>): void {
  const named = RULE_KEY_FIELDS.filter((f) => f in set);
  if (named.length > 0) {
    throw new ServiceError(
      "validation_failed", 400,
      `this change alters what the rule matches (${named.join(", ")}), and on a mailbox another `
      + "install organizes that has to be a delete and a new rule rather than an edit — "
      + "remove the rule and add the one you want",
    );
  }
}

/**
 * SEND ONE REQUEST PER CAPABLE HOLDER and report what happened to every mailbox.
 *
 * Shared by the three doors so that "which mailboxes did this reach" is answered once. The
 * refusals ride back rather than throwing: on a mixed account some mailboxes took the edit and one
 * did not, and a throw would discard the successes and tell the person nothing happened.
 */
async function fanOutRuleEdit(
  tx: Tx, ctx: ServiceContext, plan: AccountFanOut, kind: RequestKind,
  payload: Record<string, unknown>, decidedAt: Date,
): Promise<RuleTravel> {
  const pending: RuleRequestSent[] = [];
  for (const target of plan.requestTo) {
    // `decidedAt` is the press's one instant, the one its local write is stamped with: the belt
    // reads a row written at or after it as the person's own hand (`settleReaderRuleRows`).
    const sent = await writeReaderRequest(tx, ctx, {
      mailboxId: target.mailboxId, kind, payload, holder: target.holder, decidedAt,
    });
    pending.push({ mailboxId: target.mailboxId, requestId: sent.requestId, holder: target.holder });
  }
  return { appliedLocally: plan.organized, pending, refused: plan.refused };
}

/** Whether anything left this install — the discriminator for including `travel` at all. */
function travelled(plan: AccountFanOut): boolean {
  return plan.requestTo.length > 0 || plan.refused.length > 0;
}

/**
 * THE `own_address` REFUSAL, built once for every press door: a sender rule naming one of the
 * account's own addresses (`ruleKeyIsOwnAddress`, the one set) never decides the account's own mail
 * at the router, so a press asking for one is refused under the code every surface turns into words.
 */
export async function refuseOwnAddressRule(db: Tx, accountId: string, key: { kind: string; match: string }): Promise<void> {
  if (await ruleKeyIsOwnAddress(db, accountId, key)) {
    throw new ServiceError("own_address", 400, "a rule cannot be about one of this account's own addresses");
  }
}

/**
 * THE `shared_provider_domain` REFUSAL, the one predicate every rules door asks
 * (`sharedProviderAllowRefusal`): a rule letting everyone at a shared provider through admits
 * nobody at the router, so a press asking for one is told so instead of being given an inert rule.
 */
export const SHARED_PROVIDER_REFUSAL_SENTENCE =
  "a domain decision on a shared provider is refused — decide on the address instead";
export function refuseSharedProviderAllowRule(r: { kind: string; match: string; destination: string }): void {
  if (sharedProviderAllowRefusal(r) !== null) {
    throw new ServiceError("shared_provider_domain", 400, SHARED_PROVIDER_REFUSAL_SENTENCE);
  }
}

export class RulesService {
  async list(ctx: ServiceContext): Promise<RuleDTO[]> {
    // One read of the whole roster and one reading of which rules ohmail decided — never a
    // fetch per row; `get` and the writers keep the single-row helper.
    const rows = await ctx.db.select().from(rules)
      .where(eq(rules.accountId, ctx.accountId)).orderBy(asc(rules.id));
    const act = await rulesTheActWrote(bridgeTx(ctx.db), ctx.accountId, rows);
    return rows.map((r) => ruleRowToDTO(r, act.has(r.id)));
  }

  async get(ctx: ServiceContext, id: string): Promise<RuleDTO> {
    const dto = await materializeRule(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("not_found", 404, "rule not found");
    return dto;
  }

  async create(
    ctx: ServiceContext, body: CreateRuleBody,
    opts: { idempotency?: RuleIdempotency | null } = {},
  ): Promise<RuleCreation | RuleRequestResult> {
    const kind = this.validKind(body.kind);
    const destination = this.validDestination(body.destination);
    const match = this.validMatch(body.match, kind);
    // ABSENT IS UNSTATED, never 0: a create over a raised rule keeps its priority; a new row starts at 0.
    const priority = body.priority === undefined ? undefined : this.validPriority(body.priority);
    const applyRetro = this.validApplyRetro(body.applyRetro);
    const subjectContains = this.validSubjectContains(body.subjectContains, kind);
    const bodyContains = this.validBodyContains(body.bodyContains, kind);

    return withAccountTx(ctx, async (tx) => {
      // Not a rule about the account itself, refused before anything is written or travels.
      await refuseOwnAddressRule(bridgeTx(tx), ctx.accountId, { kind, match });
      // Not a rule letting everyone at a shared provider through: it would admit nobody.
      refuseSharedProviderAllowRule({ kind, match, destination });
      // One instant for the press: the local row's stamp and every leg's `decidedAt`.
      const at = ctx.now();
      const travelling = (): Record<string, unknown> => ruleCreatePayload({
        key: { kind, match, subjectContains, bodyContains },
        destination: ruleDestinationWord(destination), priority, enabled: body.enabled ?? true,
        ...(body.applyRetro === undefined ? {} : { applyRetro }),
      });
      /**
       * A RULE GOES WHEREVER THE ACCOUNT'S MAILBOXES ARE ORGANIZED (mail 0083, then 0094). A rule
       * is not a note: `evaluateRules` routes and `rule-retro.ts` re-files, both on the
       * organizer's authority in the organizer's cycle — a rule written where nothing organizes
       * is never carried out, and worse than inert: the person is told it will be. Mail 0083
       * asked ONE account-wide question and refused; the per-mailbox dispatch replaces it because
       * that answer was wrong both ways — a MIXED account was PERMITTED a write that never
       * travelled, an all-reader account refused where a request could go. `planAccountFanOut`
       * carries the three states.
       */
      // The rule-key lock first (the reconcile below takes it again), then the held mailboxes'
      // rows this press asks, before its delta: every rules writer's order.
      await lockAccountRuleKeys(bridgeTx(tx), ctx.accountId);
      const plan = await planAccountFanOut(bridgeTx(tx), ctx.accountId, "rule.create");
      await lockFanOutTargets(bridgeTx(tx), ctx.accountId, plan);

      if (!plan.writeLocally) {
        /* NOTHING TO WRITE HERE — every live mailbox is organized elsewhere, and at least one
           holder took the request (a plan with neither has already thrown). No `rules` row and no
           `change_log`: a row written here is the dead instruction above. This install's row is
           written by the reader's cycle once every holder the press went to has applied it. */
        const travel = await fanOutRuleEdit(bridgeTx(tx), ctx, plan, "rule.create", travelling(), at);
        return this.claimRequestReplay(tx, ctx, opts, { pending: true, travel });
      }

      /* ONE RULE PER KEY: a create over a key this install already has reconciles that rule, as
         the organizer's apply does (`reconcileRuleCreate`), and answers it — 201 for a new row,
         200 for an existing one, with no seq when nothing changed. `subjectContains` and
         `bodyContains` are already `null` for "no second term" (`validSubjectContains`), and the
         row is stamped with the press's instant, the `decidedAt` its travelled legs carry. */
      const out = await reconcileRuleCreate(bridgeTx(tx), {
        accountId: ctx.accountId,
        create: {
          op: "create",
          key: { kind, match: ruleMatchKey(match), subjectContains, bodyContains },
          destination, priority, enabled: body.enabled ?? true, applyRetro,
        },
        now: at,
        match,
        retroAsked: body.applyRetro === true,
      });
      const seq = out.lastSeq === null ? null : Number(out.lastSeq);
      const messageId = screenerReference(body.screenerMessageId);
      if (seq !== null && messageId && body.enabled !== false && subjectContains === null && bodyContains === null
        && (kind === "sender" || kind === "domain")) {
        const [mail] = await tx.select({ from: messages.fromAddress, mailboxId: messages.mailboxId })
          .from(messages).where(and(eq(messages.accountId, ctx.accountId), eq(messages.id, messageId)));
        if (mail && plan.organized.includes(mail.mailboxId)) {
          const from = kind === "domain" ? mail.from.slice(mail.from.lastIndexOf("@") + 1) : mail.from;
          if (ruleMatchKey(from) === ruleMatchKey(match)) {
            const offer = screenerReference(body.shownSuggestionId);
            await recordScreenerChoice(bridgeTx(tx), { accountId: ctx.accountId, mailboxId: mail.mailboxId }, {
              messageId, decisionId: out.ruleId, actionId: String(seq), chosen: destination, at,
              ...(offer ? { shownSuggestionId: offer } : {}),
              ...(ctx.pressFloor ? { pressedAt: ctx.pressFloor } : {}),
            });
          }
        }
      }

      // Materialize INSIDE the tx so the DTO stored below is byte-for-byte the one the route returns.
      const rule = await materializeRule(asDb(tx), ctx.accountId, out.ruleId);
      if (!rule) throw new ServiceError("internal", 500, "rule vanished after write");

      const travel = travelled(plan) ? await fanOutRuleEdit(bridgeTx(tx), ctx, plan, "rule.create", travelling(), at) : undefined;
      // Store the verbatim answer IN this tx, status included, so a retry after a lost response
      // replays the SAME rule and status instead of minting a second one. Inserted directly:
      // services cannot import packages/api.
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: out.created ? 201 : 200,
          responseJson: body.release && travel ? { ...rule, travel } : rule,
          seq,
          now: ctx.now(),
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back and the caller replays the winner's response.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      /* THE MIXED ACCOUNT: the row above IS the rule for the mailboxes this install organizes, and
         the same edit travels to each install holding one of the others. Both halves, from one
         press, reported separately — never one "saved". */
      return { rule, seq, created: out.created, ...(travel === undefined ? {} : { travel }) };
    });
  }

  /**
   * THE REPLAY CLAIM FOR AN EDIT THAT WROTE NOTHING LOCALLY — the request-shaped answer.
   *
   * Same contract as every door's own claim: a lost response must not queue a SECOND set of
   * requests for one press. `responseStatus: 202` because that is what the live call returns, and
   * a route whose replay disagreed with its first answer is the one thing an idempotent route may
   * not do. `seq: null` because nothing changed in this store — a seq here would advance every
   * client's cursor past a change that does not exist.
   */
  private async claimRequestReplay(
    tx: Tx, ctx: ServiceContext,
    opts: { idempotency?: RuleIdempotency | null },
    result: RuleRequestResult,
  ): Promise<RuleRequestResult> {
    if (opts.idempotency) {
      const claimed = await claimIdempotencyKey(tx, {
        accountId: ctx.accountId,
        key: opts.idempotency.key,
        requestHash: opts.idempotency.requestHash,
        responseStatus: 202,
        responseJson: result,
        seq: null,
        now: ctx.now(),
      });
      if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
    }
    return result;
  }

  /**
   * THE KEY A PUBLISHED-RULE PRESS NAMES, checked in the door's order: only where nothing is
   * written here (409 `rule_runs_here`, never a 404 an adapter reads as a done delete), only at
   * {@link PUBLISHED_RULE_ID}, and only a well-formed four-field key (400).
   */
  private keyAddress(plan: AccountFanOut, id: string, raw: unknown, remove = false): RuleKeyFields {
    if (plan.writeLocally) throw ruleRunsHere();
    const bad = (why: string) => new ServiceError("validation_failed", 400, why);
    if (id !== PUBLISHED_RULE_ID) throw bad("a rule key is accepted only at the published rule's address");
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw bad("key must name kind, match, subjectContains and bodyContains");
    const k = raw as Record<string, unknown>;
    const kind = remove && k.kind === "share" ? k.kind : this.validKind(k.kind);
    if (typeof k.match !== "string" || ruleMatchKey(k.match) === "") throw bad("key.match is required");
    const term = (v: unknown, max: number, name: string): string | null => {
      if (v === undefined || v === null) return null;
      if (typeof v !== "string" || v.trim() === "" || v.length > max) throw bad(`key.${name} must be null or a term of at most ${max} characters`);
      if (kind !== "sender") throw bad(`key.${name} is only valid on a sender rule`);
      return v;
    };
    return {
      kind, match: k.match,
      subjectContains: term(k.subjectContains, MAX_SUBJECT_CONTAINS_CHARS, "subjectContains"),
      bodyContains: term(k.bodyContains, MAX_BODY_CONTAINS_CHARS, "bodyContains"),
    };
  }

  /** The published rule a key names, in the copy's spelling, or 404 when no copy this install reads lists it. */
  private async publishedUnder(
    tx: Tx, ctx: ServiceContext, key: RuleKeyFields,
  ): Promise<RuleKeyFields & { destination: string; enabled: boolean }> {
    const r = await publishedRuleUnderKey(asDb(tx), ctx.accountId, key);
    if (!r) throw new ServiceError("not_found", 404, "no organizer's copy lists this rule");
    return {
      kind: r.kind, match: r.match, subjectContains: r.subjectContains ?? null, bodyContains: r.bodyContains ?? null,
      destination: r.destination, enabled: r.enabled,
    };
  }

  /**
   * A retried PATCH used to re-run the UPDATE, append a SECOND `change_log` row and
   * answer a DIFFERENT `X-Sync-Seq`. It cannot duplicate a rule (it addresses an existing
   * id), so the damage is churn rather than data: every synced client is woken for a delta
   * that changes nothing, and the two answers for one request disagree about the seq.
   *
   * Same cure as `create`, and for the same reason the middleware alone cannot supply one:
   * `withIdempotency` only EXPOSES the handle, so the claim has to land in THIS transaction
   * or the concurrent case (both lookups miss in autocommit) still emits two changes.
   */
  /**
   * A RETARGET IS A RETROACTIVE REQUEST TOO, AND IT IS THE COMMON PATH. The sender sheet does not
   * create a second rule when one covers the subject; it PATCHes the row that acts, and the key
   * converges onto that row (one rule per key). Without a retro re-request
   * the retarget would apply to future mail only. So the retro state RESETS — cursor and marker
   * cleared: mail moved to the OLD destination is a candidate again. Only when the destination
   * changes; `enabled`/`priority` re-apply nothing. A SUBJECT TERM CHANGE IS THE SAME EVENT (mail
   * 0050): narrowing leaves mail unclaimed, widening brings unexamined mail into scope — same
   * reset. The pass never un-files what a rule stopped claiming.
   */
  /**
   * THE SECOND DOOR (0.19): an EXPLICIT `applyRetro: true` re-arms a rule whose destination did not
   * move — *also move the mail already in my mailbox*, asked of a rule that already exists. The
   * field's PRESENCE licenses it, never the absent⇒true default, so a habit-click re-walks nothing.
   */
  async update(
    ctx: ServiceContext, id: string, patch: PatchRuleBody,
    opts: { idempotency?: RuleIdempotency | null } = {},
  ): Promise<RuleMutation | RuleRequestResult> {
    // One instant for the press: the local row's stamp and every leg's `decidedAt`.
    const at = ctx.now();
    const set: Record<string, unknown> = { updatedAt: at };
    if (patch.kind !== undefined) set.kind = this.validKind(patch.kind);
    if (patch.destination !== undefined) set.destination = this.validDestination(patch.destination);
    if (patch.match !== undefined) set.match = this.validMatch(patch.match, patch.kind === undefined ? null : set.kind as string);
    if (patch.priority !== undefined) set.priority = this.validPriority(patch.priority);
    if (patch.enabled !== undefined) set.enabled = patch.enabled;
    /* A PERSON NAMING WHERE A RULE FILES MAKES THE RULE THEIRS. A rule the Screener promoted or the
       sent-mail seed inferred stays an inference, and `people_only` files an inference's automated
       mail to News: a sheet press "all their mail -> Ohbox" over such a twin left the next newsletter
       in News under the rule just pressed. `manual` is what every explicit rule already is. */
    const keepProvenance = this.validKeepProvenance(patch.keepProvenance);
    const restoreProvenance = this.validRestoreProvenance(patch.restoreProvenance, keepProvenance, patch.destination !== undefined);
    if (patch.destination !== undefined && !keepProvenance) {
      set.provenance = "manual";
      set.byOhmail = null;
    }
    else if (restoreProvenance !== undefined) set.provenance = restoredProvenanceSql(restoreProvenance as never);
    const applyRetro = this.validApplyRetro(patch.applyRetro);
    /**
     * ASKING AN EXISTING RULE FOR THE BACKLOG — the field PRESENT and true, never the default.
     * A retarget re-arms on its own below; this is the other press: *also move the mail already in
     * my mailbox* on a rule whose destination did not move. Read off `patch.applyRetro` itself
     * rather than `applyRetro`, whose absent⇒true default would make every habit-click PATCH
     * re-walk the whole backlog (`rules-subject-term.test.ts` pins that it must not).
     */
    const retroAsked = patch.applyRetro === true;
    const refile = this.validRefile(patch);
    const keyed = id === PUBLISHED_RULE_ID || patch.key !== undefined;

    let withdrawal: ThreadAdmissionRuleScope | undefined;
    const out = await withAccountTx(ctx, async (tx): Promise<RuleMutation | RuleRequestResult> => {
      // Fence, then the rule-key lock before the first `rules` statement: this door reads the key's
      // rows to decide which of them go, and the create door reconciles them under the same lock.
      await lockAccountRuleKeys(bridgeTx(tx), ctx.accountId);
      if (keyed) {
        /* A PUBLISHED RULE BY ITS KEY: relayed to every holder, nothing written here. */
        const plan = await planAccountFanOut(bridgeTx(tx), ctx.accountId, "rule.update");
        const key = this.keyAddress(plan, id, patch.key);
        assertSetIsNotAKeyChange(set);
        const before = await this.publishedUnder(tx, ctx, key);
        if ((set.enabled ?? before.enabled) === true && (set.enabled === true || set.destination !== undefined)) {
          refuseSharedProviderAllowRule({
            kind: before.kind, match: before.match, destination: (set.destination as string | undefined) ?? before.destination,
          });
        }
        const pauseOnly = patch.enabled === false && !retroAsked
          && Object.keys(set).every((k) => k === "updatedAt" || k === "enabled");
        if (!pauseOnly) await refuseOwnAddressRule(bridgeTx(tx), ctx.accountId, before);
        const travel = await fanOutRuleEdit(
          bridgeTx(tx), ctx, plan, "rule.update",
          ruleRequestPayload(before, {
            ...(set.destination === undefined ? {} : { destination: ruleDestinationWord(set.destination as string) }),
            ...(set.priority === undefined ? {} : { priority: set.priority }),
            ...(set.enabled === undefined ? {} : { enabled: set.enabled }),
          }, patch.applyRetro === undefined ? undefined : applyRetro, keepProvenance, restoreProvenance, refile),
          at,
        );
        return this.claimRequestReplay(tx, ctx, opts, { pending: true, travel });
      }
      /**
       * A READER'S ACCOUNT WRITES NO RULES (mail 0083). A rule is not a note: `evaluateRules`
       * routes and `rule-retro.ts` re-files, both on the organizer's authority — a rule written
       * where nothing organizes is never carried out, and worse than inert: the person is told it
       * will be. ACCOUNT-SCOPED, not per-mailbox: rules apply to the account and travel in the
       * profile document, so the question is whether this install organizes ANYTHING. On a
       * one-mailbox standalone that collapses to "all refused" — the honest answer for a door
       * whose effect would be nil.
       */
      // The per-mailbox dispatch that replaces the account-wide refusal — see `create`'s own note
      // for why the one question was wrong in both directions. The rows it asks, before the delta.
      const plan = await planAccountFanOut(bridgeTx(tx), ctx.accountId, "rule.update");
      await lockFanOutTargets(bridgeTx(tx), ctx.accountId, plan);

      // Read the CURRENT destination before the write, inside the transaction, so "did the
      // destination change" is answered against the row this update replaces, not a caller value
      // — a PATCH setting the destination it already has re-applies nothing, which keeps a
      // habit-click cheap. `kind` and `subjectContains` join the read for mail 0050:
      // `validSubjectContains` refuses a term on anything but `sender`, and a PATCH need not
      // carry the kind — validating against the caller's absent field is how a domain rule
      // acquires a term the API says it refuses. `match` joins for mail 0094: the key must name
      // the rule as it stands NOW — a request keyed on the new value asks the applier to find a
      // rule that does not exist there yet.
      const [before] = await tx.select({
        destination: rules.destination, kind: rules.kind, subjectContains: rules.subjectContains,
        enabled: rules.enabled, admittedThreadId: rules.admittedThreadId,
        bodyContains: rules.bodyContains, match: rules.match, priority: rules.priority,
        updatedAt: rules.updatedAt, routeUpdatedAt: rules.routeUpdatedAt, byOhmail: rules.byOhmail,
        provenance: rules.provenance, personDecidedAt: rules.personDecidedAt, demotions: rules.demotions,
        // A re-filing still waiting keeps its origin through a second Change (`pendingRefileFrom`).
        refileFrom: rules.refileFrom, refileAt: rules.refileAt, retroRequestedAt: rules.retroRequestedAt,
        retroDoneAt: rules.retroDoneAt, retroMoved: rules.retroMoved, retroCursor: rules.retroCursor,
        // The key's match as the store itself folds it, so the lookup below compares one
        // normaliser with itself (SQL `lower` and JS `toLowerCase` differ past ASCII on some stores).
        matchKey: sql<string>`${ruleMatchKeySql(rules.match)}`,
        // A resent match, folded by the same store in the same statement — never by JavaScript.
        sentKey: sql<string | null>`${patch.match === undefined ? sql`null` : ruleMatchKeySql(dialect(tx).castText(sql`${patch.match}`))}`,
      }).from(rules)
        .where(and(eq(rules.id, id), eq(rules.accountId, ctx.accountId))).limit(1);

      /* A PERSON NAMING A PLACE FOR A ROUTE A DEMOTION SWITCHED OFF switches it back on: an older
         client's press moved the letter first, and that move demoted the rule it then retargets.
         A row the person paused themselves (stamped) stays off. */
      if (before !== undefined && set.destination !== undefined && patch.enabled === undefined && !keepProvenance
        && !before.enabled && before.personDecidedAt === null && before.provenance === "promoted"
        && before.demotions > 0) set.enabled = true;
      if (before?.kind === "share") throw new ServiceError("validation_failed", 400, "A file sharing rule can only be revoked.");
      // A PATCH naming a match and no kind is keyed by the row's own kind, read just above.
      if (patch.match !== undefined && patch.kind === undefined && before !== undefined) {
        set.match = this.validMatch(patch.match, before.kind);
      }
      /* THE SAME MATCH SENT AGAIN IS NOT A KEY MOVE: the store folds it to the row's own key, so
         nothing is written to `match` and the stored spelling stays. JavaScript's folding would
         read a capital past ASCII as a new key and leave the old key's twins standing. */
      if (set.match !== undefined && before !== undefined && before.sentKey === before.matchKey
        && (set.kind === undefined || set.kind === before.kind)) delete set.match;
      if (patch.subjectContains !== undefined) {
        set.subjectContains = this.validSubjectContains(
          patch.subjectContains,
          // The kind AFTER this patch: a single request may legally move a rule from `domain` to
          // `sender` and give it a term in the same breath.
          (set.kind as string | undefined) ?? before?.kind ?? "sender",
        );
      }
      // The body term (mail 0052): identical handling, including the resolved after-patch kind.
      if (patch.bodyContains !== undefined) {
        set.bodyContains = this.validBodyContains(
          patch.bodyContains,
          (set.kind as string | undefined) ?? before?.kind ?? "sender",
        );
      }
      /* AN EDIT THAT WOULD LEAVE A RULE ON AND LETTING EVERYONE AT A SHARED PROVIDER THROUGH is
         refused as the create is: switched on, re-pointed, or moved onto such a domain. A paused
         row, or one holding mail back, stands; existing rows are never rewritten by this. */
      if (before !== undefined && (set.enabled ?? before.enabled) === true
        && (set.enabled === true || set.destination !== undefined || set.match !== undefined || set.kind !== undefined)) {
        refuseSharedProviderAllowRule({
          kind: (set.kind as string | undefined) ?? before.kind,
          match: (set.match as string | undefined) ?? before.match,
          destination: (set.destination as string | undefined) ?? before.destination,
        });
      }

      /* A RULE ABOUT ONE OF OUR OWN ADDRESSES IS PAUSED OR REMOVED, NEVER WRITTEN: the rule as it
         would stand is asked, so a key moved there and a retarget of one made before the create door
         refused it (a Move on our own letter PATCHed one) are refused alike. Before any write or travel. */
      const pauseOnly = patch.enabled === false && !retroAsked
        && Object.keys(set).every((k) => k === "updatedAt" || k === "enabled");
      if (before !== undefined && !pauseOnly) {
        await refuseOwnAddressRule(bridgeTx(tx), ctx.accountId, {
          kind: (set.kind as string | undefined) ?? before.kind,
          match: (set.match as string | undefined) ?? before.match,
        });
      }

      // THE PLACE, NOT ITS SPELLING: a rule stored before the News rename says `ohmail/Reads`, and
      // `canonicalDestination` (the rename's alias table) makes it the same place as `ohmail/News`.
      // A PATCH naming the place the rule already files to keeps the stored spelling, moves nothing
      // and re-walks no backlog unless it asks.
      if (set.destination !== undefined && before !== undefined
        && canonicalDestination(before.destination) === set.destination) set.destination = before.destination;

      // Either half of "which mail does this rule claim, and where does it send it" moving is a
      // retroactive event. Compared against the STORED value, so a PATCH that re-sends the term it
      // already has costs nothing — the habit-click argument above, applied to the second term.
      // The destination is compared on the local path below, against the row that ACTED.
      const subjectMoved = set.subjectContains !== undefined
        && (set.subjectContains ?? null) !== (before?.subjectContains ?? null);
      // …and to the third (mail 0052): a body-term edit re-opens the backlog in both directions,
      // on the subject term's reasoning verbatim.
      const bodyMoved = set.bodyContains !== undefined
        && (set.bodyContains ?? null) !== (before?.bodyContains ?? null);
      // `release_held_at` is deliberately NOT written: equal timestamps are how `rule-retro.ts`
      // recognizes the held-release press and narrows the walk to mail settled at the gate. This
      // is the ordinary, unnarrowed retro — the whole backlog the rule claims.
      const rearm = (destinationMoved: boolean): void => {
        const moved = destinationMoved || subjectMoved || bodyMoved;
        if ((moved && applyRetro) || retroAsked) {
          set.retroRequestedAt = ctx.now();
          set.retroDoneAt = null;
          set.retroCursor = null;
          set.retroMoved = 0;
        } else if (moved) {
          // Past mail declined: a walk still owed ends here, so the rest stays where it is.
          set.retroDoneAt = endOwedWalk(tx, ctx.now());
        }
      };

      /* ── THE REQUEST'S KEY AND ITS `set`, COMPOSED FROM THE ROW AS IT STANDS ──────────────
       *
       * Only when something has to travel. On a single-install account changing what a rule
       * matches is an ordinary UPDATE and stays one — the refusal below is about a request, not
       * about the product. Placed BEFORE every write on this path so a refused mixed patch leaves
       * nothing behind, here or anywhere. */
      let travel: RuleTravel | undefined;
      if (travelled(plan)) {
        assertSetIsNotAKeyChange(set);
        if (!before) throw new ServiceError("not_found", 404, "rule not found");
      }
      const keyOf = (): RuleKeyFields => ({
        kind: before!.kind, match: before!.match,
        subjectContains: before!.subjectContains, bodyContains: before!.bodyContains,
      });
      const travelSet = (): Record<string, unknown> => ({
        ...(set.destination === undefined
          ? {} : { destination: ruleDestinationWord(set.destination as string) }),
        ...(set.priority === undefined ? {} : { priority: set.priority }),
        ...(set.enabled === undefined ? {} : { enabled: set.enabled }),
      });

      if (!plan.writeLocally) {
        /* NOTHING TO UPDATE HERE. The local row is left EXACTLY as it is and handed back
           unchanged: the person is looking at it, it has not changed yet, and showing them the
           value they typed would be the false state ruling 6 exists to end. The row takes the new
           value in the reader's cycle once every holder the press went to has applied it. */
        travel = await fanOutRuleEdit(
          bridgeTx(tx), ctx, plan, "rule.update",
          ruleRequestPayload(keyOf(), travelSet(), patch.applyRetro === undefined ? undefined : applyRetro, keepProvenance, restoreProvenance, refile),
          at,
        );
        const unchanged = await materializeRule(asDb(tx), ctx.accountId, id);
        if (!unchanged) throw new ServiceError("not_found", 404, "rule not found");
        return this.claimRequestReplay(tx, ctx, opts, {
          pending: true, travel, rule: unchanged,
        });
      }

      if (!before) throw new ServiceError("not_found", 404, "rule not found");
      /* ONE RULE PER KEY: the pressed row is the rule, and every other row under its key goes (one
         `delete` delta each, before this row's own) — the row the page showed, the row the router
         runs and the row this press changed are then one row. A PATCH that moves the KEY converges
         the NEW key onto the moved row and leaves the old key's other rows: an edit of one rule
         never removes a rule the person did not name. */
      const oldKey: RuleKey = { ...keyFields(before), match: before.matchKey };
      const newKey: RuleKey = {
        kind: (set.kind as string | undefined) ?? before.kind,
        // An unchanged match keeps the store's own folding, or the key reads as moved where SQL and
        // JS lowercase differently.
        match: set.match === undefined ? oldKey.match : ruleMatchKey(set.match as string),
        subjectContains: set.subjectContains === undefined ? before.subjectContains : (set.subjectContains as string | null),
        bodyContains: set.bodyContains === undefined ? before.bodyContains : (set.bodyContains as string | null),
      };
      const keyMoved = !sameRuleKey(oldKey, newKey);
      let acting: Pick<FoundRule, "destination"> = before;
      if (!keyMoved) {
        const c = await convergeRuleKey(bridgeTx(tx), { accountId: ctx.accountId, key: oldKey, survivor: id });
        if (!c.survivor) throw new ServiceError("not_found", 404, "rule not found");
        acting = c.acting ?? before;
        liftPriority(set, c.survivor, c.collapsed);
      } else {
        // The new key's rows go before the moved row arrives there; it keeps the highest priority.
        const c = await convergeRuleKey(bridgeTx(tx), { accountId: ctx.accountId, key: newKey, incoming: id });
        liftPriority(set, before, c.collapsed);
      }
      // Where the sender's mail has actually been going is the ACTING row's place, not the pressed
      // row's: a PATCH naming the pressed row's own destination over a twin acting elsewhere moves
      // the routing, and the backlog it claims is re-asked.
      const destinationMoved = set.destination !== undefined
        && canonicalDestination(set.destination as string) !== canonicalDestination(acting.destination);
      const routeChanged = keyMoved || destinationMoved || (set.enabled === true && !before.enabled)
        || (set.provenance === "manual" && (before.provenance !== "manual" || before.byOhmail === true));
      set.routeUpdatedAt = routeChanged ? at : before.routeUpdatedAt ?? before.updatedAt;
      if (refile && destinationMoved && (set.enabled ?? before.enabled) === true) {
        /* A RULES-PAGE CHANGE RE-FILES THE RULE'S OWN PILE, from where it filed (or where a re-filing
           still waiting started), and starts the walk and its refile mark at one instant. A walk
           the sender sheet asked for and still owed goes to the new place whole, unmarked. */
        set.retroRequestedAt = at;
        set.retroDoneAt = null;
        set.retroCursor = null;
        set.retroMoved = 0;
        if (!owesWholeWalk(before)) {
          set.refileAt = at;
          set.refileFrom = pendingRefileFrom(before) ?? canonicalDestination(acting.destination);
        }
      } else {
        rearm(destinationMoved);
      }
      // A person's pause makes the row theirs whatever wrote it: no graduation switches it back on,
      // and a HEY import no longer counts it as its own to retarget or undo.
      const paused = set.enabled === false;
      if (paused && before.personDecidedAt === null) set.personDecidedAt = at;

      // Scope the UPDATE to the account: a cross-account id matches 0 rows.
      const updated = await tx.update(rules).set(set)
        .where(and(eq(rules.id, id), eq(rules.accountId, ctx.accountId)))
        .returning({ id: rules.id });
      if (updated.length === 0) throw new ServiceError("not_found", 404, "rule not found");
      // A key moved off its last row is that rule removed: recorded, so the settings copy says so.
      if (keyMoved && (await tx.select({ id: rules.id }).from(rules).where(underKey(ctx.accountId, oldKey)).limit(1)).length === 0) {
        await recordRuleRemovals(bridgeTx(tx), ctx.accountId, [keyFields(before)], at);
      }
      // The key it moved onto has its rule again: that key's recorded removal ends.
      if (keyMoved) await clearRuleRemovals(bridgeTx(tx), ctx.accountId, [newKey]);
      const seq = (await recordRuleDelta(tx, ctx.accountId, [id], "update"))[0]!;
      if (paused || keyMoved || keepProvenance) {
        await reviseScreenerDecision(bridgeTx(tx), ctx.accountId, id, at);
      } else if (destinationMoved) {
        await reviseScreenerDecision(bridgeTx(tx), ctx.accountId, id, at, {
          previous: acting.destination, chosen: set.destination as string, actionId: String(seq),
        });
      }
      if (paused) {
        await endLearnedRoutes(bridgeTx(tx), ctx.accountId, oldKey);
        if (keyMoved) await endLearnedRoutes(bridgeTx(tx), ctx.accountId, newKey);
      }

      // Materialize INSIDE the tx (reads the uncommitted update), so the DTO stored below is
      // byte-for-byte the one the route returns. This used to run AFTER the commit, which was
      // harmless while nothing stored it and is not once a replay must hand back the same body.
      const rule = await materializeRule(asDb(tx), ctx.accountId, id);
      if (!rule) throw new ServiceError("internal", 500, "rule vanished after write");

      if (travelled(plan)) {
        travel = await fanOutRuleEdit(
          bridgeTx(tx), ctx, plan, "rule.update",
          ruleRequestPayload(keyOf(), travelSet(), patch.applyRetro === undefined ? undefined : applyRetro, keepProvenance, restoreProvenance, refile),
          at,
        );
      }

      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: patch.release && travel ? { ...rule, travel } : rule,
          seq: Number(seq),
          now: ctx.now(),
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back (the update AND its change_log row) and the caller replays the
        // winner's response.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      // The mixed account — the row above is the rule here, and the same edit travels.
      if (patch.enabled === false || patch.destination !== undefined || patch.kind !== undefined
        || patch.match !== undefined || patch.subjectContains !== undefined || patch.bodyContains !== undefined) {
        withdrawal = { kind: before.kind, match: before.matchKey, admittedThreadId: before.admittedThreadId };
      }
      return { rule, seq: Number(seq), ...(travel === undefined ? {} : { travel }) };
    });
    if (withdrawal) await undoWithdrawnThreadAdmissions(bridgeTx(ctx.db), ctx.accountId, { now: at, rule: withdrawal });
    return out;
  }

  /**
   * THE DELETE THAT ANSWERS WRONG: a retried DELETE hits `deleted.length === 0` and throws
   * `not_found` — the revoke reported FAILED after it SUCCEEDED; the engine's retry queue makes
   * this the ordinary path. 204 UNDER A KEY, 404 WITHOUT: both are true of a second DELETE, and
   * the KEY picks — presenting one states THIS IS A RETRY, honoured with the first outcome (same
   * 204, same `X-Sync-Seq`). No key means no evidence the delete ever ran, and for an id never
   * owned (cross-account = missing) 404 is the only honest answer. A delete that finds nothing
   * claims NOTHING: the claim rolls back with the throwing transaction — the key stays usable; a
   * key promises an EFFECT, and there was none.
   */
  async remove(
    ctx: ServiceContext, id: string,
    opts: { idempotency?: RuleIdempotency | null; key?: unknown } = {},
  ): Promise<RuleRemoval | RuleRequestResult> {
    const at = ctx.now();
    let withdrawal: ThreadAdmissionRuleScope | undefined;
    const out = await withAccountTx(ctx, async (tx): Promise<RuleRemoval | RuleRequestResult> => {
      // Fence, then the rule-key lock before the first `rules` statement — every writer's order.
      await lockAccountRuleKeys(bridgeTx(tx), ctx.accountId);
      if (id === PUBLISHED_RULE_ID || opts.key !== undefined) {
        /* A PUBLISHED RULE BY ITS KEY: the removal is asked of every holder, nothing removed here. */
        const plan = await planAccountFanOut(bridgeTx(tx), ctx.accountId, "rule.delete", {
          ruleKind: (opts.key as { kind?: string } | null)?.kind,
        });
        const before = await this.publishedUnder(tx, ctx, this.keyAddress(plan, id, opts.key, true));
        const travel = await fanOutRuleEdit(bridgeTx(tx), ctx, plan, "rule.delete", ruleRequestPayload(before), at);
        return this.claimRequestReplay(bridgeTx(tx), ctx, opts, { pending: true, travel });
      }
      /* -- A RULE GOES WHEREVER THE ACCOUNT'S MAILBOXES ARE ORGANIZED (0083, then 0094) -----
       *
       * A rule is not a note: `evaluateRules` is the router, `rule-retro.ts` re-files the backlog
       * a new rule covers, and both run on the organizer's authority inside the organizer's own
       * cycle. A rule deleted where nothing organizes removes nothing that was ever running.
       *
       * The account-wide refusal is replaced by the per-mailbox dispatch — see `create`'s note.
       */
      /* THE KEY IS READ BEFORE THE ROW GOES, and it has to be: after the DELETE there is nothing
         left to name the rule to the other install. `returning({ id })` was enough while the
         delete stayed local; it is not enough now. */
      const [before] = await tx.select({
        kind: rules.kind, match: rules.match, admittedThreadId: rules.admittedThreadId,
        subjectContains: rules.subjectContains, bodyContains: rules.bodyContains,
        matchKey: sql<string>`${ruleMatchKeySql(rules.match)}`,
      }).from(rules)
        .where(and(eq(rules.id, id), eq(rules.accountId, ctx.accountId))).limit(1);

      const plan = await planAccountFanOut(bridgeTx(tx), ctx.accountId, "rule.delete", { ruleKind: before?.kind });
      // The rows it asks, before the delta.
      await lockFanOutTargets(bridgeTx(tx), ctx.accountId, plan);

      if (!plan.writeLocally) {
        /* THE LOCAL ROW STAYS. Nothing here organizes anything, so deleting it would remove the
           person's only visible copy of a rule that is still live on the machine that runs it. It
           goes in the reader's cycle once every holder the press went to has removed it or holds
           nothing under its key. */
        if (!before) throw new ServiceError("not_found", 404, "rule not found");
        const travel = await fanOutRuleEdit(
          bridgeTx(tx), ctx, plan, "rule.delete", ruleRequestPayload(before), at,
        );
        /* THE ANSWER IS WHAT GETS STORED. `claimRequestReplay` stores the object it returns and
           the route sends that same object at 202, so a replay cannot describe an outcome the
           press did not — `create` and `update` answer their queued half through it too. This
           branch used to store the bare `travel` under a status the route then ignored, and the
           retry came back 204: the rule gone, on an install that still had it. */
        return this.claimRequestReplay(bridgeTx(tx), ctx, opts, { pending: true, travel });
      }

      /* THE SENDER'S RULE GOES, NOT ONE BYTE-SHAPE OF IT: the row and every twin under its key
         (`ruleMatchKey` on both sides, the terms equal), one `delete` delta per row. The page shows
         one row per key, so a twin left here would be a rule nobody can see still filing mail. */
      if (!before) throw new ServiceError("not_found", 404, "rule not found");
      // One statement over the key, no id list: the row's twins are named by what makes them one.
      const deleted = await tx.delete(rules).where(underKey(ctx.accountId, { ...before, match: before.matchKey }))
        .returning({ id: rules.id });
      if (deleted.length === 0) throw new ServiceError("not_found", 404, "rule not found");
      // The person removed this rule: recorded, so an Import elsewhere removes it there too.
      await recordRuleRemovals(bridgeTx(tx), ctx.accountId, [before], at);
      const seqs = await recordRuleDelta(tx, ctx.accountId, deleted.map((d) => d.id), "delete");
      const emitted = seqs[seqs.length - 1]!;
      for (const { id: removedId } of deleted) {
        await reviseScreenerDecision(bridgeTx(tx), ctx.accountId, removedId, at);
      }
      await endLearnedRoutes(bridgeTx(tx), ctx.accountId, {
        kind: before.kind, match: before.matchKey, subjectContains: before.subjectContains, bodyContains: before.bodyContains,
      });

      // Status 204 with `{}` for a body that is never read: `routes/rules.ts` replays this
      // ITSELF rather than through `withIdempotency`, because the shared replay path is
      // JSON-only and cannot construct a bodiless response — and `response_json` is NOT
      // NULL, so the placeholder is the schema's requirement, not a choice.
      //
      // The claim is NOT the only way a concurrent same-key delete ends. The loser blocks on
      // the winner's ROW lock at the `delete` above, wakes to 0 matched rows and throws 404
      // before it ever reaches here — so the route ALSO re-reads the key on `not_found`.
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 204,
          responseJson: {},
          seq: Number(emitted),
          now: ctx.now(),
        });
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      // The mixed account: gone here, and asked of every install that holds one of the others.
      withdrawal = { kind: before.kind, match: before.matchKey, admittedThreadId: before.admittedThreadId };
      if (!travelled(plan)) return { seq: Number(emitted) as number | null };
      const travel = await fanOutRuleEdit(
        bridgeTx(tx), ctx, plan, "rule.delete", ruleRequestPayload(before!), at,
      );
      return { seq: Number(emitted) as number | null, travel };
    });
    if (withdrawal) await undoWithdrawnThreadAdmissions(bridgeTx(ctx.db), ctx.accountId, { now: at, rule: withdrawal });
    return out;
  }

  private validKind(v: unknown): string {
    if (typeof v !== "string" || !KINDS.has(v)) {
      throw new ServiceError("validation_failed", 400, "kind must be one of sender, domain, header");
    }
    return v;
  }
  private validDestination(v: unknown): Folder {
    // A pre-0.22 client's `ohmail/Reads` is the News pile: admitted, stored canonical.
    const canon = typeof v === "string" ? canonicalDestination(v) : v;
    if (typeof canon !== "string" || !FOLDER_SET.has(canon)) {
      throw new ServiceError("validation_failed", 400, "destination is not a canonical folder");
    }
    return canon as Folder;
  }
  /**
   * A sender or domain rule's match is STORED as the key every reader compares (`ruleMatchKey`):
   * a padded or re-cased spelling was found by the router and by no identity read. A key of
   * nothing is no rule. A header name keeps its bytes (the router folds it on read); `kind` null
   * is a PATCH that names no kind, keyed once the row's own kind is read.
   */
  private validMatch(v: unknown, kind: string | null): string {
    if (typeof v !== "string" || v.length === 0) {
      throw new ServiceError("validation_failed", 400, "match is required");
    }
    if (kind === "header") return v;
    if (kind === null) return v;
    const key = ruleMatchKey(v);
    if (key === "") throw new ServiceError("validation_failed", 400, "match is required");
    return key;
  }
  private validPriority(v: unknown): number {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > RULE_PRIORITY_MAX) {
      throw new ServiceError("validation_failed", 400, `priority must be an integer from 0 to ${RULE_PRIORITY_MAX}`);
    }
    return v;
  }
  /**
   * `undefined` ⇒ TRUE. That default is the feature (see {@link CreateRuleBody.applyRetro}), and
   * it is the one `valid*` here that does not default to the inert value — deliberately, and
   * stated so a later reader does not "fix" it into consistency with its neighbours.
   *
   * A non-boolean is a 400 rather than a coercion: `applyRetro: "false"` is truthy in JavaScript,
   * and silently reading a client's attempt to DECLINE as consent to move thousands of messages
   * is the failure mode this check exists for.
   */
  /**
   * An undo's restore: only beside `keepProvenance` AND a destination (the undo puts the rule back
   * where it was; the relayed door refuses the same shape), only an inferred value, else a 400.
   */
  private validRestoreProvenance(v: unknown, keep: boolean, withDestination: boolean): string | undefined {
    if (v === undefined) return undefined;
    if (!keep || !withDestination || typeof v !== "string" || !RESTORABLE_PROVENANCE.has(v)) {
      throw new ServiceError("validation_failed", 400,
        "restoreProvenance must be promoted, seeded-from-sent or migrated, and needs keepProvenance and a destination");
    }
    return v;
  }

  /** `refile`: a boolean, true only beside an explicit `applyRetro: false`, a destination and no key or undo field. */
  private validRefile(patch: PatchRuleBody): boolean {
    const v: unknown = patch.refile;
    if (v === undefined) return false;
    if (typeof v !== "boolean") throw new ServiceError("validation_failed", 400, "refile must be a boolean");
    if (v && (patch.applyRetro !== false || patch.destination === undefined || patch.kind !== undefined
      || patch.match !== undefined || patch.subjectContains !== undefined || patch.bodyContains !== undefined
      || patch.keepProvenance !== undefined)) {
      throw new ServiceError("validation_failed", 400,
        "refile needs applyRetro: false and a destination, and changes nothing else about the rule");
    }
    return v;
  }

  /** `keepProvenance`: absent is false; a non-boolean is a 400, for `validApplyRetro`'s reason. */
  private validKeepProvenance(v: unknown): boolean {
    if (v === undefined) return false;
    if (typeof v !== "boolean") {
      throw new ServiceError("validation_failed", 400, "keepProvenance must be a boolean");
    }
    return v;
  }

  private validApplyRetro(v: unknown): boolean {
    if (v === undefined) return true;
    if (typeof v !== "boolean") {
      throw new ServiceError("validation_failed", 400, "applyRetro must be a boolean");
    }
    return v;
  }

  /**
   * The second term, or `null`. In order: `undefined`/`null` ⇒ `null` (absent = one-term rule;
   * explicit `null` = a PATCH clearing the term). A non-string is a 400, never coerced (`0`
   * stringified would match every subject with a zero). A STRING THAT TRIMS TO NOTHING IS A 400,
   * NOT `null`: `""` is a substring of EVERY subject, and coercing would SILENTLY WIDEN the
   * request made; refusing keeps CHECK, service and engine on one meaning per input. Over
   * `MAX_SUBJECT_CONTAINS_CHARS` is a 400, checked AFTER trimming, mirroring the CHECK so the
   * ceiling is not a 500. A term on any kind but `sender` is a 400 — dropping a sent field breeds
   * broad rules believed narrow. `kind` is the kind the row will HAVE — never `patch.kind`.
   */
  private validSubjectContains(v: unknown, kind: string): string | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") {
      throw new ServiceError("validation_failed", 400, "subjectContains must be a string or null");
    }
    const term = v.trim();
    if (term.length === 0) {
      throw new ServiceError(
        "validation_failed", 400,
        "subjectContains must not be blank — send null to remove the subject term",
      );
    }
    if (term.length > MAX_SUBJECT_CONTAINS_CHARS) {
      throw new ServiceError(
        "validation_failed", 400,
        `subjectContains must be at most ${MAX_SUBJECT_CONTAINS_CHARS} characters`,
      );
    }
    if (kind !== "sender") {
      throw new ServiceError(
        "validation_failed", 400, "subjectContains is only valid on a sender rule",
      );
    }
    return term;
  }

  /**
   * The body term, under `validSubjectContains`' contract verbatim (mail 0052): the same four
   * refusals in the same order, the same normalisation, and above all the same REFUSAL of a
   * string that trims to nothing — `""` is a substring of every message text, so coercing it to
   * `null` here would silently widen the exact request the caller made. An explicit `null` still
   * clears the term, which is the only way to widen a narrow rule back. Kept as its own method
   * rather than a parameterised one so each column's error text names the field the caller sent.
   */
  private validBodyContains(v: unknown, kind: string): string | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") {
      throw new ServiceError("validation_failed", 400, "bodyContains must be a string or null");
    }
    const term = v.trim();
    if (term.length === 0) {
      throw new ServiceError(
        "validation_failed", 400,
        "bodyContains must not be blank — send null to remove the body term",
      );
    }
    if (term.length > MAX_BODY_CONTAINS_CHARS) {
      throw new ServiceError(
        "validation_failed", 400,
        `bodyContains must be at most ${MAX_BODY_CONTAINS_CHARS} characters`,
      );
    }
    if (kind !== "sender") {
      throw new ServiceError(
        "validation_failed", 400, "bodyContains is only valid on a sender rule",
      );
    }
    return term;
  }
}

export const rulesService = new RulesService();
