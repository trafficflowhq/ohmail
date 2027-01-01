import { sql } from "drizzle-orm";
import { changeLog, folderState, messages } from "@trafficflow/db";

/**
 * An arrival still unread in the Ohbox when the wake is sent: a letter moved in that arrived within the
 * day before, or one just stored that arrived within three, for a server that slept over a weekend. A
 * letter coming back from the Screener after months, let in by a pass or by the person's own press
 * elsewhere, is no new mail and rings no closed phone; nor is an old one of a mailbox read for the first
 * time.
 */
export function ohboxArrival() {
  return sql`${changeLog.entityType} = 'message'
    and (${changeLog.op} = 'create'
      or (${changeLog.op} = 'move' and ${changeLog.meta} ->> 'to' = 'INBOX'))
    and exists (
      select 1 from ${messages}
      join ${folderState} on ${folderState.messageId} = ${messages.id}
      where ${messages.id} = ${changeLog.entityId}
        and coalesce(${messages.arrivedAt}, ${messages.createdAt}) >= ${changeLog.createdAt}
          - case when ${changeLog.op} = 'create' then interval '3 days' else interval '1 day' end
        and ${messages.accountId} = ${changeLog.accountId}
        and ${folderState.desiredFolder} = 'INBOX'
        and ${messages.unread}
        and ${messages.deletedAt} is null
    )`;
}
