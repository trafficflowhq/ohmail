/** The place, confidence and advice the Screener can show for one sender. */
import { senderKey } from "@ohmail/client-engine";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import type { DecisionDestination } from "./decision.js";
import { acceptDestOf } from "./screener-state.js";
import { noSuggestionKey, noSuggestionReason, type SuggestStanding } from "./no-suggestion.js";

export interface WordsLine {
  readonly key: string;
  readonly values?: Readonly<Record<string, string | number>>;
}

export interface SuggestionWords {
  /** Where a real suggestion files this sender: the slot's proposal. Null: nobody has chosen. */
  readonly dest: DecisionDestination | null;
  /** How sure the advice is, 0 to 1, where it is a real suggestion. */
  readonly sure: number | null;
  readonly badge: "aiHoldChip" | "aiNoAnswerChip" | null;
  readonly reason: WordsLine | null;
  /**
   * THE PLAIN LINE BESIDE A CHECK'S CHIP: the model's own reason where it gave one, else the check's
   * whole sentence. A chip and a percentage are never the only explanation. Null without a chip, where
   * {@link reason} already is the model's own sentence.
   */
  readonly why: WordsLine | null;
  /** A standing refusal or a failed automatic decision. */
  readonly lines: readonly WordsLine[];
}

/** What the suggestion run knows about senders it has no advice for. */
export interface NoAdvice {
  /** The refusal a run last met, standing until a later run contradicts it; null: none. */
  readonly standing: SuggestStanding | null;
  /** The senders a run is buying now, by sender key: the only licence for "a suggestion is coming". */
  readonly inFlight: ReadonlySet<string>;
  /** Settings lists the pane credits come from: the no-credits sentence names it only then. */
  readonly subscriptionPane: boolean;
}

/** Where no run stands (no control, no wire): nothing refuses and nothing is coming. */
export const NO_RUN: NoAdvice = { standing: null, inFlight: new Set<string>(), subscriptionPane: false };

type Ai = NonNullable<ScreenerSenderDTO["ai"]>;

const reasonValues = (ai: Ai): Record<string, string | number> => ({
  brand: ai.reasonBrand ?? "",
  count: ai.reasonCount ?? 0,
});

// Keep the original verdict for routing. Reject the entire sentence if it exposes implementation vocabulary.
function plainRationale(text: string): WordsLine | null {
  const value = text
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .trim();
  if (!value || /^quarantine$/i.test(value) || /\w_\w|[`{}]/u.test(value)) return null;
  if (
    /\b(?:ohboxbar|ohboxpolicy|senderfacts|learnedwords|recentcorrections|headersdigest|fewshot|settings\.screener|ohmail\/\w+)\b/i.test(
      value,
    )
  )
    return null;
  return { key: "aiWhy", values: { why: value } };
}

function reasonOf(ai: Ai): WordsLine | null {
  if (ai.reasonCode === "personal_letter") return { key: "aiReasonLine.personal_letter" };
  if (ai.reasonCode === "impersonation") {
    return ai.reasonBrand ? null : { key: "senderCheck.billingClaim" };
  }
  if (ai.reasonCode) return { key: `aiReasonChip.${ai.reasonCode}`, values: reasonValues(ai) };
  return plainRationale(ai.rationale);
}

/** The line under a check's chip: the model's own words, else the check's sentence. */
function whyOf(ai: Ai): WordsLine | null {
  if (!ai.reasonCode || ai.reasonCode === "impersonation" || ai.reasonCode === "personal_letter") return null;
  return plainRationale(ai.rationale) ?? { key: `aiReasonLine.${ai.reasonCode}`, values: reasonValues(ai) };
}

export function suggestionWords(sender: ScreenerSenderDTO, why: NoAdvice): SuggestionWords {
  const ai = sender.ai;
  const dest = acceptDestOf(sender);
  const badge = ai?.noAnswer
    ? "aiNoAnswerChip"
    : ai?.dest === "screener"
      ? dest === null
        ? "aiHoldChip"
        : null
      : null;
  const lines: WordsLine[] = [];
  if (!ai) {
    const reason = noSuggestionReason(why.standing, why.inFlight.has(senderKey(sender.from.address)));
    const key = noSuggestionKey(reason, why.standing, why.subscriptionPane);
    if (key !== null) lines.push({ key });
  }
  if (ai?.actRefused) lines.push({ key: "aiActRefused" });
  const spam = dest === "spam" && (ai?.modelSpam || ai?.modelConfidence !== undefined);
  let reason: WordsLine | null = null;
  if (badge) reason = { key: ai?.holdReason ? `aiHold.${ai.holdDetail ?? ai.holdReason}` : "aiHold.missing" };
  else if (ai && spam) reason = plainRationale(ai.rationale) ?? { key: "aiSpamLine" };
  else if (ai && sender.checked?.reason !== "impersonation") reason = reasonOf(ai);
  return {
    dest,
    sure:
      dest !== null && ai ? (ai.modelConfidence ?? (ai.dest === "screener" ? null : ai.confidence)) : null,
    badge,
    reason,
    why: ai && !spam && badge === null && sender.checked?.reason !== "impersonation" ? whyOf(ai) : null,
    lines,
  };
}
