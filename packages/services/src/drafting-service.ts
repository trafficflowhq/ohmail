import { and, desc, eq, exists, isNull, ne, not, sql } from "drizzle-orm";
import {
  recordAiUse,
  autoReplyByUsWhere, mailboxes, messageBodies, messageInstances, messages,
  claimIdempotencyKey, draftAttemptKey, draftFromTextAttemptKey, modelConsentGate, ModelConsentWithdrawn,
  readManagedModelConsent, readOwnAddresses, reverseCharge, settleIdempotencyKey,
  type IdempotencyKey, type ReverseChargeFact, type ReverseChargeResult,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
// TYPE-ONLY, and it has to stay that way: `import type` is erased, so it creates no module edge
// into the hosted half. A value import from `/cloud` here would put billing and the ledger into
// the desktop engine, which mounts this service.
/* The PORT, from the root barrel — not `@trafficflow/db/cloud`, which is the half that
 * answers. This service names a gate it may be handed; it never builds one, and it must
 * compile in a deployment where no gate and no ledger exist. */
import type {
  AccessPort, AiUsageHost, RefundObligationPort, SpendPort,
} from "@trafficflow/db";
import {
  createLogger, draftWithoutEcho, echoGuard, inSentFolderSql, plainTextToOutboundBody, searchBodyOf, wordsBesideLetters,
  ModelDeclinedError, MAX_DRAFT_THREAD_MESSAGES, NO_LETTER,
  type DraftCallOptions, type DraftContext, type DraftIncoming, type DraftInput, type DraftPort, type DraftResult,
} from "@trafficflow/core/mail";
import type {
  CreateDraftBody, DraftFromTextBody, DraftProposal, DraftProposalAnswer, EmailAddress, UntrustedBody,
} from "@ohmail/wire";
import { usageLines } from "./ai-usage-lines.js";
import { bridgeDb, bridgeTx, withAccountTx, type ServiceContext } from "./context.js";
import { IdempotencyRaceLost, ServiceError } from "./errors.js";
import { refuseAiSpend } from "./ai-refusal.js";
import { DraftsService, DRAFT_SUBJECT_MAX_CHARS, type DraftCreateIdempotency } from "./drafts-service.js";
import { claimDraftReceipt, type DraftReceipt } from "./draft-attempt-receipt.js";
import { KbService } from "./kb-service.js";
import { SEARCH_QUERY_MAX_CHARS } from "./search-service.js";
import { materializeMessages } from "./dto/materialize.js";
import { wentToItsPeople } from "@trafficflow/core/mailbox-address";

/**
 * How much of the message's SNIPPET the KB retrieval hint may carry.
 *
 * The snippet is cut to 200 characters at ingest, and the hint's whole budget is
 * `SEARCH_QUERY_MAX_CHARS` (200) — so giving the snippet all of it would leave the subject
 * nothing. 120 leaves 79 for the subject after the joining space, which is a whole subject line
 * for most mail and enough of a long one to be the topic.
 */
const KB_HINT_SNIPPET_CHARS = 120;

const log = createLogger({ service: "drafting" });

/** A failed draft's refund facts, as lines naming the account and the attempt — never an address. */
function sayDraftRefund(f: ReverseChargeFact, accountId: string, attempt: string): void {
  if (f.fact === "settle_failed") {
    log.warn("draft_refund_settle_failed", {
      accountId, attempt, err: f.err,
      reason: "the refund settled and its debt could not be marked paid; the drain sends it again "
        + "under the same attempt, which the program reverses once",
    });
    return;
  }
  log.warn("draft_refund_unrecorded", {
    accountId, attempt, ...(f.fact === "unrecorded" ? { err: f.err } : {}),
    reason: f.fact === "unrecorded"
      ? "the refund obligation could not be written; the refund is still tried, and a lost "
        + "release would leave this charge with nothing to reverse it"
      : "a refund is owed and no obligation store was composed beside the gate, so a lost "
        + "release would leave this charge with nothing to reverse it",
  });
}

/**
 * THE LONGEST TEXT A DRAFT FROM THE PERSON'S OWN WORDS TAKES, after trim: a few paragraphs of
 * what a letter should say, never a letter pasted whole. It travels to a model, priced per token.
 */
export const DRAFT_OWN_TEXT_MAX_CHARS = 4_000;

/** An optional id of the body: absent, or a string that is not empty. */
function optionalId(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length === 0) throw new ServiceError("validation_failed", 400, `${field} must be a non-empty string`);
  return v;
}

/** The knowledge-base hint of a letter, as {@link DraftingService.draftFromMessage} budgets it. */
function kbHintOf(target: { subject: string; snippet: string }): string {
  const snippet = target.snippet.slice(0, KB_HINT_SNIPPET_CHARS);
  // The joining space is only spent when there IS a snippet — subtracting it unconditionally took a
  // character off the subject of a message with no snippet at all, for a separator `trim()` removed.
  const subjectRoom = SEARCH_QUERY_MAX_CHARS - snippet.length - (snippet.length > 0 ? 1 : 0);
  return `${target.subject.slice(0, Math.max(0, subjectRoom))} ${snippet}`.trim();
}

