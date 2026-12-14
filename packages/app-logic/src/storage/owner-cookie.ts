/**
 * Whose mailbox this browser last held — a name, and never a credential. The mirror persists into
 * IndexedDB and must be NAMED for the account it holds (one shared database name is how a second
 * person on a shared browser saw the first one's mail), and the name must be an id the server
 * confirmed — `engine.tsx` used to render nothing until `GET /auth/session` answered, a round trip
 * ahead of a mirror already on the device. The API sets this beside the session cookies; readable
 * by script ON PURPOSE, so the shell opens the mirror during its first render. It authorises
 * nothing: the sync gate stays closed until the session check names an account equal to this value.
 * Script on this origin could already enumerate the databases and read the mail inside them.
 */

/**
 * The name is spelled out here because this directory is shared with the standalone desktop, which
 * cannot import the API package that defines it; a test reads both files. On the desktop there is no
 * such cookie and `readOwner` answers `null` — and "nothing here changes anything" was false in the
 * direction that costs a user: four `localStorage` keys are built as
 * `` `<prefix>${owner ?? "local"}` ``, so a `null` owner is every mailbox on the install sharing
 * ONE key. {@link ./storage-owner} composes this reader with an identity the HOST supplies;
 * reading the cookie is all this file does.
 */

import { cookieFromJar, HOST_PREFIX } from "./cookie-jar.js";

/** Local http can be secure. Older clients without the context flag use the scheme. */
export function secureCookieContext(): boolean {
  return globalThis.isSecureContext ?? (typeof location === "undefined" || location.protocol === "https:");
}

export function browserCookiePrefix(): string {
  return secureCookieContext() ? HOST_PREFIX : "";
}

/** The cookie the API sets beside the session. Kept identical to the API's own constant. */
export const OWNER_COOKIE = "tf_owner";

/** Read the same owner marker in the blocking appearance script. */
export function ownerBeforePaint(expected: string | null): string {
  const prefix = `((${secureCookieContext.toString()})()?${JSON.stringify(HOST_PREFIX)}:"")`;
  const read = `(${cookieFromJar.toString()})(document.cookie,${JSON.stringify(OWNER_COOKIE)},${prefix})`;
  const matches = expected === null ? "" : `&&id===${JSON.stringify(expected)}`;
  return `(function(id){return id!==null&&id!==${JSON.stringify(OWNER_SIGNED_OUT)}&&${OWNER_SHAPE}.test(id)${matches}?id:null})(${read})`;
}

/**
 * "A sign-out was asked for and the server did not confirm it" — a reserved value this CLIENT writes; the edge re-sets
 * the word a request carried ({@link pendingSignOutCookie}), the API never sends it. It is not an account id: no mirror
 * is named for it, and {@link readOwner} answers `null` for it.
 * Sign-out does its local half whatever the server said — a borrowed machine's sign-out must work offline — and
 * clearing this cookie on a FAILED server call left the one state nothing could reason about: an HttpOnly session
 * live on the server and no readable marker saying whose. Absence read as silence, so a mailbox window open for a
 * different account went on syncing through the leftover session. So the failed half writes a value instead of
 * erasing one: absence still means silence; this means "a session may still exist and it is not this browser's to
 * use", and the sync gate treats it as a contradiction until a fresh check names an owner.
 */
export const OWNER_SIGNED_OUT = "signed_out_pending";

/**
 * WHAT THE MARKER SAYS, in the three forms anything reading it has to tell apart.
 *
 * `readOwner` collapses two of these to `null` because its callers ask "which account is this
 * browser's?", and both a missing cookie and a pending sign-out answer "none". The sync gate
 * asks a different question — "may this mirror still be trusted?" — and for that the difference
 * between silence and a refused sign-out is the whole answer.
 */
export type OwnerMarker = { kind: "account"; id: string } | { kind: "signed-out" } | { kind: "absent" };

/**
 * Read the marker without collapsing it. Synchronous and side-effect-free, like {@link readOwner},
 * and `jar` is injectable for the same reason.
 *
 * A malformed value is `absent`: it can name no account and it is not the reserved word, so the
 * only honest reading is that nothing was said. See {@link OWNER_SHAPE}.
 */
