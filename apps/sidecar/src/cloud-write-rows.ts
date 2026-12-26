import { matchSpec } from "@trafficflow/api/match-path";
import type { RelaySpec } from "@trafficflow/api/relay-allowlist";

/**
 * WHAT A FORWARDED WRITE CHANGES THAT THIS INSTALL SERVES FROM ITS OWN COPY — one entry per
 * non-GET relay route. `none`: every read of it is relayed to the hosted server, so nothing here can
 * be stale and the answer goes back at once. `sync`: rows the window drains from this install's
 * `/sync`; `verbs` are the window engine's mutation kinds that send it (their shadow is
 * `SHADOWED_ROWS`), `[]` a direct call the echo-await alone covers. `mailboxes`: the local
 * `GET /mailboxes` rows, covered by a mailbox refresh begun after the answer.
 */
type WriteRows = "none" | "sync" | "mailboxes" | "sync+mailboxes";

export interface WriteRoute {
  readonly rows: WriteRows;
  readonly verbs?: readonly string[];
}

const none: WriteRoute = { rows: "none" };
const direct: WriteRoute = { rows: "sync", verbs: [] };
const mbx: WriteRoute = { rows: "mailboxes" };
const verbs = (...v: string[]): WriteRoute => ({ rows: "sync", verbs: v });

/** Keyed `METHOD pattern`, exactly as `RELAY_ALLOWLIST` spells it; the census holds the two equal. */
export const WRITE_ROWS: Readonly<Record<string, WriteRoute>> = {
  "DELETE /account": none,
  "DELETE /auth/2fa/totp": none,
  "DELETE /auth/passkeys/:id": none,
  // A calendar's connection removed: its records' deletions drain from `/sync`; a direct call, never a verb.
  "DELETE /calendar/connections/:id": direct,
  "DELETE /calendar/writes/:id": direct,
  "DELETE /devices/:id": none,
  "DELETE /drafts/:id": verbs("draft_discard"),
  "DELETE /drafts/:id/conditional": verbs("draft_discard"),
  "DELETE /drafts/:id/schedule": verbs("draft_schedule_cancel"),
  "DELETE /drafts/:id/files/:fileId": direct,
  "DELETE /folders/:id": verbs("folder_delete"),
  "DELETE /folders/:id/op": verbs("folder_op_dismiss"),
  "DELETE /kb/:id": none,
  "DELETE /mailboxes/:id": { rows: "sync+mailboxes", verbs: [] },
  "DELETE /messages/:id": verbs("message_delete"),
  "DELETE /notes/:id": none,
  "DELETE /notify-rules/:id": none,
  "DELETE /pair/:id": none,
  "DELETE /push/subscriptions/:id": none,
  "DELETE /rules/:id": verbs("rule_delete"),
  "DELETE /screener/junk/rescue/:id": none,
  "DELETE /snippets/:id": none,
  "DELETE /tags/:id": verbs("tag_delete"),
  "DELETE /workflows/:id": none,
  "PATCH /account/ai": none,
  "PATCH /account/screening": none,
  "PATCH /auth/passkeys/:id": none,
  "PATCH /account/storage": none,
  "PATCH /calendar/calendars/:id": direct,
  "PATCH /calendar/settings": direct,
  // A receipt's calendar suggestion is dismissed or restored by a direct call. Its row drains from /sync.
  "PATCH /calendar/suggestions/:id": direct,
  "PATCH /consent/settings": direct,
  "PATCH /contacts/:id": none,
  "PATCH /folders/:id": verbs("folder_rename"),
  "PATCH /mailboxes/:id": mbx,
  "PATCH /messages": verbs("mark_seen"),
  "PATCH /messages/:id": verbs("feed_mark_seen"),
  "PATCH /notes/:id": none,
  "PATCH /rules/:id": verbs("rule_update"),
  "PATCH /tags/:id": verbs("tag_rename", "tag_recolor"),
  "PATCH /threads/:id": direct,
  "PATCH /workflows/:id": none,
  "POST /account/manage-link": none,
  "POST /account/manage-link/change": none,
  "POST /attachments/staging": none,
  "POST /auth/2fa/recovery-codes": none,
  "POST /auth/2fa/totp/activate": none,
  "POST /auth/2fa/totp/enroll": none,
  "POST /auth/2fa/webauthn/assert/options": none,
  "POST /auth/2fa/webauthn/register/options": none,
  "POST /auth/2fa/webauthn/register/verify": none,
  "POST /auth/logout": none,
  "POST /auth/password": none,
  "POST /auth/reuse-sweeps/ack": none,
  "POST /auth/step-up/recovery-code": none,
  "POST /auth/step-up/totp": none,
  "POST /auth/step-up/webauthn/options": none,
  "POST /auth/step-up/webauthn/verify": none,
  "POST /auth/verify-email/resend": none,
  // The calendar's connect door. DIRECT CALLS, AND NEVER A VERB: a verb is a queued, stored record, and a connect
  // and a sign-in typed again carry what a person typed (a password, a subscription's whole address) in
  // their body. The connection's record drains from `/sync`; the echo-await alone covers it.
  "POST /calendar/connections": direct,
  "POST /calendar/connections/:id/check": direct,
  "POST /calendar/connections/:id/sign-in": direct,
  // A question, not a write: it changes nothing anywhere, and its answer goes back at once.
  "POST /calendar/places/suggest": none,
  // The calendar's writes: until the window's engine carries the calendar's acts, the echo-await alone covers them.
  "POST /calendar/proposals": { rows: "sync+mailboxes", verbs: [] },
  "POST /calendar/writes": direct,
  "POST /calendar/writes/:id/retry": direct,
  "POST /consent/reset": direct,
  "POST /consent/seed": direct,
  "POST /contacts/:id/notes": none,
  "POST /devices/revoke-web-sessions": none,
  "POST /drafts": verbs("draft_save"),
  "POST /drafts/:id/resolve": verbs("draft_resolve"),
  "POST /drafts/:id/schedule": direct,
  "POST /drafts/:id/schedule-with-files": direct,
  "POST /drafts/:id/files": direct,
  "POST /drafts/:id/files/:fileId/pieces": direct,
  "POST /drafts/from-text": direct,
  // The mailbox rows too: a send can record the mailbox's Sent folder (one made after connecting).
  "POST /drafts/:id/send": { rows: "sync+mailboxes", verbs: ["mail_send"] },
  "POST /folders": verbs("folder_create"),
  "POST /kb": none,
  "POST /mailboxes": mbx,
  "POST /mailboxes/:id/filings/leave": { rows: "sync+mailboxes", verbs: [] },
  "POST /mailboxes/:id/filings/retry": mbx,
  "POST /mailboxes/:id/gap-letters": mbx,
  "POST /mailboxes/:id/inbound-quiet/dismiss": mbx,
  "POST /mailboxes/:id/organize": mbx,
  "POST /mailboxes/:id/organizer-notice/dismiss": mbx,
  "POST /mailboxes/:id/profile-import": { rows: "sync+mailboxes", verbs: [] },
  "POST /mailboxes/:id/profile-import/decline": none,
  "POST /mailboxes/:id/profile-import/replace": none,
  "POST /mailboxes/:id/release": mbx,
  "POST /mailboxes/:id/resync": none,
  "POST /mailboxes/:id/sender-name": mbx,
  "POST /mailboxes/oauth/microsoft/complete": mbx,
  "POST /mailboxes/oauth/microsoft/device/poll": mbx,
  "POST /mailboxes/oauth/microsoft/device/start": none,
  "POST /mailboxes/oauth/microsoft/start": none,
  "POST /mailboxes/probe": none,
  "POST /messages/:id/attachments/download-all": none,
  "POST /messages/:id/draft": direct,
  // An invitation's answer is a send: the letter's field and its answer's draft drain from `/sync`,
  // and the send can record the mailbox's Sent folder, as `POST /drafts/:id/send` can.
  "POST /messages/:id/invitation/answer": { rows: "sync+mailboxes", verbs: [] },
  "POST /messages/:id/load-remote": direct,
  "POST /messages/:id/move": verbs("move"),
  "POST /messages/:id/restore": direct,
  "POST /messages/:id/tags": verbs("tag_assign"),
  "POST /messages/:id/triage": verbs("triage_set"),
  "POST /messages/:id/unsubscribe": direct,
  "POST /notify-rules": none,
  "POST /pair": none,
  "POST /push/subscriptions": none,
  "POST /reports/client": none,
  "POST /rules": verbs("rule_create"),
  "POST /screener/:id": verbs("screener_decide"),
  "POST /screener/auto-filed/undo": direct,
  "POST /screener/held-releases": direct,
  "POST /screener/held-releases/dismiss": direct,
  "POST /screener/unscreened": direct,
  "POST /screener/junk/rescue": direct,
  "POST /screener/junk/sweep": direct,
  "POST /screener/suggest": direct,
  // A Cancel's answer: the tombstone lives on the hosted server alone, and nothing here mirrors it.
  "POST /sends/withdraw": none,
  "POST /snippets": none,
  "POST /sync/pull": none,
  "POST /tags": verbs("tag_create"),
  "POST /threads/:id/notes": none,
  "POST /threads/merge": direct,
  "POST /workflow-runs/:id/undo": direct,
  "POST /workflows": none,
  "POST /workflows/:id/run": direct,
  "POST /workflows/proposals/:id/dismiss": none,
  "PUT /away-responder": none,
  "PUT /drafts/:id": verbs("draft_save"),
  "PUT /kb/:id": none,
  "PUT /snippets/:id": none,
};

