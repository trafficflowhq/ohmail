"use client";

/**
 * The resume splash — the half-second that turns a 15-minute session into a 90-day one. `tf_refresh` is
 * scoped `Path=/auth/refresh`, invisible to a request for `/`, so `tf_resume` lets the gate send such a
 * browser here and this page makes the same-origin `POST /auth/refresh` the edge cannot (widening the
 * cookie's Path is forbidden). It reads the refresh door's ANSWER, never its absence: a mint reloads; the
 * door's three refusals go to `/login` with the sentence that names which; a fault — a busy database, a
 * 429, no response — retries here with the jar untouched and ends on "could not be reached", never on
 * a sign-in. It RELOADS rather than navigating: `location.replace("/" + hash)` is a fragment change. One
 * arrival cannot reload: the one whose cookies were withheld, which goes {@link backToTheEdge} by its own navigation.
 * Its card paints from the first frame, server-rendered: the wait for the door is never a blank page.
 * It never finishes a sign-out: see {@link signOutPending}.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { SignedOutDoor, SignedOutState } from "@ohmail/app/doors";
import { PANE_IDS } from "@ohmail/app/settings/contract";
import { REFRESH_REUSE_CAUSE } from "@ohmail/client-engine";
import { lastRefreshReport, resumeSession, type RefreshReport } from "../../session-refresh";
import { revokedWipeSettled } from "../../revoked-door";
import { erasedWipeSettled } from "../../erased-door";
import { ACCOUNT_ERASED } from "@ohmail/app-logic/session/account-erased";
import { readOwnerCookie, readOwnerMarker } from "@ohmail/app-logic/storage/owner-cookie";
import { storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { durableSessionRemove, durableSessionSet } from "@ohmail/app-logic/storage/durable";
import { CONFIRM_ATTEMPTS, nextConfirmDelay } from "@ohmail/app-logic/session/confirm-schedule";
import { useLoadingGrace } from "@ohmail/app-logic/session/loading-grace";
import { RESUME_ROUTE } from "../../session-gate";
import {
  isSignedOutReason, leaveSignedOutNote, shareSignedOutNote, takeSharedSignedOutNote, type SignedOutReason,
} from "./signed-out-note";

/** Carry only a known Settings destination through sign-in, never a raw query or return address. */
function loginFragment(): string {
  const { hash, search } = window.location;
  const root = "#/settings";
  const query = hash === root ? new URLSearchParams(search).get("settings") : null;
  const pane = PANE_IDS.find((id) => hash === `${root}/${id}` || query === id);
  if (pane) return `${root}/${pane}`;
  return hash === root ? root : "";
}

/**
 * Survives the reload a successful resume performs; scoped to this tab AND to the account, so a
 * second account resuming in the same tab never reads the first one's loop guard as its own.
 */
export function resumeOnceKey(owner: string | null): string {
  return `ohmail.resume-attempted.${owner ?? "local"}`;
}

/**
 * How recent the previous pass has to be to count as a LOOP rather than a later, legitimate resume
 * in the same tab. A timestamp, not a boolean: a boolean cleared on success cannot see a loop, one
 * left set breaks a tab that lapses twice in an afternoon.
 */
const LOOP_WINDOW_MS = 10_000;

/**
 * Back here within the window right after a MINT means the gate refused a session this tab just
 * renewed. The jar is live, so this reloads after a backoff rather than spending another rotation,
 * and after this many says the server could not be reached.
 */
export const GATE_RELOADS = 3;

/** What one pass learned from the refresh door. */
export type ResumeAnswer = "minted" | SignedOutReason | "unavailable";

/**
 * THE ONE SWITCH. A refusal is a coded 401 (`outcome: "revoked"` in the report) and names its kind
 * by code; everything else — 5xx, 429, status 0, an uncoded 401 — is a fault and decides nothing.
 * A code this build does not know (the legacy `unauthorized` included) reads as revoked. A reuse
 * sweep's own refusal says so by its cause, before any code.
 */