export function readOwnerMarker(jar?: string): OwnerMarker {
  const raw = rawOwnerCookie(jar);
  if (raw === null) return { kind: "absent" };
  if (raw === OWNER_SIGNED_OUT) return { kind: "signed-out" };
  return OWNER_SHAPE.test(raw) ? { kind: "account", id: raw } : { kind: "absent" };
}

/**
 * The characters an account id may have, and nothing else.
 *
 * A value that fails this is treated as absent rather than repaired. It is about to name a
 * database and be compared against a server-issued id; a value that is not id-shaped can do
 * neither, and guessing at what was meant is how a malformed cookie becomes a mirror nobody can
 * find again. `null` is always safe — it is exactly the state every client was in before this
 * cookie existed, and the shell falls back to asking first and painting second.
 */
const OWNER_SHAPE = /^[A-Za-z0-9._~-]{1,128}$/;

/**
 * Does this string name an account the way an id does?
 *
 * Exported because the cookie is no longer the only source of an owner: a host-supplied identity
 * (`storage-owner.ts`) is about to become part of a `localStorage` key and has to pass the SAME
 * test, from the SAME regex. Two spellings of "id-shaped" is how one door ends up scoping and
 * another silently does not.
 */
export function isOwnerShaped(value: string): boolean {
  return OWNER_SHAPE.test(value);
}

/**
 * The account this browser last signed in as, or `null`.
 *
 * SYNCHRONOUS AND SIDE-EFFECT-FREE, because it is called from a render. `jar` is injectable so a
 * test can drive it without a document; on the server (and in any environment with no `document`)
 * it reads as absent, which is the correct answer there — nothing may paint from a mirror the
 * server cannot see.
 */
export function readOwner(jar?: string): string | null {
  // DERIVED from {@link readOwnerMarker}, not a second parse of the same cookie. It used to
  // re-implement the shape test and the reserved-word check side by side with it, which is two
  // spellings of "whose is this" — and three consumers reading two spellings is how one door
  // came to scope a storage key where another refused a request. One resolver, one enum.
  const marker = readOwnerMarker(jar);
  return marker.kind === "account" ? marker.id : null;
}

/**
 * The cookie's raw value, or `null` when it is not in the jar: what the EDGE reads, so a page
 * the edge chose can ask whether the jar still says what it said then, like with like.
 */
export function readOwnerCookie(jar?: string): string | null {
  return rawOwnerCookie(jar);
}

/** The cookie's raw value, or `null` when it is not in the jar. Shared by the readers. */
function rawOwnerCookie(jar?: string): string | null {
  const raw = jar ?? (typeof document === "undefined" ? "" : document.cookie);
  return raw ? cookieFromJar(raw, OWNER_COOKIE, browserCookiePrefix()) : null;
}

/**
 * Forget the name, from the browser, now. The server clears this cookie on sign-out — the
 * authoritative clear; this is the half that runs even when the server could not be reached, which
 * is the case that matters: a person on a borrowed machine asking to be signed out is asking
 * whether or not the network answers. Called in the same act as the mirror wipe, so the name and
 * the mail it names go together. `Secure` is added only on a secure page: on plain-http development
 * the browser silently DISCARDS a `Secure` write, which would leave the cookie in place with
 * nothing reporting a failure. `write` is injectable for the same reason `readOwner`'s jar is.
 */
export function forgetOwner(write?: (cookie: string) => void): void {
  const secure = secureCookieContext() ? "; Secure" : "";
  const expired = `${OWNER_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict${secure}`;
  put(expired, write);
  if (secure) put(HOST_PREFIX + expired, write);
}

/**
 * SAY THAT A SIGN-OUT WAS ASKED FOR AND NOT CONFIRMED — see {@link OWNER_SIGNED_OUT}. Written INSTEAD of clearing,
 * and only on that one path: erasing the marker while the server may still hold a live session is what let a window
 * for another account go on using it. It lives as long as the refresh token it is about (ninety days), because the
 * next visit FINISHES the sign-out: `/` sends it to the sign-in page, which presents it at the sign-out door behind its
 * form. A session cookie forgotten at a browser restart left the session to be resumed by whoever opened ohmail.app
 * next. `Secure` on a secure page only, for {@link forgetOwner}'s reason: a plain-http development origin DISCARDS a
 * `Secure` write silently.
 */
