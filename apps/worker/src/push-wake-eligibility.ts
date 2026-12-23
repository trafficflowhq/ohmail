import { sql } from "drizzle-orm";
import { changeLog, folderState, messages } from "@trafficflow/db";

/**
 * An arrival still unread in the Ohbox when the wake is sent: a letter just stored, or one moved in
 * that arrived within the day before. A letter coming back from the Screener after months, let in by a
 * pass or by the person's own press elsewhere, is no new mail and rings no closed phone.
 */
export function ohboxArrival() {
  return sql`${changeLog.entityType} = 'message'
    and (${changeLog.op} = 'create'
      or (${changeLog.op} = 'move' and ${changeLog.meta} ->> 'to' = 'INBOX'))
    and exists (
      select 1 from ${messages}
      join ${folderState} on ${folderState.messageId} = ${messages.id}
      where ${messages.id} = ${changeLog.entityId}
        and (${changeLog.op} = 'create'
          or coalesce(${messages.arrivedAt}, ${messages.createdAt}) >= ${changeLog.createdAt} - interval '1 day')
        and ${messages.accountId} = ${changeLog.accountId}
        and ${folderState.desiredFolder} = 'INBOX'
        and ${messages.unread}
        and ${messages.deletedAt} is null
    )`;
}
