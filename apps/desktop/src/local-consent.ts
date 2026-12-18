/**
 * THE ACCOUNT'S CONSENT ROW IN THE DESKTOP WINDOW — the transport and nothing else. The controls
 * are the shared client's, and the ten calls are `consent-wire.ts`'s, shared with the served host
 * client so the window and the phone paired to it cannot answer one question two ways. This
 * window's Cloud client is a refusing stub, so the request goes down the pipe to the engine on
 * this machine. The standalone store is the mail schema in full, and `consentRoutes` are mounted
 * on `localRoutes` with the sidecar's cycle threading the resolved cutoff (mail 0083). Hosted-only
 * is the AI pair, which gates the auto-suggest opt-in.
 */

import { SUGGESTION_GRANT_HEADER, WITHDRAW_SUGGESTION_GRANT_PATH } from "@trafficflow/core/suggestion-consent";
import { bridgeFetch } from "./bridge-fetch.js";
import { consentVia } from "./consent-wire.js";
import type { ConsentReadFailure, ConsentTransport } from "@ohmail/app-logic/consent/consent-state";

export { CONSENT_PATH, CONSENT_SETTINGS_PATH, consentVia } from "./consent-wire.js";

/** The engine's door for a window's failed consent read — `consent_read_failed` in its log. */
export const CONSENT_READ_FAILED_PATH = "/local/window/consent-read-failed";

/**
 * Carry a failed consent read to the engine's log, on both doors (the local and the cloud engine
 * both serve the path). The record is the hook's closed report; a refused report is dropped.
 */
export async function reportConsentReadFailure(report: ConsentReadFailure): Promise<void> {
  await bridgeFetch(CONSENT_READ_FAILED_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report),
  });
}

/**
 * The hosted door's transport. A constant rather than a factory: it holds no state, and one
 * object per module is what lets the hook keep a stable wire identity across renders.
 */
const hostedConsent = consentVia(bridgeFetch, true);

export const consentOverBridge: ConsentTransport = {
  ...hostedConsent,
  reportView: () => window,
  state: async (grant) => {
    if (grant) {
      // Wait for the relay to withdraw the grant before the actual read can fail in the bridge.
      const withdrawn = await bridgeFetch(WITHDRAW_SUGGESTION_GRANT_PATH, {
        method: "POST",
        headers: { [SUGGESTION_GRANT_HEADER]: grant },
      });
      if (!withdrawn.ok) throw Object.assign(new Error("Suggestion consent is unavailable."), { status: withdrawn.status });
    }
    return hostedConsent.state();
  },
  readFailed: reportConsentReadFailure,
  /* The hosted and self-host tables both mount `foldersRoutes`, so the consent wire keeps the
     same capability on every server-backed door. */
  foldersStorable: true,
};

/** The same consent wire on the standalone engine, whose local store carries the settings row. */
export const consentOverBridgeStandalone: ConsentTransport = {
  ...consentVia(bridgeFetch),
  readFailed: reportConsentReadFailure,
  foldersStorable: true,
};
