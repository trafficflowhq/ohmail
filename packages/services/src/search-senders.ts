import { sql, type SQL } from "drizzle-orm";
import { authScreensSql } from "@trafficflow/db";
import type { Dialect } from "@trafficflow/db/dialect";

/** Collapse repeated From headers before normalising their text or choosing each address's display name. */
export function senderDirectory(
  letters: SQL,
  accountMail: SQL,
  nameCutoff: SQL,
  d: Dialect,
): SQL {
  return sql`
    with headers as (
      select from_address, from_name, auth_verdict, count(*) as n, max(date) as recent,
        max(date) filter (where date <= ${nameCutoff}) as named_at
      from ${letters} m where ${accountMail}
      group by from_address, from_name, auth_verdict
    ), names as (
      select lower(trim(from_address)) as address,
        case when ${authScreensSql(sql`auth_verdict`)} then '' else trim(coalesce(from_name, '')) end as name,
        case when auth_verdict = 'pass' then 1 else 0 end as verified, n, recent, named_at
      from headers
    ), ranked as (
      select address, name, sum(n) over (partition by address) as total,
        max(recent) over (partition by address) as latest,
        row_number() over (partition by address order by
          case when ${d.hasNonBlank(sql`name`)} then 1 else 0 end desc, verified desc,
          named_at desc nulls last, length(name) desc, name desc) as pos
      from names
    )
    select address, name, total, latest from ranked where pos = 1 and address like '%@%'
  `;
}
