/**
 * A ROW THAT STANDS FOR ITS CONVERSATION (Search's, as the Ohbox's): its verbs follow the Ohbox row's rule. Move and
 * Delete from its menu act on the row's own letter (`CONVERSATION_ROW_MOVE`, the Ohbox row's `"letter"`); reading it
 * reads the conversation's unread letters that others wrote, as the Ohbox row's Done does, the row's letter when there
 * is none on this device. A row whose conversation is its letter alone (held at the gate, or with no thread: its search
 * key, `searchConversationKeyOf`) reads that letter alone, never the placed conversation a header threaded it into.
 */
import type { EngineMessage } from "@ohmail/wire";
import { isOwnSent, searchConversationKeyOf, threadOf, type EntityReader } from "@ohmail/client-engine";
import type { MoveSubject } from "../press/actions.js";

/** What Move and Delete from a conversation row's menu act on. */
export const CONVERSATION_ROW_MOVE: MoveSubject = "letter";

/** The letters reading a conversation row reads. */
export function conversationRowReads(reader: EntityReader, m: EngineMessage): string[] {
  if (searchConversationKeyOf(m) === `msg:${m.id}`) return [m.id];
  const members = threadOf(reader, m.id);
  // The row's own letter may live only in a page, not in the mirrored list the thread walks.
  const extra =
    members.length > 0 && !members.some((x) => x.id === m.id)
      ? reader.get<EngineMessage>("message", m.id)
      : undefined;
  const ids = (extra ? [...members, extra] : members)
    .filter((x) => x.unread && !isOwnSent(x))
    .map((x) => x.id);
  return ids.length > 0 ? ids : [m.id];
}
