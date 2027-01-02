import { shareVerdict } from "./document-share.js";
import { campaignMail } from "./campaign-mail.js";
import { classifierHeaderDigest, classifierHeaderFacts } from "./classify-prompt.js";
import type { AuthVerdict } from "@ohmail/wire";
import { automaticAnswerByHeaders, countRealFiles, normalizeMime } from "./mime.js";
import type { PlannedInvitation } from "./invitation-mail.js";
import type { Logger } from "./log.js";
import { prepareHtmlForStorage } from "./html-storage.js";
import { searchBodyOf, type MessageSearchInput } from "./message-search.js";
import {
  fingerprintDedupKey, fingerprintV2DedupKey, isFingerprintV2DedupKey, isStorableMessageId, legacyDedupKey, messageFingerprint, runtimeDedupKey, sameLetterBesideDate,
  verifiesLegacyIdentity,
} from "./identity.js";
import { classifySensitivity, type SensitivityResult } from "./sensitive.js";
import { snippetOfText } from "./message-preview.js";
export { looksLikeHtmlPreview, snippetOfText } from "./message-preview.js";
import { MESSAGE_PREVIEW_LIMIT, redactAiMail } from "./ai-credential-redaction.js";
import {
  NO_TRUSTED_AUTHSERV_IDS, DEFAULT_OHBOX_POLICY, authVerdictFromHeaders, trustedAuthResults, autoReplySuppression, automaticQuarantineAdmits,
  dsnVerdict, effectForDestination, evaluateRules, gateAuthor, isDaemonAddress, isDeliveryReportShape, isListOrBulkMail, personRulePlace, screenerAdmits,
  unsubscribeHeaderState, type KnownSenders, type OhboxPolicy, type Rule,
} from "./rules.js";
import {
  billingFilingPolicy,
  claimedIdentity, companyDomainsOf, customMailDomain, ownedBrand, registrableDomain, senderDomainOf, type IdentityFact,
} from "./sender-check.js";
// TYPE-ONLY: the check is injected by the Node compositions, so no bundle carries it through here.
import type { LookupBudget, SignatureCheck } from "./adapters/dkim.js";
import { authScreens } from "./sender-headers.js";
import { isProviderBrand, providerBrand } from "./authserv-ids.js";
import { isSharedProviderDomain, namesAuthor, ruleMatchKey } from "./rule-order.js";
import { ADDRESS_SHAPE, listPostAddresses } from "./list-address.js";
import { HISTORIC_LETTER_MAX_RECIPIENTS, OUT_OF_OFFICE, hasMachineSentHeaders, isRobotAddress } from "./seed-filters.js";
import { classifyDedup, type DedupOutcome } from "./dedup.js";
// The leaf predicate, not `adapters/imap.js`: this module is the model layer and naming the
// adapter here would pull `imapflow` into the desktop engine. `gone.ts` carries the rule this
// file's `move` arm implements.
import { isMessageGone } from "./gone.js";
// The door's refusal class, from the adapter's import-free types module (no `imapflow` behind it).
import { WriteDeclinedError, type SentHead, type WriteDoor } from "./adapters/imap-types.js";
import { nameRoleOf } from "./adapters/folder-roles.js";
// The ref's epoch half, from the MODEL layer's own module rather than the adapter's — and as a
// discriminated value, so the same-epoch test below cannot be satisfied by two refs that each
// name no epoch (`{ folder: "", ref: "0:0" }` is the NULL-locator placeholder; two are not one).
import { epochOfRef, sameEpoch } from "./epoch.js";
import { reconcile, type ReconcileAction } from "./reconciler.js";
// TYPE-ONLY, and that is what keeps the model layer's rule intact: `import type` is erased, so
// this adds no module to any bundle (both files are already engine inputs in any case). The
// conditional completion is declared on `WorkerRepo` and the apply path REQUIRES it — see
// {@link ReconcileApplyDeps}.
import type { WorkerRepo } from "./adapters/drizzle-repo.js";
import { resolveThread, THREAD_ADMITTED_AUDIT, THREAD_RULE_ROUTED_AUDIT, threadKeyOf, type ThreadResolutionInput } from "./threading.js";
import type { CorrespondentEvidence } from "./correspondent.js";
import type { ThreadAdmissionEvidence } from "./correspondent.js";
// The LEAF, not `/cloud` and not the root barrel: this module runs inside the desktop engine, and
// `/cloud` is billing, the credit ledger, the staff handle and the whole hosted schema.
// `classifyAttemptKey` is a pure template over its two arguments and lives on a leaf both halves
// can name — this line used to say exactly that while naming the root BARREL, which only avoided
// the hosted half for as long as the barrel happened not to reach it. Naming the leaf itself is
// what makes that a property instead of a coincidence.
import { classifyAttemptKey } from "@trafficflow/db/ledger-source";
import {
  modelConsentGate, ModelConsentWithdrawn, reverseCharge, SCREENER_SUGGESTION_PROVENANCE, SCREENER_REVIEW_STATUS,
  type MailboxMustBeLive, type RefundObligationPort, type SpendOutcome,
} from "@trafficflow/db";
import { aiSpendPermitted } from "./ports.js";
import type {
  Change, CreditGate, MoveEvidence, PipelineDeps, RepoPort, RepoChangeInput, RoutingPort, FolderStateRow,
  HistoricLetter, MessageBodyInput, NativeLocator, StoredMessage, InsertMessageInput,
} from "./ports.js";
import type { ClassifierPort, ClassifierResult } from "./classifier-port.js";
import { ModelDeclinedError } from "./model-declined.js";
import type { NormalizedMessage } from "./types.js";
// A VALUE import, and from `types.js` rather than `adapters/imap-types.js` which re-exports it:
// that module's entry point carries `imapflow`, and this predicate is deliberately kept in a module
// with no imports at all so every caller can reach it. See {@link isOrganizedFolder}.
import { canonicalDestination, isOrganizedFolder, isSentFolderPath } from "./types.js";
import { attachmentSections, matchesUnfetchedSections } from "./mime-sections.js";

/** Confidence a graduated pattern must meet before the AI branch auto-applies. */
export const AUTO_APPLY_CONFIDENCE_BAR = 0.7;

export interface ApplyContext {
  messageId: string;
  locator: NativeLocator;   // the message's current native location
  state: FolderStateRow;    // the folder state as of the reconcile decision
}

/**
 * {@link applyReconcileAction}'s deps — {@link PipelineDeps} whose repo can complete a landed move
 * CONDITIONALLY.
 *
 * Required, never optional-chained: an absent method would collapse "this repo predates the
 * primitive" into "the blind write is fine", and the blind write is the defect this exists for.
 * Every production caller passes a `DrizzleRepo`, so the requirement is checked where those three
 * call sites compile rather than at run time. All THREE writing arms are conditional — the status
 * repair and the landed move through `completeFolderState`, the adoption through
 * `adoptFolderState` — so no arm keeps the unconditional write.
 */
export interface ReconcileApplyDeps extends Omit<PipelineDeps, "repo"> {
  repo: RepoPort & Pick<WorkerRepo, "completeFolderState" | "adoptFolderState">;
  /**
   * The writer's door for the move. The API's services hold no lease and pass none, so a real
   * adapter refuses their inline move and the row stays pending for the organizer's own cycle.
   */
  door?: WriteDoor;
}

/** {@link adoptWithWitness}'s deps — both conditional folder-state writers and the account. */
export type AdoptDeps = {
  repo: RepoPort & Pick<WorkerRepo, "completeFolderState" | "adoptFolderState">;
  accountId: string;
  /** A lower bound of the external move: this cycle's previous success start. Absent = none. */
  observedSince?: Date | null;
};

/**
 * THE ADOPTION WRITE, WITNESSED — the shape the ingest arrival's `adopt_external` arm takes (the
 * only adoption there is: {@link applyReconcileAction} admits none). The mailbox is the master, so the observation is the truth AT
 * ITS INSTANT; `witness` is the desire read before this pass's work, and the adoption may move the
 * desire only while that witness still describes the row. ONE statement, because a completion
 * followed by a blind upsert leaves a window for the very decision this exists to preserve. On a
 * MISS the placement is still a fact the row is owed, written through the physical-observation
 * path, which never touches `desired_folder`.
 * Invariant: no press is ever overwritten by an observation older than the press.
 */
export async function adoptWithWitness(
  deps: AdoptDeps, messageId: string, adopted: string, witness: string,
): Promise<{ matched: boolean; state: FolderStateRow }> {
  const { repo, accountId } = deps;
  const next: FolderStateRow = {
    desiredFolder: adopted, observedFolder: adopted, lastSetBy: "external",
  };
  const matched = await repo.adoptFolderState(messageId, next, witness, deps.observedSince ?? null);
  if (!matched) {
    // A newer decision owns the row, and the PLACEMENT is still a fact the row is owed — the
    // person moved this message and the server holds it there. The witness is stale by
    // construction here, so this second statement can only write the physical columns:
    // `desired_folder`, `last_set_by` and the backoff belong to whichever intent won.
    await repo.completeFolderState(messageId, {
      expectDesiredFolder: witness,
      observedFolder: adopted,
      lastSetBy: "external",
      physicalObservation: true,
    });
    // No inverse: the desire never moved, so there is nothing for an operator to undo.
    const live = await repo.getFolderState(messageId);
    await repo.recordAudit(
      accountId,
      "adopt_superseded",
      {
        messageId, adopted, previousDesired: witness,
        reason: "a newer decision for this message committed while this placement was being "
          + "read. The folder the person put it in is recorded and the newer desire stands; "
          + "the organizer applies it on its next cycle.",
      },
      null,
    );
    return { matched, state: live ?? next };
  }
  await repo.recordAudit(
    accountId,
    "adopt_external",
    { messageId, adopted, previousDesired: witness },
    { messageId, revertTo: witness },
  );
  return { matched, state: next };
}

/**
 * THE PERSON'S PLACEMENT, ADOPTED: the witnessed write, the `move` delta clients follow, and the
 * override the route that filed it is owed. One door for an arrival found elsewhere
 * ({@link commitChange}) and for a copy an expunge promoted (the sync loop's delete arm).
 */
export async function adoptExternalPlacement(
  deps: Pick<CommitDeps, "repo" | "accountId" | "mailboxId" | "routing" | "observedSince">,
  messageId: string, witness: string, to: string, previous?: FolderStateRow,
): Promise<{ owedDemotion: string | null }> {
  const { repo, accountId } = deps;
  const observedSince = deps.observedSince !== undefined ? deps.observedSince : await adoptionBound(repo, deps.mailboxId);
  await adoptWithWitness({ repo, accountId, observedSince }, messageId, to, witness);
  const seq = await repo.recordChange({
    accountId, entityType: "message", entityId: messageId, op: "move", meta: { from: witness, to },
  });
  const override = await deps.routing?.recordExternalOverride?.({
    accountId, messageId, filedTo: witness, movedTo: to, seq, previous,
  });
  return { owedDemotion: override?.demoted ? override.patternKey : null };
}

/**
 * An expunge left this copy as the letter's place: it is shown there now, as if it had arrived there.
 * `state` is where the letter was settled; `junkFolder` is the provider's Junk, where one is known.
 */
export async function adoptPromotedCopy(
  deps: Pick<CommitDeps, "repo" | "accountId" | "mailboxId" | "routing" | "observedSince">,
  messageId: string, state: FolderStateRow, folder: string, junkFolder: string | null,
): Promise<{ owedDemotion: string | null }> {
  if (folder !== junkFolder && nameRoleOf(folder) !== "junk") {
    return adoptExternalPlacement(deps, messageId, state.desiredFolder, folder, state);
  }
  await settleInProviderJunk(deps, messageId, state, folder);
  return { owedDemotion: null };
}

/**
 * A letter lies in the provider's Junk: ohmail's Spam is where it is shown, the raw path what was
 * observed. Answers whether that moved it.
 */
async function settleInProviderJunk(
  deps: Pick<CommitDeps, "repo" | "accountId">, messageId: string, state: FolderStateRow, junkFolder: string,
): Promise<boolean> {
  const ownsSpam = canonicalDestination(state.desiredFolder) === "ohmail/Quarantine" && state.lastSetBy === "us";
  const next: FolderStateRow = {
    desiredFolder: "ohmail/Quarantine",
    observedFolder: junkFolder,
    lastSetBy: ownsSpam ? "us" : "external",
    satisfiedBy: junkFolder,
    ...(ownsSpam && state.decidedAt !== undefined ? { decidedAt: state.decidedAt } : {}),
  };
  const matched = await deps.repo.adoptFolderState(
    messageId, next, state.desiredFolder, ownsSpam ? state.decidedAt ?? null : null,
  );
  if (!matched || state.desiredFolder === next.desiredFolder) return false;
  await deps.repo.recordChange({
    accountId: deps.accountId, entityType: "message", entityId: messageId, op: "move",
    meta: { from: state.desiredFolder, to: next.desiredFolder },
  });
  return true;
}

/**
 * The "Organization Writer": the port writes for a computed reconcile action. Idempotent, and the
 * move runs OUTSIDE the seq/change_log tx. A gone source locator is DEFERRED, never thrown — each
 * call site is a committed decision — and writes no folder state (a post-I/O write of a pre-I/O
 * value overwrites newer decisions), leaving the row queued; `deferred` rides the return so a
 * counting caller does not over-report. NO ADOPTION HERE: every caller carries a decision of ours
 * (`move`, or the `none` repair); the person's hand is adopted only at arrival (`commitChange`),
 * which feeds the override.
 */
export async function applyReconcileAction(
  deps: ReconcileApplyDeps,
  ctx: ApplyContext,
  action: Exclude<ReconcileAction, { type: "adopt_external" }>,
): Promise<{ locator: NativeLocator; state: FolderStateRow; deferred?: boolean }> {
  const { repo, adapter, accountId } = deps;
  const { messageId, locator, state } = ctx;

  switch (action.type) {
    case "none": {
      const next: FolderStateRow = {
        desiredFolder: state.desiredFolder,
        observedFolder: state.desiredFolder,
        lastSetBy: state.lastSetBy,
      };
      // A status repair, not an intent — the worker's own repair (`reconcileFolders`) verbatim.
      // `state` was read before this pass's network work, so writing the pair back through
      // `upsertFolderState` put that stale desire over a decision committed since. No
      // `physicalObservation`: this is a stale echo, so a miss writes nothing at all.
      const matched = await repo.completeFolderState(messageId, {
        expectDesiredFolder: state.desiredFolder,
        observedFolder: state.desiredFolder,
        lastSetBy: state.lastSetBy,
      });
      if (matched) return { locator, state: next };
      // `false` answers both "a newer intent owns the row" and "there is no row"; only a read
      // tells them apart. No row means no intent to preserve.
      const live = await repo.getFolderState(messageId);
      if (!live) {
        await repo.upsertFolderState(messageId, next);
        return { locator, state: next };
      }
      return { locator, state: live };
    }
    case "move": {
      let newLocator: NativeLocator;
      try {
        newLocator = await adapter.move(locator, action.to, deps.door);
      } catch (err) {
        // Declined at the write door: nothing was issued, the row stays as committed and pending.
        if (err instanceof WriteDeclinedError) return { locator, state, deferred: true };
        if (!isMessageGone(err)) throw err;
        // Deferred, and it writes NOTHING — the point, not an omission. This arm used to
        // `upsertFolderState` the desire it was called with, and the value was computed BEFORE
        // the IMAP round trip, so a newer decision committed mid-flight was overwritten by the
        // older one — a post-I/O write of a pre-I/O value, no less that shape for being on a
        // failure path. Guarding with a compare would work and is the wrong fix, because the
        // write is not needed: the intent belongs to the CALLER, and all four callers persist it
        // inside the transaction that took the decision. A deferral leaves the row exactly as
        // committed — `desired ≠ observed`, the reconciler's queue — and this function only
        // reports what happened.
        const pending: FolderStateRow = {
          desiredFolder: action.to,
          observedFolder: state.observedFolder,
          lastSetBy: "us",
        };
        await repo.recordAudit(
          accountId,
          "move_deferred",
          {
            messageId, from: locator.folder, to: action.to,
            reason: "the message is no longer at the locator this decision was computed against — "
              + "it moved, or its folder was recreated. The intent stands and the organizer "
              + "applies it once the next scan re-finds the message by Message-ID.",
          },
          null,
        );
        return { locator, state: pending, deferred: true };
      }
      await repo.updateLocator(messageId, newLocator, locator);
      const next: FolderStateRow = {
        desiredFolder: action.to,
        observedFolder: action.to,
        lastSetBy: "us",
      };
      // The completion is conditional, and `desired_folder` is not in its SET list. `action.to`
      // is the desire this move was computed against, read before a round trip that takes minutes
      // on a slow host — and `desired_folder` has six other writers that take no mailbox row.
      // Writing the pair back through `upsertFolderState` REVERTED any decision that committed
      // meanwhile: a lost update, nothing erroring, the mail ending where the older decision
      // said. So the desire travels as the WITNESS and the landed folder as the fact; on a miss
      // the newer desire stands, the row goes pending against it, and the locator this call just
      // repointed is where the next cycle files from.
      const matched = await repo.completeFolderState(messageId, {
        expectDesiredFolder: action.to,
        observedFolder: action.to,
        lastSetBy: "us",
        physicalObservation: true,
      });
      await repo.recordAudit(
        accountId,
        "move",
        { messageId, from: locator.folder, to: action.to },
        { messageId, from: action.to, to: locator.folder },
      );
      if (!matched) {
        // `false` answers BOTH "a newer intent owns the row" and "there is no row", and the two
        // want opposite writes — so they are told apart by a read, never by the flag. No row means
        // no intent to preserve: every production caller commits one before the move, so this arm
        // is a decision taken without persistence, and the landed folder is the only truth there
        // is to record.
        const live = await repo.getFolderState(messageId);
        if (!live) {
          await repo.upsertFolderState(messageId, next);
          return { locator: newLocator, state: next };
        }
        // A superseded completion is owed to the log: silence is how this class stayed invisible
        // at the worker's writer. No inverse — there is nothing for an operator to undo.
        await repo.recordAudit(
          accountId,
          "move_superseded",
          {
            messageId, from: locator.folder, to: action.to,
            reason: "a newer decision for this message committed while the move was in flight. "
              + "The landed folder is recorded and the newer desire stands; the organizer applies "
              + "it on its next cycle.",
          },
          null,
        );
        // The caller is told what STANDS, not what this call wanted.
        return { locator: newLocator, state: live };
      }
      return { locator: newLocator, state: next };
    }
  }

  const _exhaustive: never = action;
  throw new Error(`unreachable reconcile action: ${JSON.stringify(_exhaustive)}`);
}

export interface ProcessResult {
  outcome: DedupOutcome["kind"];
  messageId: string;
  action: ReconcileAction;
  /**
   * Route patterns whose override reached the threshold inside this commit. The switch-off is the
   * CALLER's, after the commit (`WorkerRepo.demoteRoute`): a `rules` write here would take the rule
   * row after the counter and the graduation's row, the order a person's pause meets backwards.
   */
  owedDemotions?: readonly string[];
}

// ── The two-phase, transaction-safe write path ──

export interface AiPlan {
  result: ClassifierResult;
  patternKey: string;
  graduated: boolean;
  review: boolean;
  autoApplied: boolean;        // trained routing met the confidence and filing checks
}

export interface RuleAdmission {
  ruleId: string;
  threadId: string;
}

