import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { pgOnly, type dialect } from "@trafficflow/db/dialect";
import { messageBodies, messages, mailboxes, notGoneSql, hasCapability, type AppliedScreenerRow } from "@trafficflow/db";
import {
  SHARE_PHRASES,
  SHARE_MARKS,
  NOTIFICATIONS,
  SHARE_RELAYS,
  shareRelay,
  shareVerdict,
  trustedAuthResults,
  claimsMultipleAuthors,
} from "@trafficflow/core/mail";
import { mailboxProviderAuthservIds, makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { CAPABILITY_SHARE_RULES } from "@trafficflow/core/adapters/organizer-lease";
import type { ShareNotice } from "@ohmail/wire";
import type { ServiceContext } from "./context.js";

interface RelayColumns { fromAddress: SQL; fromName: SQL; subject: SQL; snippet: SQL }

const OWN_COLUMNS = (): RelayColumns => ({
  fromAddress: sql`${messages.fromAddress}`, fromName: sql`${messages.fromName}`,
  subject: sql`${messages.subject}`, snippet: sql`${messages.snippet}`,
});

/**
 * WHETHER THE ADDRESS IS UNDER A RELAY DOMAIN — the cheap half, on the address alone. Every arm of
 * {@link relayShareSql} needs it (a notification sender, a "via" name and Dropbox all name a relay
 * domain), so a letter that fails it is no relay share, and the costly word tests on its name,
 * subject and snippet never run for it.
 */
function relayDomainSql(fromAddress: SQL, d?: ReturnType<typeof dialect>): SQL {
  const address = sql`rtrim(lower(trim(${fromAddress})), '.')`;
  const patterns = SHARE_RELAYS.flatMap((domain) => ["%@" + domain, "%." + domain]);
  // Reject unrelated senders with one fixed-width suffix lookup. A suffix
  // alone never admits a relay: the full domain and boundary must match.
  if (d?.name === "pg") {
    const width = Math.min(...SHARE_RELAYS.map((domain) => domain.length));
    const suffixes = [...new Set(SHARE_RELAYS.map((domain) => domain.slice(-width)))];
    return pgOnly(sql`(case when right(${address}, ${width}) in (${sql.join(suffixes.map((s) => sql`${s}`), sql`, `)})
      then ${address} like any(array[${sql.join(patterns.map((pattern) => sql`${pattern}`), sql`, `)}])
      else false end)`);
  }
  return sql`(${sql.join(patterns.map((pattern) => sql`${address} like ${pattern}`), sql` or `)})`;
}

/**
 * The queue and release offer use the same relay names and notification patterns as the gate.
 * Guarded by {@link relayDomainSql}: 2.1.28 evaluated the word tests (thirteen nested `replace`s
 * per field, one copy per phrase) for every held letter, a third of the queue statement's time.
 */
export function relayShareSql(cols: RelayColumns = OWN_COLUMNS()): SQL {
  return sql`(case when ${relayDomainSql(cols.fromAddress)} then ${relayShareWordsSql(cols)} else false end)`;
}

/**
 * {@link relayShareSql} for a window's argument: only `id` and `from_address` are read from the
 * row, so the window's sort carries no name, subject or snippet (the width `heldSenderKeys` keeps
 * out of it), and the letter's words are read by id only under a relay domain.
 */
export function relayShareOfRowSql(id: SQL, fromAddress: SQL): SQL {
  const rs = sql.identifier("relay_row");
  const col = (name: string) => sql`${rs}.${sql.identifier(name)}`;
  const own = relayShareWordsSql({
    fromAddress: col(messages.fromAddress.name), fromName: col(messages.fromName.name),
    subject: col(messages.subject.name), snippet: col(messages.snippet.name),
  });
  return sql`(${relayDomainSql(fromAddress)} and exists (select 1 from ${messages} ${rs}
    where ${col(messages.id.name)} = ${id} and ${own}))`;
}

/** Only a service that actually relayed a share in this account needs per-letter activity.
 * The check includes an admitted share so letting it in cannot revive a retired invoice. */
export function relaySenderSql(d: ReturnType<typeof dialect>, accountId: string, fromAddress: SQL, gone: readonly string[]): SQL {
  const live = notGoneSql(d, sql`rs.mailbox_id`, gone);
  const words = relayShareWordsSql({
    fromAddress: sql`rs.from_address`, fromName: sql`rs.from_name`, subject: sql`rs.subject`, snippet: sql`rs.snippet`,
  });
  const source = sql`from messages rs join folder_state rf on rf.message_id = rs.id
    where rs.account_id = ${d.castUuid(accountId)}
      and rs.deleted_at is null ${live ? sql`and ${live}` : sql``}
      and rf.desired_folder in ('INBOX', 'ohmail/Screener')`;
  // Under row security Postgres cannot seek by lower(from_address). Build the
  // set once, only if a held letter needs it. The device can seek directly.
  const sender = sql`lower(${fromAddress})`;
  const relayed = d.name === "pg"
    ? sql`(${sender} in (select lower(rs.from_address) ${source}
        and case when ${relayDomainSql(sql`rs.from_address`, d)} then ${words} else false end)) is true`
    : sql`exists (select 1 ${source} and lower(rs.from_address) = ${sender} and ${words})`;
  return sql`(case when ${relayDomainSql(fromAddress, d)} then ${relayed} else false end)`;
}

function relayShareWordsSql(cols: RelayColumns): SQL {
  const words = (input: SQL) => {
    let text = sql`lower(${input})`;
    for (const mark of SHARE_MARKS) text = sql`replace(${text}, ${mark}, ' ')`;
    return sql`(' ' || ${text} || ' ')`;
  };
  const name = words(sql`coalesce(${cols.fromName}, '')`);
  const text = words(sql`${cols.subject} || '  ' || ${cols.snippet}`);
  const address = sql`rtrim(lower(trim(${cols.fromAddress})), '.')`;
  const domains = SHARE_RELAYS.map(
    (domain) => sql`(${address} like ${"%@" + domain} or ${address} like ${"%." + domain})`,
  );
  const dropbox = sql`(${address} like '%@dropbox.com' or ${address} like '%.dropbox.com'
    or ${address} like '%@dropboxmail.com' or ${address} like '%.dropboxmail.com')`;
  const notices = NOTIFICATIONS.map(({ domain, local, relay }) => {
    const pattern = local.replaceAll("_", "!_") + (local === "dse_na" ? "%" : "") + "@";
    const sender = sql`(${address} like ${pattern + domain} escape '!' or ${address} like ${pattern + "%." + domain} escape '!')`;
    return { sender, dedicated: !!relay.notificationOnly };
  });
  const markers = SHARE_PHRASES.map((phrase) => sql`${text} like ${"% " + phrase + " %"}`);
  const invitation = (field: SQL) =>
    sql`(${field} like '% shared with you %' or ${field} like '% shared % with you %')`;
  markers.push(sql`(${text} like '% shared %' and (not ${dropbox} or
    ${invitation(words(cols.subject))} or ${invitation(words(cols.snippet))}))`);
  const any = (dedicated: boolean) =>
    sql.join(
      notices.filter((n) => n.dedicated === dedicated).map((n) => n.sender),
      sql` or `,
    );
  return sql`(case when ${any(true)} then true
    when ${name} like '% via %' then (${sql.join(domains, sql` or `)})
    when ${dropbox} and (${name} like '% transfer %' or ${text} like '% transfer %') then true
    when ${dropbox} or ${any(false)} then (${sql.join(markers, sql` or `)})
    else false end)`;
}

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
