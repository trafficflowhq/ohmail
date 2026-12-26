/** What the window asks of this computer's copy at every start, apart from the mailboxes page that draws it too. */
import { bridgeFetch } from "./bridge-fetch.js";

/** The local engine's search index, as `GET /local/search-index` answers it. */
export type SearchIndexReading =
  | { state: "indexing"; done: number; total: number }
  | { state: "built" }
  | { state: "silent" };

export const SEARCH_INDEX_ROUTE = "/local/search-index";

/**
 * HOW FAR THE LOCAL SEARCH INDEX HAS GOT — the store's own counts, read over the bridge. Any
 * answer that is not one of the two shapes is SILENCE and renders nothing: an engine older than
 * the route, a refusal, a body that is not a count. A progress sentence is only ever the engine's
 * own numbers, never a guess.
 */
export async function readSearchIndexVia(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
): Promise<SearchIndexReading> {
  try {
    const res = await fetchImpl(SEARCH_INDEX_ROUTE);
    if (!res.ok) return { state: "silent" };
    const b = (await res.json()) as { built?: unknown; done?: unknown; total?: unknown } | null;
    if (b?.built === true) return { state: "built" };
    const { done, total } = b ?? {};
    if (b?.built !== false || !Number.isInteger(done) || !Number.isInteger(total)) return { state: "silent" };
    if ((total as number) <= 0 || (done as number) >= (total as number) || (done as number) < 0) return { state: "built" };
    return { state: "indexing", done: done as number, total: total as number };
  } catch {
    return { state: "silent" };
  }
}

/** The whole percent shown: floored, and never 100 while a row is still unindexed. */
export function indexingPercent(r: { done: number; total: number }): number {
  return Math.min(99, Math.floor((r.done * 100) / r.total));
}

/**
 * THE DESKTOP'S FRESHNESS SOURCE — `GET /mirror/freshness` over the bridge, for the shared
 * shell's "As of <time> · catching up" arm (INSTANT-ARCH §6.6). The window's engine drains
 * the sidecar's LOCAL feed and is always current relative to it; this asks how old the
 * sidecar's mirror is against the hosted account — the only honest answer here. Anything not
 * one of the ladder's three states (a 404 route, a 409 signed-out door, a non-verdict body)
 * REJECTS, per the `FreshnessProbe` contract: the provider keeps the last answer, and an
 * unanswerable question must not be dressed as "current" or "stale". The LOCAL door has no
 * such route yet (404): its organizer syncs in-process, the label stays silent — parked.
 */
export async function readMirrorFreshness(): Promise<{
  state: "unknown" | "stale" | "current";
  asOf: string | null;
  catchingUp?: boolean;
}> {
  const res = await bridgeFetch("/mirror/freshness");
  if (!res.ok) throw new Error(`the mail engine answered ${res.status} for the mirror freshness`);
  const wire = (await res.json()) as { state?: unknown; asOf?: unknown; catchingUp?: unknown };
  if (wire.state !== "unknown" && wire.state !== "stale" && wire.state !== "current") {
    throw new Error("the mail engine answered something that is not a freshness verdict");
  }
  return {
    state: wire.state, asOf: typeof wire.asOf === "string" ? wire.asOf : null,
    ...(typeof wire.catchingUp === "boolean" ? { catchingUp: wire.catchingUp } : {}),
  };
}