export interface NewPlan {
  normalized: NormalizedMessage;
  dedupKey: string;
  sensitivity: SensitivityResult;
  arrivalLocator: NativeLocator;
  desired: string;
  /** The provider folder that already satisfies a Spam placement without an ohmail move. */
  satisfiedBy?: string;
  snippet: string;
  /**
   * The honest arrival — `Change.internalDate`, the IMAP server's own receive time, `null` where
   * the adapter could not say. Persisted as `messages.arrived_at` (mail 0119) so the sort clamp
   * has a truth to clamp against; `created_at` records the INGEST instant, which for a backfill
   * is the import day. Carried on every `new` plan for the same reason `seen` is: dropping it
   * here is indistinguishable from the server never knowing.
   */
  arrivedAt: Date | null;
  /**
   * The `\Seen` flag the SERVER reported for this message, carried from `Change.seen`.
   *
   * It used to be dropped here, and dropping it is how "everything is New" happened: the
   * `messages.unread` column defaults to `true`, `new_for_you` is exactly `unread = true`, so
   * the first sync of a real mailbox presented years of already-read mail as unread. The
   * mailbox is the master — its answer to "has this been read" is the one we take.
   */
  seen: boolean;
  /**
   * What this message's own provider said about its claimed author, as {@link
   * authVerdictFromHeaders} read it — persisted to `messages.auth_verdict` by {@link
   * commitChange}. REQUIRED and computed exactly once per ingest: a default would let a later
   * edit select a branch without naming it in a diff. Carried on the plan rather than recomputed
   * at commit, so the value that DECIDED the routing is the value that lands on the row —
   * recomputing under a trusted set that changed between the phases would store a verdict that
   * never routed anything.
   */
  authVerdict: AuthVerdict;
  /**
   * The sender's DKIM signatures as read at intake, short of any key lookup ({@link needsActionSignatureOf}):
   * kept, while the account checks for Needs action, on the letter's pending Needs action row for that pass
   * alone to look the key up. Never an authentication verdict: {@link authVerdict} is untouched by it.
   */
  needsActionSignature?: string;
  /**
   * The identity fact (`sender-check.ts#claimedIdentity`), computed ONCE per ingest on every arm —
   * reader and passive included — and persisted to `messages.sender_check`; `null` is "checked,
   * nothing found". REQUIRED for {@link authVerdict}'s reason: the value the gate was handed is the
   * value on the row. The Sent copy states `null` without computing: nobody impersonates you to you.
   */
  senderCheck: IdentityFact | null;
  /**
   * The list addresses this message's `List-Post` names ({@link listAddressesOf}), recorded by the
   * commit. REQUIRED for {@link senderCheck}'s reason: computed once above the reader and passive
   * returns, so no arm that stores an inbound message can drop it. The Sent copy states `[]`.
   */
  listAddresses: readonly string[];
  /**
   * The gate placed this letter for want of confirmation ({@link RuleDecision.unconfirmed}):
   * `messages.unconfirmed_hold`. Absent where nothing held it so, or a cutoff kept its folder.
   */
  unconfirmedHold?: true;
  /**
   * This placement was made by somebody other than this organizer — the customer's own hand, or
   * the previous organizer an import hold has not yet asked about. It decides ONE thing at
   * commit, the third of the three structural gates: the `folder_state` row is written
   * `last_set_by: 'external'` instead of `'us'` — and every pass that moves mail requires `'us'`
   * (`rule-retro` and the own-mail release the widest, at `["us", "peer"]`), so a passive row is
   * out of every unpressed mover's reach by DATA, not only by the early return that put it there.
   * What it no longer decides is WHICH non-`us` value: {@link NewPlan.adoption} says whose it was,
   * and the commit reads `p.passive ? (p.adoption ?? "external") : "us"` — see {@link readerAdoption}.
   */
  passive?: boolean;
  /**
   * WHOSE placement this is, when {@link NewPlan.passive} says it is not ours — `'peer'`, meaning
   * another install of this same account, or absent, meaning the user's own hand.
   *
   * Written ONLY by the reader arm, and only for a folder `isOrganizedFolder` answers true for.
   * `change.passive` and the import hold leave it absent on purpose and so keep `'external'`; the
   * reasoning for each is in {@link readerAdoption}. Absent is therefore the default that BOTH
   * untouched callers take, which is why it is pinned by its own control rather than left to the
   * `??`.
   */
  adoption?: "peer";
  /**
   * A NEW letter somebody else filed into a pile ({@link isFiledPile}), committed {@link passive}. Its
   * place is decided like an adopted move's: `decided_at` gets a lower bound of the filing.
   */
  filedOnArrival?: true;
  /**
   * The body is stored as this husk instead of its text: `too_large` for a message refused on size
   * ({@link Change.oversizeBytes}), whose plan was made from its header block. Set in ONE place,
   * {@link planChange}, whichever arm planned the row; absent stores the parsed body as always.
   */
  bodyWithheld?: "too_large";
  /**
   * THIS MESSAGE IS A DELIVERY REPORT FOR ONE OF THIS ACCOUNT'S OWN AWAY REPLIES — the original
   * ids the report quoted, carried from the plan to the commit so the stamp is written by the
   * one phase allowed to write.
   *
   * Present exactly when `desired` is `ohmail/Receipts` for the away-bounce reason: the same
   * predicate decides where the report is filed and that a correspondent is unreachable, because
   * they are one fact. Carried rather than recomputed at commit for {@link NewPlan.authVerdict}'s
   * reason — the value that decided the routing is the value that acts.
   */
  awayBounceOf?: readonly string[];
  ai?: AiPlan;
  /**
   * The sender is a CORRESPONDENT ({@link CorrespondentEvidence}) and the gate admitted them for
   * it. The commit teaches `contacts` and writes the admission's audit row, so every pass that
   * reads `knownSenders` agrees with this routing and the Screener can say why.
   */
  correspondentAdmission?: CorrespondentEvidence;
  /**
   * The sender replied into a conversation the person accepted into the Ohbox, and the gate admitted
   * them for it ({@link threadReplyAtGate}). The audit records both kinds of admission. Only named
   * participants get a contact and a sender rule. The letter's decision stays unset
   * so withdrawing consent can return it to the Screener.
   */
  threadAdmission?: ThreadAdmissionEvidence;
  /** An automatic sender rule took this letter into the Ohbox. */
  ruleAdmission?: RuleAdmission;
  /**
   * A delivery report the gate would hold, lifted to the Ohbox because it cites `header`, one of
   * the account's own Sent copies. The commit writes the admission's audit row: an admission
   * nobody records cannot be counted afterwards.
   */
  bounceAdmission?: { header: string };
  /**
   * The recipients of a Sent copy written after the consent point — {@link
   * PlanDeps.correspondenceSince} — which the commit teaches `contacts`. Absent for anything else.
   */
  learnCorrespondents?: readonly string[];
  /**
   * A Sent copy written BEFORE the consent point — older sent history: who wrote it and the people
   * it was written to, robots and machine-sent letters already left out as the review leaves them.
   * The commit (alone, or as a member of a run) hands it to `RepoPort.learnHistoricCorrespondents`,
   * and the store decides whether this mailbox learns them. Absent for anything else.
   */
  learnHistoricCorrespondents?: HistoricLetter;
  /**
   * THE INVITATION THE LETTER CARRIES (mail 0204), as its calendar part said it at the parse, and
   * whether the person wrote it. Set in ONE place, {@link planChange}, whichever arm planned the
   * row; the commit writes it, as the winner. A letter carrying one is never a run member: only the
   * per-letter commit writes the row (`sync.ts`'s `runnable`).
   */
  invitation?: PlannedInvitation;
}

export interface ExistingPlan {
  kind: "duplicate" | "own_move" | "external_move";
  messageId: string;
  arrivalLocator: NativeLocator;
  /**
   * WHERE THE STORED ROW SAYS THIS MESSAGE IS — `messages.native_locator`, as it was read.
   *
   * REQUIRED, because the one thing it decides cannot be decided without it: whether the arrival is
   * the SAME physical message re-observed or a SECOND copy sitting beside it. See the
   * `secondCopyInSameEpoch` block in {@link commitChange} for the oscillation that answering "same"
   * unconditionally produced on a real mailbox, and why an optional field with a
   * fall-back-to-repoint default would have preserved it silently.
   */
  storedLocator: NativeLocator;
  /**
   * The arrival was read out of the mailbox's own SENT folder — {@link Change.ownAuthored}, carried.
   *
   * It gates exactly one thing, and the reason is about ENUMERATION rather than about authorship: see
   * the `secondCopyInSameEpoch` block in {@link commitChange}. Sent is the one folder read from a UID
   * WATERMARK instead of end to end, and a delete below that watermark is deliberately never reported
   * (`imap.ts`, `enumFloorUid`) — so a second instance recorded there could outlive its primary with
   * nothing left to promote it. Sent is also, for the same reason, the one folder where the
   * re-download loop cannot arise: the watermark is its floor, not the known-set.
   */
  ownAuthored: boolean;
  state: FolderStateRow;
  action: ReconcileAction;
  /** Provider Junk is a physical Spam mirror, so its raw path satisfies ohmail's Quarantine desire. */
  junkMirror?: true;
  /**
   * The ARRIVAL's parsed body (mail 0065) — what {@link commitChange} restores a `junk_filed`/
   * `expunged` husk from when the message re-appears in a watched folder: the bytes are in hand
   * (this plan was built from a create carrying RFC822), so leaving the husk would strand a
   * message the server demonstrably holds behind an empty pane for ever. Optional so every
   * existing constructor and fake keeps compiling; absent ⇒ nothing to restore from.
   */
  body?: MessageBodyInput;
  /**
   * The source copy whose expunge is still owed, when nothing proved it went away. Present only
   * for an `own_move` on `appearance_only` evidence — the COPY-succeeded/EXPUNGE-failed split of
   * a no-MOVE server. This locator STAYS the primary: repointing at the copy would declare a
   * completion nothing witnessed and strand the surviving source, whose only remover is a retry
   * of this very move. The copy is recorded as a second instance and `folder_state` stays
   * pending; the next reconcile retries, the adapter's pre-check recognises its own copy, writes
   * nothing, and expunges this locator — the only converging sequence. Absent for
   * `correlated_move` and `verified_absence`: genuine completions — completion is source absence.
   */
  unexpungedSource?: NativeLocator;
}

/**
 * The Sent twin of mail we already store — see {@link classifyDedup}'s `own_copy`.
 *
 * It carries the message id and where it was seen and NOTHING else, because nothing else is
 * needed: the commit path writes no row for it. A fabricated `state`/`action` pair on
 * {@link ExistingPlan} would have compiled and would have implied a reconcile decision this
 * plan does not make.
 */
export interface OwnCopyPlan {
  messageId: string;
  arrivalLocator: NativeLocator;
}

/**
 * A SECOND PHYSICAL INSTANCE of a message we already hold, with no evidence that the user put it
 * there — see {@link classifyDedup}'s `external_copy`.
 *
 * It carries `state` only so the conflict flag has a row to sit on when the message has no
 * `folder_state` yet. It carries no `action`, deliberately: this plan makes NO reconcile decision,
 * and a fabricated one would have compiled and would have implied a placement change.
 */
export interface ExternalCopyPlan {
  messageId: string;
  arrivalLocator: NativeLocator;
  state: FolderStateRow;
}

/**
 * The INBOX copy of a letter whose row stands on its Sent copy — {@link classifyDedup}'s
 * `received_copy`. The commit makes the INBOX instance the row's: primary locator, placement and
 * `seen` (the INBOX copy's own `\Seen`); the Sent locator stays a recorded instance. `state` is
 * the folder row as phase 1 read it, the witness the placement write is conditional on.
 */
export interface ReceivedCopyPlan {
  messageId: string;
  arrivalLocator: NativeLocator;
  storedLocator: NativeLocator;
  seen: boolean;
  state: FolderStateRow;
  /**
   * The list addresses the INBOX copy names: a list relaying the person's own letter unchanged
   * echoes it here. The row keeps the Sent copy's headers, so the backfill never reads these and
   * the commit records them.
   */
  listAddresses: readonly string[];
}

/**
 * A verified legacy row whose `dedup_key` is to be rewritten in the commit transaction.
 *
 * Step 2 of the dual-key lookup found this row under `mid:`/`body:` and
 * `verifiesLegacyIdentity` agreed it is the same logical message. Rewriting the key is what makes
 * the migration MONOTONE — `dedup_key NOT LIKE 'fp1:%'` only ever decreases — and it is why there
 * is no backfill job and no version column.
 */
export interface DedupKeyUpgrade {
  messageId: string;
  from: string;
  to: string;
}

export interface ChangePlan {
  outcome: DedupOutcome["kind"];
  new?: NewPlan;
  existing?: ExistingPlan;
  /** Present iff `outcome === "own_copy"`. Records one instance and nothing else. */
  ownCopy?: OwnCopyPlan;
  /** Present iff `outcome === "external_copy"`. Records one instance and sets `conflict`. */
  externalCopy?: ExternalCopyPlan;
  /** Present iff `outcome === "received_copy"`. The INBOX instance takes the row. */
  receivedCopy?: ReceivedCopyPlan;
  /** Present when the message was reached through the legacy key and verified. */
  upgrade?: DedupKeyUpgrade;
  /**
   * The existing row this arrival found carries the missing-on-server mark (mail 0164): the
   * server holds a copy again, so the commit clears it — whichever arm the arrival takes.
   */
  clearsServerMissing?: string;
}

export interface PlanDeps {
  repo: RepoPort;
  accountId: string;
  mailboxId: string;
  /** Complete source from a still-valid IMAP locator, for proving a legacy selective identity. */
  readIdentitySource?: (locator: NativeLocator) => Promise<Buffer | null>;
  /** A provider-issued immutable ID compared at two epoch-verified locators. */
  proveServerMessageIdentity?: (previous: NativeLocator, current: NativeLocator) => Promise<boolean | null>;
  /**
   * The read that brings this arrival may have found places on record for the letter empty. The sync
   * loop forgets those only after a second look; for a letter that is HERE now this call does, before
   * anything is decided about it. Answers the copy that became its place, if one did.
   */
  forgetEmptyPlaces?: (messageId: string) => Promise<NativeLocator | null>;
  /**
   * The caller's log: each message's parse time as `mime_parse_ms` at debug (a parse over 2 s
   * at warn), and an unmatched file as `attachment_section_unmatched` (ids and a reason, never a
   * name). Absent: unlogged.
   */
  log?: Logger;
  /**
   * This install is a READER of this mailbox, not its organizer. REQUIRED: an omitted
   * `readerMode` routes as an ORGANIZER — two installs moving one person's mail. A census pins
   * the compositions passing the field; one place decides the value. What the mode does: a NEW
   * message keeps its arrival folder, committed {@link NewPlan.passive} (`'external'` in the
   * customer's folders, `'peer'` in one ohmail organizes); an EXISTING message found somewhere
   * new is adopted `'external'`; NO rules, classifier, credit or learning signal — the branch is
   * never entered, proved by an injected double asserting silence; never a `move`. `'peer'`
   * narrows the `'us'` gate by one pass, `rule-retro`, on a press.
   */
  readerMode: boolean;
  /** The cycle's resolved provider folder roles, read once and reused by every message plan. */
  specialFolders?: { junkFolder: string | null; sentFolder?: string | null };
  classifier?: ClassifierPort;
  routing?: RoutingPort;
  /** The AI spend gate. Absent ⇒ unmetered; see {@link CreditGate}. */
  credits?: CreditGate;
  readModelConsent?: () => Promise<boolean>;
  consentRefunds?: RefundObligationPort;
  /**
   * The authserv-ids the account's own provider signs `Authentication-Results` with, lowercased.
   * Configuration, not a `mailboxes` column: a statement about WHOM THIS DEPLOYMENT BELIEVES — a
   * user must not name their own trusted position, or a sender-controlled header could be
   * believed; a column would put it one UPDATE away. Production populates it via
   * `providerAuthservIds(<the IMAP host dialled>)`; every sync-deps seam REQUIRES the field,
   * because it sat optional-and-empty at all five production sites and the demote-only branch
   * protected nothing. Absent stays first-class HERE: it resolves to `"unavailable"` for every
   * message — byte-identical routing to the literal it replaced.
   */
  trustedAuthservIds?: ReadonlySet<string>;
  /**
   * The sender's own DKIM signature, checked where the header verdict is `unavailable` — see
   * {@link signatureVerdict} for which letters — within the cycle's lookup budget
   * ({@link signaturesForCycle}). Absent or `null`: no check, and no lookup.
   */
  signatures?: CycleSignatures | null;
  /**
   * The account's Ohbox posture, resolved per-account from `account_settings.ohbox_policy` by the
   * worker — injected configuration, like `trustedAuthservIds` above: a property of how THIS
   * account asked its mail to be organised, resolved once per cycle and threaded here. Absent
   * resolves to {@link DEFAULT_OHBOX_POLICY} (`people_and_replied`), so the demotion branch never
   * fires and routing is byte-identical to the pre-slice engine; a NULL `ohbox_policy` resolves
   * the same way, so shipping this demotes no existing account until it opts in. {@link
   * evaluateRules} takes the resolved value as REQUIRED so no call site can forget it.
   */
  ohboxPolicy?: OhboxPolicy;
  /**
   * The account's plain-language Ohbox bar, resolved from `account_settings.ohbox_bar`. It reaches
   * the classifier's USER turn only (never the cached taxonomy prefix — a per-account string in the
   * shared prefix would poison the cache). It changes what the model PROPOSES on the unclear
   * residue; it never itself moves a message. Absent ⇒ omitted from the payload.
   */
  ohboxBar?: string;
  /**
   * The screening cutoff — mail arrived before this instant keeps its arrival folder instead of
   * being held at the gate; ABSENT means no cutoff. The router has no notion of age, so a
   * backfill moved years-old mail into the Screener, into a queue nobody will empty. Only `source
   * === "screener"` verdicts are subordinated — NOT a `rule` verdict, NOT the auth-fail demotion
   * (checked separately), NOT sensitivity or the bounce arm. The message keeps
   * `change.locator.folder`. Age is `change.internalDate` ONLY: the `Date:` header is
   * sender-written, and the old fallback let a backdated header keep a stranger's fresh delivery
   * in the INBOX; absent INTERNALDATE means NOT old — the gate.
   */
  screeningCutoff?: Date;
  /**
   * FROM WHEN ON A LETTER IN THE PROVIDER'S JUNK MAY FOLLOW THE PERSON'S OWN RULE OUT OF IT
   * (`adapters/junk-allowed.ts#junkLiftSince`), by the server's receive time. ABSENT: none does, which
   * is what a reader, a mailbox ohmail files nothing in and an open import decision pass.
   */
  junkLiftSince?: Date;
  /**
   * THE CONSENT POINT FOR WRITING — the later of this mailbox's connect and the account's
   * sent-mail seed answer, resolved once per cycle. A Sent copy the server holds, arrived after
   * it and not written by a machine, teaches its recipients as correspondents. ABSENT teaches
   * nothing: history before the point is the seed's question, and consent is never read off a
   * folder listing (the retired kickstart).
   */
  correspondenceSince?: Date;
  /**
   * A foreign organizer profile's import decision is open — the routing half of the write-behind
   * HOLD; ABSENT means closed. Measured in a takeover drill: the sync loop moved all 31 INBOX
   * messages of the document's screened-in senders into the Screener while the question stood.
   * While open, a GATE verdict is asked again over the document's gate view ({@link ImportHold}):
   * mail the document would keep where it is adopts the arrival folder, committed {@link
   * NewPlan.passive}; a sender unknown to both, or one a document rule screens out whose mail sits
   * elsewhere, is screened as usual. The hold ends when the user answers or local state agrees.
   */
  importHold?: ImportHold;
  /**
   * The account's own mailbox addresses, lower-cased, resolved once per page by the cycle (the
   * `correspondenceSince` discipline: no statement per message). ABSENT asks the repo — never an
   * empty set, which would hold the account's own mail at the gate.
   */
  ownAddresses?: ReadonlySet<string>;
}