export function answerOf(ok: boolean, report: RefreshReport | null): ResumeAnswer {
  if (ok) return "minted";
  if (report === null || report.outcome !== "revoked") return "unavailable";
  if (report.cause === REFRESH_REUSE_CAUSE) return "reused";
  if (report.code === "refresh_expired") return "expired";
  if (report.code === "refresh_missing") return "absent";
  return "revoked";
}

/**
 * AN EMPTY JAR WHILE ANOTHER TAB'S REASON IS YOUNG is that tab's refusal: it cleared the jar this tab
 * then presented. Its reason, so every tab says the same; past the window, the empty jar's own.
 */
function sameAsOtherTabs(answer: ResumeAnswer): ResumeAnswer {
  return answer === "absent" ? takeSharedSignedOutNote() ?? answer : answer;
}

interface Stamp { at: number; answer: ResumeAnswer | null; reloads: number }

function isAnswer(v: unknown): v is ResumeAnswer {
  return v === "minted" || v === "unavailable" || isSignedOutReason(v);
}

/** The previous pass, or null. The previous build wrote a bare timestamp; it reads as no answer. */
function readStamp(): Stamp | null {
  try {
    const raw = sessionStorage.getItem(resumeOnceKey(storageOwner()));
    if (raw === null) return null;
    if (/^\d+$/.test(raw)) return { at: Number(raw), answer: null, reloads: 0 };
    const v = JSON.parse(raw) as Partial<Stamp> | null;
    if (typeof v?.at !== "number") return null;
    return {
      at: v.at,
      answer: isAnswer(v.answer) ? v.answer : null,
      reloads: typeof v.reloads === "number" ? v.reloads : 0,
    };
  } catch {
    return null;
  }
}

function writeStamp(answer: ResumeAnswer, reloads = 0): void {
  durableSessionSet(resumeOnceKey(storageOwner()), JSON.stringify({ at: Date.now(), answer, reloads }), "resume.once");
}

/**
 * EVERY PASS THROUGH THIS SPLASH, counted per tab and keyed by nothing that can change between
 * passes. The stamp above is keyed by `tf_owner`, and a pass that reloaded without stamping (the
 * jar compared as changed hands) left nothing to read: on ohmail.app the splash reloaded about five
 * times a second until the platform's firewall stepped in. Past the limit the busy card stands
 * until somebody presses Try again; the minted ladder above takes five passes at most.
 */
export const RESUME_PASSES_KEY = "ohmail.resume.passes";
export const RESUME_PASS_LIMIT = 6;
export const RESUME_PASS_WINDOW_MS = 60_000;

/** Count this pass and answer its number within the window. */
function countPass(): number {
  let prev: { first?: unknown; n?: unknown } | null = null;
  try {
    const raw = sessionStorage.getItem(RESUME_PASSES_KEY);
    prev = raw === null ? null : (JSON.parse(raw) as { first?: unknown; n?: unknown } | null);
  } catch {
    prev = null;
  }
  const now = Date.now();
  const age = typeof prev?.first === "number" ? now - prev.first : -1;
  const open = age >= 0 && age < RESUME_PASS_WINDOW_MS && typeof prev?.n === "number";
  const pass = { first: open ? (prev!.first as number) : now, n: open ? (prev!.n as number) + 1 : 1 };
  durableSessionSet(RESUME_PASSES_KEY, JSON.stringify(pass), "resume.passes");
  return pass.n;
}

/**
 * BACK TO THE EDGE, WITH THE JAR. The edge chose this splash for a request that carried no session, and is asked
 * again once the jar may hold one. Where it was SENT the jar's marker, a reload asks it. Where it was sent none
 * and the jar holds one, the cookies were withheld: `tf_session` and `tf_owner` are `SameSite=Strict`, and the
 * browser arrived from another site (a provider's sign-in coming back, a link in a web mailer). A reload repeats
 * the navigation it reloads, and Firefox repeats it as that same cross-site one, the cookies withheld again:
 * measured on ohmail.app, a Google sign-in for a mailbox came back, the session was renewed, four reloads met
 * this splash again and the page ended on "could not be reached", the sign-in's code never spent. So such a
 * page navigates ITSELF: `/resume` is the edge's own redirect to `/` with the query kept, and the browser
 * carries the fragment across it. A navigation a page starts is same-site in every engine. Not
 * `location.replace(location.href)`: with a fragment in the address that is a fragment change, and loads nothing.
 */
