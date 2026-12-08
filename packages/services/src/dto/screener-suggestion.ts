import { and, eq, sql } from "drizzle-orm";
import {
  capSuggestion, reasonDetail, resolveOhboxPolicy, suggestionAdvice, type CheckedSuggestion,
} from "@trafficflow/core/mail";
import {
  accountSettings, isScreenerActRefusal, messages, readScreenerAdvice, routingDecisions,
  SCREENER_LEARNED_SUGGESTION_STATUS, SCREENER_SUGGESTION_FAILED, SCREENER_SUGGESTION_PROVENANCE, senderIsDecidedSql,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import type { ScreenerSuggestionDTO } from "@ohmail/wire";
import { bridgeTx, type Db } from "../context.js";
import { conversationsOf, markCorrespondents, senderSignalsByMessage } from "../screener-service.js";

/**
 * A bought suggestion as the delta serves it — the VERDICT, derived exactly as the page derives
 * it (`screener-advice.ts`), never the stored `rationale`. Provenance-scoped: a change row that
 * named a pipeline decision's id materializes NOTHING here, so a mistyped change can never
 * smuggle a `routing_decision` (with the model's text) out under this type. The sender check
 * runs over the ONE message the advice was bought about — `campaign` is a set-scoped signal, so
 * the page read can name it where this cannot; the page stays the richer reader, and the
 * activation re-read remains the backstop that serves it.
 */
export async function materializeScreenerSuggestion(
  db: Db, accountId: string, id: string,
): Promise<ScreenerSuggestionDTO | null> {
  const [r] = await db.select({
    id: routingDecisions.id,
    messageId: routingDecisions.messageId,
    destination: routingDecisions.destination,
    status: routingDecisions.status,
    topic: routingDecisions.screenerTopic,
    confidence: routingDecisions.confidence,
    rationale: routingDecisions.rationale,
    spam: routingDecisions.spam,
    senderReason: routingDecisions.senderReason,
    createdAt: routingDecisions.createdAt,
    updatedAt: routingDecisions.updatedAt,
    actRefusedAt: routingDecisions.actRefusedAt,
    actRefusal: routingDecisions.actRefusal,
    fromAddress: messages.fromAddress,
    fromName: messages.fromName,
    subject: messages.subject,
    snippet: messages.snippet,
    threadId: messages.threadId,
    authVerdict: messages.authVerdict,
  }).from(routingDecisions)
    .innerJoin(messages, and(
      eq(messages.id, routingDecisions.messageId),
      eq(messages.accountId, accountId),
    ))
    .where(and(
      eq(routingDecisions.id, id),
      eq(routingDecisions.accountId, accountId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      sql`not ${senderIsDecidedSql(dialect(db), accountId, sql`lower(${messages.fromAddress})`)}`,
    )).limit(1);
  if (!r) return null;
  if (r.status === SCREENER_SUGGESTION_FAILED) return {
    id: r.id, messageId: r.messageId, senderKey: r.fromAddress.toLowerCase(),
    decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0, failed: true,
    boughtAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    actRefusedAt: null, actRefusal: null,
  };
  const { senderReason, snapshot } = readScreenerAdvice(r.senderReason);
  const display = snapshot ?? await readLegacyScreenerAdvice(db, accountId, r, senderReason);
  return {
    id: r.id,
    messageId: r.messageId,
    ...(r.topic ? { topic: r.topic } : {}),
    senderKey: r.fromAddress.toLowerCase(),
    ...display,
    ...(r.status === SCREENER_LEARNED_SUGGESTION_STATUS ? { personalized: true as const } : {}),
    ...(r.status === SCREENER_LEARNED_SUGGESTION_STATUS && display.destination === "ohmail/Screened"
      && r.rationale === "You usually screen out webinar invitations" && !display.reasonCode
      ? { learnedReason: "webinar" as const } : {}),
    boughtAt: r.createdAt.toISOString(),
    updatedAt: (r.updatedAt ?? r.createdAt).toISOString(),
    // The act on suggestions tried to file this sender and was refused. Both or neither.
    actRefusedAt: r.actRefusedAt && isScreenerActRefusal(r.actRefusal) ? r.actRefusedAt.toISOString() : null,
    actRefusal: r.actRefusedAt && isScreenerActRefusal(r.actRefusal) ? r.actRefusal : null,
  };
}

/** Older suggestions predate purchase snapshots. Preserve their evidence checks without rebuying. */
async function readLegacyScreenerAdvice(db: Db, accountId: string, r: {
  messageId: string; fromAddress: string; fromName: string | null; subject: string;
  snippet: string; threadId: string | null; authVerdict: string | null; destination: string; confidence: number | null;
  rationale: string | null; spam: boolean;
}, senderReason: string | null) {
  const [pref] = await db.select({ ohboxPolicy: accountSettings.ohboxPolicy })
    .from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
  const policy = resolveOhboxPolicy(pref?.ohboxPolicy ?? null);
  const tx = bridgeTx(db);
  const signalsByMessage = senderSignalsByMessage([r], await conversationsOf(tx, accountId, [r]));
  await markCorrespondents(tx, accountId, [r], signalsByMessage);
  const signals = signalsByMessage.get(r.messageId);
  const first = suggestionAdvice(r.destination, r.spam, r.rationale ?? "", policy);
  const proposal: CheckedSuggestion = {
    destination: first.destination, confidence: r.confidence ?? 0, rationale: r.rationale ?? "", spam: first.spam,
  };
  const capped = signals ? capSuggestion(proposal, signals, senderReason) : proposal;
  return {
    ...suggestionAdvice(capped.destination, capped.spam, capped.rationale, policy),
    confidence: capped.confidence,
    ...(signals && capped.reasonCode ? { reasonCode: capped.reasonCode, ...reasonDetail(signals, capped.reasonCode) } : {}),
  };
}
