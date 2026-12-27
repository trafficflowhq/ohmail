/**
 * WHERE A SIGNED-OUT BROWSER COMES BACK TO after the ordinary sign-in, for the approval page.
 *
 * An ID and never a URL: the page keeps the request id it was opened with in this tab's
 * `sessionStorage`, and the login screen asks for it once, afterwards. `/login`'s one `?next=` names
 * a destination from a closed set (`login/continuation.ts`), so no link can send a sign-in anywhere
 * else; a value that is not a request id, or one older than the
 * request can live, is dropped. The two writes go through the per-tab durable door, so a jar that
 * refuses them is told the way every other refused write is.
 */

import { durableSessionGet, durableSessionRemove, durableSessionSet, localStorageDoor, onLocalStorageChanged } from "@ohmail/app-logic/storage/durable";
import { isApprovalId } from "./request-id";

const KEY = "ohmail.approve.request";
/** Longer than the request's own five minutes, so a slow sign-in still comes back. */
const KEEP_MS = 10 * 60_000;

export interface ApprovalEntry {
  readonly phone?: boolean | undefined;
  readonly afterSignIn?: boolean;
}

export function rememberApprovalRequest(id: string, now = Date.now(), entry: ApprovalEntry = {}): void {
  if (!isApprovalId(id)) return;
  durableSessionSet(KEY, JSON.stringify({ id, at: now, phone: entry.phone }), "approve.return");
}

function readKept(): string | null {
  return durableSessionGet(KEY);
}

/** The one reading of what was kept: a request id inside its ten minutes, as the fixed path, or null. */
function returnOf(raw: string, now: number, request?: string): string | null {
  try {
    const kept = JSON.parse(raw) as { id?: unknown; at?: unknown; phone?: unknown };
    const id = typeof kept.id === "string" ? kept.id : "";
    const at = typeof kept.at === "number" ? kept.at : 0;
    if (request !== undefined && request !== id) return null;
    if (!isApprovalId(id) || now - at > KEEP_MS || now < at) return null;
    const query = new URLSearchParams({ request: id });
    if (kept.phone === true) query.set("device", "phone");
    return `/approve?${query}`;
  } catch {
    return null;
  }
}

/** The page to return to, once, or null. Reading it removes it. */
export function takeApprovalReturn(now = Date.now()): string | null {
  const raw = readKept();
  if (!raw) return null;
  durableSessionRemove(KEY, "approve.return");
  return returnOf(raw, now);
}

/** Whether this tab still keeps a return worth waiting for — asked without taking it. */
export function approvalReturnKept(now = Date.now()): boolean {
  const raw = readKept();
  return raw !== null && returnOf(raw, now) !== null;
}

// A decline belongs to the request across tabs and sign-in. Store only its deadline,
// never an account or proof. A return can offer another decline, never submit one.
const DECLINE = "ohmail.approve.decline.";
const declines = localStorageDoor("approve.decline");

export function declinePending(id: string): boolean {
  const key = DECLINE + id;
  return Number(declines.get(key)) > Date.now() || Number(durableSessionGet(key)) > Date.now();
}

export function rememberDecline(id: string): boolean {
  if (!isApprovalId(id)) return false;
  const now = Date.now();
  for (const key of declines.keys()) {
    if (key.startsWith(DECLINE) && !(Number(declines.get(key)) > now)) declines.remove(key);
  }
  const key = DECLINE + id;
  const until = String(now + KEEP_MS);
  if (declines.set(key, until) === "stored" && declines.get(key) === until) return true;
  return durableSessionSet(key, until, "approve.decline") === "stored" && durableSessionGet(key) === until;
}

export function listenForDecline(id: string, decline: (pending: boolean) => void): () => void {
  return onLocalStorageChanged(key => { if (key === DECLINE + id) decline(declines.get(key) !== null); });
}

export function finishDecline(id: string): void {
  declines.remove(DECLINE + id);
  durableSessionRemove(DECLINE + id, "approve.decline");
  const saved = readKept();
  if (saved && returnOf(saved, Date.now(), id)) {
    durableSessionRemove(KEY, "approve.return");
  }
}