const DEFAULT_KB_K = 5;
const draftLetterDate = sql<Date>`coalesce(${messages.date}, ${messages.createdAt})`.mapWith(messages.createdAt);
// The body reader chooses the text or HTML using the same Unicode blank test for every letter.
const draftLetterBody = {
  text: messageBodies.text,
  html: messageBodies.html,
};
const draftBodyJoin = and(eq(messageBodies.messageId, messages.id), eq(messageBodies.accountId, messages.accountId));
/** The letter has a copy in its mailbox's Sent folder. The query joins `mailboxes`. */
const inSent = (db: ServiceContext["db"]) => exists(db.select({ id: messageInstances.id }).from(messageInstances).where(and(
  eq(messageInstances.messageId, messages.id),
  eq(messageInstances.accountId, messages.accountId),
  eq(messageInstances.mailboxId, messages.mailboxId),
  inSentFolderSql(messageInstances.folder, mailboxes.sentFolder),
  sql`upper(${messageInstances.folder}) <> 'INBOX'`,
)));
const mailboxJoin = and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, messages.accountId));
/** Written by the person: from an address of theirs, or in Sent and not addressed to them. A received letter can be filed there. */
function byPerson(letter: { from: string; sent: boolean; to: unknown; cc: unknown }, own: ReadonlySet<string>): boolean {
  const people = [letter.to, letter.cc].flatMap((some) => (some ?? []) as EmailAddress[]);
  return own.has(letter.from.toLowerCase())
    || (letter.sent && !people.some(({ address }) => address !== undefined && own.has(address.toLowerCase())));
}
/** How much of a stored letter a draft is compared with: far more than a draft can hold. */
const STORED_LETTER_CHARS = 40_000;
/**
 * A letter for the drafter. Its stored words always go along for the comparison with the draft (`stored`, which reaches
 * no model); the model is given them only where the person shared the full conversation.
 */
function letterFor<T extends { from: string; fromName: string | null; snippet: string }>(
  { text, html, ...letter }: T & { text: string | null; html: string | null }, own: boolean, share: boolean,
) {
  const { bodyText } = searchBodyOf(text, html);
  return {
    ...letter,
    ...(share && bodyText !== "" ? { text: bodyText } : {}),
    stored: { from: letter.from, fromName: letter.fromName, text: (bodyText || letter.snippet).slice(0, STORED_LETTER_CHARS), own },
  };
}

/**
 * THE ADMISSION ARITHMETIC — never charge for a draft that cannot finish inside the invocation.
 * The spend call's own budget (the entitlements client's `ENTITLEMENTS_CALL_BUDGET_MS`, restated
 * because `src` may not name the Cloud barrel; a test pins the two), the least model time a
 * charge may buy, and what is held back after the model for whichever close runs: the refund
 * (the owed row, then one release call) or the draft's store and the response.
 */
export const DRAFT_ADMISSION = {
  spendCallCeilingMs: 5_000,
  minModelMs: 10_000,
  closeReserveMs: 6_000,
} as const;

/**
 * WHAT A DELIVERED DRAFT'S USAGE RELEASE MUST LEAVE AFTER ITSELF before the platform's kill: the
 * fault record a timed-out call writes (the API's `API_FAULT_RECORD_BUDGET_MS`, restated for the
 * reason above; a test in `packages/api` pins the two) and the response itself.
 */
export const DRAFT_USAGE_RELEASE = {
  faultRecordMs: 1_000,
  responseMarginMs: 500,
} as const;

/** When the spend may still start, and when the model call is cut — or `null` where nothing kills a request. */
export function draftWindow(
  invocationBudgetMs: number | undefined, startedAt: number,
  admission: { spendCallCeilingMs: number; minModelMs: number; closeReserveMs: number } = DRAFT_ADMISSION,
): { admitUntil: number; modelDeadline: number } | null {
  if (invocationBudgetMs === undefined) return null;
  const modelDeadline = startedAt + invocationBudgetMs - admission.closeReserveMs;
  return {
    modelDeadline,
    admitUntil: modelDeadline - admission.spendCallCeilingMs - admission.minModelMs,
  };
}

/**
 * The per-call drafting deps: the INJECTED DraftPort (mocked in tests; a real
 * `makeSonnetDrafter(new Anthropic())` in prod) plus retrieval knobs. The port is
 * passed per-call — the service itself holds no live model client.
 */
export interface DraftFromMessageDeps {
  drafter: DraftPort;
  /** The person approved sharing full conversation text for this draft. */
  fullConversation?: boolean;
  onPreview?: DraftCallOptions["onPreview"];
  /** KB retrieval top-k (default 5). */
  k?: number;
  /**
   * The AI spend gate. Absent ⇒ unmetered (the desktop tier and tests written before
   * metering existed). Present ⇒ {@link DraftFromMessageDeps.attemptKey} is REQUIRED, because a metered AI
   * action must carry the client's own statement of intent.
   */
  credits?: SpendPort;
  /**
   * WHERE A SPEND THAT BOUGHT NOTHING IS REMEMBERED — REQUIRED whenever {@link credits} is, and
   * refused by name when it is not.
   *
   * The sequence this closes: the charge lands, the drafter throws, the reversal is attempted, the
   * entitlements program is unreachable, `release` reports `unreachable` — and without a place to
   * write it down that debt exists nowhere. The person has paid for a draft they never got.
   *
   * REQUIRED rather than optional-and-skipped because the two states are not a caller's choice: a
   * host that meters can always lose a refund, so a metered composition with no memory for one is
   * a wiring fault, and the honest moment to say so is the first paid press rather than the first
   * outage. `spend-port-fake.ts`' twin in the API composes both from one place.
   */
  obligations?: RefundObligationPort;
  /**
   * The managed account's current AI access, checked again before model dispatch.
   * A spend refusal also uses it to distinguish a payment demand from a host fault.
   */
  access?: AccessPort;
  /**
   * The request's `Idempotency-Key`, branded by `clientIdempotencyKey` at the HTTP edge.
   *
   * The idempotency contract is categorical about the provenance and the brand is what enforces
   * it: a key the SERVER mints fresh per invocation turns a client's same-key retry of a
   * LOST RESPONSE into a second charge, whereas the `Idempotency-Key` is exactly the
   * client's "this is one intent" token. A `randomUUID()` cannot be passed here without
   * someone writing `clientIdempotencyKey` and lying about where the value came from.
   */
  attemptKey?: IdempotencyKey;
  /** The HTTP receipt, saved with the draft or with a charged failure after preview. */
  idempotency?: DraftCreateIdempotency;
}

