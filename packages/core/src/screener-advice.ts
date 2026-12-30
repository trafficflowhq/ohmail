import type { ScreenerHoldDetail, ScreenerHoldReason, SenderReasonCode } from "@ohmail/wire";
import { canonicalDestination, type Destination } from "./types.js";
import { CLASSIFY_DESTINATIONS, declineNeedsReview, rationaleHoldsAtGate } from "./classify-prompt.js";
import type { OhboxPolicy } from "./rules.js";
import {
  BILLING_ADVISORY_REASON, CAP_CONFIDENCE, capSuggestion, guardScreenerSuggestion, SOFT_CEILING, SPAM_HOLD_REASON, type CheckedSuggestion,
  type SenderSignals,
} from "./sender-check.js";

/** Choose the Screener disposition from the classifier's verdict and the account's posture. */
/** The bulk-actionable reading of one verdict. See {@link SCREEN_DISPOSITION} for `hold`. */
export type ScreenDecision = "yes" | "no" | "hold";

/**
 * WHAT EACH ROUTING DESTINATION MEANS TO THE SCREENER. `Record<Destination, …>`, NOT a lookup
 * with a default, because the default is what broke: adding a folder to `Destination` without
 * deciding what it means for a stranger at the gate is now a COMPILE error, not a silent "yes".
 * This replaces a DENYLIST answering `false` (⇒ admit) for everything unnamed — and
 * `ohmail/Screener` was unnamed, though the taxonomy DEFINES it as right for a first-contact
 * sender; with "Apply all" that is a consent gate granting consent in bulk. A denylist is the
 * wrong shape for a question whose safe answer is "don't act".
 */
export const SCREEN_DISPOSITION: Record<Destination, ScreenDecision> = {
  "INBOX": "yes",
  "ohmail/News": "yes",         // posture may tighten this to "no" — see suggestionDecision
  "ohmail/Receipts": "yes",     // idem
  "ohmail/Screened": "no",
  "ohmail/Quarantine": "no",
  // NOT "no". The model declined to place this sender, it did not decline the sender. Turning that
  // into a decline would auto-screen-out real first-contact people on the same bulk control that
  // used to auto-admit them — a different wrong answer, not a fix.
  "ohmail/Screener": "hold",
};

/**
 * The Yes/No/Hold reading of a classifier verdict UNDER THE ACCOUNT'S OHBOX POSTURE — every
 * reader goes through here, so a suggestion cannot read one way fresh, another on the next page
 * load, and a third in a client's mirror. "hold" is advice with no action. POSTURE TIGHTENS
 * "YES": under `people_only` a first-contact sender filed into `ohmail/Reads`/`ohmail/Receipts`
 * reads "no". THE RATIONALE IS CROSS-CHECKED: prose concluding "hold at the Screener" beside a
 * `destination` past the gate downgrades to "hold" (`rationaleHoldsAtGate`). Total over strings,
 * not over the union: it reads a `text` column a past version may have written — an unrecognised
 * label becomes the gate, which is `hold`, never a guess.
 */
export function suggestionDecision(
  destination: string, spam: boolean, rationale: string, ohboxPolicy: OhboxPolicy,
): ScreenDecision {
  // Spam is the model's own hard "no" and outranks everything, including the label.
  if (spam) return "no";
  // Stored or cached suggestions can predate the 0.22 rename: one spelling before the table.
  const dest = canonicalDestination(destination);
  const disposition = SCREEN_DISPOSITION[dest as Destination] ?? "hold";
  if (dest === "ohmail/Screened" && declineNeedsReview(rationale)) return "hold";
  if (disposition !== "yes") return disposition;
  if (rationaleHoldsAtGate(rationale)) return "hold";
  if (ohboxPolicy === "people_only"
    && (dest === "ohmail/News" || dest === "ohmail/Receipts")) return "no";
  return "yes";
}

/**
 * ONE stored row, read as advice — the decision AND the answer the decision collapses. The
 * shared-ness makes a change here retroactive: stored rows re-read through it with no backfill.
 * `destination` is normalised against the taxonomy for the reason {@link suggestionDecision} is
 * total over strings; an unrecognised label becomes the gate.
 */
export function suggestionAdvice(
  destination: string, spam: boolean, rationale: string, ohboxPolicy: OhboxPolicy,
): { decision: ScreenDecision; destination: Destination; spam: boolean } {
  const dest: Destination = CLASSIFY_DESTINATIONS.includes(destination as Destination)
    ? (destination as Destination)
    : "ohmail/Screener";
  const decision = suggestionDecision(dest, spam, rationale, ohboxPolicy);
  return {
    decision,
    destination: decision === "hold" && dest === "ohmail/Screened" ? "ohmail/Screener" : dest,
    spam: spam === true,
  };
}

/**
 * THE REASON'S OWN WORDS — ohmail's, never the sender's: the brand comes out of the curated
 * dictionary and the count out of the set we just measured, so a surface may render both.
 * Built in one place because three paths emit them and a second spelling is a second answer.
 */
