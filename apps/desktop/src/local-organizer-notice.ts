/**
 * ACKNOWLEDGING THE ORGANIZER NOTICE FROM THIS WINDOW — the desktop half of one shared line.
 * The shared shell shows a quiet line when who organizes a mailbox has changed, with one press
 * that makes it go for good; the published bundle aliases the Cloud client to a refusing stub,
 * so the wire is injected by whichever host mounted it. One transport serves both doors:
 * `POST /mailboxes/:id/organizer-notice/dismiss` stamps one instant on the caller's own
 * mailbox row — standalone out of the store on this machine, Cloud through the write-through
 * proxy with the session's bearer. The acknowledgement lives on the row, not in a local
 * preference, so a phone, a browser tab and this window agree the change has been seen.
 */
import { organizerNoticeVia } from "@ohmail/app/host";
import { bridgeFetch } from "./bridge-fetch.js";

export const organizerNoticeOverBridge = organizerNoticeVia(bridgeFetch);