type ProposedReplyContext = Pick<CreateDraftBody, "inReplyToMessageId" | "threadId">;

interface DraftWork<T> {
  window: ReturnType<typeof draftWindow>;
  input: DraftInput;
  mailboxId: string;
  meta: Record<string, string>;
  keyOf: () => string;
  store: (result: DraftResult, idempotency?: DraftCreateIdempotency) => Promise<T>;
}

/**
 * Drafts a reply or polishes the person's words, using account-scoped context.
 * DraftsService stores the reply and writes the sync change in the same transaction.
 */
export class DraftingService {
  constructor(
    private readonly drafts: DraftsService = new DraftsService(),
    private readonly kb: KbService = new KbService(),
    /**
     * THE WALL-CLOCK CEILING THIS HOST KILLS A REQUEST AT — the screener's `invocationBudgetMs`,
     * declared by the composition root and ABSENT for a host that has none (the desktop, a
     * self-hosted server). Present, a charge is taken only with time left to use it, and the model
     * call is cut before the kill so the refund can run. See {@link draftWindow}.
     */
    private readonly opts: {
      invocationBudgetMs?: number;
      /** Test seam: the arithmetic's three numbers. Default {@link DRAFT_ADMISSION}. */
      admission?: typeof DRAFT_ADMISSION | { spendCallCeilingMs: number; minModelMs: number; closeReserveMs: number };
      /**
       * WHICH HOST THIS IS, for the usage line the draft's release carries. Stated by the
       * composition root; ABSENT, no line is made and a delivered draft is released by nobody,
       * as before.
       */
      usageHost?: AiUsageHost;
    } = {},
  ) {}

  async draftFromMessage(
    ctx: ServiceContext,
    messageId: string,
    deps: DraftFromMessageDeps,
  ): Promise<{ draftId: string; seq: number }> {
    return this.fromMessage(ctx, messageId, deps, ({ body, html, ...proposal }, context, idempotency) =>
      this.writeDraft(ctx, { ...proposal, ...context, ...(html ? { html } : { body }) }, idempotency));
  }

  async proposeFromMessage(ctx: ServiceContext, messageId: string, deps: DraftFromMessageDeps): Promise<DraftProposalAnswer> {
    return this.fromMessage(ctx, messageId, deps, (proposal, _context, idempotency) =>
      this.storeProposal(ctx, proposal, idempotency));
  }

  private async fromMessage<T>(
    ctx: ServiceContext,
    messageId: string,
    deps: DraftFromMessageDeps,
    store: (proposal: DraftProposal, context: ProposedReplyContext,
      idempotency?: DraftCreateIdempotency) => Promise<T>,
  ): Promise<T> {
    // Measured from the TOP with `Date.now()`, not `ctx.now()`: a frozen test clock would switch
    // the window off silently — the screener's `admissionDeadline` rule.
    const window = draftWindow(this.opts.invocationBudgetMs, Date.now(), this.opts.admission);
    const fullConversation = deps.fullConversation === true;
    const target = await this.letterOf(ctx, messageId, fullConversation);

    // Assemble the context before the charge. Both calls
    //    below are database round-trips and both can fail; charging first meant a KB or thread
    //    retrieval fault billed the customer an AI action for a request in which zero model
    //    calls occurred — a charge the ledger could never explain. Nothing here spends a token,
    //    so nothing here needs to be paid for first.
    /**
     * The retrieval hint is BUDGETED, because one half is sender-chosen and unbounded.
     * `target.snippet` is cut to 200 characters at ingest; `target.subject` is whatever
     * `Subject:` header arrived, capped nowhere. Concatenated then truncated downstream, a long
     * subject consumed the whole retained prefix and silently discarded the snippet — a
     * stranger's header decided which half of the grounding survived. Each half gets its own
     * share, and the shares SUM to the downstream ceiling, stated as a subtraction: whatever the
     * snippet is allowed, the subject gets the rest, and the total is the ceiling exactly.
     */
    const query = kbHintOf(target.incoming);
    const kbHits = await this.kb.retrieve(ctx, query, deps.k ?? DEFAULT_KB_K, { manualOnly: true });
    const threadMessages = await this.retrieveThreadContext(ctx, target, fullConversation);

    const input: DraftInput = {
      incoming: target.incoming,
      context: {
        kbEntries: kbHits.map((e) => ({ title: e.title, content: e.content })),
        threadMessages,
      },
    };

    return this.chargedDraft(ctx, deps, {
      window, input, mailboxId: target.mailboxId, meta: { messageId: target.id },
      keyOf: () => this.debitKey(target.id, deps),
      // The model answers in PROSE; promotion into the outbound grammar makes the eventual send a
      // genuine `multipart/alternative`. ONLY the html is passed: `DraftsService.create` refuses a
      // `body` alongside it and derives the text half from the SANITIZED markup — the rule that
      // makes the two parts unable to disagree. An empty promotion stores a plain draft.
      store: (result, idempotency) => {
        const promoted = plainTextToOutboundBody(result.body);
        return store({
          mailboxId: target.mailboxId,
          subject: result.subject,
          body: promoted.html ? promoted.text : result.body,
          html: promoted.html || null,
          rationale: result.rationale,
        }, { threadId: target.threadId ?? null, inReplyToMessageId: target.id }, idempotency);
      },
    });
  }

