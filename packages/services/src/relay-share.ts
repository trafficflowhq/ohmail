import { and, eq, inArray } from "drizzle-orm";
import { messageBodies, messages, mailboxes, hasCapability, type AppliedScreenerRow } from "@trafficflow/db";
import {
  shareRelay,
  shareVerdict,
  trustedAuthResults,
  claimsMultipleAuthors,
} from "@trafficflow/core/mail";
import { mailboxProviderAuthservIds, makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { CAPABILITY_SHARE_RULES } from "@trafficflow/core/adapters/organizer-lease";
import type { ShareNotice } from "@ohmail/wire";
import type { ServiceContext } from "./context.js";

export { relayShareSql, relayShareOfRowSql, relaySenderSql } from "@trafficflow/core/adapters/drizzle-repo";

type Letter = Pick<
  AppliedScreenerRow,
  "messageId" | "mailboxId" | "fromAddress" | "fromName" | "subject" | "snippet" | "authVerdict"
>;

/** Resolve the stored representative again on a press. Nothing in the posted body supplies a service or a recipient. */
export async function shareNotices(ctx: ServiceContext, rows: readonly Letter[], highlight = false) {
  const notices = new Map<string, ShareNotice>();
  const candidates = new Map<string, Letter>();
  for (const row of rows) {
    const relay = shareRelay(row.fromAddress, row.fromName, row.subject, row.snippet);
    if (!relay) continue;
    notices.set(row.messageId, { service: relay.service });
    if (relay.policy === "pair" && row.authVerdict === "pass") candidates.set(row.messageId, row);
  }
  if (!candidates.size) return notices;
  const bodies = await ctx.db
    .select({
      id: messageBodies.messageId,
      headers: messageBodies.headers,
      role: mailboxes.organizerRole,
      capabilities: mailboxes.organizedByCapabilities,
    })
    .from(messageBodies)
    .innerJoin(messages, and(eq(messages.id, messageBodies.messageId), eq(messages.accountId, ctx.accountId)))
    .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, ctx.accountId)))
    .where(
      and(
        eq(messageBodies.accountId, ctx.accountId),
        inArray(messageBodies.messageId, [...candidates.keys()]),
      ),
    );
  const providers = new Map<string, ReadonlySet<string>>();
  const repo = makeDrizzleRepo(ctx.db);
  for (const body of bodies) {
    if (body.role === "reader" && !hasCapability(body.capabilities, CAPABILITY_SHARE_RULES)) continue;
    const row = candidates.get(body.id)!;
    const headers = body.headers as Record<string, string[]> | null;
    if (!headers || claimsMultipleAuthors(headers.from)) continue;
    const trusted = providers.get(row.mailboxId) ?? (await mailboxProviderAuthservIds(ctx.db, row.mailboxId));
    providers.set(row.mailboxId, trusted);
    const { pair } = shareVerdict(
      row.fromAddress,
      row.fromName,
      row.subject,
      headers["reply-to"],
      trustedAuthResults(headers, trusted),
      row.snippet,
    );
    if (pair)
      notices.set(body.id, {
        service: pair.service,
        address: pair.address,
        written: highlight && (await repo.hasWrittenTo(ctx.accountId, pair.address)),
      });
  }
  return notices;
}
