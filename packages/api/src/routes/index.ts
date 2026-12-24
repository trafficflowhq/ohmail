import { clientReportRoutes } from "./client-reports.js";
import { bootstrapRoutes } from "./bootstrap.js";
import type { Route } from "../router.js";
/* The auth surface, whole, from its own mail-safe module — see `auth.ts` for why it moved out of
 * this file. Re-exported below so every consumer of this barrel sees exactly what it did. */
import { authRoutes } from "./auth.js";
import { withManagedHandoff } from "./settings-handoff.js";
// Hosted browser approval accepts desktop and phone requests.
import { desktopApprovalRoutes } from "./desktop-approval.js";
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
/* The send's direct-upload transport, for SERVER compositions that own object storage — this
 * hosted table and the standalone server's (`routes/self-host.ts`), each minting signed upload
 * grants against its own bucket. `routes/local.ts` deliberately does not name it, and not by
 * convention: a desktop engine runs its send in the same process as its own SMTP dial, so there
 * is no request body between the compose form and the wire — nothing to stage around, and no
 * business writing somebody's attachment bytes into a server's storage. */
import { attachmentStagingRoutes } from "./attachment-staging.js";
import { kbRoutes } from "./kb.js";
import { tagsRoutes } from "./tags.js";
/* The folder VERBS (FOLDERS-SPEC.md stage 2) — create / rename / delete as recorded user
 * commands the WORKER executes. Hosted-table only in effect: the standalone local door wires no
 * `folderOps` service, and its settings surface withholds the pane (§17). */
import { foldersRoutes } from "./folders.js";
import { draftsRoutes } from "./drafts.js";
// Yes, Maybe or No on an invitation, sent by mail (mail 0204).
import { invitationRoutes } from "./invitations.js";
// Send later with files, kept sealed by this host until the letter goes (mail 0180).
import { draftFilesRoutes } from "./draft-files.js";
import { scheduleFilesRoutes } from "./schedule-files.js";
import { workflowsRoutes } from "./workflows.js";
import { proposalsRoutes } from "./proposals.js";
import { waitlistRoutes } from "./waitlist.js";
import { accountRoutes } from "./account.js";
import { exportRoutes } from "./export.js";
import { aiSettingsRoutes } from "./ai-settings.js";
import { screeningRoutes } from "./screening.js";
import { consentRoutes } from "./consent.js";
import { healthRoutes } from "./health.js";
// SIDE-EFFECT IMPORT, and the side effect is the point: it registers the both-halves schema
// census that `/health` probes with. The local route table deliberately omits this line — see
// `health-census.ts` — so the Cloud table names stay out of the shipped desktop engine.
import "./health-cloud.js";
import { helloRoutes } from "./hello.js";
import { internalRoutes } from "./internal.js";
import { adminRoutes } from "./admin.js";
import { adminStaffRoutes } from "./admin-staff.js";
import { adminActionRoutes } from "./admin-actions.js";
/* Cloud 0009 — the Entra application registration the operator manages from the console. HOSTED
 * ONLY, and not merely by convention: it reads `oauth_provider_config`, a CLOUD table, and its
 * authority is a `staff_users` session. `routes/local.ts` deliberately does not name it. */
import { adminOAuthRoutes } from "./admin-oauth.js";
/* Cloud 0009 — Exchange Online / Microsoft 365 web onboarding: start, the redirect bounce, and complete. Three routes
 * and not two; `mailbox-oauth.ts`'s header states why the callback cannot do the work (the
 * `SameSite=Strict` session cookie is withheld on a cross-site top-level navigation). */
import { mailboxOAuthRoutes } from "./mailbox-oauth.js";
/* Gmail and Google Workspace by "Sign in with Google": the same three steps with Google's client. HOSTED
 * ONLY: the managed host arms it (`deps.googleMail`); `routes/self-host.ts` does not name it. */