  /**
   * A DRAFT FROM THE PERSON'S OWN WORDS: `text` says what the letter should say; a letter named
   * by `inReplyToMessageId` is answered, read as context; without one, `mailboxId` names where the
   * draft is written. The doors in order: the words, the letter (404, a differing mailbox 400), the context, then {@link chargedDraft}'s: the refund memory, the mailbox, the
   * admission, the spend, the model, the refund, the store. Stored, never sent.
   */
  async draftFromText(
    ctx: ServiceContext,
    body: UntrustedBody<DraftFromTextBody>,
    deps: DraftFromMessageDeps,
  ): Promise<{ draftId: string; seq: number }> {
    return this.fromText(ctx, body, deps, ({ html, body: text, ...draft }, context, idempotency) =>
      this.writeDraft(ctx, { ...draft, ...context, ...(html ? { html } : { body: text }) }, idempotency));
  }

  async proposeFromText(
    ctx: ServiceContext,
    body: UntrustedBody<DraftFromTextBody>,
    deps: DraftFromMessageDeps,
  ): Promise<DraftProposalAnswer> {
    return this.fromText(ctx, body, deps, (proposal, _context, idempotency) =>
      this.storeProposal(ctx, proposal, idempotency));
  }

  private async storeProposal(ctx: ServiceContext, proposal: DraftProposal, idempotency?: DraftCreateIdempotency) {
    const response = { proposal };
    // Keep the purchase replayable under the same mailbox erasure fence as a saved draft.
    return withAccountTx(ctx, async (tx) => {
      if (idempotency) {
        const save = idempotency.pending ? settleIdempotencyKey : claimIdempotencyKey;
        const saved = await save(tx, {
          accountId: ctx.accountId, key: idempotency.key, requestHash: idempotency.requestHash,
          responseStatus: idempotency.responseStatus, responseJson: response, seq: null, now: ctx.now(),
        });
        if (!saved) throw new IdempotencyRaceLost(ctx.accountId, idempotency.key);
      }
      return response;
    }, { mailboxId: proposal.mailboxId });
  }

  private async writeDraft(ctx: ServiceContext, body: CreateDraftBody, idempotency?: DraftCreateIdempotency) {
    const { draft, seq } = await this.drafts.create(ctx, body, { idempotency });
    return { draftId: draft.id, seq };
  }

  private async fromText<T>(
    ctx: ServiceContext,
    body: UntrustedBody<DraftFromTextBody>,
    deps: DraftFromMessageDeps,
    store: (proposal: DraftProposal, context: ProposedReplyContext,
      idempotency?: DraftCreateIdempotency) => Promise<T>,
  ): Promise<T> {
    const window = draftWindow(this.opts.invocationBudgetMs, Date.now(), this.opts.admission);
    // 1. The words, and the body's other fields, each its type or a 400.
    const raw = (body ?? {}) as Record<string, unknown>;
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (text.length === 0 || text.length > DRAFT_OWN_TEXT_MAX_CHARS) {
      throw new ServiceError("validation_failed", 400, `text is required: 1 to ${DRAFT_OWN_TEXT_MAX_CHARS} characters`);
    }
    if (raw.subject !== undefined && (typeof raw.subject !== "string" || raw.subject.length > DRAFT_SUBJECT_MAX_CHARS)) {
      throw new ServiceError("validation_failed", 400, `subject must be a string of at most ${DRAFT_SUBJECT_MAX_CHARS} characters`);
    }
    const subject = typeof raw.subject === "string" && raw.subject.trim() !== "" ? raw.subject : undefined;
    const letterId = optionalId(raw.inReplyToMessageId, "inReplyToMessageId");
    const mailboxId = optionalId(raw.mailboxId, "mailboxId");

    // 2. The letter answered, account-scoped, checked before the context is read.
    const fullConversation = deps.fullConversation === true;
    const letter = letterId === undefined ? null : await this.letterOf(ctx, letterId, fullConversation);
    if (letter !== null && mailboxId !== undefined && mailboxId !== letter.mailboxId) {
      throw new ServiceError("validation_failed", 400, "mailboxId is not the mailbox of the letter answered");
    }
    if (letter === null && mailboxId === undefined) {
      throw new ServiceError("validation_failed", 400, "mailboxId is required when no letter is answered");
    }
    const where = letter?.mailboxId ?? mailboxId!;

    // 3. The context: the knowledge base, asked with the letter's hint or the words, and the thread only with a letter.
    const query = letter !== null ? kbHintOf(letter.incoming) : text.slice(0, SEARCH_QUERY_MAX_CHARS);
    const kbHits = await this.kb.retrieve(ctx, query, deps.k ?? DEFAULT_KB_K, { manualOnly: letter !== null });
    const threadMessages = letter === null ? [] : await this.retrieveThreadContext(ctx, letter, fullConversation);
    // An older app sends the quote under a reply along, and the letters in it are not the person's word. Where there is
    // nothing beside them, the letter is answered as without words.
    const words = letter === null || raw.ownWordsOnly === true ? text
      : wordsBesideLetters(text, { incoming: letter.incoming, context: { kbEntries: [], threadMessages } });

    const input: DraftInput = {
      incoming: letter?.incoming ?? { ...NO_LETTER },
      context: {
        kbEntries: kbHits.map((e) => ({ title: e.title, content: e.content })),
        threadMessages,
      },
      ...(words === "" ? {} : { own: { text: words, replying: letter !== null, ...(subject !== undefined ? { subject } : {}) } }),
    };
    const anchor = letter?.id ?? where;
    return this.chargedDraft(ctx, deps, {
      window, input, mailboxId: where,
      meta: letter !== null ? { messageId: letter.id } : { mailboxId: where },
      keyOf: () => {
        if (!deps.attemptKey) throw new ServiceError("internal", 500, "AI drafting is metered on this deployment but no client Idempotency-Key was threaded through");
        return draftFromTextAttemptKey(anchor, deps.attemptKey);
      },
      store: (result, idempotency) => {
        const promoted = plainTextToOutboundBody(result.body);
        return store({
          mailboxId: where,
          subject: subject ?? result.subject,
          body: promoted.html ? promoted.text : result.body,
          html: promoted.html || null,
          rationale: result.rationale,
        }, letter === null ? {} : { inReplyToMessageId: letter.id, threadId: letter.threadId ?? null }, idempotency);
      },
    });
  }

