import type { Route } from "../router.js";
import { syncRoutes } from "./sync.js";
import { eventsRoutes } from "./events.js";
import { pushRoutes } from "./push.js";
import { mailboxRoutes } from "./mailboxes.js";
import { rulesRoutes } from "./rules.js";
import { messageRoutes } from "./messages.js";
import { draftFromTextRoutes } from "./draft-from-text.js";
import { threadRoutes } from "./threads.js";
import { screenerRoutes } from "./screener.js";
import { trashRoutes } from "./trash.js";
import { screeningRoutes } from "./screening.js";
// Mail 0083. See the mount below: THE STANDALONE DOOR HAD NO SCREENING WINDOW AT ALL.
import { consentRoutes } from "./consent.js";
import { approvalRoutes } from "./approvals.js";
import { organizerRequestRoutes } from "./organizer-requests.js";
import { triageRoutes } from "./triage.js";
import { searchRoutes } from "./search.js";
import { privacyRoutes } from "./privacy.js";
import { unsubscribeRoutes } from "./unsubscribe.js";
import { contactsRoutes } from "./contacts.js";
import { snippetsRoutes } from "./snippets.js";
import { notifyRoutes } from "./notify.js";
import { awayRoutes } from "./away.js";
import { attachmentRoutes } from "./attachments.js";
import { kbRoutes } from "./kb.js";
import { tagsRoutes } from "./tags.js";
import { foldersRoutes } from "./folders.js";
import { draftsRoutes } from "./drafts.js";
// Yes, Maybe or No on an invitation, sent by mail: a desktop and a phone that organize on their own answer too.
import { invitationRoutes } from "./invitations.js";
// Send later with files, kept as the composition's `scheduledFiles` declares (mail 0179, 0180).
import { scheduleFilesRoutes } from "./schedule-files.js";
import { workflowsRoutes } from "./workflows.js";
import { healthRoutes } from "./health.js";
// `GET /hello` — server identity + capability negotiation, mounted in EVERY composition so a
// client never has to learn what a server is by probing routes that exist on one table and not
// another. This host answers `flavor: "local"` from the descriptor its composition root injects.
import { helloRoutes } from "./hello.js";

/**
 * The mail-only route table — what a single-user engine serves. A separate array, not a filter
 * over {@link apiRoutes}: a filter still imports every route module into the artifact. Absent:
 * the auth routes (the engine mints one session per launch; the machine's login is the boundary);
 * `billing`/`waitlist`; `account` (deleting the data directory IS the erasure); `ai-settings`
 * (desktop is BYO); `internal`/`admin` (attack surface on one person's machine). `screening`
 * looks absent and is not: `GET/PATCH /account/screening` is mounted here. `events` stays despite
 * SSE off: a finite 503 the adapter tolerates; dropping the module would answer 404 — a different
 * contract for no gain.
 */
export const localRoutes: Route[] = [
  ...healthRoutes,
  ...helloRoutes,
  ...syncRoutes,
  ...eventsRoutes,
  ...pushRoutes,
  ...mailboxRoutes,
  ...rulesRoutes,
  ...messageRoutes,
  ...draftFromTextRoutes,
  ...threadRoutes,
  ...screenerRoutes,
  ...trashRoutes,
  ...screeningRoutes,
  ...consentRoutes,
  /* The standalone engine owns the IMAP connection, so folder commands use the same route
     module as the hosted table and its local worker-facing service. */
  ...foldersRoutes,
  ...approvalRoutes,
  ...organizerRequestRoutes,
  ...triageRoutes,
  ...searchRoutes,
  ...privacyRoutes,
  ...unsubscribeRoutes,
  ...contactsRoutes,
  ...snippetsRoutes,
  ...notifyRoutes,
  ...awayRoutes,
  ...attachmentRoutes,
  ...kbRoutes,
  ...tagsRoutes,
  ...draftsRoutes,
  ...invitationRoutes,
  ...scheduleFilesRoutes,
  ...workflowsRoutes,
];