import { googleMailOAuthRoutes } from "./mail-oauth-google.js";
/* Which provider hosts a domain's mail, from DNS alone, for the connect forms to pre-fill. HOSTED
 * ONLY: `routes/local.ts` does not name it. */
import { mailboxDiscoverRoutes } from "./mailbox-discover.js";
/* THE PAIRING CEREMONY — mint/list/revoke (session + step-up) and the anonymous redeem. On this
 * table it is DEVICE PAIRING and nothing else, enforced by the dependency bag rather than by a
 * variant handler: the hosted deployment wires no `services.inviteRedeem`, so both invite arms
 * refuse `validation_failed` (mint and redeem alike — see `pair.ts`'s header for why the two
 * refusals are one fact). This mount is what lights the managed card in the mobile picker: the
 * webapp's Devices pane mints a QR, the phone redeems `${origin}/pair#<token>` for a bearer
 * pair, and `apps/api-vercel` flips `hello.features.pairing` to `true` in the same change. The
 * redeem answers tokens in the BODY with zero `Set-Cookie` — a token shown on a screen must not
 * be spendable into a browser session — pinned by the census in `pair-hosted.test.ts`. */
import { pairRoutes } from "./pair.js";

export { authRoutes } from "./auth.js";
export { desktopApprovalRoutes } from "./desktop-approval.js";

/* Three groups on their own, for the suites that mount one surface alone. */
export const screenerRoutesGroup: Route[] = screenerRoutes;
export const privacyRoutesGroup: Route[] = privacyRoutes;
export const unsubscribeRoutesGroup: Route[] = unsubscribeRoutes;

/**
 * The full route table; `apps/web` and tests mount it into `createApp`, and route `options` drive
 * the pipeline. No count is written here: an earlier sentence claimed one, was wrong, and two
 * documents quoted it — trust `apiRoutes.length`, which the enrollment sweep and the
 * `test/spend-gate.test.ts` census assert against directly. Every entry declares `cost` ({@link
 * CostClass}), a required field: adding a route without saying what it causes does not compile,
 * and `withSpendGate` refuses an undeclared one at runtime. The three mailbox mutations are
 * additionally step-up-gated and write envelope-encrypted credentials.
 */
export const apiRoutes: Route[] = [
  ...bootstrapRoutes,
  ...healthRoutes,
  ...helloRoutes,
  ...internalRoutes,
  ...adminRoutes,
  ...adminStaffRoutes,
  ...adminActionRoutes,
  ...adminOAuthRoutes,
  ...authRoutes.map(withManagedHandoff),
  ...desktopApprovalRoutes,
  // The pairing ceremony, directly after the auth surface it extends: `POST /pair` (ceremony,
  // step-up), `GET /pair` (read), `DELETE /pair/:id` (ceremony, step-up), `POST /pair/redeem`
  // (anonymous). Device-pair only in effect — the bag wires no invite bridge; see the import.
  ...pairRoutes,
  ...syncRoutes,
  ...eventsRoutes,
  ...pushRoutes,
  ...clientReportRoutes,
  ...mailboxRoutes,
  ...mailboxOAuthRoutes,
  ...googleMailOAuthRoutes,
  ...mailboxDiscoverRoutes,
  ...rulesRoutes,
  ...messageRoutes,
  ...draftFromTextRoutes,
  ...threadRoutes,
  ...screenerRoutes,
  ...trashRoutes,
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
  ...attachmentStagingRoutes,
  ...kbRoutes,
  ...tagsRoutes,
  ...foldersRoutes,
  ...draftsRoutes,
  ...invitationRoutes,
  ...scheduleFilesRoutes,
  ...draftFilesRoutes,
  ...workflowsRoutes,
  ...proposalsRoutes,
  ...accountRoutes,
  ...exportRoutes,
  ...aiSettingsRoutes,
  ...screeningRoutes,
  ...consentRoutes,
  ...waitlistRoutes,
];
