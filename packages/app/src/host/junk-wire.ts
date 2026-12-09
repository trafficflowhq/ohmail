/**
 * THE JUNK WINDOW'S REQUESTS — over an injected transport, and with no door in this module.
 *
 * The window itself is the shared shell's (`shell/junk-window.ts`); the paths, the status
 * contract and the rescue verbs are here, once, for every door that carries them: the desktop
 * window over its bridge (`local-junk.ts`) and the served host client over its bearer socket
 * (`apps/paired-page/src/transports.ts`). This module imports no transport because the served host
 * client has no bridge — a file shared with the bridge binding would put the shell command's
 * name into the bundle a phone is handed, which `scan:host` refuses.
 */

import type { JunkWire } from "./wires.js";

/**
 * Thrown for every non-2xx answer down the pipe; carries the status so the body read can tell a
 * 410 (the row is gone from Junk) from a refusal, and the server's error CODE so a door can name
 * one. The rescue raises neither now — it records a command and touches no mail server.
 */
export class JunkBridgeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "JunkBridgeError";
  }
}

async function refusal(res: Response): Promise<JunkBridgeError> {
  let said: string | undefined;
  let code: string | null = null;
  try {
    const body = (await res.json()) as { error?: { message?: string; code?: string } };
    said = body.error?.message;
    code = typeof body.error?.code === "string" ? body.error.code : null;
  } catch {
    /* Not JSON, or an empty body. The status is all there is. */
  }
  return new JunkBridgeError(res.status, code, said ?? `the mail engine answered ${res.status}`);
}

async function jsonOf<T>(res: Response): Promise<T> {
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as T;
}

/**
 * The wire over ANY fetch-shaped transport — the status contract lives once, here, and each door
 * supplies only its transport (`olderBodyVia`'s rule): the desktop window hands in `bridgeFetch`.
 */
export function junkVia(fetchImpl: (path: string, init?: RequestInit) => Promise<Response>): JunkWire {
  const post = (path: string, body?: unknown): Promise<Response> =>
    fetchImpl(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  return {
    list: async (opts) =>
      jsonOf(
        await fetchImpl(`/screener/junk${opts?.cursor ? `?cursor=${encodeURIComponent(opts.cursor)}` : ""}`),
      ),
    body: async (mailboxId, uid, uidValidity) =>
      jsonOf(
        await fetchImpl(
          `/screener/junk/body?mailboxId=${encodeURIComponent(mailboxId)}&uid=${uid}&uidValidity=${encodeURIComponent(uidValidity)}`,
        ),
      ),
    rescue: async (mailboxId, uid, uidValidity, opts) =>
      jsonOf(
        await post("/screener/junk/rescue", {
          mailboxId,
          uid,
          uidValidity,
          ...(opts?.allow ? { allow: opts.allow } : {}),
        }),
      ),
    dismissRescue: async (id) =>
      jsonOf(await fetchImpl(`/screener/junk/rescue/${encodeURIComponent(id)}`, { method: "DELETE" })),
    search: async (q) => jsonOf(await fetchImpl(`/screener/junk/search?q=${encodeURIComponent(q)}`)),
    sweepPreview: async () => jsonOf(await fetchImpl("/screener/junk/sweep")),
    sweepRequest: async (confirmation) =>
      jsonOf(
        await fetchImpl("/screener/junk/sweep", {
          method: "POST",
          headers: { "If-Match": `"${confirmation}"` },
        }),
      ),
    isGone: (err) => err instanceof JunkBridgeError && err.status === 410,
    codeOf: (err) => (err instanceof JunkBridgeError ? err.code : null),
  };
}