/** The check (`adapters/dkim.ts`) and the account's one-click switch, as a composition hands them on. */
export interface PlanSignatures extends SignatureCheck {
  /**
   * The account lets a screen-out leave lists (`account_settings.block_auto_unsubscribe_at IS NULL`):
   * a one-click letter's sender is then worth confirming. Resolved once per cycle by the caller.
   */
  listLetters: boolean;
  /**
   * The account checks new mail for Needs action (`account_settings.needs_action_at IS NOT NULL`): a letter
   * whose provider said nothing then keeps its signatures as read, with no lookup, for that pass alone
   * ({@link needsActionSignatureOf}). Resolved once per cycle by the caller, like {@link listLetters}.
   */
  needsAction: boolean;
}

/** {@link PlanDeps.signatures}: one mailbox cycle's view of {@link PlanSignatures}. */
export interface CycleSignatures extends PlanSignatures {
  /** The cycle's lookup allowance, spent by every letter it plans. */
  budget: LookupBudget;
}

/**
 * THE CYCLE'S LOOKUP BUDGET. A deadline bounds one lookup and two signatures one letter, but a page
 * plans up to 200 letters in a row and their senders choose the domains a lookup goes to; a fresh
 * budget per mailbox cycle ({@link SignatureCheck.cycleBudget}), spent by every letter it plans, is
 * what bounds how long their name servers can hold the cycle. `sync.ts` makes one at each start.
 */
export function signaturesForCycle(signatures: PlanSignatures | null | undefined): CycleSignatures | null {
  return signatures == null ? null : { ...signatures, budget: signatures.cycleBudget() };
}

/** How old a letter may be, by the server's clock, and still have its sender's signature checked. */
const SIGNATURE_CHECK_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * YOUNG ENOUGH, BY THE SERVER'S CLOCK, FOR ITS SENDER'S SIGNATURE TO BE CHECKED ({@link signatureVerdict});
 * no arrival time is young. The gate's `ownedUnconfirmed` reads the same age: a letter too old to check
 * is never held for want of a check, and nobody outside can backdate INTERNALDATE.
 */
export function signatureCheckableAge(arrivedAt: Date | null | undefined, now: Date): boolean {
  return arrivedAt == null || now.getTime() - arrivedAt.getTime() <= SIGNATURE_CHECK_MAX_AGE_MS;
}

/**
 * THE SENDER'S OWN SIGNATURE, IN PLACE OF A HEADER NOBODY VOUCHES FOR. Wherever the header verdict is
 * `unavailable` — a provider named by no authserv-id, or one whose believed position said nothing —
 * and only for a letter something reads `pass` on: a company's own domain (the gate's
 * `ownedUnconfirmed`, the act's admission and the identity line), or a one-click letter while the
 * account lets a screen-out unsubscribe, or one a rule of the person's would bring out of the provider's
 * Junk (`ruled`, {@link junkLiftPlace}: the rule is asked first, so other spam costs no lookup). Never the person's own mail, an oversize letter, or one
 * INTERNALDATE says is over 30 days old. The check answers `pass` or `unavailable` and never `fail`.
 * Outside any transaction, like the classifier call, and within the cycle's lookup budget; logged by
 * reason alone.
 */
async function signatureVerdict(
  change: Change, msg: NormalizedMessage, deps: PlanDeps, header: AuthVerdict, ruled: boolean,
): Promise<AuthVerdict> {
  const signatures = deps.signatures ?? null;
  if (signatures === null || change.ownAuthored === true || header !== "unavailable") return header;
  if (change.raw === undefined || change.oversizeBytes !== undefined) return header;
  if (!signatureCheckableAge(change.internalDate, signatures.now())) return header;
  const candidate = ruled || ownedBrand(msg.from.address) !== undefined
    || (signatures.listLetters && unsubscribeHeaderState(msg.headers) === "one_click");
  if (!candidate) return header;
  const { verdict, reason } = await signatures.check(change.raw, msg, signatures.budget)
    .catch(() => ({ verdict: "unavailable" as const, reason: "fault" as const }));
  deps.log?.info("dkim_local", { reason });
  return verdict === "pass" ? "pass" : header;
}

/**
 * WHERE THE PERSON'S OWN RULE BRINGS THIS LETTER OUT OF THE PROVIDER'S JUNK, were `auth` its sender's
 * verdict; `null`: it stays. Their decision beats the provider's guess once, for a letter first met
 * there. One ohmail knew before is never here (it was moved there, by the person or the provider), and
 * one already read when it is first met was dealt with in another mail program: both stay.
 */
async function junkLiftPlace(change: Change, msg: NormalizedMessage, deps: PlanDeps, auth: AuthVerdict): Promise<string | null> {
  const { repo, accountId } = deps;
  const { folder } = change.locator;
  if (deps.junkLiftSince === undefined || deps.readerMode === true || change.type !== "create" || change.ownAuthored === true
    || (change.junk !== true && folder !== deps.specialFolders?.junkFolder) || change.seen === true
    || change.internalDate === undefined || change.internalDate < deps.junkLiftSince) return null;
  const rules = await repo.listRules(accountId);
  const place = personRulePlace(evaluateRules({
    msg, auth, rules, ohboxPolicy: deps.ohboxPolicy ?? DEFAULT_OHBOX_POLICY,
    knownSenders: withListAddresses(await repo.knownSenders(accountId), listAddressesOf(msg, auth, deps.ownAddresses)),
    ownAddresses: deps.ownAddresses ?? await repo.ownAddresses(accountId),
    identity: claimedIdentity({ fromName: msg.from.name, fromAddress: msg.from.address, subject: msg.subject }) ?? null,
  }), { msg, auth, rules });
  return place === null || place === folder || nameRoleOf(place) === "junk" ? null : place;
}

/** The most a prepared signature list may hold (the row's CHECK). */
const NEEDS_ACTION_SIGNATURE_MAX = 2000;

/**
 * FOR NEEDS ACTION ALONE: while the account checks for it, a letter whose provider said nothing ohmail
 * believes keeps its signatures as read here, short of any key lookup, so no lookup waits on the intake. The
 * pass looks the key up within its own allowance and uses the answer for its own question only: the routing,
 * the address book and every other reader keep the provider's verdict. Never own mail, an oversize letter, or
 * one INTERNALDATE says is over 30 days old.
 */
function needsActionSignatureOf(
  change: Change, msg: NormalizedMessage, deps: PlanDeps, header: AuthVerdict,
): string | undefined {
  const signatures = deps.signatures ?? null;
  if (signatures === null || !signatures.needsAction || change.ownAuthored === true || header !== "unavailable") return undefined;
  if (change.raw === undefined || change.oversizeBytes !== undefined) return undefined;
  if (!signatureCheckableAge(change.internalDate, signatures.now())) return undefined;
  let prepared: ReturnType<PlanSignatures["prepare"]>;
  try {
    prepared = signatures.prepare(change.raw, msg);
  } catch {
    return undefined;
  }
  if (typeof prepared === "string") return undefined;
  const kept = JSON.stringify(prepared);
  return kept.length <= NEEDS_ACTION_SIGNATURE_MAX ? kept : undefined;
}

/**
 * The open import question as routing reads it. `document`: the gate view Import would write
 * (`adapters/organizer-profile.ts#profileGateView`). `unreadable`: a newer format, or a hold armed
 * before the first evaluation — every gate verdict adopts, the one blanket hold left, produced
 * only by `OrganizerProfileSync.importHoldNow` (a census refuses it anywhere else).
 */
export type ImportHold =
  | { kind: "document"; knownSenders: KnownSenders; rules: readonly Rule[] }
  | { kind: "unreadable" };

/**
 * Whether a mailbox's rules are settled, read off the shared settings folder: `clear` only when it
 * read cleanly with no import question open. The agree's sweep and the gap pass run only on `clear`.
 * Here beside {@link ImportHold} so the gap pass can name it without the profile module.
 */
export type SweepClearance =
  | { kind: "clear" }
  | { kind: "held" }
  | { kind: "unread"; why: "no_folder" | "read_fault" | "garbled" };

/**
 * Whether the held document would keep this message where the server put it: {@link evaluateRules}
 * over its view, never a second matcher. It keeps mail it lets PAST the gate, and mail its own
 * decision files to the folder it already sits in (the previous organizer's screen-outs). A gate
 * verdict, or a denial of mail sitting elsewhere, keeps nothing: holding it would let a stranger in.
 * The document carries no list addresses, so this store's own and the letter's own are asked (`lists`).
 */
function documentKeeps(
  hold: ImportHold, msg: NormalizedMessage, auth: AuthVerdict, ohboxPolicy: OhboxPolicy, arrival: string,
  ownAddresses: ReadonlySet<string>, identity: IdentityFact | null, lists: KnownSenders["lists"], ownedUnconfirmed: boolean,
): boolean {
  if (hold.kind === "unreadable") return true;
  const verdict = evaluateRules({
    msg, rules: hold.rules, knownSenders: { ...hold.knownSenders, lists }, auth, ohboxPolicy, ownAddresses, identity,
    ownedUnconfirmed,
  });
  if (verdict.source === "screener") return false;
  if (verdict.destination !== null && canonicalDestination(verdict.destination) === canonicalDestination(arrival)) return true;
  return !(verdict.destination !== null && effectForDestination(verdict.destination) === "deny");
}

/** Where the gate holds a stranger's letter. */
const SCREENER_HOLD = "ohmail/Screener";

/** An organized folder that new mail reaches only by somebody's filing: all but INBOX and the Screener. */
function isFiledPile(folder: string): boolean {
  const pile = canonicalDestination(folder);
  return isOrganizedFolder(pile) && pile !== "INBOX" && pile !== "ohmail/Screener";
}

/**
 * The typed "no cap" — the value a composition root writes to say its deployment meters no
 * storage: the desktop engine, the self-host server (a self-hoster's limit is their own disk),
 * and every test not about the cap. A symbol and not `null`/`undefined`, because for the storage
 * cap the absent-config default IS the dangerous branch — a wiring refactor that drops the field
 * must be a compile error, not a silently unmetered cap. The hosted worker never types this name;
 * its composition threads `storageCapOf`'s per-account number, and a test pins that wiring by
 * flipping it here and watching the decline path go dark.
 */
export const UNMETERED_STORAGE_CAP: unique symbol = Symbol("ohmail: unmetered storage");

/** An account's storage cap as `commitChange` receives it: bytes, or the typed "no cap". */
export type StorageCap = number | typeof UNMETERED_STORAGE_CAP;

export interface CommitDeps {
  /**
   * Both conditional writers are REQUIRED, never optional-chained, for {@link
   * ReconcileApplyDeps}'s reason: the plan this commit persists was computed in phase 1, outside
   * this transaction, so every writing arm carries the desire it planned against as a witness —
   * the adoption included, through {@link adoptWithWitness}. An absent method would collapse
   * "this repo predates the primitive" into "the blind write is fine". `applyExternalFlag` is the
   * `received_copy` arm's read-state write, the inbound flag path's own user-wins door.
   */
  repo: RepoPort & Pick<WorkerRepo, "completeFolderState" | "adoptFolderState" | "applyExternalFlag">;
  accountId: string;
  mailboxId: string;
  routing?: RoutingPort;
  /**
   * The account's managed storage cap, REQUIRED — resolved once per account per cycle by the
   * caller (the hosted worker via `storageCapOf`; everything unmetered types
   * {@link UNMETERED_STORAGE_CAP}). At cap the body write stores a withheld husk instead of
   * content and NOTHING else changes: same message row, same snippet, same attachments
   * metadata, same threading, same deltas, same folder move, same routing. The mailbox on the
   * IMAP server is the master and never suffers.
   */
  storageCap: StorageCap;
  preserveStoredBodies?: boolean | undefined;
  /**
   * THE REMOVAL FENCE, FOLDED INTO THE ONE STATEMENT THAT CAN CARRY IT.
   *
   * A removal can land between `planChange` and this commit, and the fence that refuses it is a
   * locked read of `mailboxes.status` inside this transaction — a round trip per message on a
   * hosted store. Passed here it rides in the change-log allocation instead (see {@link
   * MailboxMustBeLive}), which this branch already sends and already takes a row lock for.
   * ASKED BY THE `new` BRANCH ALONE: the caller settles every other shape itself, because the
   * fold is sound only where the message INSERT's foreign key has already taken the mailbox row.
   */
  mailboxMustBeLive?: MailboxMustBeLive;
  /** {@link AdoptDeps.observedSince}, for the `adopt_external` arm; absent ⇒ read when it adopts. */
  observedSince?: Date | null;
  /**
   * The caller's log: a letter kept without its invitation row (the store refused the row's value)
   * is said here, by ids and a closed word.
   */
  log?: Logger;
}

/**
 * THE LOWER BOUND OF AN EXTERNAL MOVE — the mailbox's `last_sync_at` as this cycle found it (the
 * previous successful cycle's START; the cycle's own stamp lands after its ingest). Read in the
 * adoption's own transaction and only when one happens, so an idle drain pays nothing. NULL when
 * no cycle completed or the read is unavailable: an unstamped adoption admits every later press.
 */
async function adoptionBound(repo: unknown, mailboxId: string): Promise<Date | null> {
  const r = repo as Partial<Pick<WorkerRepo, "getMailbox">>;
  if (typeof r.getMailbox !== "function") return null;
  return (await r.getMailbox(mailboxId))?.lastSyncAt ?? null;
}

/**
 * THE EARLIEST A LETTER FILED ON ARRIVAL WAS FILED: its INTERNALDATE (a move keeps it), else the bound
 * an adoption takes, else the epoch: decided at a time nobody knows, so it makes no press stale.
 */
async function filedOnArrivalBound(p: NewPlan, deps: Pick<CommitDeps, "repo" | "mailboxId" | "observedSince">): Promise<Date> {
  if (p.arrivedAt !== null) return p.arrivedAt;
  const since = deps.observedSince !== undefined ? deps.observedSince : await adoptionBound(deps.repo, deps.mailboxId);
  return since ?? new Date(0);
}

/**
 * The dual-key lookup — how the key format changes with NO backfill. Backfilling fingerprints is
 * prohibited: a batch job computes a DIFFERENT value than ingest (redacted text, capped html,
 * missing digests), so a backfilled row's first re-observation would insert a SECOND `messages`
 * row — which no delta removes, and which mints a second `threads` row too. The migration happens
 * at read time: (1) `fp1:` — the same message; (2) the legacy key — a CANDIDATE only, verified
 * against four stored columns, then rewritten; (3) by Message-ID: the own-sent twin arm, and a copy
 * of one sent letter dated apart; (4) new. Any mismatch in step 2 means NEW — the legacy key is forgeable, and the verification tuple
 * refuses the forgery. Cost: one indexed SELECT per genuinely-new message.
 */
async function resolveExisting(
  repo: RepoPort, accountId: string, mailboxId: string, normalized: NormalizedMessage,
  ownAuthored: boolean, ownAddresses: ReadonlySet<string> | undefined, lookupV2: string | null = null,
  storeV2 = false,
  proof?: Pick<Change, "locator" | "internalDate" | "raw" | "structure"> & Pick<PlanDeps, "readIdentitySource" | "proveServerMessageIdentity">,
): Promise<{ key: string; existing: StoredMessage | null; upgrade?: DedupKeyUpgrade }> {
  const { fp: fpKey, prior: priorKey, legacy: legacyKey } = dedupKeysOf(normalized);
  const weakKey = lookupV2 === null ? null : fingerprintV2DedupKey(lookupV2);
  // Planning already tried to read the complete source. A selective copy cannot settle another row.
  if (storeV2 && weakKey !== null) return { key: weakKey, existing: null };
  const keys = [fpKey, weakKey, priorKey, legacyKey].filter((key): key is string => key !== null);
  const found = repo.findByDedupKeys === undefined ? null : await repo.findByDedupKeys(mailboxId, keys);
  const lookup = async (k: string): Promise<StoredMessage | null> =>
    found !== null ? found.get(k) ?? null : repo.findByDedupKey(mailboxId, k);
  const complete = await lookup(fpKey);
  if (complete) return { key: fpKey, existing: complete };

  const candidateV2 = weakKey === null ? null : await lookup(weakKey);
  if (candidateV2 && proof && verifiesLegacyIdentity(candidateV2, normalized)) {
    const old = candidateV2.nativeLocator;
    const current = proof.locator;
    const agreesOnSize = old.rfc822Size === undefined || current.rfc822Size === undefined
      || old.rfc822Size === current.rfc822Size;
    const agreesOnArrival = candidateV2.arrivedAt == null || proof.internalDate === undefined
      || candidateV2.arrivedAt.getTime() === proof.internalDate.getTime();
    if (agreesOnSize && agreesOnArrival) {
      const sameCopy = old.folder === current.folder && old.ref === current.ref
        && epochOfRef(current.ref).known;
      // The old key omits files. Prove the copy by its live provider ID or the complete source.
      const parts = !sameCopy && proof.raw && proof.structure
        ? await repo.listStoredPartIdentity?.(accountId, candidateV2.id) : undefined;
      const digestsMatch = parts && proof.raw && proof.structure
        && matchesUnfetchedSections(proof.raw, proof.structure, parts);
      const serverMatch = sameCopy || digestsMatch ? true : await proof.proveServerMessageIdentity?.(old, current);
      const original = serverMatch == null ? await proof.readIdentitySource?.(old) : null;
      if (serverMatch === true || (original && fpKey === dedupKeysOf(await normalizeMime(original)).fp)) {
        return {
          key: fpKey, existing: candidateV2,
          upgrade: { messageId: candidateV2.id, from: candidateV2.dedupKey, to: fpKey },
        };
      }
    }
  }

  const mid = normalized.canonical.messageIdHeader;
  // Step 1b: the key a row stored before mail-date.ts carries, its Date line read by the runtime.
  const prior = priorKey === null ? null : await lookup(priorKey);
  if (prior) return { key: priorKey!, existing: prior, upgrade: { messageId: prior.id, from: priorKey!, to: fpKey } };

  const candidate = await lookup(legacyKey);
  if (candidate && verifiesLegacyIdentity(candidate, normalized)) {
    return {
      key: legacyKey,
      existing: candidate,
      upgrade: { messageId: candidate.id, from: legacyKey, to: fpKey },
    };
  }

  // Step 3: the own-sent twin — by Message-ID, ONLY for an `ownAuthored` create, and only onto a
  // row that already has a Sent instance. Exchange Online files its own re-rendered copy of every
  // SMTP submission into Sent beside the byte-exact copy the send path APPENDs: both fingerprint
  // lookups miss, and the twin used to ingest as a SECOND row. A Message-ID is the forgeable key
  // the fingerprint replaced: `ownAuthored` (stamped only on creates read out of the mailbox's own
  // Sent folder) vouches for THIS copy, and the Sent instance for the row it joins — an inbound row
  // under the same id is a stranger's. The key returned is still `fpKey`, and NO `upgrade` rides
  // along: rewriting the stored key would repoint the row's identity at whichever copy came last.
  //
  // The second arm: ONE SENT LETTER'S TWO COPIES DATED APART. A send that compiled the delivered
  // copy and the Sent copy in different seconds left two fingerprints that differ only by the Date.
  // A row joins when every other fingerprinted field agrees and the Sent folder vouches for one
  // side: this arrival (`ownAuthored`) or the row (`inSent`). Two INBOX copies never join this way.
  // The Date is the sender's own line, so it admits no copy a forger could not already match.
  const mayBeOwn = ownAddresses === undefined || ownAddresses.has(normalized.from.address.toLowerCase());
  if (mid !== null && isStorableMessageId(mid) && (ownAuthored || mayBeOwn)) {
    const rows = await repo.findByMessageIdHeader(accountId, mailboxId, mid);
    const twin = ownAuthored ? rows.find((c) => c.inSent) : undefined;
    if (twin) return { key: fpKey, existing: twin.row };
    const copy = rows.find((c) => (ownAuthored || c.inSent)
      && sameLetterBesideDate(normalized, { dedupKey: c.row.dedupKey, date: c.date }));
    if (copy) return { key: fpKey, existing: copy.row };
  }

  // Either nothing was stored under the legacy key, or a row was and it is NOT this message. Both
  // are "new", and both are stored under the NEW key — so a forged `mid:` gets its own row rather
  // than joining somebody else's.
  return { key: fpKey, existing: null };
}

