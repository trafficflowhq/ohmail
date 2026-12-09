/**
 * ACKNOWLEDGING THE ORGANIZER NOTICE AND READING A FOLDER'S SUMMARY, over an injected transport and with no door in
 * this module: the desktop window hands in its bridge, the phone page its own. `POST
 * /mailboxes/:id/organizer-notice/dismiss` stamps one instant on the caller's own mailbox row, so every device agrees
 * the change has been seen; `GET /folders/:id/summary` gives the numbers a folder's Delete confirm says.
 */
import type { FolderSummaryWire, OrganizerNoticeWire } from "./wires.js";

type Request = (path: string, init?: RequestInit) => Promise<Response>;

/** Rejects with the status and the code: the notice says why from them (offline, 402 access). */
export function organizerNoticeVia(fetchImpl: Request): OrganizerNoticeWire {
  return async (mailboxId) => {
    const res = await fetchImpl(`/mailboxes/${encodeURIComponent(mailboxId)}/organizer-notice/dismiss`, {
      method: "POST",
    });
    if (!res.ok) {
      const code = await res.json().then(
        (b: { error?: { code?: unknown } }) => b?.error?.code,
        () => undefined,
      );
      throw Object.assign(new Error(`${res.status}`), { status: res.status, code });
    }
    return undefined;
  };
}

/** A folder's summary, or `null` when the door would not say: the confirm then says its sentence without numbers. */
export function folderSummaryVia(fetchImpl: Request): FolderSummaryWire {
  return async (folderId) => {
    const response = await fetchImpl(`/folders/${encodeURIComponent(folderId)}/summary`);
    return response.ok ? await response.json() : null;
  };
}