function backToTheEdge(initialOwner: string | null): void {
  const withheld = initialOwner === null && readOwnerCookie() !== null;
  if (!withheld) { window.location.reload(); return; }
  window.location.replace(`${RESUME_ROUTE}${window.location.search}${window.location.hash}`);
}

/**
 * A SIGN-OUT THIS BROWSER ASKED FOR AND THE SERVER NEVER CONFIRMED, read off the jar itself. The edge
 * sends such a browser to `/login`, which finishes it; but `tf_owner` is `SameSite=Strict`, so a
 * navigation from another site reaches the edge without it and lands here. Such a jar is never
 * resumed: the splash asks no door and leaves for `/login`.
 */
function signOutPending(): boolean {
  return readOwnerMarker().kind === "signed-out";
}

type View = { kind: "working" } | { kind: "busy" } | { kind: "signedOut"; reason: SignedOutReason };

/** The splash's ceremony, as the signed-out page's door: what it says now, and Try again. */
export type ResumeDoor = Pick<SignedOutDoor, "state" | "tryAgain">;

export function useResumeDoor({ initialOwner = null, staleJar }: { initialOwner?: string | null; staleJar?: string }): ResumeDoor {
  const [view, setView] = useState<View>({ kind: "working" });
  /** Past the loading grace the card says what it waits for; below it, the card alone. */
  const slow = useLoadingGrace(view.kind === "working");
  /** React 18 StrictMode double-invokes effects in dev; the refresh must fire once. */
  const started = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /*
   * The account this splash was chosen for. `initialOwner` is the marker as the EDGE saw it; the jar
   * can have changed hands since (hydration, then the lock's wait), and a refresh under somebody
   * else's jar rotates THEIR session from a window that is not theirs. `null` means the edge saw no
   * marker — a cross-site navigation that withheld the cookies — and nothing is compared. Raw against
   * raw: the parsed reading is null for `signed_out_pending` and for any malformed value, so it never
   * matched the edge's and every pass reloaded. A pending sign-out in the jar is never this splash's,
   * whatever the edge saw.
   */
  const stillMine = useCallback(
    (): boolean => !signOutPending() && (initialOwner === null || readOwnerCookie() === initialOwner),
    [initialOwner],
  );

  /** The jar is not this splash's: a pending sign-out goes to `/login`, anything else to the edge again. */
  const leave = useCallback((): void => {
    if (signOutPending()) { window.location.replace("/login" + loginFragment()); return; }
    // The edge saw this account and the jar names none: another tab heard the door. Straight to the
    // sign-in form with that tab's sentence; the gate would show the landing, or this splash again.
    if (initialOwner !== null && readOwnerCookie() === null) {
      const heard = takeSharedSignedOutNote();
      if (heard !== null) leaveSignedOutNote(heard);
      window.location.replace("/login" + loginFragment());
      return;
    }
    backToTheEdge(initialOwner);
  }, [initialOwner]);

  /**
   * THE REFUSAL, FOR THE OTHER TABS, written inside the lock (`onRefused`): one queued behind this tab
   * reads it at its grant. Not under another account's jar, and an empty jar never overwrites a reason.
   */
  const tellOtherTabs = useCallback((report: RefreshReport): void => {
    // An erasure is the erased door's to tell (`ERASED_KEY`); a revoke's sentence would misname it.
    if (report.code === ACCOUNT_ERASED) return;
    const owner = readOwnerCookie();
    if (owner !== null && owner !== initialOwner) return;
    const heard = answerOf(false, report);
    if (heard === "unavailable" || heard === "minted") return;
    if (heard === "absent" && takeSharedSignedOutNote() !== null) return;
    shareSignedOutNote(heard);
  }, [initialOwner]);

  /**
   * One pass of the ladder: ask, then act on the answer. `resumeSession` consults `stillMine` inside
   * the lock, so no second check stands before the call. `landing`: a reload of this splash while
   * its renewal was out waits for that renewal's answer rather than presenting the token again.
   * `staleJar`: the jar the edge judged stale; one another tab renewed past it is taken, not rotated again.
   */
  const attempt = useCallback(async (n: number): Promise<void> => {
    const before = lastRefreshReport();
    const ok = await resumeSession({ mayProceed: stillMine, landing: true, staleJar, onRefused: tellOtherTabs }) === "resumed";
    // A revoke's copy and an erased account's are gone before this tab goes anywhere.
    await revokedWipeSettled();
    await erasedWipeSettled();
    const report = lastRefreshReport();
    // The door's own refusal clears the jar, tf_owner with it: that is this splash's answer.
    const owner = readOwnerCookie();
    const refusedHere = !ok && report !== before && report?.outcome === "revoked" && report.status === 401
      && (owner === null || owner === initialOwner);
    // The jar changed while this waited for the lock: somebody else's session, or its own sign-out.
    if (!ok && !refusedHere && !stillMine()) { leave(); return; }
    const answer = sameAsOtherTabs(answerOf(ok, report));
    if (answer === "minted") {
      // Stamped BEFORE the edge is asked again: the next pass reads it to tell the gate refusing a live jar.
      writeStamp("minted");
      backToTheEdge(initialOwner);
      return;
    }
    if (answer !== "unavailable") {
      writeStamp(answer);
      // An account the erased door took: the sign-in form alone, no sentence about a session.
      if (report?.code !== ACCOUNT_ERASED) leaveSignedOutNote(answer);
      window.location.replace("/login" + loginFragment());
      return;
    }
    // A renewal that met its own deadline already waited longer than the whole ladder would: the
    // busy card at once, whose Try again asks again. Never a sign-in — nothing was learned.
    if (n >= CONFIRM_ATTEMPTS || report?.timedOut !== undefined) { setView({ kind: "busy" }); return; }
    timer.current = setTimeout(() => void attempt(n + 1), nextConfirmDelay(n, report?.retryAfterMs ?? null));
  }, [initialOwner, leave, staleJar, stillMine, tellOtherTabs]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Before anything is asked: a sign-out this browser asked for is finished at `/login`.
    if (signOutPending()) { leave(); return; }
    if (countPass() > RESUME_PASS_LIMIT) { setView({ kind: "busy" }); return; }
    const prev = readStamp();
    const looping = prev !== null && Date.now() - prev.at < LOOP_WINDOW_MS;
    if (looping && prev.answer !== null && isSignedOutReason(prev.answer)) {
      writeStamp(prev.answer);
      setView({ kind: "signedOut", reason: prev.answer });
      return;
    }
    if (looping && prev.answer === "minted") {
      if (prev.reloads >= GATE_RELOADS) { setView({ kind: "busy" }); return; }
      const reloads = prev.reloads + 1;
      timer.current = setTimeout(() => {
        writeStamp("minted", reloads);
        backToTheEdge(initialOwner);
      }, nextConfirmDelay(reloads, null));
      return;
    }
    void attempt(1);
  }, [attempt, initialOwner, leave]);

  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);

  const tryAgain = useCallback(() => {
    // A person asked: the pass count starts again from here.
    durableSessionRemove(RESUME_PASSES_KEY, "resume.passes");
    setView({ kind: "working" });
    void attempt(1);
  }, [attempt]);

  const state: SignedOutState = view.kind === "working" ? { at: "checking", slow }
    : view.kind === "busy" ? { at: "busy" }
      : { at: "signedOut", reason: view.reason };
  return { state, tryAgain };
}