/** The three keys {@link resolveExisting} looks a message up by: fingerprint, the pre-mail-date key, legacy. */
export function dedupKeysOf(normalized: NormalizedMessage): { fp: string; prior: string | null; legacy: string } {
  return {
    fp: fingerprintDedupKey(messageFingerprint(normalized)),
    prior: runtimeDedupKey(normalized),
    legacy: legacyDedupKey(normalized.canonical),
  };
}

/** A short preview of the body for the stored snippet. */
function bodySnippet(normalized: NormalizedMessage): string {
  return snippetOfText(normalized.textBody, normalized.htmlBody);
}

/**
 * Whose placement is this — for a READER. `'us'`: THIS install decided; every unpressed mover
 * requires it, and it is the durable record of which install organized — a reader writing it
 * would turn a promotion into a bulk re-filing. `'external'`: the USER placed it, in a folder of
 * their own. `'peer'`: another install of this account placed it, in a folder ohmail organizes —
 * before it existed a reader wrote `'external'` here, and mail behind a decision already made
 * stayed frozen at the gate. Only `rule-retro` (on a press), the gap offer (on a press, after the
 * count) and two releases at the gate (own mail, and the letters of people the person knows) move a
 * `'peer'` row. Decided by the WRITER: only the code that knows it is a reader can tell adoption from
 * a person's drag. The `?? "external"` default is pinned by its own control.
 */
function readerAdoption(arrivalFolder: string): { adoption?: "peer" } {
  return isOrganizedFolder(arrivalFolder) ? { adoption: "peer" } : {};
}

/**
 * The same question for an EXISTING message has a different answer. `readerAttribution` used to
 * answer `'peer'` for the six organized folders, and reading the two seams as one cost a person's
 * own filing: dragging a message out of `ohmail/Reads` back into `INBOX` was recorded as another
 * install's placement, and `rule-retro` moved it back out on the next press — their hand, undone
 * by their own rule. `'peer'` is a CLAIM about who acted, and for held mail there is no evidence
 * — so it is adopted `'external'`, failing safe. Named consequence: a genuine peer move of held
 * mail is also `'external'` and a pressed retro rule will not reach it. {@link readerAdoption} is
 * untouched: a never-held message carries no placement of ours.
 */

/**
 * The gate's correspondent question — the reply arm, the one this path can afford per message:
 * the `wrote` arm is `known` already, taught when the Sent copy was ingested. Asked only for a
 * gate fall-through ({@link evaluateRules}' `screened` with no rule) about a single usable author
 * who did not fail authentication and carries no company claim, and whose mail names at least one
 * message id. `named` says whether a cited copy was written TO that author; either way this message
 * is admitted, and only a named author is taught. A delivery report is no answer: the bounce arm is
 * its door, and it asks for a private copy. The organize decision's walk asks it too.
 *
 * A REPLY IN A CONVERSATION THE PERSON TOOK PART IN (owner, 21 Dec 2026: "he's already in my ohbox and
 * I have a running thread. solve this at the core"): a letter the person wrote counts whenever it was
 * written, and where the reply names none of theirs, the conversation its references join is asked
 * for one naming the author — only for a reply its provider confirmed (`pass`), no list, bulk or
 * automatic mail and no list address, so a forged From or a reply that only looks like one is held.
 */
export async function correspondentAtGate(
  repo: Pick<RepoPort, "isCorrespondent">, accountId: string, msg: NormalizedMessage,
  decision: { source: string; matchedRuleId: string | null; identity?: IdentityFact; unconfirmed?: true }, auth: AuthVerdict,
  known: KnownSenders,
): Promise<{ author: string; evidence: CorrespondentEvidence } | null> {
  // A held identity claim is not an unanswered stranger: a reply citing your Sent copy does not
  // make "PostFinance" at gmail.com PostFinance, and nothing is taught. Nor does it confirm a
  // company's own address its provider and signature left unconfirmed.
  if (decision.source !== "screener" || decision.matchedRuleId !== null || authScreens(auth)
    || decision.identity !== undefined || decision.unconfirmed === true) return null;
  if (isDeliveryReportShape(msg.from.address, (msg.headers["content-type"] ?? []).join(" "))) return null;
  const author = gateAuthor(msg)?.toLowerCase() ?? null;
  if (author === null || known.addresses.has(author)) return null;
  const refs = threadKeyOf(msg.canonical.messageIdHeader, msg.headers).candidates;
  if (refs.length === 0) return null;
  const conversation = auth === "pass" && !known.lists.has(author) && !isListOrBulkMail(msg.headers)
    && autoReplySuppression(msg.headers, msg.from.address) === null;
  const evidence = await repo.isCorrespondent(accountId, author, refs, conversation ? { conversation } : undefined);
  return evidence ? { author, evidence } : null;
}

/**
 * THE GATE'S THREAD ARM (owner, 7 Dec 2026): a reply into a conversation the person accepted into the
 * Ohbox is no first contact. Asked where the reply arm found nothing, or found an answer whose cited
 * copy does not name the author: every refusal of {@link correspondentAtGate} stands (a rule, an
 * identity claim, a hold for want of confirmation, a delivery report), authentication must be the
 * provider's own aligned pass rather than merely no failure, and these refuse too: list or bulk mail,
 * an automatic reply, a list address, and an author the person already has
 * a rule about (a paused one included: a pause is a decision). The conversation is resolved through
 * the cited letters of this account, before this letter's own thread exists; the predicate
 * (`correspondent.ts#acceptedConversations`) asks that it is accepted and that the author is tied to it. What is taught
 * (a contact now, the sender's own rule by the thread-admission pass) is `commitChange`'s.
 */
export async function threadReplyAtGate(
  repo: Pick<RepoPort, "acceptedConversation">, accountId: string, msg: NormalizedMessage,
  decision: { source: string; matchedRuleId: string | null; identity?: IdentityFact; unconfirmed?: true }, auth: AuthVerdict,
  known: KnownSenders, rules: readonly Pick<Rule, "kind" | "match">[],
): Promise<{ author: string; evidence: ThreadAdmissionEvidence } | null> {
  if (repo.acceptedConversation === undefined) return null;
  // A standing admission needs the provider's own aligned pass on the author (DMARC, or a DKIM signature
  // aligned with the From domain): no failure is not enough, and absent evidence leaves the letter held.
  if (decision.source !== "screener" || decision.matchedRuleId !== null || auth !== "pass"
    || decision.identity !== undefined || decision.unconfirmed === true) return null;
  if (billingFilingPolicy({ fromAddress: msg.from.address, fromName: msg.from.name, subject: msg.subject }))
    return null;
  if (isDeliveryReportShape(msg.from.address, (msg.headers["content-type"] ?? []).join(" "))) return null;
  if (isListOrBulkMail(msg.headers) || autoReplySuppression(msg.headers, msg.from.address) !== null) return null;
  const author = gateAuthor(msg)?.toLowerCase() ?? null;
  if (author === null || known.addresses.has(author) || known.lists.has(author)) return null;
  if (rules.some((r) => r.kind === "sender" && ruleMatchKey(r.match) === author)) return null;
  const references = threadKeyOf(msg.canonical.messageIdHeader, msg.headers).candidates;
  if (references.length === 0 && !msg.headers["thread-index"] && !/^[> \t]*(?:from|von):/im.test(msg.textBody.slice(0, 32768))) return null;
  const evidence = await repo.acceptedConversation(accountId, { author, references, reply: msg });
  return evidence ? { author, evidence } : null;
}

/**
 * Is a delivery report's `from` at the account's OWN domain: one of its mailbox addresses', or, for an
 * away reply's report, the domain that reply was minted under (`mintMessageId` takes the mailbox
 * address's) and only for an id the ledger holds? Exchange's MicrosoftExchange… sender at a tenant's
 * domain, an on-premises postmaster, a mailbox behind a gateway the provider map cannot name. Never a
 * shared provider's domain: everybody there shares it.
 */
async function fromOwnDomain(
  repo: RepoPort, accountId: string, from: string, ownAddresses: ReadonlySet<string>, minted: readonly string[],
): Promise<boolean> {
  const domain = domainOf(from);
  if (domain === "" || isSharedProviderDomain(registrableDomain(domain))) return false;
  for (const address of ownAddresses) if (domainOf(address) === domain) return true;
  for (const id of minted) {
    if (domainOf(id) === domain && await repo.isOwnAwayReply(accountId, [id])) return true;
  }
  return false;
}

/**
 * Is a delivery report from the person's own hoster: a daemon role (`mailer-daemon@`, `postmaster@`) at the
 * registrable domain of the mailbox's own outgoing server or of its own address, or at another domain the
 * company owning that one sends from? The person chose that hoster by configuring it, so the hold for want
 * of confirmation never keeps its report of their own letter from them; the reader still says nothing
 * confirmed it. Every other company address is held.
 */
async function fromOwnHostersDaemon(repo: RepoPort, mailboxId: string, from: string): Promise<boolean> {
  const domain = senderDomainOf(from);
  if (domain === "" || !isDaemonAddress(from)) return false;
  const { smtpHost, address } = await repo.mailboxOutgoing(mailboxId);
  return [smtpHost === null ? "" : registrableDomain(smtpHost), address === null ? "" : senderDomainOf(address)]
    .some((own) => companyDomainsOf(own).has(domain));
}

/** The domain of an address or a bracket-free Message-ID, lower-cased, no trailing dot; "" without one. */
function domainOf(value: string): string {
  const at = value.lastIndexOf("@");
  return at < 0 ? "" : value.slice(at + 1).trim().toLowerCase().replace(/\.$/, "");
}

/**
 * Who one of the account's own Sent copies was written to, when it teaches — To, Cc and a Bcc
 * the copy kept, lower-cased. Nothing before the consent point ({@link
 * PlanDeps.correspondenceSince}) and nothing a machine wrote: an out-of-office copy addressed to
 * every stranger who wrote is not the person writing to them. Nor an answer to an invitation or a
 * report ({@link automaticAnswerByHeaders}, or the answer read off the calendar part): a "No" to an
 * invitation a stranger sent is not writing to them, and must not let them past the gate for good.
 */
function sentCopyRecipients(
  msg: NormalizedMessage, internalDate: Date | null, since: Date | undefined,
): string[] {
  const at = internalDate ?? msg.date;
  if (since === undefined || at === null || at.getTime() <= since.getTime()) return [];
  if (autoReplySuppression(msg.headers, msg.from.address) !== null) return [];
  const method = msg.calendar?.invitation?.method;
  if (automaticAnswerByHeaders(msg) || method === "REPLY" || method === "COUNTER" || method === "DECLINECOUNTER") return [];
  const bcc = (msg.headers["bcc"] ?? []).flatMap((line) => line.split(","))
    .map((part) => /<([^<>@\s]+@[^<>\s]+)>/.exec(part)?.[1] ?? part.trim());
  return [...new Set([...msg.to.map((a) => a.address), ...msg.cc.map((a) => a.address), ...bcc]
    .map((a) => a.trim().toLowerCase())
    .filter((a) => ADDRESS_SHAPE.test(a)))];
}

export type { HistoricLetter } from "./ports.js";

/**
 * An older Sent copy as the silent acceptance may read it — never more than the sent-mail review
 * would have offered. Both paths check the same machine-sent headers, out-of-office subject
 * and robot addresses, and apply the same bulk limit. The adapter has already classified the copy as Sent.
 */
function historicLetterOf(msg: NormalizedMessage, internalDate: Date | null): HistoricLetter | null {
  const author = msg.from.address.trim().toLowerCase();
  if (author === "" || hasMachineSentHeaders(msg.headers) || OUT_OF_OFFICE.test(msg.subject)) return null;
  const all = sentCopyRecipients(msg, internalDate, new Date(0));
  if (all.length === 0 || all.length > HISTORIC_LETTER_MAX_RECIPIENTS) return null;
  const recipients = all.filter((a) => !isRobotAddress(a));
  return recipients.length === 0 ? null : { author, recipients, observedInSent: true };
}

/** The same reading of a Sent letter known by its header lines and its parts' types (`MailboxAdapter.recentSentHeads`). */
export async function historicLetterOfHead(head: SentHead): Promise<HistoricLetter | null> {
  const msg = await normalizeMime(head.lines);
  // Our own answer to an invitation names its method on a part, which the header lines never show.
  if (automaticAnswerByHeaders({ headers: msg.headers, attachments: head.parts.map((contentType) => ({ contentType })) })) return null;
  // Whoever asks reads older mail, and a letter without a date was written too.
  return historicLetterOf(msg, msg.date ?? new Date());
}

/**
 * THE LIST ADDRESSES A STORED INBOUND MESSAGE NAMES (mail 0150): its `List-Post`, unless the
 * provider's own report says the message is not its author's, and never one of the account's own
 * addresses (a header anybody writes would make the person's own copies public). Read on every arm
 * alike, held and denied mail included: being a list address only takes consent away.
 */
function listAddressesOf(msg: NormalizedMessage, auth: AuthVerdict, own: ReadonlySet<string> | undefined): readonly string[] {
  return authScreens(auth) ? [] : listPostAddresses(msg.headers).filter((a) => own?.has(a) !== true);
}

/**
 * THE LETTER IN HAND IS ITS OWN LIST EVIDENCE. Its commit records the addresses its `List-Post`
 * names ({@link listAddressesOf}) only after the gate has judged it, so the letter that revealed a
 * list address was judged as a person's. For its own verdict they are list addresses with no brand
 * consented; a recorded row keeps its brands. A copy: the store's map is never written here.
 */
function withListAddresses(known: KnownSenders, named: readonly string[]): KnownSenders {
  const added = named.filter((a) => !known.lists.has(a));
  if (added.length === 0) return known;
  const lists = new Map(known.lists);
  for (const a of added) lists.set(a, new Set<string>());
  return { ...known, lists };
}

/**
 * EACH FILE'S STORED SECTION IS THE SERVER'S: the section of `change.structure` whose decoded
 * bytes hash to the file's sha (`mime-sections.ts`), so a `part_id` is written only for bytes in
 * hand. A file nothing hashes equal to keeps mailparser's id and is logged with the reason — never
 * null, which `fetchPart` reads as section 1. `content_sha256` and the fingerprint never read it.
 */
function assignServerSections(change: Change, normalized: NormalizedMessage, log: Logger | undefined): void {
  if (normalized.attachments.length === 0 || change.raw === undefined) return;
  const uid = Number(change.locator.ref.split(":").pop());
  attachmentSections(change.raw, change.structure, normalized.attachments).forEach((m, i) => {
    const a = normalized.attachments[i]!;
    if (m.matched) a.partId = m.section;
    else log?.info("attachment_section_unmatched", { reason: m.reason, uid, partId: a.partId });
  });
}

/**
 * PHASE 1 — reads + (optional) classifier network call, NO writes and NO transaction.
 * Runs BEFORE the worker opens the persist transaction so the
 * IMAP reads and the Anthropic classify call never sit inside the seq/change_log tx.
 *
 * With no `classifier`/`routing` injected the routing decision is byte-identical to
 * the pre-AI baseline (sensitive → INBOX, else rule destination, else leave in place).
 */
export async function planChange(change: Change, deps: PlanDeps, parsed?: NormalizedMessage): Promise<ChangePlan> {
  const plan = await planFromRaw(change, deps, parsed);
  if (change.oversizeBytes !== undefined && plan.new) plan.new.bodyWithheld = "too_large";
  const invitation = plan.new?.normalized.calendar?.invitation;
  if (plan.new && invitation !== undefined) plan.new.invitation = { ...invitation, own: change.ownAuthored === true };
  return plan;
}

/**
 * A create whose source is EMPTY: no message at all, and never one to store
 * (IMAP-STREAMING-FETCH-TAKES-UNSOLICITED-FLAGS). Parsed, it was a message with no Message-ID, From or
 * Subject that took a letter's place and moved the letter out of INBOX. The adapter reads only rows
 * carrying the source it asked for; this refusal stands behind it. Not deterministic in the bytes —
 * the next read of the UID brings the letter — so the worker retries it as an unclassified fault.
 */
export class EmptySourceError extends Error {
  readonly name = "EmptySourceError";
  constructor(readonly uid: number) {
    super(`the create for UID ${uid} carried an empty source, which is no message`);
  }
}

