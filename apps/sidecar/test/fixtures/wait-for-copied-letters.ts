import type { SyncChange, SyncResponse } from "@ohmail/wire";
import type { CloudSidecar } from "../../src/cloud-engine.js";

/**
 * WAIT FOR THE LETTERS THIS INSTALL'S OWN COPY HOLDS — asked through the door's
 * `GET /sync?since=0`, the read the window itself takes.
 *
 * Why not `GET /messages/:id`: that route asks the ACCOUNT first (`cloud-account-first.ts`) and
 * answers from the copy only when the account cannot be reached, so asking the door for a letter
 * no longer says whether the copy holds it — a stand-in server that does not serve the route
 * answers 404 while the mirror fills underneath. The door's `/sync?since=0` is answered from this
 * database's own change log alone, so it is the honest question for "did the mirror fill?".
 *
 * Resolves as soon as every id appears in the feed's changes — and, when `settled` is given, only
 * once that also holds (a caller that needs the pull which wrote the rows to have ENDED, as
 * `mirror-owner-signin.test.ts` does, passes it). On the deadline it resolves with whatever was
 * found, so each caller's own assertion — and its message — names the failure.
 */
export async function waitForCopiedLetters(
  sidecar: CloudSidecar,
  ids: readonly string[],
  opts: { timeoutMs?: number; pollMs?: number; settled?: () => boolean } = {},
): Promise<Map<string, SyncChange>> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const pollMs = opts.pollMs ?? 50;
  const found = new Map<string, SyncChange>();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await sidecar.handle(new Request("http://sidecar/sync?since=0", {
      headers: { authorization: `Bearer ${sidecar.sessionToken}` },
    }));
    if (res.ok) {
      const feed = (await res.json()) as SyncResponse;
      /* Every bucket that carries an entity: a delete tombstone says the copy does NOT hold the
         row, so it never counts toward "filled". */
      for (const change of [...feed.changes.creates, ...feed.changes.updates, ...feed.changes.moves]) {
        if (ids.includes(change.id)) found.set(change.id, change);
      }
    }
    if ((opts.settled === undefined || opts.settled()) && ids.every((id) => found.has(id))) return found;
    if (Date.now() >= deadline) return found;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}