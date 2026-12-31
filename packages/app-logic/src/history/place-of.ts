import { physicalFolderOf } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";

/**
 * THE FOLDER HISTORY NAMES FOR A LETTER: where it lies on the mail server. A letter still in the server's Inbox that
 * the lists show in another place, such as an older one whose sender waits in the Screener, is said to be there: the
 * word is the one Search and the lists have for it.
 */
export function historyFolder(
  m: EngineMessage,
  placeOf: ReadonlyMap<string, string | null> | null | undefined,
): string {
  const lies = physicalFolderOf(m);
  return lies === "INBOX" ? (placeOf?.get(m.id) ?? lies) : lies;
}