async function planFromRaw(change: Change, deps: PlanDeps, parsed: NormalizedMessage | undefined): Promise<ChangePlan> {
  if (!change.raw) {
    throw new Error("planChange requires change.raw (a content-bearing 'create')");
  }
  // Before the parse, so nothing is read, classified or written for it.
  if (change.raw.length === 0) {
    const uid = Number(change.locator.ref.split(":").pop());
    deps.log?.warn("ingest_empty_source_refused", { uid });
    throw new EmptySourceError(uid);
  }
  const { repo, accountId, mailboxId, classifier, routing, credits } = deps;
  const trustedAuthservIds = deps.trustedAuthservIds ?? NO_TRUSTED_AUTHSERV_IDS;
  // Resolve the posture ONCE here, at the outermost dep, exactly like `trustedAuthservIds`: NULL /
  // absent config ⇒ the lenient default ⇒ the demotion branch never fires. `evaluateRules` takes
  // the resolved value as REQUIRED so no call site is silently on the wrong side of it.
  const ohboxPolicy: OhboxPolicy = deps.ohboxPolicy ?? DEFAULT_OHBOX_POLICY;

  // Read the files when a selective copy might already exist. The metadata lookup nominates
  // candidates and the full fingerprint decides whether an existing whole row may be joined.
  let normalized = parsed ?? await normalizeMime(change.raw, { log: deps.log });
  if (change.useFingerprintV2 && change.fingerprintV2) {
    const weak = await repo.findByDedupKey(mailboxId, fingerprintV2DedupKey(change.fingerprintV2));
    const mid = normalized.canonical.messageIdHeader;
    const observedMessageId = !weak && deps.readIdentitySource !== undefined && mid !== null && isStorableMessageId(mid)
      && (await repo.findByMessageIdHeader(accountId, mailboxId, mid)).length > 0;
    if (weak || observedMessageId) {
      const complete = await deps.readIdentitySource?.(change.locator);
      if (complete) {
        const { attachments: _estimated, ...original } = change;
        change = { ...original, raw: complete, useFingerprintV2: false };
        normalized = await normalizeMime(complete, { log: deps.log });
      } else if (weak) {
        // A shared Message-ID only suggested a candidate. An occupied fingerprint needs proof.
        throw new EmptySourceError(Number(change.locator.ref.split(":").pop()));
      }
    }
  }
  const lookupV2 = change.fingerprintV2 ?? null;
  const { key, existing: known, upgrade } =
    await resolveExisting(
      repo, accountId, mailboxId, normalized, change.ownAuthored === true, deps.ownAddresses,
      lookupV2, change.useFingerprintV2 === true,
      {
        locator: change.locator,
        ...(change.raw === undefined ? {} : { raw: change.raw }),
        ...(change.structure === undefined ? {} : { structure: change.structure }),
        ...(change.internalDate === undefined ? {} : { internalDate: change.internalDate }),
        ...(deps.readIdentitySource === undefined ? {} : { readIdentitySource: deps.readIdentitySource }),
        ...(deps.proveServerMessageIdentity === undefined ? {} : { proveServerMessageIdentity: deps.proveServerMessageIdentity }),
      },
    );

  const left = known === null ? null : await deps.forgetEmptyPlaces?.(known.id) ?? null;
  const existing = known === null || left === null ? known : { ...known, nativeLocator: left };

  // Correlate against any outstanding move we issued for this message.
  const pendingMoveFolders = new Set<string>();
  if (existing) {
    const fs = await repo.getFolderState(existing.id);
    if (fs && fs.lastSetBy === "us" && fs.desiredFolder !== fs.observedFolder) {
      pendingMoveFolders.add(fs.desiredFolder);
    }
  }

  // The evidence, derived once, from the only two things that can witness a disappearance ({@link
  // MoveEvidence}): a sender can make a locator APPEAR; only the user can make a stored locator
  // DISAPPEAR. `change.type === "move"` is the adapter's `correlateMoves` having paired a
  // vanished known UID with a re-appeared one — computed all along, and `classifyDedup` never
  // read it; this line closes that gap. A vanished PRIMARY instance is the other half, and it is
  // what keeps user-always-wins in the opposite direction: a real user move `correlateMoves`
  // cannot pair still adopts. The read is skipped for a correlated move and for a never-seen
  // message: one indexed EXISTS per re-observation, none on the hot path.
  let evidence: MoveEvidence = { kind: "appearance_only" };
  if (change.type === "move") {
    evidence = { kind: "correlated_move" };
  } else if (existing && await repo.primaryInstanceVanished(existing.id)) {
    evidence = { kind: "verified_absence" };
  }

  const specialFolders = deps.specialFolders ?? (existing !== null && change.junk !== true
    ? await repo.getMailboxSpecialFolders?.(mailboxId) ?? null
    : null);
  // A targeted retry carries the locator and can use the mailbox's resolved Junk folder.
  const mirroredJunk = change.junk === true || change.locator.folder === specialFolders?.junkFolder;
  const knownFolder = existing === null ? null : canonicalDestination(existing.nativeLocator.folder);
  const sentFolder = knownFolder !== null && knownFolder !== "INBOX" && !isSentFolderPath(knownFolder)
    && change.ownAuthored !== true && canonicalDestination(change.locator.folder) === "INBOX"
    ? specialFolders?.sentFolder ?? null
    : null;
  let outcome = classifyDedup({ change, dedupKey: key, existing, pendingMoveFolders, evidence, sentFolder });
  /* A LETTER MARKED DELETED BECAUSE ITS LAST PLACE WAS GONE, AND MET AGAIN: it was moved here. In every
     other folder the evidence above says so; Sent and Junk only note a second place, which would leave
     a letter that lies on the server deleted for good. The person's own delete is no such mark. */
  const metAgain = existing?.deletedAt !== undefined && evidence.kind === "verified_absence"
    && (outcome.kind === "own_copy" || mirroredJunk || nameRoleOf(change.locator.folder) === "junk")
    && (await repo.goneWithoutPress?.(existing.id)) === true;
  if (metAgain && outcome.kind === "own_copy") outcome = { kind: "external_move", existing: outcome.existing };

  if (outcome.kind === "new") {
    if (change.attachments !== undefined) {
      normalized.attachments = change.attachments;
      normalized.hasAttachments = countRealFiles(change.attachments) > 0;
    }
    assignServerSections(change, normalized, deps.log);
    const sensitivity = classifySensitivity(normalized);
    const arrivalLocator = change.locator;

    // The provider's own report about the claimed author, read once, HERE — invoked on the path
    // that ROUTES. It used to be an `"unauthenticated"` literal, so a forged `From` naming an
    // allowed sender was promoted normally even when `Authentication-Results` said `dkim=fail`.
    // The asymmetry, restated where it can be broken: `evaluateRules` reads `"fail"` to send a
    // message DOWN, and a person's consent is honoured without `pass`. The one exception is an
    // inferred admission of a company's own address: `ownedUnconfirmed` below holds it unless this
    // says `pass`. Where the header says nothing ohmail believes (`"unavailable"`), the sender's own
    // signature may say `pass` ({@link signatureVerdict}, never for own mail). Above the `ownAuthored`
    // return: both plans need it. `normalized.headers`, not `change.raw`: the same map the row
    // stores, so re-evaluation passes parse the SAME input.
    const headerVerdict = authVerdictFromHeaders(normalized.headers, normalized.from.address, trustedAuthservIds);
    const ruled = headerVerdict === "unavailable" && deps.signatures != null
      && await junkLiftPlace(change, normalized, deps, "pass") !== null;
    const authVerdict = await signatureVerdict(change, normalized, deps, headerVerdict, ruled);
    const needsActionSignature = needsActionSignatureOf(change, normalized, deps, authVerdict);
    const signed = needsActionSignature === undefined ? {} : { needsActionSignature };

    // Mail the user WROTE leaves the pipeline here. Everything below is written for INBOUND mail
    // and answers destructively for outbound: the Screener would queue every message the user
    // ever wrote for consent (their FROM is not in `contacts`); the Reads/Receipts heuristics key
    // on headers a reply echoes; the sensitive short-circuit would lift a message out of Sent
    // over a forwarded login code; and with `desired` already decided the AI branch cannot fire —
    // a message the user wrote must not cost an AI action. Above the `listRules`/`knownSenders`
    // reads on cost: two round trips per sent message, discarded. `desired === arrival` is
    // organize-in-place for outbound — ohmail does not file your Sent folder. `seen: true`
    // regardless of the server: nothing the user wrote is new to them, and a client that appends
    // to Sent without `\Seen` would put their own outbox into the unread count.
    if (change.ownAuthored) {
      const learn = sentCopyRecipients(normalized, change.internalDate ?? null, deps.correspondenceSince);
      // Older than the consent point: the same people, offered to the store's own rule for history.
      const historic = learn.length === 0 && deps.correspondenceSince !== undefined
        ? historicLetterOf(normalized, change.internalDate ?? null) : null;
      return {
        outcome: "new",
        new: {
          normalized,
          dedupKey: key,
          sensitivity,
          arrivalLocator,
          desired: arrivalLocator.folder,
          snippet: bodySnippet(normalized),
          arrivedAt: change.internalDate ?? null,
          seen: true,
          // Recorded, and routing-inert by construction: this branch reaches no `evaluateRules`
          // call at all, so the user's own Sent mail cannot be demoted by its own provider's
          // report no matter what that report says.
          authVerdict,
          senderCheck: null,
          // Outbound: a list address is what a list says it posts as, never what the person wrote to.
          listAddresses: [],
          ...(learn.length > 0 ? { learnCorrespondents: learn } : {}),
          ...(historic !== null ? { learnHistoricCorrespondents: historic } : {}),
        },
      };
    }

    // THE IDENTITY FACT, read once, HERE: below the Sent return and above the reader and passive
    // returns, so every plan that stores an inbound message stores the fact, and the gate below is
    // handed the same value the row records (but for the organisation's own report, which is no
    // claim: the bounce arm's). Pure: name, local part and the subject's lead-in.
    const senderCheck = claimedIdentity({
      fromName: normalized.from.name, fromAddress: normalized.from.address, subject: normalized.subject,
    }) ?? null;
    // And the list addresses it names, in the same place for the same reason (mail 0150): the gate
    // below reads them as list addresses for this letter too ({@link withListAddresses}).
    const listAddresses = listAddressesOf(normalized, authVerdict, deps.ownAddresses);

    // Mail the customer FILED THEMSELVES leaves the pipeline here too. `Change.passive` means the
    // adapter read this out of a folder the customer made; the reasoning is the `ownAuthored`
    // block with one word changed — this mail has already been organized, by the person whose
    // mailbox it is. The Screener applied to fifteen years of filing is a bulk move of an archive
    // into a consent queue whose question is answered; an archived newsletter must not be lifted
    // into ohmail's folder; an old password reset must not surface in today's Ohbox; and the AI
    // branch cannot fire — backfilling an archive must not spend an AI action. `seen` is the
    // SERVER's flag: filed mail may well be unread, and claiming otherwise would mark a whole
    // archive read in their other clients. `desired === arrival` is the never-reorganized
    // statement; the row lands `'external'`, keeping every retro pass out.
    /**
     * A reader ADOPTS. It does not decide. This arm sits with `change.passive` because it is the
     * SAME plan — arrival folder kept, `'external'`, no decision recorded — and above the
     * `listRules`/`knownSenders` reads for a stronger reason than cost: a reader must not merely
     * discard the gate's verdict, it must never COMPUTE one. `sensitivity` IS still computed,
     * deliberately: pure, local, landing on the message row for the reader and forwarding policy. What it
     * may NOT do is force `INBOX`: that is a MOVE. `seen` is the SERVER's flag: a reader claiming
     * mail unread would mark somebody's archive unread in every other client.
     */
    if (deps.readerMode === true && !mirroredJunk) {
      return {
        outcome: "new",
        new: {
          normalized,
          dedupKey: key,
          sensitivity,
          arrivalLocator,
          desired: arrivalLocator.folder,
          snippet: bodySnippet(normalized),
          arrivedAt: change.internalDate ?? null,
          seen: change.seen ?? false,
          authVerdict,
          ...signed,
          senderCheck,
          listAddresses,
          passive: true,
          ...readerAdoption(arrivalLocator.folder),
        },
      };
    }

    const place = mirroredJunk ? await junkLiftPlace(change, normalized, deps, authVerdict) : null;
    if (mirroredJunk || change.passive) {
      const desired = place ?? (mirroredJunk ? "ohmail/Quarantine" : arrivalLocator.folder);
      return {
        outcome: "new",
        new: {
          normalized,
          dedupKey: key,
          sensitivity,
          arrivalLocator,
          desired,
          ...(mirroredJunk && place === null ? { satisfiedBy: arrivalLocator.folder } : {}),
          snippet: bodySnippet(normalized),
          arrivedAt: change.internalDate ?? null,
          seen: change.seen ?? false,
          authVerdict,
          ...signed,
          senderCheck,
          listAddresses,
          ...(place === null ? { passive: true } : {}),
        },
      };
    }

    const rules = await repo.listRules(accountId);
    const known = withListAddresses(await repo.knownSenders(accountId), listAddresses);
    const ownAddresses = deps.ownAddresses ?? await repo.ownAddresses(accountId);
    // An arrival door's fact (`EvaluateRulesInput.ownedUnconfirmed`): a company's own address that
    // neither its provider nor its signature confirmed, on a letter young enough to be checked. An
    // oversize letter, a spent lookup budget and a composition with no check still hold.
    const ownedUnconfirmed = ownedBrand(normalized.from.address) !== undefined && authVerdict !== "pass"
      && signatureCheckableAge(change.internalDate, deps.signatures?.now() ?? new Date());
    let decision = evaluateRules({
      msg: normalized, rules, knownSenders: known, auth: authVerdict, ohboxPolicy, ownAddresses,
      identity: senderCheck, ownedUnconfirmed,
    });
    const share = shareVerdict(normalized.from.address, normalized.from.name, normalized.subject,
      normalized.headers["reply-to"], trustedAuthResults(normalized.headers, trustedAuthservIds), () => bodySnippet(normalized));
    const claimed = normalized.from.address.trim().toLowerCase();
    // Only a stranger at the gate can be demoted. A service address's own rule never admits a relay.
    const forgedShare = share.forged && decision.source === "screener" &&
      !known.addresses.has(claimed) && !known.lists.has(claimed) &&
      !rules.some(rule => rule.enabled && rule.effect === "allow" && namesAuthor(rule, claimed)) &&
      ![...ownAddresses].some(own => domainOf(own) === domainOf(claimed)) &&
      !await repo.hasWrittenTo?.(accountId, claimed);
    if (forgedShare) {
      decision = { destination: "ohmail/Quarantine", matchedRuleId: null, source: "screener", unconfirmed: true };
    } else if (decision.source === "screener" && decision.unconfirmed && !decision.identity &&
        authVerdict === "pass" && gateAuthor(normalized)) {
      const sharer = share.google;
      if (sharer && !known.lists.has(sharer) && ![...ownAddresses].some(own => domainOf(own) === domainOf(sharer))
          && await repo.hasWrittenTo?.(accountId, sharer)) {
        decision = { destination: "INBOX", matchedRuleId: null, source: "unclear" };
      }
      const pair = share.pair;
      const learned = pair && rules.find(r => r.kind === "share" && r.enabled && r.match === pair.match &&
        r.destination === "INBOX" && !r.byOhmail);
      if (learned) decision = { destination: "INBOX", matchedRuleId: learned.id, source: "rule" };
    }
    const billingFiling = billingFilingPolicy({
      fromAddress: normalized.from.address, fromName: normalized.from.name, subject: normalized.subject,
    });
    const billingReview = billingFiling !== undefined;
    /* A CORRESPONDENT IS NEVER FIRST CONTACT. Asked only where the gate would hold for want of a
       known author — a rule, a standing denial and a failed authentication all stand — and
       before any AI question, which a correspondent's mail never reaches: the gate re-runs with
       the author known, so rules and the header heuristic still place it. */
    const answered = await correspondentAtGate(repo, accountId, normalized, decision, authVerdict, known);
    /* A REPLY INTO A CONVERSATION THE PERSON ACCEPTED is no first contact either (owner, 7 Dec 2026),
       asked where the reply arm found nothing or would admit this letter alone: only a previously named
       participant gets a standing admission. */
    const threadReply = answered === null || !answered.evidence.named
      ? await threadReplyAtGate(repo, accountId, normalized, decision, authVerdict, known, rules)
      : null;
    const correspondent = threadReply === null && (!billingReview || answered?.evidence.named) ? answered : null;
    const admittedAuthor = correspondent?.author ?? threadReply?.author ?? null;
    if (admittedAuthor !== null) {
      // Known for this message. `inferred` cannot change this re-run: a claim never reaches it (refused
      // above), and only `addressLevelConsent` reads it. What is taught is `commitChange`'s, by `named`.
      decision = evaluateRules({
        msg: normalized, rules,
        knownSenders: {
          addresses: new Set([...known.addresses, admittedAuthor]),
          inferred: known.inferred,
          lists: known.lists,
        },
        auth: authVerdict, ohboxPolicy, ownAddresses, identity: senderCheck, ownedUnconfirmed,
      });
    }

    // Sensitivity refines placement. It never establishes consent. The old `sensitivity.sensitive
    // ? "INBOX"` ternary is the defect `rules.ts#headerHeuristic` names: a sender-chosen signal
    // may refine where consented mail lands, never carry a stranger past the gate — `Subject:
    // your verification code` was a remote defeat of the consent boundary. The subordination is
    // `effectForDestination`: a `deny` verdict also covers an explicit user rule, so a
    // QUARANTINED sender cannot free themselves with an OTP-shaped body. `allow` and `unclear`
    // still yield INBOX for sensitive mail. The bounce arm: a quoted Message-ID that is one of the
    // account's own post-consent Sent copies (any other row's id was chosen by its author). It may
    // pass the GATE, never overrule the USER (a rule id stands), and never carries a failed
    // authentication, nor a brand claim other than its own provider's or organisation's, past it, nor a
    // company's own address nothing confirmed but for the daemon of the person's own hoster.
    const dsn = dsnVerdict(normalized, change.raw!);
    let ownBounce = false;
    let citedOwnCopy: string | null = null;
    /**
     * A bounce for an away reply is not the reader's mail at all. This is our own bounce, and
     * nobody composed the failed message — the responder did, and it already records the dead
     * address on `away_sender_state.undeliverable_at`. So the one delivery report the product
     * acted on by itself was the one it put in somebody's Ohbox, once per throttle interval for a
     * whole trip. `isOwnAwayReply` and not the quoted `Auto-Submitted` header, which is a string
     * its sender writes — routing on it would let a stranger lift their mail out of the Screener.
     * The minted id is a uuid THIS account generated, the same join
     * `markUndeliverableFromBounces` uses.
     */
    let awayReplyBounce = false;
    if (dsn) {
      awayReplyBounce = dsn.originalMessageIds.length > 0
        && await repo.isOwnAwayReply(accountId, dsn.originalMessageIds);
      if (!awayReplyBounce && dsn.originalMessageIds.length > 0) {
        citedOwnCopy = await repo.citesOwnWriting(accountId, dsn.originalMessageIds);
      }
      ownBounce = awayReplyBounce || citedOwnCopy !== null;
    }

    const deniedByConsent =
      decision.destination !== null && effectForDestination(decision.destination) === "deny";
    /* Lifts nothing the provider's report failed and no claim to somebody else's brand. The mailbox's
       own provider writes its reports under its own name ("Microsoft Outlook" at outlook.com or at a
       tenant's MicrosoftExchange… address): that is its report, not a claim. So does the account's own
       organisation's mail system, under such a name at its own domain, however the mailbox is reached;
       any other company's name there stays a claim, which anybody holding one of the ids can forge. */
    const ownProvidersReport = decision.identity !== undefined
      && decision.identity.brand === providerBrand(trustedAuthservIds);
    const ownOrganisationReport = ownBounce && !authScreens(authVerdict)
      && decision.identity !== undefined && isProviderBrand(decision.identity.brand)
      && await fromOwnDomain(
        repo, accountId, normalized.from.address, ownAddresses, awayReplyBounce ? dsn!.originalMessageIds : [],
      );
    /* Nor a company's own address the gate holds for want of confirmation (the reply arm's refusal too),
       but for the daemon of the person's own hoster: their report of the person's letter reaches them. */
    const hostersReport = ownBounce && decision.unconfirmed === true
      && await fromOwnHostersDaemon(repo, mailboxId, normalized.from.address);
    const liftable = !forgedShare && !authScreens(authVerdict) && (decision.unconfirmed !== true || hostersReport)
      && (decision.identity === undefined || ownProvidersReport || ownOrganisationReport);
    /** A corroborated bounce the account has expressed no opinion about. */
    const admitBounce = ownBounce && decision.matchedRuleId === null
      && (!deniedByConsent || decision.source === "screener") && liftable;
    /**
     * The responder's own bounce, filed to `ohmail/Receipts` — kept, findable, out of the way.
     *
     * Subordinate to the USER's decision on exactly the terms `admitBounce` is, and for the same
     * reason: a daemon somebody quarantined must not be re-filed by us, in either direction.
     */
    const fileBounceAsReceipt = awayReplyBounce && decision.matchedRuleId === null
      && (!deniedByConsent || decision.source === "screener") && liftable;

    /**
     * The gate does not reach back past the screening baseline. Three refusals to over-reach: a
     * cutoff was resolved at all; the verdict is the GATE's own — a `rule` verdict is never
     * subordinated; and the message did not FAIL authentication — `evaluateRules` returns the
     * same `screener` verdict for "nobody ruled" and "failed auth", and only the first is a
     * backlog question: without this term, `Date: 2019` plus a failed DKIM would be a way past
     * the gate; read off `authVerdict`. `\Seen` is not consulted. THE SERVER CLOCK ONLY — `??
     * normalized.date` stood here and a security review flagged it: the header is sender-written.
     * No INTERNALDATE means NOT old means the gate — fail-closed, the accepted cost.
     */
    const arrivedAt = change.internalDate ?? null;
    /* Read off `screenerAdmits` rather than spelled here: `sensitive-rescreen.ts` writes holds
       too and had no cutoff at all, and a cutoff enforced at one of two doors is not a cutoff. */
    const preBaselineBacklog = !screenerAdmits({
      arrivedAt, cutoff: deps.screeningCutoff, source: decision.source,
      authFailed: authScreens(authVerdict),
    });

    /* ── THE GATE DEFERS TO THE MAILBOX'S TRAVELLING DECISIONS WHILE THEY AWAIT THEIR ANSWER ──
     *
     * See {@link PlanDeps.importHold} (TAKEOVER-RESCREEN). The baseline block's two refusals, for
     * its reasons: a `rule` verdict stands, and an auth-fail demotion is not excused. The third
     * term scopes the hold to the document's opinion: only mail it would KEEP where it is holds
     * its folder, and everything else is screened now, because nothing re-files an adopted row
     * once the question closes. No date term: the window is bounded by the user's answer.
     */
    const heldForImport = deps.importHold !== undefined
      && decision.source === "screener"
      && !authScreens(authVerdict)
      && documentKeeps(
        deps.importHold, normalized, authVerdict, ohboxPolicy, change.locator.folder, ownAddresses, senderCheck, known.lists,
        ownedUnconfirmed,
      );

    /* AHEAD OF `sensitive`, which is the one ordering choice here worth stating. A sensitivity
       reading is a heuristic over text; this is a lookup that says what the failed message WAS.
       And the text it would be reading is the user's own out-of-office message, so a code-shaped
       false positive in it costs nothing to file as a receipt. */
    /* THE PERSON'S OWN RULE OUTRANKS THE SENSITIVITY LIFT: a sender they filed by hand (a manual or
       migrated allow rule, or one their own Screener decision promoted) files there, codes
       included, as the retro walk files it. Every other answer (header, policy, the AI, the gate,
       a rule ohmail inferred) keeps the lift to INBOX. */
    const authoredRule = decision.source === "rule" && decision.destination !== null && !deniedByConsent
      ? rules.find((r) => r.id === decision.matchedRuleId)
      : undefined;
    const authored = authoredRule !== undefined
      && (authoredRule.provenance === "manual" || authoredRule.provenance === "migrated"
        || (authoredRule.provenance === "promoted" && authoredRule.personDecided === true));
    let desired: string = fileBounceAsReceipt
      ? "ohmail/Receipts"
      : (sensitivity.sensitive && !deniedByConsent && !authored) || admitBounce
        ? "INBOX"
        : preBaselineBacklog || heldForImport
          ? change.locator.folder
          : decision.destination ?? change.locator.folder;
    // A new letter somebody else filed into a pile stays there; only the gate and a denial still move it.
    const filedOnArrival = isFiledPile(change.locator.folder) && decision.source !== "screener"
      && !deniedByConsent && !authScreens(authVerdict) && !fileBounceAsReceipt;
    if (filedOnArrival) desired = change.locator.folder;

    // An unsolicited bulk appeal can file this letter. It never teaches a rule about its sender.
    const author = gateAuthor(normalized)?.toLowerCase();
    if (desired === SCREENER_HOLD && decision.source === "screener" && !decision.identity &&
      !decision.unconfirmed && !billingReview && !sensitivity.sensitive && !sensitivity.flags.no_ai &&
      !normalized.calendar && !preBaselineBacklog && !heldForImport && !change.exchangeHistory &&
      change.seen !== true && arrivalLocator.folder === "INBOX" && author &&
      !ownAddresses.has(author) && !known.addresses.has(author) && !known.lists.has(author) &&
      !rules.some((rule) => namesAuthor(rule, author)) &&
      repo.hasCampaignSenderHistory && campaignMail({
        fromAddress: author, subject: normalized.subject, text: normalized.textBody,
        headers: classifierHeaderFacts(normalized.headers, normalized.hasAttachments),
      }) === "appeal" &&
      ![...ownAddresses].some((own) => customMailDomain(own) && customMailDomain(own) === customMailDomain(author)) &&
      !(await repo.hasCampaignSenderHistory(accountId, author))) {
      desired = "ohmail/Quarantine";
    }

    let ai: AiPlan | undefined;
    // The identity of ONE classification of THIS mail — the mailbox and the hashed dedup key,
    // which is what makes a reprocess of the same mail the same work. It is the BARE key: whoever
    // answers composes the ledger source from it, and a key that already carries a namespace is
    // refused there rather than doubled (see `sourceFor`). Computing it writes nothing — only the
    // spend below can move money — so it is safe to build before the gate runs.
    const attemptKey = classifyAttemptKey(mailboxId, key);
    const consent = deps.readModelConsent ? modelConsentGate(deps.readModelConsent) : undefined;
    let charge: SpendOutcome | undefined;
    if (
      classifier &&
      routing &&
      // Old imports still take the rules and authentication path above. Only the optional model
      // is skipped, and only when both the history scan and the server's receive time agree.
      !(change.exchangeHistory && arrivedAt !== null && deps.screeningCutoff !== undefined
        && arrivedAt.getTime() < deps.screeningCutoff.getTime()) &&
      admittedAuthor === null &&
      !filedOnArrival &&
      // The unclear residue BY NAME: `own` also carries no destination and is never a question.
      decision.source === "unclear" &&
      decision.destination == null &&
      // `{ mailboxId }` ONLY. This used to pass `dedupKey: key`, and `key` is
      // `mid:${messageIdHeader}` — the raw Message-ID, chosen by the sending server, carrying the
      // sender's domain and, routinely for ESPs, the recipient's address. The metering ledger is
      // APPEND-ONLY with no delete path, so every classification wrote a correspondent into a
      // table that cannot be rewritten, and closing the admin render path removed nothing from
      // disk or backups. Nothing needed it: the spend identity is `attemptKey`, which sha256s the
      // key already. `aiSpendPermitted` reads the six-verdict answer for this path: proceed on
      // `ok` and `duplicate` (already paid), skip on everything else — including `inflight`,
      // where another caller is running the model for this exact mail right now.
      (!consent || await consent.allowed()) &&
      (credits == null || aiSpendPermitted(
        charge = await credits.spend(accountId, "classify_ingest", attemptKey, { mailboxId })))
    ) {
      let result: ClassifierResult | undefined;
      try {
        await consent?.beforeDispatch();
        // Keep line breaks and enough following text to detect a code crossing the preview cutoff.
        const previewSource = normalized.textBody.trimStart()
          .replace(/\s+/g, gap => /[\r\n]/.test(gap) ? "\n" : " ").slice(0, 400);
        const question = redactAiMail({
          subject: normalized.subject,
          snippet: previewSource,
        }, { fromName: normalized.from.name, body: normalized.textBody });
        const input = {
          ...question,
          from: normalized.from,
          snippet: question.snippet.trim().slice(0, MESSAGE_PREVIEW_LIMIT),
          foldSnippet: true,
          headersDigest: classifierHeaderDigest(classifierHeaderFacts(normalized.headers, normalized.hasAttachments)),
          fewShot: [],
          // The account's own words, into the USER turn only. Absent ⇒ omitted. It sharpens what
          // the model proposes on this unclear residue; it never itself moves the message.
          ohboxBar: deps.ohboxBar,
        };
        result = await classifier.classify(input, {
          ingestAttemptKey: attemptKey,
          ...(consent ? { beforeDispatch: consent.beforeDispatch } : {}),
        });
      } catch (err) {
        // Rethrow, deliberately, and do NOT refund — two decisions. The rethrow: a classifier
        // FAULT, not out-of-credits. Degrading would file by rules and never look again, making a
        // transient outage permanent mis-routing; aborting leaves the message un-ingested and the
        // cursor unadvanced, so the next pass re-plans this mail. The absent refund: that retry
        // is FREE — `attemptKey` is on record and the gate answers `duplicate → proceed` for an
        // open attempt — so the charge is honoured by the retry, and refunding as well would
        // re-classify an entire backlog free through an outage. The call sites where the retry is
        // NOT guaranteed — the drafting request (a human may give up) and the proposal cron (a
        // new period bucket) — do refund, re-opening the work for a fresh charge.

        // A DECLINE IS NOT A FAULT, and it is not rethrown: a refusal or a cut-off answer speaks
        // for this one message, so it is routed exactly as with AI off — `ai` stays unset and
        // `desired` is the rules' answer. Rethrown, it stalled the mailbox behind the message
        // (the retry draws the same decline), so new mail and read state stopped behind it. The
        // charge comes back where it was metered: the worker's circuit, which owns the open charge.
        if (err instanceof ModelConsentWithdrawn) {
          if (credits?.release) {
            try {
              if (charge?.verdict === "ok") {
                await reverseCharge({ release: credits.release.bind(credits) }, deps.consentRefunds, {
                  accountId, action: "classify_ingest", attemptKey, attempt: charge.attempt,
                  reason: "drafter_failed", meta: { mailboxId },
                }, (fact) => deps.log?.warn("classifier_consent_refund", { mailboxId, fact: fact.fact }));
              } else if (charge?.verdict === "duplicate") {
                await credits.release(accountId, { action: "classify_ingest", attemptKey, refund: false, meta: { mailboxId } });
              }
            } catch {
              deps.log?.warn("classifier_consent_refund_failed", { mailboxId });
            }
          }
        } else if (!(err instanceof ModelDeclinedError)) throw err;
      }
      if (result) {
        const patternKey = `sender:${normalized.from.address}→${result.destination}`;
        const graduated = await routing.isGraduated(accountId, patternKey, "route");
        const canFile = (canonicalDestination(result.destination) !== "ohmail/Quarantine"
          || automaticQuarantineAdmits(authVerdict, senderCheck, normalized.subject))
          && billingFiling !== "advisory";
        const autoApplied = canFile && !sensitivity.flags.no_ai && graduated && result.confidence >= AUTO_APPLY_CONFIDENCE_BAR;
        const review = !autoApplied && canFile && !sensitivity.sensitive && !sensitivity.flags.no_ai && screenerAdmits({
          arrivedAt, cutoff: deps.screeningCutoff, source: "screener", authFailed: authScreens(authVerdict),
        });
        if (autoApplied) desired = result.destination;
        else if (review) desired = SCREENER_HOLD;
        ai = { result, patternKey, graduated, autoApplied, review };
      }
    }

    return {
      outcome: "new",
      new: {
        normalized,
        dedupKey: key,
        sensitivity,
        arrivalLocator,
        desired,
        snippet: bodySnippet(normalized),
        // `?? false` and not `?? true`: an adapter that cannot report flags (the fallback path
        // has no prior flags to diff against) must not be able to assert that mail IS read.
        // Unknown degrades to unread, which is the recoverable direction — a real \Seen arrives
        // as an inbound flag change and converges.
        seen: change.seen ?? false,
        // The gate's cutoff variable above, persisted: one reading of `change.internalDate`
        // routes AND stamps, so the row and the routing cannot disagree about arrival.
        arrivedAt,
        // The SAME value `evaluateRules` was handed above. Carrying it rather than recomputing
        // at commit is what makes "the verdict on the row is the verdict that routed" a
        // property of the code and not of two call sites staying in step.
        authVerdict,
        ...signed,
        senderCheck: ownOrganisationReport ? null : senderCheck,
        listAddresses,
        // Only where the hold placed it: a backlog or an import hold that kept the folder marks nothing.
        ...(decision.unconfirmed === true && canonicalDestination(desired) === "ohmail/Screener"
          ? { unconfirmedHold: true as const } : {}),
        // A placement adopted under the import hold — mail the travelling document admits — is the
        // standing state of the user's mailbox, not this organizer's decision: `passive` commits
        // `'external'`, out of every retro pass's reach once the import lands. Only where the hold
        // decided: `desired` must equal the arrival folder (a sensitive or bounce lift to INBOX is a
        // real move, and `reconcileFolders` skips `external` rows), and never for `admitBounce` — a
        // corroborated DSN is this organizer's decision even in place.
        ...(heldForImport && !admitBounce && desired === change.locator.folder ? { passive: true } : {}),
        ...(filedOnArrival ? { passive: true, filedOnArrival: true } : {}),
        /* `fileBounceAsReceipt` AGAIN, READ ONCE: it decides where the report goes AND that the
           address it was sent to is dead, because those are one fact. ABSENT unless the report is
           ours — an empty array would be a third state meaning the same as absent, and it cannot
           arise: the predicate requires `isOwnAwayReply`, which requires at least one id. */
        ...(fileBounceAsReceipt ? { awayBounceOf: dsn!.originalMessageIds } : {}),
        // A gate hold the bounce arm lifted, and only that: recorded by the commit.
        ...(admitBounce && citedOwnCopy !== null && decision.source === "screener" && desired === "INBOX"
          ? { bounceAdmission: { header: citedOwnCopy } } : {}),
        ...(correspondent !== null ? { correspondentAdmission: correspondent.evidence } : {}),
        ...(threadReply !== null ? { threadAdmission: threadReply.evidence } : {}),
        ...(threadReply === null && authoredRule?.admittedThreadId && desired === "INBOX" && !filedOnArrival
          ? { ruleAdmission: { ruleId: authoredRule.id, threadId: authoredRule.admittedThreadId } } : {}),
        ai,
      },
    };
  }

  // Existing message: never re-ingest. `upgrade` rides along on every one of these shapes — a
  // verified legacy row's key is rewritten whatever the outcome turns out to be.
  const existingMsg = outcome.existing;
  // Mail 0164: any arrival of a letter marked missing on the server is a copy seen again.
  const clears = existingMsg.serverMissing === true ? { clearsServerMissing: existingMsg.id } : {};
  const providerJunkArrival = mirroredJunk || nameRoleOf(change.locator.folder) === "junk";

  // A person-deleted row remains a tombstone when the provider re-presents its old bytes in Junk.
  // Record that physical copy through the existing own-copy path, without clearing the tombstone
  // or touching placement. Other folders use the normal re-appearance path below, which restores
  // a row the reaper marked deleted after its last watched copy disappeared.
  if (providerJunkArrival && existingMsg.deletedAt !== undefined && !metAgain) {
    return {
      outcome: "own_copy",
      ownCopy: { messageId: existingMsg.id, arrivalLocator: change.locator },
      ...(upgrade ? { upgrade } : {}),
      ...clears,
    };
  }

  // The Sent twin of mail we already hold. No placement decision and no delta — see
  // `classifyDedup`'s `own_copy` note for the self-CC case this exists to stop. It DOES record its
  // physical instance now, which is what stops the locator being re-fetched every cycle on a
  // folder with no watermark.
  if (outcome.kind === "own_copy") {
    return {
      outcome: "own_copy",
      ownCopy: { messageId: existingMsg.id, arrivalLocator: change.locator },
      ...(upgrade ? { upgrade } : {}),
      ...clears,
    };
  }

  const state: FolderStateRow =
    (await repo.getFolderState(existingMsg.id)) ?? {
      desiredFolder: change.locator.folder,
      observedFolder: change.locator.folder,
      lastSetBy: "us",
    };

  // Provider Junk is the physical realization of ohmail Spam. A known live message arriving
  // there changes the logical placement, while the raw provider path remains the observation.
  // This is a mirror completion, not a user filing and not a raw-folder desire.
  const pendingUserMove = providerJunkArrival && state.lastSetBy === "us"
    && state.desiredFolder !== state.observedFolder
    && canonicalDestination(state.desiredFolder) !== "ohmail/Quarantine";
  const junkMoveEvidence = evidence.kind === "correlated_move" || evidence.kind === "verified_absence";
  if (providerJunkArrival && junkMoveEvidence && outcome.kind !== "own_move" && !pendingUserMove) {
    return {
      outcome: "external_move",
      existing: {
        kind: "external_move",
        messageId: existingMsg.id,
        arrivalLocator: change.locator,
        storedLocator: existingMsg.nativeLocator,
        ownAuthored: change.ownAuthored === true,
        state,
        action: { type: "none" },
        junkMirror: true,
        ...(metAgain ? {
          body: { text: normalized.textBody, html: prepareHtmlForStorage(normalized.htmlBody), headers: normalized.headers },
        } : {}),
      },
      ...(upgrade ? { upgrade } : {}),
      ...clears,
    };
  }

  // The INBOX copy of a letter the row holds as its Sent copy — before the reconciler, like the
  // copy below: the server already holds it where it goes, so nothing is left to move.
  if (outcome.kind === "received_copy") {
    const auth = authVerdictFromHeaders(normalized.headers, normalized.from.address, trustedAuthservIds);
    return {
      outcome: "received_copy",
      receivedCopy: {
        messageId: existingMsg.id, arrivalLocator: change.locator, storedLocator: existingMsg.nativeLocator,
        // `?? false` for the new-message reason: unknown degrades to unread, the recoverable side.
        seen: change.seen ?? false, state, listAddresses: listAddressesOf(normalized, auth, deps.ownAddresses),
      },
      ...(upgrade ? { upgrade } : {}),
      ...clears,
    };
  }

  // ── A SECOND DELIVERY IS NOT A DECISION. IT NEVER REACHES `reconcile` ──────────────────────
  //
  // `external_copy` returns BEFORE the reconciler, and that is belt and braces on purpose:
  // `reconcile` already refuses to adopt without evidence, and this path has none, so it would
  // answer `move` — an attempt to drag the copy back to `desired_folder`, which is a network write
  // against a locator the user never asked us to touch. Returning here means the observable effect
  // of a forged delivery is exactly: one instance row, one `conflict` flag, nothing else.
  if (outcome.kind === "external_copy") {
    return {
      outcome: "external_copy",
      externalCopy: { messageId: existingMsg.id, arrivalLocator: change.locator, state },
      ...(upgrade ? { upgrade } : {}),
      ...clears,
    };
  }

  // Our move's copy appeared. That is not the same as our move having LANDED. `classifyDedup`
  // answers `own_move` from the folder alone, rightly; what the folder cannot say is whether the
  // SOURCE went — completion is source absence. The two shapes separate here:
  // `correlated_move`/`verified_absence` — real completions, the field stays absent;
  // `appearance_only` — both copies exist on the server right now. The move stays PENDING: the
  // source's only remover is a retry of this very move, so converging here makes the duplicate
  // permanent. Safe now because the move is idempotent (the destination pre-check); without it a
  // retry copies again every cycle. NEVER for a reader: a demoted organizer's rows survive, so
  // `own_move` is reachable — and this field is "a source expunge is owed by US"; a reader owes
  // no IMAP write but `setFlags`, and leaving it set would queue an expunge nothing may perform.
  const unexpungedSource =
    deps.readerMode !== true && outcome.kind === "own_move" && evidence.kind === "appearance_only"
      ? existingMsg.nativeLocator
      : undefined;

  // A withheld move keeps its INTENT. `reconcile` would answer `none` — from this observation
  // alone desired and observed agree — and that answer is exactly the premature completion above.
  // Re-asserting the pending `move` is what puts the retry, and with it the source expunge, back
  // into the reconcile pass's queue.
  /**
   * A reader's reconciler never answers `move`. The organizer's reconciler carries OUR intent; a
   * reader has none, so the only truthful answer about a moved message is "it moved" —
   * `adopt_external`, writing `desired = observed = where it is` with `'external'` and the audit
   * row. Two organizer arms are refused rather than merely not taken: `unexpungedSource`
   * re-asserts a pending move — a reader issues no moves, and re-asserting one would queue a mail
   * move nobody decided for the moment this install is promoted; and the `move` fall-through —
   * for a reader a divergence is the mailbox, the master. `none` when the message is where the
   * row says: a reader's steady state writes nothing.
   */
  const action: ReconcileAction = pendingUserMove
    ? { type: "move", to: state.desiredFolder }
    : deps.readerMode === true
    ? (canonicalDestination(change.locator.folder) === canonicalDestination(state.desiredFolder)
      ? { type: "none" }
      : {
        // No attribution rides along: adopting a message we ALREADY HOLD is the person's own hand
        // (`'external'` at the commit). See the block where `readerAttribution` used to be.
        type: "adopt_external",
        newDesired: change.locator.folder,
      })
    : unexpungedSource
      ? { type: "move", to: state.desiredFolder }
      : reconcile(state, change.locator.folder, evidence);

  return {
    outcome: outcome.kind,
    existing: {
      kind: outcome.kind as ExistingPlan["kind"],
      messageId: existingMsg.id,
      arrivalLocator: change.locator,
      storedLocator: existingMsg.nativeLocator,
      ownAuthored: change.ownAuthored === true,
      state,
      action,
      // The arrival's content, for the husk restore — the same three fields the new path
      // stores, through the same html gate (`prepareHtmlForStorage` is the ONLY route html
      // takes into the database; see the new path's body write).
      body: {
        text: normalized.textBody,
        html: prepareHtmlForStorage(normalized.htmlBody),
        headers: normalized.headers,
      },
      ...(unexpungedSource ? { unexpungedSource } : {}),
    },
    ...(upgrade ? { upgrade } : {}),
    ...clears,
  };
}

