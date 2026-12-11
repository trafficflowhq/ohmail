import { SUGGESTION_GRANT_HEADER } from "@trafficflow/core/suggestion-consent";
import type { SuggestWire } from "./screener-suggest.js";

export const SUGGEST_ROUTES = [
  { method: "GET", pattern: "/screener" },
  { method: "POST", pattern: "/screener/suggest" },
] as const;

const [PAGE, BUY] = SUGGEST_ROUTES;

class SuggestRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SuggestRefused";
  }
}

/** Hosted suggestions over the desktop or phone's account-bound transport. */
export function suggestVia(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  configured: () => boolean,
  accessPath = "/account/access",
): SuggestWire {
  async function ask<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await request(path, init);
    if (response.ok) return (await response.json()) as T;
    const wire = (await response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    throw new SuggestRefused(response.status, wire?.error?.code ?? "", wire?.error?.message ?? "");
  }

  return {
    configured,
    list: ({ limit, cursor }) => {
      const params = new URLSearchParams();
      if (limit != null) params.set("limit", String(limit));
      if (cursor != null) params.set("cursor", cursor);
      const query = params.toString();
      return ask(query ? `${PAGE.pattern}?${query}` : PAGE.pattern);
    },
    suggest: async (senders, opts = {}) => {
      if (opts.maySend?.() === false)
        throw Object.assign(new Error("Suggestion consent is unavailable."), {
          code: "suggestion_consent_unavailable",
          wire: { coded: false },
        });
      return ask(BUY.pattern, {
        method: BUY.method,
        headers: {
          "content-type": "application/json",
          ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}),
          ...(opts.relayGrant ? { [SUGGESTION_GRANT_HEADER]: opts.relayGrant } : {}),
        },
        body: JSON.stringify({
          senders,
          ...(opts.dryRun === true
            ? { dryRun: true }
            : {
                ...(typeof opts.maxCredits === "number" ? { maxCredits: opts.maxCredits } : {}),
                ...(opts.quoteGrant !== undefined ? { quoteGrant: opts.quoteGrant } : {}),
              }),
          ...(opts.automatic === true ? { automatic: true } : {}),
        }),
      });
    },
    messageFor: (err, fallback) => (err instanceof SuggestRefused && err.message ? err.message : fallback),
    aiAvailable: async () => {
      try {
        const access = await ask<{ metered?: unknown; aiEnabled?: unknown }>(accessPath);
        if (access.metered === false) return true;
        return access.metered === true && typeof access.aiEnabled === "boolean" ? access.aiEnabled : null;
      } catch {
        return null;
      }
    },
  };
}
