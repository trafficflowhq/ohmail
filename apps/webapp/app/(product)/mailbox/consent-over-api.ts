/**
 * THE WEB'S OWN CONSENT WIRES, over this page's client: the consent row's, and the review of who you write to.
 * The web host hands them in (`web-supplies.tsx`), and no other product file takes them: a shell that names no
 * wire has none. Every call stands inside an arrow, so importing this file touches no member of the client.
 */
import type { SeedReviewWire } from "@ohmail/app/host";
import { afterFirstPaint, awaitingRow, starting } from "../../bootstrap-answer";
import { serverHello, watchReportCapability } from "../../hello";
import { api, ApiError, consent as consentApi } from "../../api-client";
import type { ConsentTransport } from "@ohmail/app-logic/consent/consent-state";

/** The hosted transport — the browser talking to the API this app was written against. */
export function cloudConsent(expectedOwner?: string): ConsentTransport {
  // Mount and the initial mirror stamp can ask in the same effect flush. Join only
  // those synchronous callers. A later stamp, even before this answer, needs a new read.
  let mount: ReturnType<typeof consentApi.state> | undefined;
  return {
    /* True for every server this tab may reach. Hosted and self-hosted consent reads both carry
       the folders axis, so the shared hook can show the same pane on either server. */
    foldersStorable: true,
    state: () => {
      if (!starting()) return consentApi.state(expectedOwner);
      if (!mount) {
        // The first settings stamp belongs to the same not-yet-sent mount read.
        const paint = awaitingRow() ? afterFirstPaint("/consent") : undefined;
        if (paint) {
          mount = paint.then(() => {
            mount = undefined;
            return consentApi.state(expectedOwner);
          });
        } else {
          mount = consentApi.state(expectedOwner);
          queueMicrotask(() => { mount = undefined; });
        }
      }
      return mount;
    },
    setFaultReports: (enabled) => consentApi.setFaultReports(enabled, expectedOwner),
    watchReportCapability,
    reportView: () => window,
    reportFetch: async (path, init) => {
      if (path === "/hello") return Response.json(await serverHello());
      try {
        await api<void>("/reports/client", {
          method: "POST", body: JSON.parse(String(init?.body)), noRefresh: true, expectedOwner,
        });
        return new Response(null, { status: 204 });
      } catch (error) {
        if (error instanceof ApiError && [401,403,404].includes(error.status)) return new Response(null, { status: error.status });
        throw error;
      }
    },
    setAutoSuggest: (enabled) => consentApi.setAutoSuggest(enabled, expectedOwner),
    setAutoAct: (enabled) => consentApi.setAutoAct(enabled, expectedOwner),
    setDormancyDays: (days, scope) => consentApi.setDormancyDays(days, scope, expectedOwner),
    setBlockRemoteImages: (blocked) => consentApi.setBlockRemoteImages(blocked, expectedOwner),
    setBlockTrackingPixels: (blocked) => consentApi.setBlockTrackingPixels(blocked, expectedOwner),
    setBlockAutoUnsubscribe: (blocked) => consentApi.setBlockAutoUnsubscribe(blocked, expectedOwner),
    setFoldersEnabled: (enabled) => consentApi.setFoldersEnabled(enabled, expectedOwner),
    setMailboxFoldersEnabled: (mailboxId, enabled) =>
      consentApi.setMailboxFoldersEnabled(mailboxId, enabled, expectedOwner),
    // The markup rides its own argument; dropped, a formatted save was sent as "clear the signature".
    setMailboxSignature: (mailboxId, signature, signatureHtml) =>
      consentApi.setMailboxSignature(mailboxId, signature, signatureHtml, expectedOwner),
    setThemeFace: (themeFace) =>
      consentApi.setThemeFace(themeFace, expectedOwner).then((stored) => ({ themeFace: stored })),
    acknowledgeScreener: (kind) => consentApi.acknowledgeScreener(kind, expectedOwner),
    changePreference: (operation, id) => consentApi.changePreference(operation, id, expectedOwner),
    setDraftReplies: (next) => consentApi.setDraftReplies(next, expectedOwner),
    setResurfaceTime: (resurfaceTime) =>
      consentApi.setResurfaceTime(resurfaceTime, expectedOwner).then((stored) => ({ resurfaceTime: stored })),
  };
}

export const CLOUD_CONSENT = cloudConsent();

/** The review of who you write to, on the same client: its list, and the one press that answers it. */
export function cloudSeedReview(expectedOwner?: string): SeedReviewWire {
  return {
    read: () => consentApi.seedReview(expectedOwner),
    confirm: (addresses, opts) => consentApi.confirmSeed(addresses, opts, expectedOwner),
  };
}

export const CLOUD_SEED_REVIEW = cloudSeedReview();