/**
 * The `messages` row a NEW plan writes — one builder for the per-letter commit and the worker's
 * batched one, so the two cannot store different rows for one letter.
 */
export function newMessageInsertOf(
  p: NewPlan, accountId: string, mailboxId: string, mailboxMustBeLive?: MailboxMustBeLive,
): InsertMessageInput {
  return {
    accountId, mailboxId,
    canonical: p.normalized.canonical,
    dedupKey: p.dedupKey,
    subject: p.normalized.subject,
    fromAddress: p.normalized.from.address,
    // ── THE SENDER'S DISPLAY NAME, WHICH THIS LINE IS THE FIRST TO PERSIST ───────────────
    //
    // The same repair as the recipients below, one header up: `parseMessage` has produced
    // `from: { name, address }` since the parser was written, this function persisted only
    // `.address`, and `materialize.ts` hardcoded the other half (`from: { name: null, … }`) —
    // so every ingested message reached the reader as a bare address, and nothing failed,
    // because a name the sender never set and a name ingest dropped are the same `null` on
    // the wire. Same parse, not a second reading, on the recipients' argument verbatim.
    fromName: p.normalized.from.name,
    // The recipients, which this line is the first to persist.
    // `messages.to_addresses`/`cc_addresses` have existed since the schema landed and the DTO
    // has always projected them, but no Cloud ingest ever wrote them — every Cloud message
    // reached the reader as `to: []` with no "To" line, and nothing failed, because an
    // unwritten column and a message addressed to nobody are the same `[]` on the wire. The
    // values were in `p.normalized` the whole time. Same parse, not a second reading — which
    // keeps the row and the fingerprint that decides its identity from disagreeing about who a
    // message was sent to.
    to: p.normalized.to,
    cc: p.normalized.cc,
    date: p.normalized.date,
    // The honest arrival the plan carried (INTERNALDATE, or null for "not recorded") — the
    // truth `materialize.ts#sortAt` clamps the sender-written `date` against (mail 0119).
    arrivedAt: p.arrivedAt,
    nativeLocator: p.arrivalLocator,
    flags: p.sensitivity.flags,
    snippet: p.snippet,
    sensitivityCategory: p.sensitivity.category,
    // BOTH halves of the pair count DOWNLOADABLE parts, never `attachments.length`.
    // They have to move together: a DTO reading `hasAttachments: false, attachmentCount: 3`
    // is the same lie the flag alone was telling, one field over. `countRealFiles` is the
    // single definition and `mime.ts#isRealFile` argues it.
    hasAttachments: p.normalized.hasAttachments,
    attachmentCount: countRealFiles(p.normalized.attachments),
    // THE SERVER'S OWN READ-STATE, not the column default. See `NewPlan.seen`: without this
    // line the default `unread = true` wins and every message the user has ever read comes
    // back as "New" on the first sync of a real mailbox.
    unread: !p.seen,
    // The verdict that routed this message, written in the ingest transaction. `planChange`
    // computed it once and `evaluateRules` already consumed it; this is the same value, not a
    // second reading. Persisting here rather than in a later pass stops the row and the routing
    // from disagreeing — a NULL column resolves to `"unauthenticated"`, and a NULL on a message
    // that was in fact demoted would leave the reason for its demotion nowhere on disk. The
    // column is `messages.auth_verdict` (mail 0028), written by nothing on the ingest path
    // until this line; the unsubscribe service is the only other writer, from the same parser
    // and the same stored headers.
    authVerdict: p.authVerdict,
    ...(p.needsActionSignature !== undefined ? { needsActionSignature: p.needsActionSignature } : {}),
    senderCheck: p.senderCheck,
    ...(p.unconfirmedHold === true ? { unconfirmedHold: true as const } : {}),
    // The fence the allocation below is already carrying — see `InsertMessageInput`: the write
    // door asks nothing of its own when this commit's own statement asks for it.
    mailboxMustBeLive,
  };
}

