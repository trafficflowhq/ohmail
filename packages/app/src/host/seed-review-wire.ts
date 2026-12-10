/**
 * THE REVIEW OF WHO YOU WRITE TO, over an injected transport and with no door in this module: its list
 * (`GET /consent/seed`) and the one press that answers it (`POST /consent/seed`). A shell whose page reaches its
 * engine through a bridge hands in that bridge; the browser keeps its own client (`consent-over-api.ts`).
 */
import type { SeedConfirmOptions } from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import type { SeedReviewWire } from "./wires.js";

type Request = (path: string, init?: RequestInit) => Promise<Response>;

/** A refusal with the server's own sentence and its status. */
async function answered<T>(res: Response): Promise<T> {
  if (res.ok) return (await res.json()) as T;
  let said: string | undefined;
  let code: unknown;
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: unknown } };
    said = body.error?.message;
    code = body.error?.code;
  } catch {
    /* Not JSON, or an empty body. The status is all there is. */
  }
  throw Object.assign(new Error(said ?? `the mail engine answered ${res.status}`), {
    status: res.status,
    code,
  });
}

export function seedReviewVia(fetchImpl: Request): SeedReviewWire {
  return {
    read: async () => answered(await fetchImpl("/consent/seed")),
    confirm: async (addresses, opts: SeedConfirmOptions = {}) =>
      answered(
        await fetchImpl("/consent/seed", {
          method: "POST",
          ...(opts.signal ? { signal: opts.signal } : {}),
          headers: {
            "content-type": "application/json",
            ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
          },
          // The answer covers the list that was shown: its own read instant goes back with it.
          body: JSON.stringify({ addresses, ...(opts.reviewedAt ? { reviewedAt: opts.reviewedAt } : {}) }),
        }),
      ),
  };
}