  /** The letter a draft is written on, and the words it answers. The body is read through its account-scoped message. */
  private async letterOf(ctx: ServiceContext, id: string, fullConversation: boolean) {
    const select = () => ctx.db
      .select({
        id: messages.id, mailboxId: messages.mailboxId, threadId: messages.threadId, subject: messages.subject,
        from: messages.fromAddress, fromName: messages.fromName, snippet: messages.snippet, at: draftLetterDate,
        messageIdHeader: messages.messageIdHeader, sent: inSent(ctx.db).mapWith(Boolean),
        to: messages.toAddresses, cc: messages.ccAddresses, ...draftLetterBody,
      })
      .from(messages)
      .leftJoin(mailboxes, mailboxJoin)
      .leftJoin(messageBodies, draftBodyJoin);
    const [target] = await select()
      .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId)))
      .limit(1);
    if (!target) throw new ServiceError("not_found", 404, "message not found");
    const own = await readOwnAddresses(bridgeTx(ctx.db), ctx.accountId);
    const answering = (letter: typeof target) => {
      const { from, fromName, subject, snippet, text, html } = letter;
      const incoming: DraftIncoming = letterFor({ from, fromName, subject, snippet, text, html }, byPerson(letter, own), fullConversation);
      return { answered: letter.id, header: letter.messageIdHeader, incoming };
    };
    const { mailboxId, threadId, at } = target;
    const letter = { id, mailboxId, threadId, at, own, ...answering(target) };
    /* Reply on a letter of one's own goes on with whom it answered, so the letter it answered is what the model
       answers; the own letter stays in the context. A forward answers nobody, and then there is no other word. */
    if (threadId === null || !own.has(target.from.toLowerCase())) return letter;
    const answered = await this.answeredByOwn(ctx, id, threadId, own);
    if (answered === null) return letter;
    const [theirs] = await select()
      .where(and(eq(messages.id, answered), eq(messages.accountId, ctx.accountId))).limit(1);
    return theirs ? { ...letter, ...answering(theirs) } : letter;
  }

  /**
   * The letter somebody else wrote that an own letter answers, by the reference it left with, past further letters of
   * one's own; `null` unless everybody the own letter went to stands on it (`wentToItsPeople`).
   */
  private async answeredByOwn(
    ctx: ServiceContext, id: string, threadId: string, own: ReadonlySet<string>,
  ): Promise<string | null> {
    const db = bridgeDb(ctx.db);
    const sent = (await materializeMessages(db, ctx.accountId, [id])).get(id);
    if (!sent) return null;
    let at = id;
    for (let i = 0; i < 20; i++) {
      // Named only for a copy in the mailbox's Sent folder: that, and not the From line, makes a letter one's own.
      const named = (at === id ? sent : (await materializeMessages(db, ctx.accountId, [at])).get(at))?.answersId;
      if (!named) return null;
      const [found] = await ctx.db.select({ id: messages.id, from: messages.fromAddress }).from(messages).where(and(
        eq(messages.accountId, ctx.accountId), eq(messages.threadId, threadId), eq(messages.messageIdHeader, named), isNull(messages.deletedAt),
      )).limit(1);
      if (!found || found.id === at) return null;
      if (!own.has(found.from.toLowerCase())) {
        const letter = (await materializeMessages(db, ctx.accountId, [found.id])).get(found.id);
        return letter && wentToItsPeople([...sent.to, ...sent.cc, ...(sent.sentBcc ?? [])], letter, own) ? found.id : null;
      }
      at = found.id;
    }
    return null;
  }

  /**
   * THE PAID TAIL OF EVERY DRAFT, from the charge to the stored row, one path for each route that
   * writes a draft with a model: the refusal of a metered host with no refund memory, the
   * admission, the spend, the model call cut at the deadline, the refund of a failed call, the
   * store and the usage release. `keyOf` names the attempt in the ledger (asked only when metered);
   * `meta` rides on every ledger call and log line.
   */
  private async chargedDraft<T>(
    ctx: ServiceContext,
    deps: DraftFromMessageDeps,
    o: DraftWork<T>,
  ): Promise<T> {
    // Validate the mailbox and refund store before claiming the key or charging.
    if (deps.credits && !deps.obligations) {
      throw new ServiceError(
        "internal", 500,
        "AI drafting is metered on this deployment but no refund-obligation store was composed",
      );
    }
    // A MAILBOX THAT CANNOT HOLD THE DRAFT, before a credit moves: the store would refuse it after
    // the charge, and every free retry would refuse again.
    await this.drafts.validMailbox(ctx, o.mailboxId);
    const attemptKey = deps.credits ? o.keyOf() : null;
    const receipt = deps.credits && deps.idempotency
      ? await claimDraftReceipt(ctx, deps.idempotency, this.opts.invocationBudgetMs)
      : null;
    try {
      // Reaching the model with enough time includes the time taken to reserve the key.
      if (o.window !== null && Date.now() > o.window.admitUntil) {
        throw new ServiceError("ai_unavailable", 503, "AI drafting is temporarily unavailable; please retry");
      }
      return await this.runDraft(ctx, deps, o, attemptKey, receipt);
    } catch (err) {
      await receipt?.abandon();
      throw err;
    }
  }

  private async runDraft<T>(
    ctx: ServiceContext, deps: DraftFromMessageDeps, o: DraftWork<T>, attemptKey: string | null, receipt: DraftReceipt | null,
  ): Promise<T> {
    const { window, input, meta } = o;
    const guard = echoGuard(input);
    let paid = false;
    /** The attempt THIS request charged, or null. The port's `attempt` is the refund memory. */
    let chargedAttempt: string | null = null;
    /** The drafter's usage, carried by whichever release runs — a failed call's line included. */
    const usage = usageLines(this.opts.usageHost, ctx.accountId, "draft");
    let released = false;
    /**
     * THE ONE DOOR TO THE GATE'S RELEASE, once per request (`released` set before the await). A
     * reversal only for an attempt THIS request charged, through `reverseCharge`: the debt is
     * written before the reversal is tried, a write that throws is named and the reversal still
     * tried, and only a written debt is settled. `owed` says whether a debt is on record, which
     * decides the sentence. `null` when nothing was released: unmetered, or the door already used.
     */
    const releaseClaim = async (refund: boolean): Promise<ReverseChargeResult | null> => {
      if (!deps.credits || !attemptKey || released) return null;
      released = true;
      if (!refund || chargedAttempt === null) {
        const receipt = await deps.credits.release(
          ctx.accountId, { action: "draft", attemptKey, refund: false, meta, ...usage.field() });
        return { receipt, owed: false };
      }
      const attempt = chargedAttempt;
      return reverseCharge(deps.credits, deps.obligations, {
        accountId: ctx.accountId, action: "draft", attemptKey, attempt, reason: "drafter_failed", meta,
        ...usage.field(),
      }, (f) => sayDraftRefund(f, ctx.accountId, attempt));
    };
    if (deps.credits && attemptKey) {
      const outcome = await deps.credits.spend(ctx.accountId, "draft", attemptKey, meta);
      paid = outcome.verdict === "ok" || outcome.verdict === "duplicate";
      chargedAttempt = outcome.verdict === "ok" ? outcome.attempt : null;
      if (outcome.verdict === "fault" || outcome.verdict === "inflight") {
        await refuseAiSpend(
          { refusal: "fault", verdict: outcome.verdict },
          {
            event: "draft_refused",
            accountId: ctx.accountId,
            unavailable: "AI drafting is temporarily unavailable; please retry",
          },
        );
      }
      if (outcome.verdict === "refused" || outcome.verdict === "insufficient") {
        // ONE PLACE DECIDES, for this call site and the Screener's — see `ai-refusal.ts`. It
        // writes the line naming the verdict and the reason, answers 409 for the account's own
        // off switch BY REASON rather than by verdict (the switch arrives as `refused` from one
        // implementation and `insufficient` from the other), and refuses to turn a `state`
        // refusal this account's own access view contradicts into a payment demand. The
        // machine-readable `reason` still rides on the 402 so a client can tell "buy more" from
        // "fix your subscription".
        await refuseAiSpend(
          {
            refusal: outcome.verdict === "insufficient" ? "quantity" : "state",
            verdict: outcome.verdict,
            reason: outcome.reason,
          },
          {
            event: "draft_refused",
            accountId: ctx.accountId,
            ...(deps.access ? { access: deps.access } : {}),
            unavailable: "AI drafting is temporarily unavailable; please retry",
          },
        );
      }
    }

    // An interrupted model call is refundable until it has delivered preview text. Where the first draft was refused here,
    // it stays refundable: the words that were shown are of no draft the person can keep.
    const { access } = deps;
    // The authenticated drafting request carries this press. A managed account also needs current AI access.
    const consent = modelConsentGate(() => access ? readManagedModelConsent(bridgeTx(ctx.db), ctx.accountId, access) : true);
    let previewed = false;
    let refusedOnce = false;
    const onPreview = deps.onPreview && ((text: string) => {
      if (guard.holds(text)) return;
      previewed = true;
      deps.onPreview!(text);
    });
    const unrecorded = (why: string, err?: unknown): void => log.warn("draft_usage_unrecorded", {
      accountId: ctx.accountId, ...meta, why, ...(err === undefined ? {} : { err }),
    });
    const failAfterPreview = async (declined = false): Promise<never> => {
      const failure = declined ? draftDeclined("used") : new ServiceError(
        "ai_draft_failed", 503, "the draft stopped; your credits were used", { credits: "used" }, false,
      );
      try {
        await receipt?.fail(failure);
      } finally {
        // The receipt survives an unavailable usage release. A preview is never refundable.
        try {
          if ((await releaseClaim(false))?.receipt === "unreachable") unrecorded("unreachable");
        } catch (err) {
          unrecorded("release_failed", err);
        }
      }
      throw failure;
    };
    let result;
    try {
      result = await draftWithoutEcho(input, (question) => {
        if (question.repeated) {
          refusedOnce = true;
          log.warn("draft_repeated_a_letter", { accountId: ctx.accountId, ...meta });
        }
        return draftWithin(deps.drafter, question, window?.modelDeadline ?? null,
          { ...usage.call, beforeDispatch: consent.beforeDispatch, onPreview });
      }, guard);
      if (!deps.credits) await recordAiUse(bridgeTx(ctx.db), ctx.accountId, "draft");
    } catch (err) {
      // A DECLINE IS SAID AS ONE: a 422 the person can read, never a retryable 503 — pressing again
      // draws the same refusal. The credits take the same two states as any failed draft.
      const declined = err instanceof ModelDeclinedError;
      const empty = declined && err.stopReason === "empty";
      const failure = err instanceof ModelConsentWithdrawn
        ? new ServiceError("ai_unavailable", 503, "AI drafting is temporarily unavailable; please retry")
        // An unmetered host is run by the person or somebody they know: a model that cannot be reached is theirs to put right.
        : deps.credits || declined || err instanceof ServiceError ? err : providerFailed(ctx.accountId, err);
      // `refund: true` only for an attempt THIS request charged. A `duplicate` names an earlier
      // attempt whose work may have been delivered, and reversing that one because this request
      // failed would hand back a charge for a draft the customer already has.
      if (previewed && paid && !refusedOnce) return failAfterPreview(declined);
      if (deps.credits && attemptKey) {
        if (chargedAttempt === null) {
          // Nothing moved, so nothing is owed: the claim goes back and the caller's own error
          // stands. A lost release here costs the customer nothing — the attempt stays open and
          // the retry is free.
          await releaseClaim(false);
          if (declined) throw draftDeclined(null);
          throw failure;
        }
        const done = await releaseClaim(true);
        // AND THE PERSON IS TOLD WHICH OF THE TWO HAPPENED: `returned` is money already back,
        // `owed` is money a pass will return, and `owed` only where the debt is ON RECORD. A
        // reversal the program did not take, whose debt could not be written either, promises
        // nothing: the answer is the uncharged one, whose same-key retry is free because the
        // attempt stays open. A 500 would render as "internal error" and lose the money's state.
        const back = done?.receipt === "settled" ? "returned" : done?.owed ? "owed" : null;
        if (declined) throw draftDeclined(back);
        if (back === null) throw failure;
        throw new ServiceError(
          "ai_draft_failed", 503,
          back === "returned"
            ? "the draft could not be written; your credits are back"
            : "the draft could not be written; your credits will be returned",
          { credits: back },
          true,
        );
      }
      if (declined) throw draftDeclined(null, empty);
      throw failure;
    }

    // THE USAGE RELEASE, sent after the store below: the lesser fact. A plain release moves no money on this
    // action, so it carries the line and nothing else, and only while the release, the fault
    // record a timed-out one writes and the response all fit before the platform's kill. A skip
    // or a fault is a line in the log, never the person's error.
    const sendUsage = async (): Promise<void> => {
      if (usage.count === 0 || !deps.credits || !attemptKey) return;
      const admission = this.opts.admission ?? DRAFT_ADMISSION;
      const tail = admission.spendCallCeilingMs + DRAFT_USAGE_RELEASE.faultRecordMs + DRAFT_USAGE_RELEASE.responseMarginMs;
      if (window !== null && Date.now() + tail > window.modelDeadline + admission.closeReserveMs) {
        unrecorded("no_time");
        return;
      }
      try {
        if ((await releaseClaim(false))?.receipt === "unreachable") unrecorded("unreachable");
      } catch (err) {
        // A release that threw is this log line, never the person's error.
        unrecorded("release_failed", err);
      }
    };

    let stored: T;
    try {
      stored = await o.store(result, receipt?.idempotency ?? deps.idempotency);
    } catch (err) {
      if (previewed && paid && !(err instanceof IdempotencyRaceLost)) return failAfterPreview();
      if (usage.count > 0 && deps.credits && attemptKey) unrecorded("store_failed");
      await sendUsage();
      throw err;
    }
    // 7. The usage, now that the draft is durable.
    await sendUsage();

    return stored;
  }

  /**
   * The ledger identity of one AI draft attempt — `draft:<target message id>:<hashed
   * Idempotency-Key>`. Two notes, both forced by the shipped route: the first component is the
   * TARGET message, not a draft row id — at charge time, before the model runs, no draft row
   * exists, and the message being replied to is what the user pointed at. And the attempt key is
   * the CLIENT's: a missing key with metering enabled is a programmer error (the route rejects
   * long before this), never a server-minted uuid — minting one would charge a retry of a lost
   * response a second time, the exact failure the branded {@link IdempotencyKey} makes
   * unrepresentable.
   */
  private debitKey(messageId: string, deps: DraftFromMessageDeps): string {
    if (!deps.attemptKey) {
      throw new ServiceError(
        "internal", 500,
        "AI drafting is metered on this deployment but no client Idempotency-Key was threaded through",
      );
    }
    return draftAttemptKey(messageId, deps.attemptKey);
  }

  /**
   * Earlier messages in the target thread, newest first. A Sent copy identifies the person's writing ({@link byPerson}),
   * and the sender who is answered is never the person. Another copy of the letter answered is no earlier letter.
   */
  private async retrieveThreadContext(
    ctx: ServiceContext,
    target: {
      threadId: string | null; answered: string; header: string | null; at: Date; own: ReadonlySet<string>; incoming: DraftIncoming;
    },
    fullConversation: boolean,
  ): Promise<DraftContext["threadMessages"]> {
    if (target.threadId === null) return [];
    const store = dialect(ctx.db);
    const autoReply = autoReplyByUsWhere(store, {
      accountId: sql`${messages.accountId}`,
      id: sql`${messages.id}`,
      fromAddress: sql`${messages.fromAddress}`,
      messageIdHeader: sql`${messages.messageIdHeader}`,
    });
    const rows = await ctx.db
      .select({
        from: messages.fromAddress, fromName: messages.fromName, snippet: messages.snippet, subject: messages.subject,
        header: messages.messageIdHeader, sent: and(inSent(ctx.db), not(autoReply))!.mapWith(Boolean),
        to: messages.toAddresses, cc: messages.ccAddresses, ...draftLetterBody,
      })
      .from(messages)
      .innerJoin(mailboxes, mailboxJoin)
      .leftJoin(messageBodies, draftBodyJoin)
      .where(
        and(
          eq(messages.accountId, ctx.accountId),
          eq(messages.threadId, target.threadId),
          isNull(messages.deletedAt),
          ne(messages.id, target.answered),
          sql`${draftLetterDate} <= ${store.ts(target.at)}`,
        ),
      )
      .orderBy(desc(draftLetterDate), desc(messages.id))
      .limit(MAX_DRAFT_THREAD_MESSAGES);
    const sender = target.incoming.stored?.own ? null : target.incoming.from.toLowerCase();
    // Left out after the limit, so that no older letter takes its place.
    const earlier = rows.filter(({ header }) => !target.header || header !== target.header);
    return earlier.map(({ header: _header, sent, to, cc, ...letter }) => {
      const own = letter.from.toLowerCase() !== sender && byPerson({ from: letter.from, sent, to, cc }, target.own);
      return letterFor({ ...letter, writtenByOwner: sent && own }, own, fullConversation);
    });
  }
}