const SPECS: readonly RelaySpec[] = Object.keys(WRITE_ROWS).map((k) => {
  const at = k.indexOf(" ");
  return { method: k.slice(0, at), pattern: k.slice(at + 1) };
});

/** The table key (`METHOD pattern`) one request matches, or null for a route the table does not name. */
export function routeKeyOf(method: string, pathname: string): string | null {
  const hit = matchSpec(SPECS, method, pathname);
  return hit.matched ? `${hit.spec.method} ${hit.spec.pattern}` : null;
}

/** The entry for one request, or null for a route the table does not name (read as `sync`). */
export function writeRowsOf(method: string, pathname: string): WriteRoute | null {
  const key = routeKeyOf(method, pathname);
  return key === null ? null : WRITE_ROWS[key] ?? null;
}

/** The census: relay writes the table does not name, and entries no relay route carries. */
export function writeCensus(
  allowlist: readonly RelaySpec[],
  table: Readonly<Record<string, WriteRoute>> = WRITE_ROWS,
): { missing: string[]; stale: string[] } {
  const writes = allowlist.filter((s) => s.method !== "GET" && s.method !== "HEAD").map((s) => `${s.method} ${s.pattern}`);
  const have = new Set(writes);
  return {
    missing: writes.filter((k) => !(k in table)),
    stale: Object.keys(table).filter((k) => !have.has(k)),
  };
}