export function reasonDetail(signals: SenderSignals, reason = signals.reasonCode): { reasonBrand?: string; reasonCount?: number } {
  if (reason === "impersonation" && signals.impersonation) {
    return { reasonBrand: signals.impersonation.brand };
  }
  if (reason === "campaign" && signals.campaign) {
    return { reasonCount: signals.campaign.count };
  }
  return {};
}

/** Choose the purchase's presentation once, alongside the verdict and its filing reason. */
export function screenerAdviceSnapshot(verdict: CheckedSuggestion, signals: SenderSignals, policy: OhboxPolicy, model?: CheckedSuggestion): {
  decision: ScreenDecision; destination: Destination; spam: boolean; confidence: number;
  holdReason?: ScreenerHoldReason; holdDetail?: ScreenerHoldDetail;
  modelTopic?: CheckedSuggestion["topic"]; modelSpam?: boolean; modelConfidence?: number; modelDestination?: Destination;
  reasonCode?: SenderReasonCode; reasonBrand?: string; reasonCount?: number;
} {
  const answer = model && clearSpam(model, signals);
  const excluded = exclusionHold(signals);
  return {
    ...suggestionAdvice(verdict.destination, verdict.spam, verdict.rationale,
      signals.ownDomainDestination ? "people_and_replied" : policy),
    confidence: verdict.confidence,
    ...(answer?.decision === "hold" ? answer : excluded),
    ...(model?.topic ? { modelTopic: model.topic } : {}),
    ...(model ? { modelDestination: model.destination, modelConfidence: model.confidence, modelSpam: model.spam } : {}),
    ...(verdict.reasonCode ? { reasonCode: verdict.reasonCode, ...reasonDetail(signals, verdict.reasonCode) } : {}),
  };
}

function spamConflict(s: SenderSignals): { holdReason: ScreenerHoldReason; holdDetail?: ScreenerHoldDetail } | undefined {
  if (s.ownDomainDestination || s.ownDomain) return { holdReason: "colleague" };
  if (s.protection) return { holdReason: "protected", holdDetail: s.protection };
  if (s.writtenTo) return { holdReason: "correspondent" };
  if (s.conversation?.via === "wrote") return { holdReason: "protected", holdDetail: "reply" };
  if (s.conversation) return { holdReason: "conversation" };
  if (s.correspondent) return { holdReason: "correspondent" };
  if (s.writtenToDomain) return { holdReason: "domain" };
  const exclusion = exclusionHold(s);
  if (exclusion) return exclusion;
  if (s.confirmedShare && !s.impersonation && !s.billingImpersonation) return { holdReason: "share" };
  if (s.serviceNotice && !claimsIdentity(s)) return { holdReason: "protected", holdDetail: "notice" };
  if (s.protectedAddress || s.familiarSender) return { holdReason: "protected" };
  return undefined;
}

/** A false identity can imitate a credential notice. Never override a separate exclusion. */
function exclusionHold(s: SenderSignals) {
  if (!s.excluded || (s.impersonation && (s.excluded === "verification" || s.excluded === "security"))) return undefined;
  return { decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0,
    holdReason: "protected", holdDetail: s.excluded } as const;
}

type SavedAnswer = { decision: string; modelSpam?: boolean; modelDestination?: string; modelConfidence?: number };

export function modelCalledSpam(answer: SavedAnswer | CheckedSuggestion): boolean {
  return "decision" in answer ? answer.modelSpam === true || answer.modelDestination === "ohmail/Quarantine"
    : answer.spam || answer.destination === "ohmail/Quarantine";
}

/** Only the original answer can qualify. A previous cap or an inferred score cannot. */
export function clearSpamScore(answer: CheckedSuggestion | SavedAnswer) {
  const confidence = "decision" in answer ? answer.modelConfidence : answer.confidence;
  return modelCalledSpam(answer) && typeof confidence === "number" && confidence >= CAP_CONFIDENCE && confidence <= 1
    ? confidence : undefined;
}

export function clearSpam(
  answer: CheckedSuggestion | SavedAnswer,
  signals: SenderSignals,
) {
  const confidence = clearSpamScore(answer);
  if (confidence === undefined) return undefined;
  const conflict = spamConflict(signals);
  return conflict
    ? { decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0, ...conflict } as const
    : { decision: "no", destination: "ohmail/Quarantine", spam: true, confidence, modelConfidence: confidence } as const;
}

/** A sender check can support an address rule. An answer on its own covers only this letter. */
export function screenerVerdict(model: CheckedSuggestion, signals: SenderSignals, automatic: boolean): CheckedSuggestion {
  const checked = capSuggestion(model, signals, undefined, automatic);
  const answer = clearSpam(model, signals);
  if (!answer) return checked;
  if (answer.decision === "hold") {
    return { destination: answer.destination, confidence: 0, spam: false, rationale: model.rationale, advisory: true, spamHold: true };
  }
  if (checked.spam && !checked.advisory && checked.confidence >= CAP_CONFIDENCE) return checked;
  return { ...model, destination: answer.destination, spam: true, letterOnly: true,
    ...(signals.impersonation ? { reasonCode: "brand_mismatch" as const } : {}) };
}