export const SIGNED_OUT_PENDING_MAX_AGE_S = 7_776_000;

export function markSignedOutPending(write?: (cookie: string) => void): void {
  // A jar already saying it keeps its cookie: the edge's copy is a server cookie, and a script write over it is capped.
  if (readOwnerMarker().kind === "signed-out") return;
  put(markerLine(OWNER_SIGNED_OUT), write);
}

/** Every client write of a value into the marker: the pending word's attributes, ninety days. */
function markerLine(value: string): string {
  return ownerLine(value, secureCookieContext());
}

function ownerLine(value: string, secure: boolean): string {
  return `${secure ? HOST_PREFIX : ""}${OWNER_COOKIE}=${value}; Path=/; Max-Age=${SIGNED_OUT_PENDING_MAX_AGE_S}; SameSite=Strict${secure ? "; Secure" : ""}`;
}

/**
 * THE WORD AS THE EDGE RE-SETS IT (`middleware.ts`). Safari caps every cookie page script writes at seven days, so the
 * word {@link markSignedOutPending} wrote was gone a week later while the server's `tf_refresh` and `tf_resume` lived
 * on, and the next visit resumed the session. A `Set-Cookie` from ohmail.app escapes the cap. Always `Secure`: the
 * edge writes it only beside the session cookies, which are.
 */
export function pendingSignOutCookie(): string {
  return ownerLine(OWNER_SIGNED_OUT, true);
}

function put(cookie: string, write?: (cookie: string) => void): void {
  if (write) {
    write(cookie);
    return;
  }
  if (typeof document === "undefined") return;
  document.cookie = cookie;
}

/**
 * PUT A LOST NAME BACK, from the session check's answer (`session-outcome.ts`). The server writes the marker only on a
 * sign-in: a session read decided its write from the jar as the request left, and one that crossed a Sign out press
 * named the account over the reserved word. So the client heals, from the jar as it is NOW: an id-shaped name, only
 * where the jar says nothing, never over the reserved word or another account. True when written.
 */
export function healOwner(accountId: string, write?: (cookie: string) => void): boolean {
  if (!isOwnerShaped(accountId) || readOwnerMarker().kind !== "absent") return false;
  put(markerLine(accountId), write);
  if (write) return true;
  return typeof document !== "undefined" && readOwner(document.cookie) === accountId;
}

/**
 * A RENEWAL'S 204 KEEPS THE NAME ALIVE (`session-refresh.ts`): the jar's own account marker again, for another ninety
 * days. The server no longer echoes it, for the reason {@link healOwner} gives. The reserved word and silence stay.
 */
export function restampOwner(write?: (cookie: string) => void): void {
  const marker = readOwnerMarker();
  if (marker.kind === "account") put(markerLine(marker.id), write);
}

/**
 * WRITE THE MARKER FROM WHAT THE SERVER SAID — the client's write of a sign-in's account name, and it relays a server
 * statement rather than inventing one. The marker is otherwise the server's to set, which is what makes it evidence.
 * This exists for one shape: the sign-in and token routes answer with `X-Ohmail-Account` naming the account THE
 * CREDENTIAL resolved to, and on those routes a header disagreeing with the cookie is the new owner rather than a
 * leak — the server refuses (`409 session_conflict`) any request where a live session and a credential disagree, so a
 * disagreement that came back 2xx is a sign-in that succeeded. The value written is the header's, never a query
 * parameter, a body field or anything this client decided.
 */

/**
 * Paired with `bindApiOwner` at the one call site, and it has to be: binding without writing leaves a client that has
 * been told there is an account here and cannot see it named, which fails closed on every subsequent request — the
 * enrolment session sets no marker of its own. Ninety days, like the server's: a session cookie was forgotten at a
 * browser restart. A jar already naming the account keeps the server's own cookie, which Safari does not cap.
 */
export function rememberOwner(accountId: string, write?: (cookie: string) => void): void {
  if (!isOwnerShaped(accountId)) return;
  const marker = readOwnerMarker();
  if (marker.kind === "account" && marker.id === accountId) return;
  put(markerLine(accountId), write);
}