/**
 * The model declined or hit its output limit. Report the credit outcome when known.
 */
function draftDeclined(credits: "returned" | "owed" | "used" | null, empty = false): ServiceError {
  const message = credits === "returned"
    ? "the model declined to write this draft; your credits are back"
    : credits === "owed"
      ? "the model declined to write this draft; your credits will be returned"
      : credits === "used"
        ? "the draft stopped; your credits were used"
        : "the model declined to write this draft";
  const details = credits === null ? (empty ? { answer: "empty" } : undefined) : { credits };
  return new ServiceError("ai_draft_declined", 422, message, details, false);
}

/** The provider of an unmetered host failed. The log names the fault; the answer says where to look. */
function providerFailed(accountId: string, err: unknown): ServiceError {
  log.warn("draft_provider_failed", { accountId, err });
  return new ServiceError(
    "ai_provider_unavailable", 503, "the AI model did not answer; check its name and address where AI is set up",
    { provider: "failed" }, false,
  );
}

/**
 * THE MODEL CALL, CUT AT THE DEADLINE. The drafter is handed the signal (the live client stops
 * retrying and waiting on it) AND raced against it here, so a drafter that ignores the signal
 * still cannot hold the request past the time the close was promised. The caller's catch releases
 * the attempt and determines the refund.
 */
async function draftWithin(
  drafter: DraftPort, input: DraftInput, deadline: number | null, call: DraftCallOptions | undefined,
): Promise<Awaited<ReturnType<DraftPort["draft"]>>> {
  // The usage hook rides BOTH arms: an arm without it is a call nobody attributes.
  if (deadline === null) {
    if (call?.beforeDispatch) await call.beforeDispatch();
    return call ? drafter.draft(input, call) : drafter.draft(input);
  }
  const cut = (): ServiceError =>
    new ServiceError("ai_unavailable", 503, "the drafting model did not answer in time; please retry");
  const left = deadline - Date.now();
  if (left <= 0) throw cut();
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        if (call?.beforeDispatch) await call.beforeDispatch();
        if (ac.signal.aborted) throw cut();
        return drafter.draft(input, { ...call, signal: ac.signal });
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { ac.abort(); reject(cut()); }, left);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const draftingService = new DraftingService();

/** A drafting service for a host that states the ceiling it kills a request at (see the constructor). */
export function makeDraftingService(
  opts: { invocationBudgetMs?: number; usageHost?: AiUsageHost } = {},
): DraftingService {
  return new DraftingService(undefined, undefined, opts);
}
