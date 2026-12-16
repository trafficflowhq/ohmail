import { sql, type SQL } from "drizzle-orm";
import { messages } from "@trafficflow/db";
import { GOOGLE_SHARES, SHARE_NOTICES, SHARE_RELAYS } from "@trafficflow/core/mail";

/** The queue and release offer use the same relay names and notification patterns as the gate. */
export function relayShareSql(): SQL {
  let name = sql`' ' || lower(${messages.fromName})`;
  for (const mark of ["(", "[", "\t", "\n", "\r", "\u00a0"]) name = sql`replace(${name}, ${mark}, ' ')`;
  const address = sql`rtrim(lower(trim(${messages.fromAddress})), '.')`;
  const domains = SHARE_RELAYS.map(domain =>
    sql`(${address} like ${"%@" + domain} or ${address} like ${"%." + domain})`);
  const google = GOOGLE_SHARES.map(([local, host]) => sql`${address} = ${local + "@" + host}`);
  const notices = SHARE_NOTICES.map(([local, host, phrase]) =>
    sql`(${address} = ${local + "@" + host} and lower(${messages.subject}) like ${"%" + phrase + "%"})`);
  return sql`(case when ${name} like '% via %' then (${sql.join(domains, sql` or `)}) else (${sql.join([...google, ...notices], sql` or `)}) end)`;
}