/** The body, its storage cap context aside, and the search document a NEW plan writes. */
export function newBodyWriteOf(p: NewPlan, accountId: string): { body: MessageBodyInput; search: MessageSearchInput } {
  const storedHtml = prepareHtmlForStorage(p.normalized.htmlBody);
  const searchBody = searchBodyOf(p.normalized.textBody, storedHtml);
  return {
    body: {
      text: p.normalized.textBody,
      html: storedHtml,
      headers: p.normalized.headers,
      ...(p.bodyWithheld !== undefined ? { withheld: p.bodyWithheld } : {}),
    },
    search: {
      accountId,
      subject: p.normalized.subject,
      from: p.normalized.from,
      to: p.normalized.to,
      cc: p.normalized.cc,
      attachmentNames: p.normalized.attachments.flatMap((a) => (a.filename ? [a.filename] : [])),
      bodyText: searchBody.bodyText,
      source: searchBody.source,
    },
  };
}

/** What a NEW plan's message is threaded from. */
export function newThreadInputOf(p: NewPlan, accountId: string, messageId: string): ThreadResolutionInput {
  return {
    accountId,
    messageId,
    messageIdHeader: p.normalized.canonical.messageIdHeader,
    headers: p.normalized.headers,
    ...(p.threadAdmission?.recoveredParent ? { recoveredParent: p.threadAdmission.recoveredParent } : {}),
    subject: p.normalized.subject,
    // Sender AND recipients, because the plan HAS them. The backfill can only pass the
    // sender: `insertMessage` has not always written `messages.to_addresses`, so
    // the rows a backfill reaches carry `'[]'`. That asymmetry is documented on
    // `ThreadResolutionInput.participants`.
    participants: [p.normalized.from, ...p.normalized.to],
    date: p.normalized.date,
    emitMessageUpdate: false,
  };
}

/** The `folder_state` row a NEW plan's message starts with. */
export async function newFolderStateOf(p: NewPlan, deps: Pick<CommitDeps, "repo" | "mailboxId" | "observedSince">): Promise<FolderStateRow> {
  const admissionThreadId = p.ruleAdmission?.threadId ?? p.threadAdmission?.threadId;
  return {
    ...(admissionThreadId === undefined ? {} : { admissionThreadId, admissionRuleId: p.ruleAdmission?.ruleId ?? null }),
    desiredFolder: p.desired,
    observedFolder: p.arrivalLocator.folder,
    // NOT a label — a structural gate. See {@link NewPlan.passive} and {@link readerAdoption}:
    // `'us'` is "this install decided", `'external'` is "the user filed it by hand in a folder of
    // their own", `'peer'` is "another install of this account placed it in a folder we organize".
    // The `?? "external"` is the branch `change.passive` and the import hold take, and it is
    // pinned by a control of its own rather than left to this operator.
    lastSetBy: p.passive ? (p.adoption ?? "external") : "us",
    ...(p.satisfiedBy === undefined ? {} : { satisfiedBy: p.satisfiedBy }),
    // AN ANSWER THE GATE ADMITTED IS DECIDED FOR THIS LETTER: a later letter from the address waits
    // at the gate without pulling it back, and no decision about the sender moves it. So is a letter
    // filed on arrival: a client neither forecasts a rule's walk moving it nor counts it as ohmail's filing.
    ...(p.filedOnArrival ? { decidedAt: await filedOnArrivalBound(p, deps) }
      : p.correspondentAdmission || p.bounceAdmission ? { decidedAt: new Date() } : {}),
  };
}

/** The optimistic `move` delta a NEW plan owes, or null when it stays where it arrived. */
export function newMoveDeltaOf(p: NewPlan, accountId: string, messageId: string): RepoChangeInput | null {
  return p.satisfiedBy !== undefined || p.desired === p.arrivalLocator.folder ? null : {
    accountId, entityType: "message", entityId: messageId, op: "move",
    meta: { from: p.arrivalLocator.folder, to: p.desired },
  };
}

/**
 * PHASE 2 — persist the plan, NO network. Runs inside the
 * worker's short transaction with a tx-scoped repo (`makeDrizzleRepo(tx)`), so
 * every entity write and every `change_log` row (allocateSeq → insert) commit
 * atomically. The optimistic, client-visible `move` change is emitted here at
 * local-state commit; the physical IMAP move happens afterwards,
 * OUTSIDE this transaction, via the reconcile runner.
 */