/** Keep the filing verdict intact. The original score describes the Spam answer alone. */
export function displayedScreenerAdvice(snapshot: ReturnType<typeof screenerAdviceSnapshot>, signals: SenderSignals): ReturnType<typeof screenerAdviceSnapshot> {
  const { modelTopic: _topic, modelConfidence, modelDestination, modelSpam: _spam, holdReason: savedHold, holdDetail: savedDetail, ...display } = snapshot;
  const clear = clearSpam(snapshot, signals);
  if (clear) return clear.decision === "hold" ? clear : { ...display, ...clear };
  const exclusion = exclusionHold(signals);
  if (exclusion) return exclusion;
  const spam = modelCalledSpam(snapshot);
  if (snapshot.decision === "hold") {
    if (savedHold) return { ...display, holdReason: savedHold, holdDetail: savedDetail };
    const conflict = spam ? spamConflict(signals) : undefined;
    if (conflict) return { ...display, ...conflict };
    if (!spam && (modelDestination === "ohmail/Screened" || snapshot.destination !== "ohmail/Screener")) {
      return { ...display, holdReason: "asked" };
    }
    if (spam) return { ...display, modelSpam: true, modelConfidence };
  }
  return display.spam && modelConfidence !== undefined && (spam || modelDestination === undefined)
    ? { ...display, modelConfidence } : display;
}

/**
 * A STORED HOLD THE SENDER CHECK MADE OF THE MODEL'S OWN SPAM ANSWER, whose answer is not kept:
 * `ohmail/Screener` at confidence 0 under {@link SPAM_HOLD_REASON}, or under
 * {@link BILLING_ADVISORY_REASON} for rows stored before that reason existed (letters held today
 * carry it). That older reason is shared with the billing and brand holds and with a malformed
 * answer from a sender with such a claim, so {@link recheckScreenerSnapshot} reads it only where the
 * letter makes no brand or billing claim at all.
 */
export function isHeldSpamAnswer(
  snapshot: Pick<ReturnType<typeof screenerAdviceSnapshot>, "decision" | "destination" | "spam" | "confidence">,
  storedReason: string | null | undefined,
): boolean {
  return (storedReason === SPAM_HOLD_REASON || storedReason === BILLING_ADVISORY_REASON) && snapshot.decision === "hold" &&
    snapshot.destination === "ohmail/Screener" && !snapshot.spam && snapshot.confidence === 0;
}

/** Any brand or billing claim the check found: what a hold stored under the older shared reason may rest on. */
function claimsIdentity(s: SenderSignals): boolean {
  return Boolean(s.impersonation || s.urgentBrandImpersonation || s.billingImpersonation || s.brandMention || s.brandMismatch);
}

/** Retain a purchase's presentation unless the current safety boundary changes the advice. */
export function recheckScreenerSnapshot(
  snapshot: ReturnType<typeof screenerAdviceSnapshot>, rationale: string, signals: SenderSignals,
  storedReason: string | null,
): ReturnType<typeof screenerAdviceSnapshot> & { rationale: string } {
  const held = isHeldSpamAnswer(snapshot, storedReason);
  // A spam hold named the verdict even before we saved the model fields.
  const marked = held && storedReason === SPAM_HOLD_REASON && snapshot.modelSpam === undefined && !snapshot.modelDestination
    ? { ...snapshot, modelSpam: true } : snapshot;
  const display = displayedScreenerAdvice(marked, signals);
  if (display.holdReason) return { ...display, rationale: "" };
  if (display.spam && display.modelConfidence === display.confidence) return { ...display, rationale };
  if (held && snapshot.modelSpam !== false &&
      (signals.shareLink || signals.unsolicitedMailing || signals.salesPitch || signals.coldOutreach ||
        (storedReason === SPAM_HOLD_REASON && snapshot.modelSpam && (signals.bulkMailing || signals.newCompanyDomain || signals.strangerReply))) &&
      (storedReason === SPAM_HOLD_REASON || !claimsIdentity(signals))) {
    // New evidence can corroborate an old answer. The stored score remains zero.
    const spam: CheckedSuggestion = { topic: snapshot.modelTopic, destination: "ohmail/Quarantine", confidence: SOFT_CEILING, rationale, spam: true };
    const capped = capSuggestion(spam, signals, "none");
    if (capped === spam || capped.reasonCode === "share_link") {
      return { ...screenerAdviceSnapshot(capped, signals, "people_and_replied"), modelConfidence: snapshot.modelConfidence, rationale };
    }
  }
  if ("modelSpam" in display && display.modelSpam) return { ...display, rationale };
  const proposal = { ...display, rationale };
  const keepScore = snapshot.modelSpam === true && snapshot.modelConfidence === snapshot.confidence;
  const input = { ...proposal, topic: snapshot.modelTopic };
  const checked = guardScreenerSuggestion(input, signals, storedReason, keepScore);
  if (checked === input && !(signals.ownDomainDestination && snapshot.decision !== "yes")) return proposal;
  const revised = screenerAdviceSnapshot(checked, signals, "people_and_replied");
  const advice = displayedScreenerAdvice({ ...snapshot, ...revised }, signals);
  return { ...advice, rationale: advice.holdReason ? "" : checked.rationale };
}
