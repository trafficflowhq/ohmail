import type { ScreenerHoldReason, SenderReasonCode } from "@ohmail/wire";
import { canonicalDestination, type Destination } from "./types.js";
import { CLASSIFY_DESTINATIONS, declineNeedsReview, rationaleHoldsAtGate } from "./classify-prompt.js";
import type { OhboxPolicy } from "./rules.js";
import {
  BILLING_ADVISORY_REASON, capSuggestion, guardScreenerSuggestion, knownToTheAccount, SOFT_CEILING, SPAM_HOLD_REASON, type CheckedSuggestion,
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
  holdReason?: ScreenerHoldReason;
  modelTopic?: CheckedSuggestion["topic"]; modelSpam?: boolean; modelConfidence?: number; modelDestination?: Destination;
  reasonCode?: SenderReasonCode; reasonBrand?: string; reasonCount?: number;
} {
  return {
    ...suggestionAdvice(verdict.destination, verdict.spam, verdict.rationale,
      signals.ownDomainDestination ? "people_and_replied" : policy),
    confidence: verdict.confidence,
    ...(model?.topic ? { modelTopic: model.topic } : {}),
    ...(model ? { modelDestination: model.destination, modelConfidence: model.confidence, modelSpam: model.spam } : {}),
    ...(verdict.reasonCode ? { reasonCode: verdict.reasonCode, ...reasonDetail(signals, verdict.reasonCode) } : {}),
  };
}

function spamConflict(s: SenderSignals): ScreenerHoldReason | undefined {
  if (s.ownDomainDestination) return "colleague";
  if (s.shareLink) return "share";
  if (!knownToTheAccount(s)) return undefined;
  if (s.correspondent) return "correspondent";
  if (s.conversation) return "conversation";
  if (s.writtenToDomain) return "domain";
  // A letter that only reads like a personal one, an invitation or a receipt says nothing certain about its sender.
  return s.familiarSender ? "protected" : undefined;
}

/** Keep the filing verdict intact. The original score describes the Spam answer alone. */
export function displayedScreenerAdvice(snapshot: ReturnType<typeof screenerAdviceSnapshot>, signals: SenderSignals) {
  const { modelTopic: _topic, modelConfidence, modelDestination, modelSpam, ...display } = snapshot;
  const spam = modelSpam || modelDestination === "ohmail/Quarantine";
  if (snapshot.decision === "hold") {
    const holdReason = snapshot.holdReason ?? (spam ? spamConflict(signals)
      : modelDestination === "ohmail/Screened" || snapshot.destination !== "ohmail/Screener" ? "asked" : undefined);
    if (holdReason) return { ...display, holdReason };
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