export async function commitChange(plan: ChangePlan, deps: CommitDeps): Promise<ProcessResult> {
  const { repo, accountId, mailboxId, routing } = deps;

  // REQUIRED AT RUNTIME TOO, not only in the type: most test files are not typechecked, so a
  // stale caller would otherwise thread `undefined` — which is neither a number nor the typed
  // unmetered symbol, and would reach the adapter's cap comparison as a silent decline of every
  // body. For a storage cap every wrong default is the dangerous branch in one direction or the
  // other, so an undeclared caller fails HERE, loudly, before any write.
  if ((deps.storageCap as unknown) === undefined) {
    throw new Error(
      "CommitDeps.storageCap is required: pass the account's cap in bytes, or UNMETERED_STORAGE_CAP",
    );
  }

  await repo.lockAccountThreadStructure?.(accountId);
  // ── THE VERIFIED LEGACY KEY IS REWRITTEN FIRST, IN THIS TRANSACTION ────────────────────────
  //
  // Before anything else, so that whatever this commit does next it does to a row that is already
  // on the new key. That is what makes the migration monotone: `dedup_key NOT LIKE 'fp1:%'` only
  // ever decreases, and it never rises, because nothing writes a legacy key any more.
  if (plan.upgrade) {
    await repo.upgradeDedupKey(plan.upgrade.messageId, plan.upgrade.from, plan.upgrade.to);
  }
  // Mail 0164: the server holds a copy of a letter marked missing, so the mark goes, in this
  // transaction and before any arm records the copy. Only a marked row asks: no statement otherwise.
  // The delta that tells clients rides each arm's own change, after its writes (the lock order).
  const markCleared = plan.clearsServerMissing !== undefined
    && (await repo.clearServerMissing?.(accountId, plan.clearsServerMissing)) === true;
  const clearedDelta = async (messageId: string): Promise<void> => {
    if (markCleared) await repo.recordChange({ accountId, entityType: "message", entityId: messageId, op: "update", meta: null });
  };

  // ── THE OUTCOME THAT CHANGES NO PLACEMENT ──────────────────────────────────────────────────
  //
  // A Sent observation of a message we already store. NOT `updateLocator`, above all: that call
  // is what would repoint the row at the Sent copy, vacate the INBOX UID from the folder's
  // known-set, and hand the next cycle a "new" INBOX message to re-fetch — on top of the
  // adoption that already removed it from the Imbox.
  //
  // It used to write NOTHING, and the reason it did not loop was the adapter's Sent UID watermark
  // and nothing else. That is an accident of one folder: `recordInstance` is what makes the
  // declined locator KNOWN, so the property now holds for any folder, watermark or not.
  if (plan.outcome === "own_copy") {
    const c = plan.ownCopy!;
    await repo.recordInstance(c.messageId, c.arrivalLocator);
    await clearedDelta(c.messageId);
    return { outcome: "own_copy", messageId: c.messageId, action: { type: "none" } };
  }

  // A second delivery of a message we already hold — the complete observable effect, every
  // omission deliberate: `recordInstance` — the copy's locator becomes KNOWN, its body never
  // fetched again (nothing else remembers a locator we declined to make primary);
  // `setFolderConflict` — the record that two instances exist, touching `desired_folder`,
  // `observed_folder` and `last_set_by` NOT AT ALL; no `updateLocator` — the primary stays where
  // the user's decision left it; no `recordChange` — no client is told anything moved, because
  // nothing did; no `adopt_external` audit row — nothing was adopted, and the acceptance
  // criterion is literally that absence after the forgery is run twice.
  if (plan.outcome === "external_copy") {
    const c = plan.externalCopy!;
    await repo.recordInstance(c.messageId, c.arrivalLocator);
    await repo.setFolderConflict(c.messageId, c.state);
    await clearedDelta(c.messageId);
    return { outcome: "external_copy", messageId: c.messageId, action: { type: "none" } };
  }

  // The INBOX instance takes the row: repoint AND record, the own-authored arm's pair, so both
  // copies stay known. Placement is witnessed like an adoption (a press since phase 1 keeps its
  // desire and the arrival is recorded as observed); `last_set_by` stays what the row carried.
  // The read state goes through the flag path's door, which keeps a pending `\Seen` of ours.
  if (plan.outcome === "received_copy") {
    const c = plan.receivedCopy!;
    const inbox = c.arrivalLocator.folder;
    // First, like the `new` arm's: this table before every row lock and the change-log counter.
    if (c.listAddresses.length > 0) await repo.recordListAddresses(accountId, c.listAddresses);
    await repo.updateLocator(c.messageId, c.arrivalLocator, c.storedLocator);
    await repo.recordInstance(c.messageId, c.storedLocator);
    const placed = { desiredFolder: inbox, observedFolder: inbox, lastSetBy: c.state.lastSetBy };
    // An observation of our own copy, not a decision: no stamp.
    if (!(await repo.adoptFolderState(c.messageId, placed, c.state.desiredFolder, null))) {
      await repo.completeFolderState(c.messageId, {
        expectDesiredFolder: c.state.desiredFolder, observedFolder: inbox,
        lastSetBy: c.state.lastSetBy, physicalObservation: true,
      });
    }
    await repo.applyExternalFlag(mailboxId, c.arrivalLocator, c.seen);
    await repo.recordChange({
      accountId, entityType: "message", entityId: c.messageId, op: "move",
      meta: { from: c.state.desiredFolder, to: inbox },
    });
    return { outcome: "received_copy", messageId: c.messageId, action: { type: "none" } };
  }

  if (plan.outcome === "new") {
    let p = plan.new!;
    // This message's client-visible deltas, collected as the rows are written and appended ONCE
    // at the end of the branch — see the block at the bottom. Order is seq order.
    const deltas: RepoChangeInput[] = [];
    const input = newMessageInsertOf(p, accountId, mailboxId, deps.mailboxMustBeLive);
    input.threadCitations = threadKeyOf(input.canonical.messageIdHeader, p.normalized.headers, "thread").candidates;
    const stored = await repo.insertMessage(input);

    // The winner owns the tail. A loser writes NOTHING (measured on real Postgres).
    // `insertMessage` is an upsert, so two ingests that both planned `new` both arrive here, and
    // the loser holds the WINNER'S row — the `messages` row converges. Everything below did not:
    // `insertAttachments` has no conflict target, so one attachment became two rows (measured);
    // `recordChange` emitted a second `create` delta for one id — a convergence break;
    // `upsertFolderState` overwrote the winner's row and silently cleared the stale-source
    // `conflict`. A `duplicate` outcome is the honest name: this observation added no message. No
    // DDL was needed — the deciding constraint already exists; this line stops throwing its
    // verdict away. A loser that observed a DIFFERENT locator writes nothing either: the next
    // cycle re-presents it and `external_copy` records it with the evidence machinery intact.
    if (!stored.created) {
      // The competing row appeared after planning. A weak key cannot settle this locator until
      // the next read can compare the complete copies.
      if (isFingerprintV2DedupKey(p.dedupKey)) throw new EmptySourceError(Number(p.arrivalLocator.ref.split(":").pop()));
      return { outcome: "duplicate", messageId: stored.id, action: { type: "none" } };
    }

    // Attachment METADATA (never bytes) persists in the SAME transaction as the
    // message — atomic ingest, no orphan attachment without its message.
    await repo.insertAttachments(stored.id, accountId, p.normalized.attachments);

    // The invitation the letter carries, as the winner and in this transaction: its own row rides
    // the letter's `create` below, and every OTHER letter the write changed (the person's reply
    // recording its answer on the invitation) is owed a message change in the same list. A fault
    // of the store's own leaves here as a throw: the letter is never kept without its row for it.
    if (p.invitation) {
      const wrote = await repo.writeInvitation(stored.id, accountId, mailboxId, p.invitation);
      for (const id of wrote.touched) {
        deltas.push({ accountId, entityType: "message", entityId: id, op: "update", meta: null });
      }
      if (wrote.refused !== undefined) {
        deps.log?.warn("invitation_row_refused", { accountId, mailboxId, messageId: stored.id, reason: wrote.refused });
      }
    }

    // The full original body, always — text AND html, sensitive or not. Body redaction is
    // removed: the mailbox on the IMAP server already holds this mail unredacted, so a redacted
    // display copy only hid it from the one person entitled to read it.
    // `prepareHtmlForStorage` is the ONLY route html takes into the database — the sole writer of
    // `message_bodies.html`. The storage-cap seam is inside this one call: the adapter reserves
    // the bytes against `deps.storageCap` in this transaction, and at cap stores the withheld
    // husk instead; everything below proceeds identically — the acceptance that matters is a
    // rule-matched sender still moving on IMAP while its body is withheld.

    // The search document goes with the body — from the PARSED message and not from what the cap
    // let into the store, so a withheld body's message is still found by its words (mail 0125).
    const bodyWrite = newBodyWriteOf(p, accountId);
    await repo.insertMessageBody(stored.id, bodyWrite.body, {
      accountId,
      capBytes: deps.storageCap === UNMETERED_STORAGE_CAP ? null : deps.storageCap,
      preserveStoredBodies: deps.preserveStoredBodies,
    }, bodyWrite.search);

    // Threading, here and not anywhere else. In the persist phase because it is a pure DB
    // read/write with no network — the header chain is in `p.normalized.headers` and the parent
    // lookup is one indexed statement — so it belongs in the persist transaction with every other
    // entity write; the plan phase would put a read outside the transaction that commits its
    // consequence, and a cron would leave every message unthreaded until it ran. BEFORE the
    // `message` create, deliberately: the `thread` create takes the lower seq, so a client
    // applying deltas in order never sees a message referencing a thread it has not been told
    // about. `stored.threadId` is the re-entry guard: `insertMessage` is an upsert, and resolving
    // again would mint a second `threads` row for a message with no Message-ID, whose NULL anchor
    // nothing can dedup.
    let filedThread: string | null = stored.threadId ?? null;
    if (!stored.threadId) {
      const resolution = await resolveThread(repo, newThreadInputOf(p, accountId, stored.id));
      filedThread = resolution.threadId;
      // Collected HERE and not inside the resolver: the resolver takes the `threads` locks, and
      // the counter lock this list is eventually allocated from must be taken after every one of
      // them or a concurrent backfill batch deadlocks against us. See `ThreadResolution.changes`.
      for (const c of resolution.changes) {
        deltas.push({ accountId, entityType: c.entityType, entityId: c.entityId, op: c.op, meta: null });
      }
    }

    deltas.push({ accountId, entityType: "message", entityId: stored.id, op: "create", meta: null });

    /* THE THREAD ARM'S EVIDENCE, ASKED AGAIN IN THIS TRANSACTION against the conversation the letter was
       just filed in: a filing or a consent that changed since the plan read it admits nobody, and the
       letter waits in the Screener as the gate holds any stranger's. */
    if (p.threadAdmission) {
      const author = gateAuthor(p.normalized)?.toLowerCase() ?? null;
      const references = threadKeyOf(p.normalized.canonical.messageIdHeader, p.normalized.headers).candidates;
      const again = author === null || repo.acceptedConversation === undefined ? null
        : await repo.acceptedConversation(accountId, { author, references, reply: p.normalized, messageId: stored.id });
      if (again === null || again.threadId !== filedThread || filedThread !== p.threadAdmission.threadId) {
        const { threadAdmission: _dropped, ...rest } = p;
        void _dropped;
        p = { ...rest, desired: SCREENER_HOLD };
      } else {
        p = { ...p, threadAdmission: again };
      }
      // The plan as committed is the caller's to read after the commit (a hold made here notifies as any).
      plan.new = p;
    }

    if (p.ruleAdmission && repo.admissionThreadForRule) {
      const current = await repo.admissionThreadForRule(accountId, p.ruleAdmission.ruleId);
      if (current) p = { ...p, ruleAdmission: { ...p.ruleAdmission, threadId: current } };
      else {
        const { ruleAdmission: _dropped, ...rest } = p;
        void _dropped;
        p = { ...rest, desired: SCREENER_HOLD };
      }
      plan.new = p;
    }
    await repo.upsertFolderState(stored.id, await newFolderStateOf(p, deps));

    /* THE CORRESPONDENT THIS REPORT PROVED UNREACHABLE — the stamp, written once, here.
     *
     * AFTER the row and its folder state, so a fault while learning a dead address cannot cost
     * the ingest the message itself; and swallowed for the same reason the away pass's own scan
     * is — not learning is a worse next cycle, losing the mail is not recoverable. The count is
     * not consulted: 0 is the ordinary answer for a correspondent already stamped.
     */
    if (p.awayBounceOf) {
      await repo.markAwayReplyUndeliverable(accountId, p.awayBounceOf, new Date())
        .catch(() => 0);
    }

    /* THE LIST ADDRESSES THIS MESSAGE NAMES (mail 0150), before `contacts` and the change-log
       counter: a person's press takes this table before both, so the two never wait crosswise. */
    if (p.listAddresses.length > 0) await repo.recordListAddresses(accountId, p.listAddresses);

    /* WRITING TO SOMEBODY MAKES THEM KNOWN, in the same transaction as the row that proves it:
       the recipients of a Sent copy past the consent point, or the correspondent the gate just
       admitted. `contacts` is what every re-screening pass reads, so they all agree with this
       routing. The admission's audit row is what the Screener shows the reason from. */
    // Both are the person writing (`person`): a reply-arm author the cited copy names is the Sent
    // copy's own fact, found by index rather than by scan. An unnamed author is taught nothing.
    const learned = p.learnCorrespondents ?? [];
    if (learned.length > 0) await repo.upsertContacts(accountId, learned, "person");
    if (p.learnHistoricCorrespondents && repo.learnHistoricCorrespondents) {
      await repo.learnHistoricCorrespondents(accountId, mailboxId, [p.learnHistoricCorrespondents]);
    }
    const author = p.correspondentAdmission?.named ? gateAuthor(p.normalized) : null;
    if (author) await repo.upsertContacts(accountId, [author], "person");
    if (p.correspondentAdmission) {
      await repo.recordAudit(accountId, "screener.correspondent_admitted", {
        messageId: stored.id, via: p.correspondentAdmission.via,
        sentAt: p.correspondentAdmission.sentAt.toISOString(), named: p.correspondentAdmission.named,
      }, null);
    }
    // Record thread consent with the placement. The sender rule can follow after commit.
    const threadAuthor = p.threadAdmission?.corroboration === "named" ? gateAuthor(p.normalized)?.toLowerCase() ?? null : null;
    if (p.threadAdmission) {
      // A continuation is reversible like a named admission but never teaches a contact.
      const created = threadAuthor ? await repo.upsertContacts(accountId, [threadAuthor], "thread_admission") : 0;
      await repo.recordAudit(accountId, THREAD_ADMITTED_AUDIT, {
        messageId: stored.id, threadId: p.threadAdmission.threadId,
        citedMessageId: p.threadAdmission.citedMessageId, via: p.threadAdmission.via,
        corroboration: p.threadAdmission.corroboration, namedBy: p.threadAdmission.namedBy,
        contactCreated: created > 0,
      }, { messageId: stored.id, from: "INBOX", to: "ohmail/Screener" });
    }
    if (p.ruleAdmission) {
      await repo.recordAudit(accountId, THREAD_RULE_ROUTED_AUDIT, {
        messageId: stored.id, ...p.ruleAdmission, via: "admission_rule",
      }, { messageId: stored.id, from: "INBOX", to: "ohmail/Screener" });
    }
    if (p.bounceAdmission) {
      await repo.recordAudit(accountId, "screener.bounce_admitted", {
        messageId: stored.id, header: p.bounceAdmission.header,
      }, null);
    }

    // Optimistic, user-wins move change at local commit. The physical
    // move follows outside the tx; a later change corrects any IMAP divergence.
    const move = newMoveDeltaOf(p, accountId, stored.id);
    if (move !== null) deltas.push(move);

    if (p.ai && (p.ai.autoApplied || p.ai.review) && routing) {
      const { result, autoApplied } = p.ai;
      const rd = await routing.recordRoutingDecision({
        accountId,
        messageId: stored.id,
        inputProvenance: autoApplied ? "ai" : SCREENER_SUGGESTION_PROVENANCE,
        destination: autoApplied ? result.destination : SCREENER_HOLD,
        confidence: result.confidence,
        rationale: autoApplied ? result.rationale : null,
        spam: autoApplied && result.spam,
        status: autoApplied ? "auto_applied" : SCREENER_REVIEW_STATUS,
      });
      deltas.push({
        accountId, entityType: autoApplied ? "routing_decision" : "screener_suggestion",
        entityId: rd.id, op: "create", meta: null,
      });
    }

    // The whole message's deltas, in ONE append, in collection order. Separately, the thread,
    // the message and the optimistic move cost four statements EACH — ensure the counter row,
    // bump it, insert, notify — twelve of the thirty-two an ingested message costs; batched they
    // cost four. Still inside the caller's transaction, so a change row neither outlives the rows
    // it names nor arrives before them. LAST, deliberately: the counter row is the account's one
    // serialization point, and taking it after every other lock this branch wants holds it for
    // the insert and the commit alone — the rule the threading block above states, now covering
    // every lock in the branch rather than the `threads` ones. The fence rides in this same
    // statement, which is free of that rule rather than an exception to it: `insertMessage` above
    // already holds the mailbox row through its foreign key, so nothing here is a new lock.
    await repo.recordChanges(deltas, deps.mailboxMustBeLive);

    const action: ReconcileAction =
      p.satisfiedBy !== undefined || p.desired === p.arrivalLocator.folder
        ? { type: "none" } : { type: "move", to: p.desired };
    return { outcome: "new", messageId: stored.id, action };
  }

  // Existing message: repair the locator, then settle folder state WITHOUT a network
  // move. A `move` action (our own intent not yet applied) is left pending for the
  // reconcile runner; `adopt_external` records the user-wins outcome + a corrective
  // move change; `none` converges.
  const e = plan.existing!;
  /* A re-appearance un-deletes and refills the row; answers whether it was marked. The counter lock the
     body takes comes before any change row (the lock-order rule). */
  const bringBack = async (): Promise<boolean> => {
    const marked = (await repo.clearDeletedOnAdopt?.(e.messageId)) === true;
    // The husk restore: a `junk_filed`/`expunged` body whose bytes just arrived is refilled under
    // the normal storage-cap accounting; a `storage_cap` husk is standing policy and is refused
    // inside the repo method. Before any recordChange — counter row, then seq row, always.
    if (e.body) {
      await repo.restoreWithheldBody?.(e.messageId, e.body, {
        accountId,
        capBytes: deps.storageCap === UNMETERED_STORAGE_CAP ? null : deps.storageCap,
        preserveStoredBodies: deps.preserveStoredBodies,
      });
      // A letter back from the server: what its expunge emptied besides the text, from these bytes.
      if (marked) {
        await repo.refillGone?.(e.messageId, {
          snippet: snippetOfText(e.body.text, e.body.html), searchBody: searchBodyOf(e.body.text, e.body.html), headers: e.body.headers,
        }, accountId);
      }
    }
    return marked;
  };
  if (e.junkMirror) {
    const sameFolderSameEpoch = canonicalDestination(e.storedLocator.folder)
      === canonicalDestination(e.arrivalLocator.folder)
      && sameEpoch(epochOfRef(e.storedLocator.ref), epochOfRef(e.arrivalLocator.ref));
    if (sameFolderSameEpoch && await repo.primaryInstanceVanished(e.messageId)) {
      await repo.updateLocator(e.messageId, e.arrivalLocator, e.storedLocator);
    } else if (sameFolderSameEpoch) await repo.recordInstance(e.messageId, e.arrivalLocator);
    else await repo.updateLocator(e.messageId, e.arrivalLocator, e.storedLocator);
    // Only a letter met again carries its text here (`metAgain`): it left the lists, and is Spam now.
    const back = e.body !== undefined && await bringBack();
    const moved = await settleInProviderJunk({ repo, accountId }, e.messageId, e.state, e.arrivalLocator.folder);
    if (!moved && back) await repo.recordChange({ accountId, entityType: "message", entityId: e.messageId, op: "update", meta: null });
    return { outcome: e.kind, messageId: e.messageId, action: { type: "none" } };
  }
  // A withheld move does not repoint; a second physical copy is recorded, never repointed to.
  // `updateLocator` MOVES the one primary instance, so with two copies in the SAME folder only
  // one can be in the known-set — repointing hands the other back as an unknown UID: fetch and
  // repoint, alternating for ever, one full body per copy per cycle, so the first-import stamp is
  // unreachable. MEASURED live: `exists` far above the instance rows, `uidnext` held at 0, the
  // stored count motionless. Sent is no longer excluded — its claim holds only once a watermark
  // is PUBLISHED, and on a truncating first scan every own-authored second copy is exactly the
  // permanently-unknown UID the claim denied: 9.4 MB per two-minute cycle for weeks. The
  // own-authored arm records AND repoints; a different epoch — repoint; a replay — repoint. The
  // residual is closed in `forgetInstanceAt`, which promotes a survivor.
  // Canonical, like `classifyDedup`: News and its pre-0.22 spelling are one server folder.
  const sameFolderSameEpochCopy =
    e.kind === "duplicate"
    && canonicalDestination(e.storedLocator.folder) === canonicalDestination(e.arrivalLocator.folder)
    && sameEpoch(epochOfRef(e.storedLocator.ref), epochOfRef(e.arrivalLocator.ref))
    && e.storedLocator.ref !== e.arrivalLocator.ref;
  const secondCopyInSameEpoch = sameFolderSameEpochCopy && !e.ownAuthored;
  // An own-authored (Sent) copy: record AND repoint — both halves load-bearing. Sent is read from
  // a UID watermark, and a delete BELOW it is never reported, so whichever copy the row names can
  // silently die with no promotion. RECORD the stored locator as a non-primary instance so both
  // UIDs are in the known-set — without it, the measured repoint ping-pong. REPOINT the primary
  // to the newest observed copy — without it, Exchange's replace shape leaves `native_locator`
  // naming a dead UID for ever. A stale non-primary row is the accepted residual: never
  // enumerated again. The primary can go stale under EITHER policy, and that state is DEGRADED,
  // not lost: `MessageGoneError`, `voidGoneFiling`, then adoption. "Newest" is a UID comparison,
  // not arrival order: a cold Sent scan hands creates over newest-first, and an unconditional
  // repoint would walk the primary BACKWARD onto the copy the provider expunges.
  const arrivalIsNewer = sameFolderSameEpochCopy
    && Number(e.arrivalLocator.ref.split(":")[1]) > Number(e.storedLocator.ref.split(":")[1]);
  if (!e.unexpungedSource && sameFolderSameEpochCopy && await repo.primaryInstanceVanished(e.messageId)) {
    // FIRST, ahead of every recording arm and for own-authored and inbound copies alike (review
    // rounds 4 and 6): the primary is GONE — an observed expunge removed it with nothing to
    // promote, and `messages.native_locator` names a UID the server does not hold. ANY live copy
    // beats a dead locator, whatever its uid and whoever authored it — this is locator repair,
    // not placement (folder_state is untouched), so the adoption boundary is not in play.
    // Without this arm a surviving copy would be recorded non-primary, its uid would join the
    // known-set, and nothing would ever repair the row — every move, reply and attachment read
    // pinned to a missing message. (`unexpungedSource` is excluded because its source instance
    // demonstrably still exists — the primary cannot be gone.)
    await repo.updateLocator(e.messageId, e.arrivalLocator, e.storedLocator);
  } else if (e.unexpungedSource || secondCopyInSameEpoch) {
    await repo.recordInstance(e.messageId, e.arrivalLocator);
  } else if (sameFolderSameEpochCopy && arrivalIsNewer) {
    await repo.updateLocator(e.messageId, e.arrivalLocator, e.storedLocator);
    await repo.recordInstance(e.messageId, e.storedLocator);
  } else if (sameFolderSameEpochCopy) {
    await repo.recordInstance(e.messageId, e.arrivalLocator);
  } else {
    await repo.updateLocator(e.messageId, e.arrivalLocator, e.storedLocator);
  }

  // A re-appearance un-deletes, whoever authored it (mail 0065). The server demonstrably holds
  // this message in a watched folder — that is what an existing-message arrival IS — so a
  // standing tombstone is the mirror describing a mailbox that does not exist. Cleared here,
  // BEFORE the switch, not only in the adopt arm: the case the adopt arm alone would miss is our
  // own completed move whose bookkeeping crashed — the reaper tombstones the instanceless row,
  // and the arrival then classifies as `own_move`/`none`, which adopts nothing. The resurrection
  // delta is emitted after the switch, and the seq allocation stays behind the counter lock the
  // body restore may take — the lock-order rule.
  const resurrected = await bringBack();

  const restoredChanges = resurrected ? await repo.probeThreadAnchors?.(accountId, e.messageId, true) : undefined;

  /** A route this commit's override demoted — its switch-off runs after the commit. */
  let owedDemotion: string | null = null;
  switch (e.action.type) {
    case "none": {
      /* CONDITIONAL, because this plan is older than this transaction: `e.state` was read in
         phase 1 and the person may have filed the message somewhere else since, a press that
         succeeded. Writing the planned pair back restored the desire they had just replaced AND
         marked it reconciled, so the accepted press was cancelled and the row claimed to agree
         with the server about it. The arrival is a fresh physical fact — `none` IS
         `arrival.folder === desired` — so a miss still records where the message actually is and
         leaves the placement to the newer press: the row stays pending against the current
         desire and the reconciler plans again, once, from that. */
      const matched = await repo.completeFolderState(e.messageId, {
        expectDesiredFolder: e.state.desiredFolder,
        observedFolder: e.arrivalLocator.folder,
        lastSetBy: e.state.lastSetBy,
        physicalObservation: true,
      });
      // `false` answers both "a newer intent owns the row" and "there is no row"; only a read
      // tells them apart, and no row means no intent to preserve.
      if (!matched && !(await repo.getFolderState(e.messageId))) {
        await repo.upsertFolderState(e.messageId, {
          desiredFolder: e.state.desiredFolder,
          observedFolder: e.state.desiredFolder,
          lastSetBy: e.state.lastSetBy,
        });
      }
      break;
    }
    case "adopt_external": {
      const to = e.action.newDesired;
      // `'external'` unconditionally, for an organizer and a reader alike: adopting a message we
      // already hold means it moved to a folder we did not choose, and the only account of that
      // which the wire supports is the person's own hand. The reader seam used to override this
      // with `'peer'`, which read a drag from `ohmail/Reads` into `INBOX` as another install's
      // filing and let a pressed rule undo it — see the block where `readerAttribution` was, and
      // `reconciler.ts#ReconcileAction` for why the field is gone rather than merely unset.

      // WITNESSED: `e.state` was read in phase 1, OUTSIDE
      // this transaction, so a press committed since owns `desired_folder` and this arrival's
      // observation is older than it. A miss records where the message IS and leaves the desire
      // to the newer press. The three writes below stand either way — the person's hand landing
      // somewhere is a fact whichever desire won.
      // The tombstone was already cleared before the switch; the `move` change carries the live
      // entity. The override's demotion is OWED, run after this commit through the one door.
      ({ owedDemotion } = await adoptExternalPlacement(
        { repo, accountId, mailboxId, ...(routing !== undefined ? { routing } : {}), ...(deps.observedSince !== undefined ? { observedSince: deps.observedSince } : {}) },
        e.messageId, e.state.desiredFolder, to, e.state,
      ));
      break;
    }
    case "move": {
      // Leave the pending row as-is (desired != observed); the reconcile runner realizes the
      // physical move outside any transaction. Conditional for the `none` arm's reason: a filing
      // pressed since phase 1 owns `desired_folder`, and re-asserting the planned pair would send
      // the mail where the older decision said. A stale echo, so a miss writes nothing — the
      // press's own row is already pending, which is the queue this arm exists to keep it in.
      const matched = await repo.completeFolderState(e.messageId, {
        expectDesiredFolder: e.state.desiredFolder,
        observedFolder: e.state.observedFolder,
        lastSetBy: e.state.lastSetBy,
      });
      if (!matched && !(await repo.getFolderState(e.messageId))) {
        await repo.upsertFolderState(e.messageId, e.state);
      }
      break;
    }
  }

  if (restoredChanges?.length) await repo.recordChanges(restoredChanges.map(c => ({ accountId, ...c, meta: null })));
  // The resurrection delta for the arms whose switch emits no change of their own: a client
  // holding the tombstone needs one newer-seq entity write to live again ("a LATER create
  // resurrects" — the sync service re-materializes the row for an `update`).
  if ((resurrected || markCleared) && e.action.type !== "adopt_external") {
    await repo.recordChange({
      accountId, entityType: "message", entityId: e.messageId, op: "update", meta: null,
    });
  }

  // The two copies are both on record, and the move is still owed — see
  // `ExistingPlan.unexpungedSource`. The instance write happened above the switch: the primary
  // stays at the source, so recording the copy competes for no tuple. The conflict flag is raised
  // HERE, after the switch: `upsertFolderState` writes `conflict` false on every call, so raising
  // it earlier sets a column silently cleared microseconds later — swap these and the ordering
  // test goes red. The state passed is the PENDING one, its fields inert on this path; the
  // unreachable INSERT branch is why they are supplied correctly. THE DURABLE RECORD IS THE
  // INSTANCE ROW, NOT THE FLAG: a non-primary row whose folder is not `desired_folder` is the
  // queryable "an expunge is owed", self-healing via `forgetInstanceAt`; the flag is
  // point-in-time — the next re-observation clears it.
  if (e.unexpungedSource) {
    await repo.setFolderConflict(e.messageId, {
      desiredFolder: e.state.desiredFolder,
      observedFolder: e.state.observedFolder,
      lastSetBy: e.state.lastSetBy,
    });
  }

  return {
    outcome: e.kind, messageId: e.messageId, action: e.action,
    ...(owedDemotion === null ? {} : { owedDemotions: [owedDemotion] }),
  };
}
