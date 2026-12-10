import { sql } from "drizzle-orm";
import { changeLog, folderState, messages } from "@trafficflow/db";

/** An arrival still unread in the Ohbox when the wake is sent. */
export function ohboxArrival() {
  return sql`${changeLog.entityType} = 'message'
    and (${changeLog.op} = 'create'
      or (${changeLog.op} = 'move' and ${changeLog.meta} ->> 'to' = 'INBOX'))
    and exists (
      select 1 from ${messages}
      join ${folderState} on ${folderState.messageId} = ${messages.id}
      where ${messages.id} = ${changeLog.entityId}
        and ${messages.accountId} = ${changeLog.accountId}
        and ${folderState.desiredFolder} = 'INBOX'
        and ${messages.unread}
        and ${messages.deletedAt} is null
    )`;
}
