import { forgetStartList } from "./start-list.js";
/**
 * WHICH MAILBOX THIS INSTALL IS OPENING — the facts, and the Settings pane that shows them.
 * Two surfaces, one read: the SYNC LINE's ladder starts with "can we see this account's
 * mailboxes at all?" and says nothing when it cannot, and SETTINGS → MAILBOXES is
 * host-supplied on every surface — this file IS the desktop's host node. Both are answered
 * by `GET /mailboxes`, served by BOTH doors from the database on this machine (standalone
 * from its own row, hosted from the mirror, under the account's own ids). THE PROBE MUST
 * REJECT, NOT RETURN `[]`: "we could not ask" and "there are none"
 * are different facts — a failed read mapped to `[]` says "No mailbox connected" wrongly.
 */

/*
 * WHAT THIS PANE CAN CHANGE: on the HOSTED door exactly one mutation,
 * `POST /mailboxes/:id/resync` — the one writing route in `mailboxRoutes` with no `stepUp`
 * option. Everything else (`POST/PATCH/DELETE /mailboxes`) is step-up gated: a desktop
 * session's second-factor stamp is written once, when its link code was claimed, and nothing
 * rotates it forward (`mintRotation` does not touch `last_twofa_at`) — a form here would work
 * five minutes and answer 403 for ever; the obstacle is NOT the transport, the account would
 * refuse the relayed PATCH. So the hosted door gets the list, the one action, a sentence and
 * a way OUT (`openWeb`); the STANDALONE door's mailbox IS editable and removable
 * (`PATCH`/`DELETE /local/mailboxes/:id`). */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { appPasswordPresetFor, mailboxCheckedAt, unsentDraftsOf } from "@ohmail/client-engine";
import { storageRowSentence } from "./storage-row-sentence.js";
import { Button, Dialog, Field, RefusalLine, Tag } from "@ohmail/ui/base";
import { Gloss } from "@ohmail/ui/body-parts";
import { SettingActs, SettingLine, SettingNote, SettingsSheet } from "@ohmail/ui/mail";

import {
  desktopFiler, deviceHoldings, filerKey, filerSentence, holdingsSpeak, isRemovedMailbox, readerStandDown,
  showInboundQuiet, type MailboxFacts,
} from "@ohmail/app-logic/mail-state/mail-state";
import { addressKey } from "@ohmail/app-logic/mail-state/address-key";
import { holderIsLive, holderStopped, organizerSituation, standingOf } from "@trafficflow/core/reader-refusal";
import { agoStamp, dayStamp, waterlineStamp } from "../../webapp/app/shell/format";
import { activeFormatLocale, activeFormatZone } from "../../webapp/app/shell/locale";
import { storeRefusalsFigure } from "../../webapp/app/shell/store-refusals-figure";
import { useEngineOrNull } from "@ohmail/app-logic/engine";
import { useMailState } from "@ohmail/app-logic/mail-state/mail-state-binding";
import {
  type HolderWho, holderSentence, phoneHolder, phoneHolderKey, readerHolder,
} from "@ohmail/app-logic/reading/reader-holder";
import { useManagedService } from "@ohmail/app-logic/doors/managed-service";
import {
  clearReadingAlong, readingAlong, setReadingAlong,
} from "@ohmail/app-logic/reading/reading-along";
import { bridgeFetch, engineLogout, retryingBridgeFetch, type EngineStatus } from "./bridge-fetch.js";
import { firstRunDoorFor } from "./doors.js";
import {
  askFor, incomingFromAsk, knownIncoming, readServerUnknown, type ServerAsk,
} from "./sign-in-again-server.js";
import { LocalWireError, localPlaintextOffer } from "./local-first-run.js";
import { LOCAL_SERVER_CALL_DEADLINE_MS } from "./local-server-deadline.js";
import { Consents } from "@ohmail/app/mailboxes/connect";
import { senderNameOf } from "@ohmail/app-logic/mailboxes/connect/sender-name";
import {
  certificateOfferOf, certificateConsentLines, plaintextClaims, plaintextConsentLines, trustClaims, type TrustOffer,
} from "@ohmail/app-logic/mailboxes/connect/consents";
import { refusalCopy } from "../../webapp/app/shell/server-refusal";
import { openWeb } from "./native.js";
import { linksOutToBilling } from "./distribution.js";

const SIGN_IN_CONSENT_ID = { plain: "mbx-sign-in-insecure", certificate: "mbx-sign-in-trust" } as const;

/** Whether this install can reach ONE mailbox's server right now — see {@link MailboxReachSlice}. */
export interface MailboxReach {
  /**
   * WHETHER THE ELEMENT DESCRIBING THIS ROW COULD BE READ AT ALL. `false` makes every other field
   * here meaningless, and the state line says so rather than reading them.
   *
   * It exists because the roster is read ELEMENT BY ELEMENT: one malformed entry is a fact about
   * one row, and the rows around it answered perfectly well. Folding it into `reachable` would
   * make an unreadable entry claim an outage at a mail server nothing has learned anything about.
   */
  answered: boolean;
  reachable: boolean;
  /** The server answered and refused the sign-in — a different fact with a different remedy. */
  signInRefused: boolean;
  /**
   * THE SERVER IS ON THIS COMPUTER (a gateway such as DavMail): its refusal and its silence are its
   * own sign-in's, and `signInWentQuiet` is its last dial ending on that silence. Absent reads
   * as `false`, an engine older than the fields saying nothing.
   */
  localServer?: boolean;
  signInWentQuiet?: boolean;
  /**
   * A MAILBOX CONNECTED WITHOUT TLS WHOSE SERVER'S NAME NO LONGER RESOLVES TO THE PERSON'S OWN
   * NETWORK: nothing was dialled, so "can't reach the mail server" would be the wrong sentence.
   * Optional because an engine older than the field says nothing about it.
   */
  plaintextRefused?: boolean;
  /**
   * THE STORED PASSWORD COULD NOT BE USED, so no server was dialled at all — `null` when it was.
   *
   * Its own fact, above `reachable` in the state ladder: "can't reach the mail server" would send
   * somebody to look at a network that is working perfectly. `confirmed` is whether a second,
   * fresh read agreed — the advice waits for it, because a store that was not ready yet is not a
   * password anybody needs to re-type.
   */
  credentialBlocked: { state: "unreadable" | "foreign-host"; confirmed: boolean } | null;
  /**
   * NO PASSWORD FOR THIS MAILBOX ON THIS COMPUTER, so nothing was dialled — its own fact, and
   * above the outage arm for `credentialBlocked`'s reason: no server was asked anything. It is
   * not `credentialBlocked` (a stored row that will not open) and not an outage (no clock, no
   * retry). An engine older than the field sends nothing, which reads as `false`.
   */
  needsCredential: boolean;
  /**
   * THIS MAILBOX'S SETTINGS DOCUMENT CANNOT BE READ OR WRITTEN — `null` while it can.
   *
   * Its own fact and below the socket arms, because the server here is answering perfectly: mail
   * is coming down and the rules that decide where it goes cannot be read. Measured on the
   * 0.18.0 release candidate — drains every sixteen seconds, `ohmail/_meta` refusing every read,
   * and this row saying Up to date for the life of the install. `code` is the refusal's own identifier, shown
   * so the sentence a person quotes and the line a maintainer reads name one fact.
   */
  profileBlocked: { code: string | null; confirmed: boolean } | null;
  /** ISO instant of the FIRST observation of death in the current outage; null while reachable. */
  unreachableSince: string | null;
  /**
   * WHETHER THIS INSTALL HAS DIALLED THIS MAILBOX AT ALL this launch. `false` is a runtime whose
   * launch was skipped: nothing was tried, so nothing failed, and "can't reach the mail server"
   * would be false. Absent reads as dialled — an engine older than the field says nothing.
   */
  dialled: boolean;
  /**
   * WHAT THIS COMPUTER'S LAST STOP LEFT IN THE MAILBOX'S SETTINGS DOCUMENT: the mailbox kept
   * another install's settings, or this computer's could not be written. `null` when they were
   * saved, and on an engine older than the field.
   */
  settingsLeft: "kept_other" | "not_saved" | null;
  /**
   * MESSAGES THIS COMPUTER SET ASIDE and has not read since — a count, 0 when none and on an
   * engine older than the field. Said as a second line under the row, never as the row's state.
   */
  setAside: number;
}

/**
 * ONE POLL'S ANSWER — the per-row facts, and the verdict on the ANSWER ITSELF.
 *
 * A record alone could not carry the difference the poll has to report. "No id in the map" has to
 * mean "this row was not spoken about", because that is the ordinary case for a mailbox with no
 * runtime; so the state "the engine was asked and could not say anything about any of them" had
 * nowhere to live and arrived as the same empty map, which the pane reads as a healthy mailbox.
 */
export interface MailboxReachSlice {
  /** What the engine said, per mailbox id. Empty when it said nothing. */
  rows: Record<string, MailboxReach>;
  /**
   * WHEN THIS PANE LEARNED THIS — `Date.now()` at the answer, or at the moment the wait for the
   * first one began; `null` on a door that never asks, where nothing ages.
   *
   * An answer's AGE is what makes silence visible. A poll that never resolves writes no slice at
   * all, so with nothing stamped the last thing on screen — `unasked` at a mount, or a healthy
   * verdict — stands for the life of the pane. See {@link reachStale}.
   */
  at: number | null;
  /** WHERE THIS POLL LANDED — see {@link MailboxReachPollState}. */
  state: MailboxReachPollState;
  /** WHICH silence or fault it was; `null` for a verdict and for a poll that has not landed. */
  reason: MailboxReachPollReason | null;
  /** The engine's status when it answered; `null` when nothing arrived. */
  status: number | null;
  /**
   * WHAT THE TRANSPORT THREW, class and message, bounded — the only diagnosis a silence carries.
   *
   * It exists so a repeat of the reading below can be NAMED rather than guessed at: the bridge's
   * own refusals are sentences about this process's pipe ("32 requests are already waiting on the
   * engine; this one was not sent", "the engine is still starting"), and none of them reaches the
   * engine's log, because a request the shell refused to send was never sent. Bounded because a
   * thrown value is somebody else's string, and no address or credential is in reach of it: the
   * bridge composes these lines itself and the page never holds the engine's token.
   */
  detail: string | null;
}

/**
 * WHERE ONE POLL OF THE REACH ROUTE LANDED — and why "silence" is not one state. Everything
 * that was not a verdict used to arrive as an un-faulted empty map, byte for byte a healthy
 * engine with no runtimes — measured on the Windows guest, 2026-09-09: "Up to date" for
 * eleven samples of eleven across a nine-minute cut while the engine's own log held the
 * death (ECONNRESET), six failed re-dials, twenty-four failed cycles. Four states: `unasked`
 * (no poll yet, or not the local door); `verdict` (a roster: a named row is decided by its
 * record; an unnamed one ordinarily has no local runtime, {@link reachUnknownForRow});
 * `silent` (`route-absent` = an older engine — ordinary; `transport-threw` — not ordinary);
 * `faulted` (reached, and refused or fell over). */
export type MailboxReachPollState = "unasked" | "verdict" | "silent" | "faulted";

/**
 * WHICH silence or fault this was.
 *
 * It reaches the LOG and never a sentence, with ONE exception named below. For the rest the row
 * has one honest thing to say — "Can't check the mail server right now" — because every one of
 * them is the same fact from the person's side: this install cannot say. Which of them it was is
 * the diagnostician's question.
 */
export type MailboxReachPollReason =
  /** THE QUESTION NEVER ARRIVED: the bridge itself rejected, so the engine never saw a request. */
  | "transport-threw"
  /** 404 — an engine that predates the route, or a transport that does not carry the local ones. */
  | "route-absent"
  /**
   * THE ONE REFUSAL WITH ITS OWN SENTENCE: this install's launch session expired.
   *
   * The engine mints a bearer per launch and cannot refresh it, so after a day every poll 401s.
   * That arrived here as `refused` and the row said "Can't check the mail server right now" — a
   * silence a person reads as no new mail, while nothing had arrived for hours and the one
   * action that fixes it was refusing too. It is this install's own state and it has a remedy,
   * so it is told apart and said.
   */
  | "session-expired"
  /** The engine answered and refused or fell over: any other non-OK status. */
  | "refused"
  /** An OK answer whose body is not JSON. */
  | "unparseable-body"
  /** A body that parsed and is not a roster. */
  | "not-a-roster";

/**
 * A DOOR THAT DOES NOT ASK: nothing has been asked and nothing will be, so `at` is null and this
 * never goes stale. A fresh object per call, on {@link readMailboxReachVia}'s rule.
 */
export const unaskedReach = (): MailboxReachSlice =>
  ({ rows: {}, state: "unasked", reason: null, status: null, detail: null, at: null });

/**
 * THE SAME STATE ON A DOOR THAT IS ASKING — no answer yet, and the wait has a clock. One `state`,
 * two facts: a door with no poll coming can never go stale, and a first poll that hangs must.
 */
export const waitingReach = (at: number): MailboxReachSlice => ({ ...unaskedReach(), at });

/**
 * THE PANE'S REACH CADENCE, AND HOW OLD AN ANSWER MAY BE.
 *
 * Fifteen seconds is the engine's own poll interval. The bound is that plus two of grace: a read
 * takes longer than the interval whenever the engine is mid-reconnect, and the sentence must not
 * flash on a healthy pane that missed one tick — while a silence outlasting three of them is not
 * a tick any more.
 */
export const REACH_POLL_MS = 15_000;
export const REACH_STALE_MS = REACH_POLL_MS * 3;

/**
 * WHETHER THE PANE'S LAST ANSWER IS TOO OLD TO BE SPOKEN FOR — one stamp, one comparison.
 *
 * `at: null` is a door that never asks and it never ages: a slice going stale there would put
 * "Can't check the mail server right now" on every hosted row, whose connection belongs to a
 * worker on a shard and was never this machine's to report.
 */
export function reachStale(slice: Pick<MailboxReachSlice, "at">, now: number): boolean {
  return slice.at !== null && now - slice.at > REACH_STALE_MS;
}

/**
 * WHAT THE TRANSPORT THREW, as one bounded line — see {@link MailboxReachSlice.detail}.
 *
 * `err.name` and not the constructor: an `AbortError` is a plain `Error` whose NAME carries the
 * fact, which is the shape the bridge produces for the one call it bounds.
 */
/** A Google mailbox by its address: its refused password is an App Password, ended by a Google password change. */
function signsInWithAppPassword(address: string): boolean {
  return appPasswordPresetFor(address)?.authHints === true;
}

function describeThrown(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : `${typeof err}: ${String(err)}`;
  return text.length > 240 ? `${text.slice(0, 240)}\u2026` : text;
}

/**
 * WHETHER AN ABSENT RECORD ABOUT ONE ROW MEANS "CANNOT CHECK" — the whole of the fix, in one
 * pure function, because a rule that decides a sentence has to be assertable without a render.
 *
 * `rows[id]` being absent is FOUR different facts, and the pane used to act on one of them:
 * only a `faulted` slice said "Can't check", so a transport that threw and an engine answering
 * 404 both left the ladder to fall through to "Up to date" — over an install whose own log held
 * the outage. Each arm below is a different answer to "is this absence news?", and each is
 * watched by a case in `desktop-mailboxes.test.ts` that reddens when that arm alone is flipped.
 */
export function reachUnknownForRow(
  slice: Pick<MailboxReachSlice, "state" | "reason" | "at">,
  organizedHere: boolean,
  now: number,
): boolean {
  /* THE BOUND, and it is gated on the row's own claim for the reason the `verdict` arm below is:
     with no roster in hand nothing says this install holds a connection for a row it does not
     file, and a row reading "Organized by ohmail Cloud" must not start saying "Can't check". */
  const overdue = organizedHere && reachStale(slice, now);
  switch (slice.state) {
    /* NOTHING HAS BEEN ASKED YET — the mount before the first answer, or another door. A pane
       that read this as "cannot check" would print the sentence for a tick every time somebody
       opened Settings, which is a false alarm with a true one's words.

       BOUNDED, because a first poll that never RESOLVES is not a tick: nothing writes a slice,
       so `unasked` used to stand for the life of the mount and the ladder fell through to "Up to
       date" over an install whose own log held the outage. Past the bound that wait is news. */
    case "unasked": return overdue;
    /* THE ENGINE ANSWERED SOMETHING THAT IS NOT A VERDICT. Unchanged: this arm is what the pane
       already did, and it is the one silence that was already news. */
    case "faulted": return true;
    /* A 404 IS AN ORDINARY STATE AND A THROW IS NOT, and folding the two is what this fix undoes.
       An engine older than the route cannot answer and is not broken; the desktop's own frame
       door, by contrast, serves this route in the same build as the window, so a throw there is
       the question failing to arrive at an engine that would have answered it. */
    case "silent": return slice.reason === "transport-threw" || overdue;
    /* A ROSTER THAT DOES NOT NAME THIS ROW. For a mailbox this computer does not file, that is
       the ordinary and correct answer — ohmail Cloud organizes it, this process holds no
       connection for it, and a row reading "Organized by ohmail Cloud" must not start saying
       "Can't check". For a row whose own description says THIS COMPUTER FILES IT, the engine
       holds a runtime and the route answers from every runtime it holds, so an absence is a
       missing answer rather than an answer — and "Up to date" would be a claim with nothing
       behind it, which is the shape the whole of this function exists to refuse. */
    case "verdict": return organizedHere;
  }
}

/**
 * CAN THIS MACHINE REACH ITS MAILBOXES RIGHT NOW — a desktop-only read, on purpose: NOT part
 * of `MailboxFacts`, which the hosted client also consumes, where this process's own sockets
 * have no reader. SILENCE IS "CANNOT TELL": an engine older than the route (404 — a window
 * newer than its engine is ordinary) and a transport that never delivered both leave every
 * row its last state; silence read as "unreachable" would say mail had stopped on every
 * update. A BAD ANSWER IS NOT SILENCE: `if (!res.ok) return {}` folded 401/403/500 into
 * silence, so the pane rendered "Up to date" over an install that could not say whether one
 * byte was moving — the route ANSWERED and it was not a verdict; unparseable takes that arm.
 */
export async function readMailboxReachVia(
  fetchImpl: (url: string, init?: unknown) => Promise<Response>,
): Promise<MailboxReachSlice> {
  /* Fresh objects rather than a shared constant: `rows` is handed to a `useState` setter and a
     module-level literal would be one object shared by every poll of every pane. */
  const silent = (
    reason: MailboxReachPollReason, over: Partial<MailboxReachSlice> = {},
  ): MailboxReachSlice =>
    ({ rows: {}, state: "silent", reason, status: null, detail: null, at: Date.now(), ...over });
  const faulted = (reason: MailboxReachPollReason, status: number): MailboxReachSlice =>
    ({ rows: {}, state: "faulted", reason, status, detail: null, at: Date.now() });
  let res: Response;
  try {
    res = await fetchImpl("/local/mailboxes/connections");
  } catch (err) {
    /* THE QUESTION NEVER ARRIVED. Nothing was answered, so nothing is known — and the throw is
       CARRIED rather than swallowed, because it is the only account of a silence that leaves no
       trace in the engine's log: a request the shell refused to send was never sent. */
    return silent("transport-threw", { detail: describeThrown(err) });
  }
  /* THE ENGINE PREDATES THE ROUTE — the one non-OK status that is genuinely silence, and the
     reason this is a status test rather than `!res.ok`. */
  if (res.status === 404) return silent("route-absent", { status: 404 });
  /* A 401 IS TWO STATES AND ONLY ONE OF THEM HAS A REMEDY — the engine names which, so this
     does not guess from a status code. Anything else about the refusal, a body that is not the
     engine's or is not JSON included, stays the shared silence. */
  if (res.status === 401) {
    let code: unknown;
    try {
      code = ((await res.json()) as { error?: { code?: unknown } } | null)?.error?.code;
    } catch {
      /* Not the engine's JSON. The status is all there is to say. */
    }
    return faulted(code === "launch_session_expired" ? "session-expired" : "refused", 401);
  }
  if (!res.ok) return faulted("refused", res.status);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    /* AN OK RESPONSE THAT IS NOT A VERDICT. `readMirrorFreshness` rejects on the same grounds and
       for the same reason: an unanswerable question must not be dressed as an answer. */
    return faulted("unparseable-body", res.status);
  }
  /* ── A BODY THAT PARSED IS STILL NOT NECESSARILY A VERDICT ─────────────────────────────
   * `body.items ?? []` treated `{}`, `{"items": null}`, a bare string and an array as "the
   * engine answered about no mailboxes" — the SILENT slice, so a mailbox whose socket died
   * went on reading "Up to date" for as long as the malformed answer kept arriving: the same
   * confident-wrong-answer this function was rewritten to stop, one line below the status
   * check that stopped it. The verdict is the SHAPE: an object carrying an `items` ARRAY.
   * `{"items": []}` is a genuine verdict — an engine holding no runtimes — and stays
   * un-faulted, which keeps this from being a check that fires on everything. */
  const items = (body as { items?: unknown } | null)?.items;
  if (typeof body !== "object" || body === null || Array.isArray(body) || !Array.isArray(items)) {
    return faulted("not-a-roster", res.status);
  }
  const credentialBlock = (raw: unknown): MailboxReach["credentialBlocked"] => {
    if (typeof raw !== "object" || raw === null) return null;
    const b = raw as { state?: unknown; confirmed?: unknown };
    if (b.state !== "unreadable" && b.state !== "foreign-host") return null;
    /* `confirmed` ABSENT READS AS `false`, which is the safe half: the row states the outage and
       withholds the advice, rather than telling somebody to sign in again on one reading. */
    return { state: b.state, confirmed: b.confirmed === true };
  };
  /* THE SETTINGS-DOCUMENT BLOCK, read the same way its sibling is. `confirmed` decides whether
     there is anything to say at all here — the engine raises this object only once the condition
     is settled — so an absent or false `confirmed` reads as nothing to report, which is the safe
     half on this pane's standing rule. A `code` that is not a string is dropped and the sentence
     stands without it: an unnamed refusal is still a refusal. */
  const profileBlock = (raw: unknown): MailboxReach["profileBlocked"] => {
    if (typeof raw !== "object" || raw === null) return null;
    const b = raw as { code?: unknown; confirmed?: unknown };
    if (b.confirmed !== true) return null;
    return { code: typeof b.code === "string" && b.code !== "" ? b.code : null, confirmed: true };
  };
  /* ── ONE ELEMENT IS A FACT ABOUT ONE ROW, NEVER ABOUT THE WHOLE READ ───────────────────
   * `const it = raw as {…}` then `it.mailboxId` THREW on a `null` element, and the throw
   * left the whole function — `setReach` never ran, the slice on screen stayed whatever it
   * was, and every row after the bad element read "Up to date" for as long as the roster
   * carried it: one unreadable entry silenced the answer about every OTHER mailbox. The
   * invariant, once: a row's rendered state comes only from a verdict about THAT row — an
   * element that names a row and cannot be read marks it unanswered, an element naming no
   * row is dropped, and the whole-body checks stay above (a non-roster body is a fact about
   * the READ). */
  const out: Record<string, MailboxReach> = {};
  for (const raw of items) {
    const it = (typeof raw === "object" && raw !== null ? raw : {}) as {
      mailboxId?: unknown; reachable?: unknown; unreachableSince?: unknown; signInRefused?: unknown;
      localServer?: unknown; signInWentQuiet?: unknown;
      credentialBlocked?: unknown; profileBlocked?: unknown; needsCredential?: unknown;
      settingsLeft?: unknown;
      plaintextRefused?: unknown;
      dialled?: unknown;
      setAside?: unknown;
    };
    /* NO ID, NOTHING TO SAY IT ABOUT. Dropped rather than faulted: marking the slice would let one
       unattributable entry speak for rows it never named. */
    if (typeof it.mailboxId !== "string" || it.mailboxId === "") continue;
    if (typeof it.reachable !== "boolean") {
      out[it.mailboxId] = {
        answered: false, reachable: false, signInRefused: false, credentialBlocked: null,
        profileBlocked: null, unreachableSince: null, needsCredential: false, settingsLeft: null,
        dialled: true, setAside: 0,
      };
      continue;
    }
    out[it.mailboxId] = {
      answered: true,
      reachable: it.reachable,
      unreachableSince: typeof it.unreachableSince === "string" ? it.unreachableSince : null,
      /* TOLERANT, the phone's own reader's rule (`standalone-door.ts`): only an explicit `false` is
         a runtime that dialled nothing, so this pane lands before or after the engine field does. */
      dialled: it.dialled !== false,
      /* ABSENT READS AS `false`, on this file's standing rule: an engine older than the field
         cannot have refused a sign-in, and the dangerous default is the other one — telling
         somebody their password was rejected because their app is out of date. */
      signInRefused: it.signInRefused === true,
      localServer: it.localServer === true,
      signInWentQuiet: it.signInWentQuiet === true,
      plaintextRefused: it.plaintextRefused === true,
      /* THE EXACT BOOLEAN, on this file's standing rule: an engine older than the field says
         nothing about it, and "this mailbox needs its password" is not a sentence to invent
         from an absence. */
      needsCredential: it.needsCredential === true,
      /* READ AS A PAIR OR NOT AT ALL, on the rule above: an engine older than the field says
         nothing, and half of this object is not a fact. A `state` outside the two the engine can
         send is dropped rather than rendered — the sentence is chosen by it. */
      credentialBlocked: credentialBlock(it.credentialBlocked),
      /* Same rule again: an engine older than the field says nothing about it, and nothing is
         what an absent field means. */
      profileBlocked: profileBlock(it.profileBlocked),
      settingsLeft: it.settingsLeft === "kept_other" || it.settingsLeft === "not_saved" ? it.settingsLeft : null,
      /* A WHOLE COUNT OR NOTHING: anything else is an engine that did not say, which reads as none. */
      setAside: Number.isInteger(it.setAside) && (it.setAside as number) > 0 ? it.setAside as number : 0,
    };
  }
  /* STAMPED WHERE THE ANSWER IS MADE, not where it is stored: the sequence guard discards a read
     that landed out of order, and a stamp taken at the setter would make that stale answer look
     like the newest thing this pane knows. */
  return { rows: out, state: "verdict", reason: null, status: res.status, detail: null, at: Date.now() };
}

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

/**
 * A refusal, as the sentence whoever made the decision wrote.
 *
 * The engine has a real one for every case on this path — this install is offline so writes are
 * paused, the account is no longer signed in, the mailbox is not this account's — and none of them
 * is inferable from a status code. A second taxonomy composed here is how somebody who is merely
 * offline is told their mailbox is broken.
 */
async function reasonOf(res: Response): Promise<string> {
  const refusal = await refusalOf(res);
  // In the window's language where the catalogue words this code; the engine's own words otherwise.
  return refusalCopy(refusal) ?? refusal.message;
}

/**
 * A refusal's CODE beside its sentence — one read of the body, because there is only one.
 *
 * Every caller but the removal wants the engine's own words, which is what {@link reasonOf}
 * still hands them. The removal needs the code as well: one refusal it has a truer sentence for
 * than the engine can write, since only this pane knows the retry is the press the confirmation
 * panel is still showing.
 */
async function refusalOf(res: Response): Promise<{ code?: string; message: string; details?: unknown }> {
  try {
    const wire = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown } };
    if (wire.error?.message) {
      return {
        ...(wire.error.code ? { code: wire.error.code } : {}),
        message: wire.error.message,
        ...(wire.error.details === undefined ? {} : { details: wire.error.details }),
      };
    }
  } catch {
    /* Not JSON. The status is all there is to say, and saying it beats inventing a reason. */
  }
  return { message: `the mail engine answered ${res.status}` };
}

/** A timestamp as something a person reads, or the em dash when there is none. */
/**
 * A stamp in THE APP'S OWN LANGUAGE, not the browser's.
 *
 * `toLocaleString()` with no locale reads the BROWSER's, which is the defect `agoStamp` was
 * written to end — a German session rendered "Synchronisiert 1 minute ago", half a sentence in
 * each language. `activeFormatLocale()` is the choice the language row actually made, and the zone
 * comes from the same register for the same reason.
 */
function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  return at.toLocaleString(activeFormatLocale(), { timeZone: activeFormatZone() });
}

/**
 * THE DAY SOMETHING BECAME TRUE — a DATE, with no clock on it. "Organized by ohmail Cloud
 * since 31 Aug 2026" is a standing fact somebody reads once; a timestamp makes it an event
 * log and invites watching — the same reason the DTO carries when an install BECAME the
 * organizer rather than when it was last seen. The rule moved to the shared shell
 * (`format.ts#dayStamp`) when the browser's pane grew the same sentence: one catalogue key
 * on two panes must not carry two different dates. This name stays for the call sites' sake.
 */
const day = dayStamp;

/**
 * SETTINGS → MAILBOXES, on the desktop. Read out of the same context the sync line reads,
 * rather than fetched again — one poller, one answer; `null` means the read has not landed or
 * could not be made, and it says so instead of claiming the install has no mailbox. THE
 * HEADING NAMES THE DOOR: the browser client's own `modeCloud` key on the cloud door and the
 * desktop's `desktopModeLocal` on the local one, read from the same
 * `door` the rest of the pane reads so the heading cannot contradict the door row above. THE
 * COPY IS THE CATALOGUE'S, not English literals — a German install used to read this pane in
 * English; the keys are the desktop's own, worded for its subset of states.
 */
/**
 * ONE ROW PER ADDRESS — the desktop half of the rule `app/shell/address-key.ts` sets out.
 * Deliberately NOT an import of the browser pane's `groupByAddress`: that one is typed to
 * `MailboxDTO` and lives in a route component this app must not pull in; what must be shared
 * is the KEY, and it is. `shown` is the live row when there is one and the first otherwise;
 * `superseded` counts the rest. A group of only-disabled rows keeps a real row with its own
 * state — the case the whole fold must not swallow.
 */
export function foldByAddress<T extends { id: string; address: string; status: string }>(
  items: readonly T[],
): { shown: T; superseded: number }[] {
  const order: string[] = [];
  const byKey = new Map<string, T[]>();
  for (const m of items) {
    const key = addressKey(m.address);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(m);
    else { byKey.set(key, [m]); order.push(key); }
  }
  return order.map((key) => {
    const rows = byKey.get(key)!;
    const live = rows.find((m) => m.status !== "disabled");
    return { shown: live ?? rows[0]!, superseded: rows.length - 1 };
  });
}

/**
 * The four answers `POST /local/organizer/takeover` can give, as the copy keys the pane owns.
 * A narrowing function, not a bare template on the wire value (`standDownToken`'s reason): an
 * outcome this build does not know — an engine newer than this window is ordinary here —
 * would compose a key that does not exist and throw inside a render. `authorized` is the
 * fallback because it is the outcome that changed something, and it composes NO key at all
 * (it renders `organizeHereQueued` through the verdict block), so an unrecognised outcome
 * cannot reach the template either. The other three keep their own sentences.
 */
const TAKEOVER_OUTCOMES = ["authorized", "already_organizing", "removed", "no_mailbox"] as const;
type TakeoverOutcome = (typeof TAKEOVER_OUTCOMES)[number];
export function takeoverOutcome(wire: unknown): TakeoverOutcome {
  return (TAKEOVER_OUTCOMES as readonly string[]).includes(wire as string)
    ? (wire as TakeoverOutcome)
    : "authorized";
}

/**
 * THE PANE'S `door` STRING AS THE DOOR RULES READ IT.
 *
 * `firstRunDoorFor` takes an `EngineStatus` because every other door rule does, and asking it the
 * question here rather than re-spelling `door === "local"` is what keeps this row and the mount in
 * `DesktopGate` from ever disagreeing about which door has a setup flow. The pane is handed only
 * the mode, which is the whole of what the rule reads.
 */
function statusOf(door?: string | null): EngineStatus | null {
  return door === "local" || door === "cloud"
    ? ({ state: "serving", mode: door } as EngineStatus)
    : null;
}

/**
 * SIGN-INS IN FLIGHT, BY MAILBOX, outliving the pane. A gateway holding a sign-in (DavMail, up to
 * two minutes) would meet a second LOGIN from a press made after the pane closed and opened again,
 * so a press for a mailbox already here is not sent, and the open panes re-render when one ends.
 */
const signInsInFlight = new Set<string>();
const signInListeners = new Set<() => void>();
const signInEnded = (id: string): void => {
  signInsInFlight.delete(id);
  for (const tell of signInListeners) tell();
};

/**
 * ── `servedMailboxId` IS GONE, AND ITS ABSENCE IS THE POINT ────────────────────────────────
 * Remove used to be offered on the ONE row the engine said it was opening — correct only
 * while the engine opened one mailbox: the removal route wiped only
 * `if (mailboxId === world.mailboxId)`, so on any other row the confirmation's five
 * consequences promised an act the request did not perform. The route keys on the ROSTER now:
 * every live row has a runtime and the DELETE wipes whichever row it names, so the control
 * belongs on every row. `mailboxId` now means "the seed" — the configured address, or the
 * oldest live row — and gating a per-mailbox verb on it would hide the control arbitrarily.
 */

/*
 * {@link onShellStatus} is what the LAST removal needs: removing the final mailbox leaves an
 * install configured for a mailbox it no longer has, so the pane runs the shell's own
 * sign-out after the route — the gate has to hear the new engine state or it would render the
 * app over an install with no door. ABSENT means this pane cannot tell the shell anything:
 * the removal still happens and the door configuration survives — the honest degradation.
 * WHICH "last" is the ROSTER's answer, not the engine's: `isLastLive` — the last row this
 * install still holds, tombstones excluded and legacy stand-downs counted — and the
 * confirmation states the extra consequence only when it is true.
 */
export function DesktopMailboxes(
  { door, host, flavor, server, openServer, onShellStatus, scope, goToSetup, removalDoor, filingsFor }: {
    door?: string | null;
    /**
     * THE OTHER COMPUTER THIS INSTALL READS THROUGH, when it reads through one.
     *
     * A separate parameter rather than a fourth `door` value, because the two answer different
     * questions and this pane needs both: `door` decides what the ENGINE will serve (the paired
     * door is a cloud door and every route behaves as one), and this decides what the pane may
     * SAY. Folded into `door` the first would have changed with the second, and the resync verb —
     * which works perfectly well through a host — would have gone with the wording.
     */
    host?: string | null;
    /** The hosted door's server, as `flavorOf` reads it — it decides who a hosted row says files. */
    flavor?: string | null;
    /** A SELF-HOSTED door's server, by host (`selfHostedServerOf`): the place its mailboxes are managed. */
    server?: string | null;
    onShellStatus?: (next: EngineStatus) => void;
    /** The mounted mailbox's scope: whose choice to read along this pane reads and keeps. */
    scope: string;
    removalDoor?: { readonly active: boolean; readonly version?: number };
    openServer?: () => Promise<void>;
    goToSetup?(how: "add" | "again", mailbox?: string): void;
    /** One mailbox's waiting filings, drawn as lines of that mailbox's own sheet. */
    filingsFor?: (mailbox: MailboxFacts) => ReactNode;
  },
) {
  const t = useTranslations("mailboxes");
  /* Whether a server holder may be called ohmail Cloud — only on the managed door. */
  const managed = useManagedService();
  /* The SAME binding the sync line reads, and `refresh` is what its own comment offers this pane:
     "Re-read the mailbox facts now. The Settings pane calls it after a connect or a resync." */
  const { mailboxes: facts, mirrored, state: mailState, freshness, refresh } = useMailState();
  /* THE WINDOW'S OWN MIRROR, because `refresh` above refreshes mailbox FACTS and nothing else.
     `OrNull` rather than `useEngine`: this pane renders on a door that may be showing an engine
     that has not bound yet, and a removal must not throw for want of one. */
  const engine = useEngineOrNull();
  /* What can go wrong here: the engine refuses a resync (offline, most often), or the operating
     system refuses to open a browser. One line, rendered where the press happened. */
  const [problem, setProblem] = useState<string | null>(null);
  /**
   * WHICH MAILBOXES THIS MACHINE CAN REACH — its own poll, and it has to be its own.
   *
   * The facts poller reads `GET /mailboxes`, which is the shared route and carries no answer to
   * this question; see `readMailboxReachVia`. Fifteen seconds is the engine's own poll interval,
   * so the pane converges within one cycle of the engine noticing, and the first read runs
   * immediately rather than after a delay — a person opening Settings during an outage is
   * exactly who this line is for.
   */
  const [reach, setReach] = useState<MailboxReachSlice>(unaskedReach);
  /**
   * THE RENDER'S CLOCK, advanced by the poll's own interval — see {@link reachStale}.
   *
   * A poll that never answers writes no state, so nothing re-renders and an answer's age would
   * never be read. This ticks whether or not the engine replies, and it is the only thing here
   * that does. Between ticks it lags, which can make the bound fire late and never early.
   */
  const [now, setNow] = useState(() => Date.now());
  /* THE ROWS THIS PANE IS SHOWING, for the poll's log line and for nothing else — through a REF
     because the poll must not RESTART when the facts poller lands. `facts` in the dependency list
     would tear the interval down and re-issue a read twice a minute, and a callback that outlives
     the render it was made in has to read the current value rather than the one it closed over. */
  const factsRef = useRef<MailboxFacts[] | null>(facts);
  factsRef.current = facts;
  useEffect(() => {
    /* ── LOCAL DOOR ONLY ──────────────────────────────────────────────────────────────────
     *
     * `/local/mailboxes/connections` exists on the local engine and nowhere else. Mounted
     * unconditionally, this asked for it on the CLOUD door too, where it falls through the cloud
     * engine's catch-all proxy and becomes a hosted round trip — four a minute, for a route that
     * does not exist, for as long as the pane is open. The state it would fill is meaningless
     * there anyway: a Cloud mailbox's connection belongs to a worker on a shard, not to this
     * machine. `door` is in the dependency list, so switching doors starts or stops it. */
    /* `unaskedReach()` AND NOT A SILENT SLICE: on another door nothing has been asked, and the
       difference decides a sentence now — a slice that says "asked, no answer" would put "Can't
       check the mail server right now" on every hosted row, whose connection belongs to a worker
       on a shard and was never this machine's to report. */
    if (door !== "local") { setReach(unaskedReach()); return; }
    let live = true;
    /* THE SEQUENCE GUARD. Two reads are in flight whenever one takes longer than the interval —
       an engine mid-reconnect is exactly when it will — and promises settle in whatever order
       they finish, not the order they started. Without this a slow read that started first can
       land second and overwrite a newer answer, so the row flips back to "reachable" during an
       outage (or back to unreachable after it ended) and stays wrong until the next tick. Only a
       strictly newer response is allowed to write. */
    let issued = 0;
    let shown = 0;
    /* ── THE POLL SAYS WHERE IT LANDED, ONCE PER CHANGE ───────────────────────────────────
     * The five landings are the ones the row's sentence derives from: answered badly; nothing
     * arrived (and which silence); a roster naming no shown row; and a named row — reachable
     * or not. Before this, a silence and a healthy verdict produced the same screen AND the
     * same nothing anywhere else, which is why a nine-minute outage on the Windows guest
     * could be measured on screen and not attributed afterwards. ON CHANGE, not per poll —
     * four lines a minute would bury the transition. `console` IS THE WHOLE OF THIS PANE'S
     * REACH: two shell commands, no route into the engine's log — visible in the web
     * inspector and nowhere else. */
    let noted = "";
    const noteLanding = (r: MailboxReachSlice): void => {
      const rows = (factsRef.current ?? []).filter((m) => m.status !== "disabled");
      const named = rows.filter((m) => r.rows[m.id] !== undefined);
      const answered = named.filter((m) => r.rows[m.id]!.answered);
      const line = JSON.stringify({
        where: r.state,
        ...(r.reason === null ? {} : { reason: r.reason }),
        ...(r.status === null ? {} : { status: r.status }),
        ...(r.detail === null ? {} : { detail: r.detail }),
        /* COUNTS AND NEVER IDS OR ADDRESSES. Which mailbox is on which provider is the
           identifying signal this product keeps out of diagnostics, and the row's own sentence
           on screen is what pairs a count with a row. */
        rows: {
          shown: rows.length,
          withoutRecord: rows.length - named.length,
          unanswered: named.length - answered.length,
          reachable: answered.filter((m) => r.rows[m.id]!.dialled && r.rows[m.id]!.reachable).length,
          unreachable: answered.filter((m) => r.rows[m.id]!.dialled && !r.rows[m.id]!.reachable).length,
          undialled: answered.filter((m) => !r.rows[m.id]!.dialled).length,
        },
      });
      if (line === noted) return;
      noted = line;
      console.info("ohmail reach poll:", line);
    };
    const read = (): void => {
      const seq = ++issued;
      void readMailboxReachVia(retryingBridgeFetch).then((r) => {
        if (!live || seq <= shown) return;
        shown = seq;
        noteLanding(r);
        setReach(r);
      });
    };
    /* THE WAIT IS STAMPED WHERE IT STARTS. A door that comes back to local holds the not-asking
       slice, whose `at` is null and never ages; without this the first poll's silence on that
       path is unbounded again. */
    setReach((prev) => (prev.state === "unasked" ? waitingReach(Date.now()) : prev));
    read();
    const id = setInterval(() => { setNow(Date.now()); read(); }, REACH_POLL_MS);
    return () => { live = false; clearInterval(id); };
  }, [door]);
  /**
   * HOW FAR THE LOCAL SEARCH INDEX HAS GOT — local door only, read at the reach cadence and no
   * longer once the engine says it is built. The row's progress arm renders it; see
   * {@link readSearchIndexVia}.
   */
  const [searchIndex, setSearchIndex] = useState<SearchIndexReading>({ state: "silent" });
  useEffect(() => {
    if (door !== "local") { setSearchIndex({ state: "silent" }); return; }
    let live = true;
    let id: ReturnType<typeof setInterval> | undefined;
    const read = (): void => {
      void readSearchIndexVia(retryingBridgeFetch).then((r) => {
        if (!live) return;
        setSearchIndex(r);
        if (r.state === "built" && id !== undefined) { clearInterval(id); id = undefined; }
      });
    };
    read();
    id = setInterval(read, REACH_POLL_MS);
    return () => { live = false; if (id !== undefined) clearInterval(id); };
  }, [door]);
  /** Mailboxes whose resync this pane has queued — a press the engine has not been given yet.
   *  The engine's own poll cycle never writes here. See {@link resync}. */
  const [queued, setQueued] = useState<ReadonlySet<string>>(() => new Set());
  /** Mailboxes whose quiet-notice dismissal is in flight, so the button debounces (mail 0078). */
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * The answer to "Organize from this machine", per mailbox — the outcome key the pane quotes
   * back. Kept as the OUTCOME rather than a rendered sentence so the copy stays in the catalogue,
   * and per mailbox rather than in the pane's one `problem` line because this one is not a
   * failure: the sentence it needs is a durable instruction ("quit and reopen ohmail"), and a
   * line that moves when some other row fails would take it away mid-read.
   */
  /**
   * WHAT WAS ASKED FOR — a bare outcome now, and the half that is gone went with its premise.
   *
   * It used to carry `blocked` beside the outcome, because a press could be refused outright by
   * the lease on the HOLDER'S KIND: a request made in that state achieved nothing, so it could
   * not be allowed to consume the one-shot button. Kind no longer ranks — an explicit press
   * outranks a claim carrying none, and the holder stands down on its next pass — so there is no
   * blocked state left to keep a retry reachable for. The entry means what it says again: a
   * request was made, and the row's own role is what ends it.
   */
  const [reclaimed, setReclaimed] = useState<ReadonlyMap<string, {
    outcome: TakeoverOutcome;
    /**
     * THE ROW'S RELEASE STAMP AT THE MOMENT OF THE PRESS — what makes this note END. The
     * note is a promise about ONE press, and its render condition was "the role is not
     * organizer yet", which is true again after a STOP — so "Asked for. This computer takes
     * over on its next pass" came back over a row whose organizing this person had since
     * given up, and the same map hid the undo button. Any release, made in any window, stamps
     * this column afresh, and a press made before that stamp is not about the state the row
     * is in now. `null` when the row carried none — an install that has never let this
     * mailbox go — which compares equal to itself and to nothing else.
     */
    releasedAt: string | null;
    /**
     * WHO HELD THE MAILBOX WHEN THE BUTTON WAS PRESSED — the half issue #5 is about.
     *
     * Captured in the same statement that makes the request, not from the ROW: a poll up to a
     * minute old could name an install that has already gone. The phone's door does the same from
     * the other side (it writes the holder onto the engine's organizer state as it refuses, so
     * `standaloneHere().heldBy` names it on that render); this is that rule on a door whose refusal
     * carries no holder. `null` where the row named nobody — the released row's ordinary case.
     */
    heldBy: HolderWho | null;
  }>>(() => new Map());
  /**
   * WHY A PRESS WAS REFUSED, PER MAILBOX — and it is per mailbox because the pane's one line is not.
   *
   * A refusal used to be thrown into `problem`, the single `join-error` line above every row: a
   * sentence about ONE mailbox, rendered where it cannot say which, over a pane that may hold
   * four. It also arrived as the engine's raw reason with no holder and no verb in it, which is
   * the whole of what issue #5 reports. The pane's line keeps the failures that genuinely name no
   * mailbox (a refused browser, a resync that never reached a row); anything about a row renders
   * ON that row, with the holder captured at the press and the verb this pane offers.
   */
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(() => new Map());
  /**
   * THE READING-ALONG RECORD IS NOT REACT STATE, so a press has to say when it moved.
   *
   * `reading-along.ts` keeps the intention in this install's own storage, which is right — it
   * outlives the pane and belongs to the install, not to a render — but nothing in React watches
   * it, so the first version of this press wrote the record and left the offer standing on screen
   * with the old sentence under it. Caught by the case that presses it. A counter, not a copy of
   * the record: the store stays the one place the answer lives, and this only says "read it
   * again".
   */
  const [alongSaid, setAlongSaid] = useState(0);
  /** Mailboxes whose takeover request is in flight, so the button debounces. */
  const [reclaiming, setReclaiming] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * THE OTHER DIRECTION — what "stop organizing here" answered, per mailbox.
   *
   * Two outcomes reach a person and both are successes: `requested`, which the gate honours on
   * its next pass, and `not_organizing`, which is a mailbox this install was not organizing
   * anyway. Kept as the outcome rather than a rendered sentence, on `reclaimed`'s own rule, so
   * the words stay in the catalogue.
   */
  const [released, setReleased] = useState<ReadonlyMap<string, string>>(() => new Map());
  /**
   * A STOP'S NOTE ENDS WHEN THE ROW ANSWERS, AND ITS MEMORY GOES WITH IT. `stopQueued` stopped
   * rendering the note once the row carried the request, but the entry stayed in the map — so a
   * countermand landing from ANOTHER window (the door clears the request, the stamp is spent a
   * pass later) put "Stopping" back on a row that is organizing again, until Settings was
   * reopened. The row has answered when it carries either stamp or its role moved; the entry is
   * consumed then, and from there the row's own clock speaks. Only `requested` entries: the
   * "was not organizing" answer is a line about a reader row and the role is what ends it.
   */
  useEffect(() => {
    if (!facts) return;
    setReleased((m) => {
      let next: Map<string, string> | null = null;
      for (const mb of facts) {
        if (m.get(mb.id) !== "requested") continue;
        const answered = (mb.releaseRequestedAt ?? null) !== null
          || (mb.takeoverAuthorizedAt ?? null) !== null
          || (mb.organizerRole !== undefined && mb.organizerRole !== "organizer");
        if (!answered) continue;
        next ??= new Map(m);
        next.delete(mb.id);
      }
      return next ?? m;
    });
  }, [facts]);
  /** Mailboxes whose release is in flight, so the confirm debounces. */
  const [releasingIds, setReleasingIds] = useState<ReadonlySet<string>>(() => new Set());
  /** Which mailbox's release is asking whether you meant it, or `null` when none is. */
  const [releaseFor, setReleaseFor] = useState<string | null>(null);
  /**
   * WHICH MAILBOX'S CLAIM IS ASKING WHETHER YOU MEANT IT, or `null` when none is.
   *
   * An id rather than the old `"rest" | "confirm"` pair, and the widening is forced by the pane
   * holding more than one mailbox: two readers on one install would have shared a single confirm
   * flag, so pressing "Organize here instead" on the second would have opened the ceremony under
   * the first as well — one press, two panels, and a confirm button whose subject is whichever
   * one you scroll to. The same shape {@link removing} already uses, for the same reason.
   */
  const [claimFor, setClaimFor] = useState<string | null>(null);
  /**
   * WHICH MAILBOX REMOVE IS ASKING ABOUT, or `null` when nothing is asking.
   *
   * The mailbox itself rather than an id, because the confirmation names the ADDRESS and a row
   * that vanishes from `facts` mid-question (a poll landing between the press and the answer)
   * must not leave the panel titled "Remove ?".
   */
  const [removing, setRemoving] = useState<MailboxFacts | null>(null);
  /** True while the DELETE is in flight, so the destructive button cannot be pressed twice. */
  const [removeBusy, setRemoveBusy] = useState(false);
  const removeOpener = useRef<HTMLButtonElement | null>(null);
  /** The unsent drafts the removal in question keeps — the confirmation names them. */
  const removingDrafts = removing !== null && engine !== null
    ? unsentDraftsOf(engine.read(), removing.id).length
    : 0;
  /**
   * WHICH MAILBOX IS BEING SIGNED IN AGAIN, or `null` when none is — the mailbox itself for
   * {@link removing}'s reason: the sheet names the address, and a row that leaves `facts`
   * between the press and the answer must not leave it titled about nothing.
   */
  const [signingIn, setSigningIn] = useState<MailboxFacts | null>(null);
  /** What has been typed. It lives here until the seal answers and is cleared either way. */
  const [newPassword, setNewPassword] = useState("");
  /** True while the seal is in flight, so one password is never sent twice. */
  const [signInBusy, setSignInBusy] = useState(false);
  /* A sign-in this pane did not start (an earlier pane's, still held) keeps the form shut too. */
  const [, setSignInsSeen] = useState(0);
  useEffect(() => {
    const tell = (): void => setSignInsSeen((n) => n + 1);
    signInListeners.add(tell);
    return () => { signInListeners.delete(tell); };
  }, []);
  const signInHeld = signInBusy || (signingIn !== null && signInsInFlight.has(signingIn.id));
  /** The mailbox this pane just re-sealed — the sentence saying the press landed. */
  const [signedIn, setSignedIn] = useState<string | null>(null);
  /** The standalone mailbox whose sender name is being edited. */
  const [naming, setNaming] = useState<MailboxFacts | null>(null);
  const [nameValue, setNameValue] = useState("");
  const [nameBusy, setNameBusy] = useState(false);
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  /**
   * THE ASK-ONCE FORM'S FIELDS, for the one mailbox whose incoming server the engine could not
   * name (an earlier version's sign-out kept none) and no provider fact places — `null` otherwise.
   */
  const [serverAsk, setServerAsk] = useState<{ id: string; ask: ServerAsk } | null>(null);
  /**
   * THE PLAINTEXT CONSENT THE SIGN-IN ASKS FOR, for the one mailbox whose server offered no
   * encryption to the password just typed — the Add form's own line (`localPlaintextOffer`). A
   * consent stored with the old password is not inherited: the press that sends the new one asks.
   */
  const [plaintextAsk, setPlaintextAsk] = useState<{
    id: string; offer: { imap: boolean; smtp: boolean }; checked: { imap: boolean; smtp: boolean };
    /** The engine says both legs are one host: one line, for both. */
    sameHost?: boolean;
    /** A server on this computer offered its own certificate, and the one each line was ticked for. */
    trustOffer?: TrustOffer; trusted?: TrustOffer;
  } | null>(null);
  const cloud = door === "cloud";
  /* PAIRED: a cloud door whose far side is a computer of the person's own. Everything the ENGINE
     does is the cloud door's; what changes is what this pane may claim. */
  const paired = cloud && !!host;
  /* SELF-HOSTED: a cloud door on a server the person runs. Its mailboxes are managed on THAT
     server's web app, never ohmail.app, where this install has no account. */
  const selfHosted = cloud && !paired && flavor === "selfhost";
  const managedWeb = cloud && !paired && flavor === "managed";
  /* WHO FILES WHAT THIS DOOR SHOWS, for the heading and the one organizer sentence a hosted or
     paired row can carry — the refused stop. This computer on its own door; ohmail Cloud, the
     self-hosted server or the other computer on the rest. */
  const filer = paired ? { host: host! } : desktopFiler(door, flavor);
  const title = filerSentence("heading", filer);
  const heading = t(title.key, title.params);
  const lapse = filerSentence("siblingLapse", filer);

  /**
   * ASK FOR A FRESH PASS OVER ONE MAILBOX. 202 — nothing is synced when this returns. The
   * only mutation this pane makes on the hosted door (see the header); the same route the
   * browser's "Sync now" calls, over the pipe, served on BOTH doors — the local engine's own
   * table, or the write-through proxy. BOTH answers end the queued mark: a refusal, because a
   * row left disabled is a control nobody can retry, and an acceptance — at that point the
   * row's own state line says what the mailbox is doing; "Syncing" is a state, not a lock.
   * Pressing again is safe: the engine honours a forced dial at most once per backoff base
   * step (`forcedNotBefore`), so rationing here would be rationing in the wrong process.
   */
  const resync = (id: string): void => {
    setProblem(null);
    setQueued((q) => new Set(q).add(id));
    void (async () => {
      try {
        const res = await bridgeFetch(`/mailboxes/${encodeURIComponent(id)}/resync`, {
          method: "POST",
        });
        if (!res.ok) throw new Error(await reasonOf(res));
        // The strip at the foot of the rail reads the same route on its own slower clock; without
        // this the row and the strip disagree about one mailbox for up to thirty seconds.
        refresh();
        /* 202 is the whole answer this route gives, so the mark ends here. */
        setQueued((q) => {
          const next = new Set(q);
          next.delete(id);
          return next;
        });
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
        setQueued((q) => {
          const next = new Set(q);
          next.delete(id);
          return next;
        });
      }
    })();
  };

  /** Save the name this standalone mailbox carries on outgoing mail. */
  const saveMailboxName = (m: MailboxFacts): void => {
    const next = senderNameOf(nameValue);
    if (nameBusy) return;
    if (next === undefined) {
      setNameProblem(t("senderNameInvalid"));
      return;
    }
    setNameBusy(true);
    setProblem(null);
    void (async () => {
      try {
        const res = await bridgeFetch(`/local/mailboxes/${encodeURIComponent(m.id)}/name`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ displayName: next }),
        });
        if (!res.ok) throw new Error(await reasonOf(res));
        setNaming(null);
        setNameValue("");
        setNameProblem(null);
        refresh();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        setNameBusy(false);
      }
    })();
  };

  /**
   * GIVE THIS MAILBOX THE PASSWORD IT IS REFUSED WITH NOW — `PATCH /local/mailboxes/:id`, the
   * standalone door's seal, and the reason a password change stopped meaning remove-and-import.
   * The body carries the password and NOTHING else: the engine merges the server, port and
   * username from what it keeps. The engine tries it before it stores it, so a refusal changes
   * nothing at all. ONE exception, `mailbox_server_unknown` — an earlier version's sign-out kept
   * no server: a provider fact places it and the press is sent again with it, else the form asks.
   */
  const signInAgain = (m: MailboxFacts, password: string): void => {
    if (signInsInFlight.has(m.id)) return;
    signInsInFlight.add(m.id);
    setProblem(null);
    setSignInBusy(true);
    const asking = serverAsk?.id === m.id ? incomingFromAsk(serverAsk.ask) : null;
    const asked = plaintextAsk?.id === m.id ? plaintextAsk : null;
    const consent = asked ? plaintextClaims(asked.offer, asked.checked, asked.sameHost === true) : null;
    const trust = asked ? trustClaims(asked.trustOffer ?? {}, asked.trusted ?? {}, asked.sameHost === true) : {};
    void (async () => {
      const sealBody = (imap: Record<string, unknown>): string => JSON.stringify({
        imap: {
          ...imap, ...(consent?.imap ? { allowInsecure: true } : {}),
          ...(trust.imap ? { trustCertificate: trust.imap } : {}),
        },
        ...(consent?.smtp || trust.smtp ? {
          smtp: {
            pass: password, ...(consent?.smtp ? { allowInsecure: true } : {}),
            ...(trust.smtp ? { trustCertificate: trust.smtp } : {}),
          },
        } : {}),
      });
      // The seal probes before it stores: a server on this computer gets its long wait here too.
      const seal = (imap: Record<string, unknown>): Promise<Response> =>
        bridgeFetch(`/local/mailboxes/${encodeURIComponent(m.id)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: sealBody(imap),
          deadlineMs: LOCAL_SERVER_CALL_DEADLINE_MS,
        });
      try {
        let res = await seal(asking ? { ...asking, pass: password } : { pass: password });
        if (!res.ok) {
          const wire = await refusalOf(res);
          // The engine's English sentence, said in the window's language where the catalogue has it.
          const refusal = { ...wire, message: refusalCopy(wire) ?? wire.message };
          const offered = localPlaintextOffer(
            new LocalWireError(refusal.message, refusal.code ?? null, refusal.details), "add",
          );
          const certificate = certificateOfferOf(refusal);
          if (offered !== null || certificate !== null) {
            /* NOTHING WAS STORED. The line joins the one already asked for, unticked: the person
               ticks it and presses again, and only that press carries the consent. */
            const sameHost = (refusal.details as { sameHost?: unknown } | undefined)?.sameHost === true;
            setPlaintextAsk((a) => {
              const none = { imap: false, smtp: false };
              const kept = a?.id === m.id ? a : { id: m.id, offer: none, checked: none };
              return {
                ...kept,
                offer: offered !== null ? { ...kept.offer, [offered]: true } : kept.offer,
                trustOffer: certificate !== null
                  ? { ...kept.trustOffer, [certificate.transport]: certificate.sha256 } : kept.trustOffer,
                sameHost: kept.sameHost === true || sameHost,
              };
            });
            throw new Error(refusal.message);
          }
          const unknown = asking ? null : readServerUnknown(refusal.code, refusal.details);
          if (unknown === null) throw new Error(refusal.message);
          const known = knownIncoming(unknown, m.address);
          if (known === null) {
            setServerAsk({ id: m.id, ask: askFor(unknown, m.address) });
            return;
          }
          res = await seal({ ...known, pass: password });
          if (!res.ok) throw new Error(await reasonOf(res));
        }
        setSigningIn(null);
        setNewPassword("");
        setServerAsk(null);
        setPlaintextAsk(null);
        setSignedIn(m.id);
        refresh();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        setSignInBusy(false);
        signInEnded(m.id);
      }
    })();
  };

  /**
   * ASK FOR THIS MACHINE — the exit from a stand-down, and until it existed there was none:
   * no control on a `disabled` row, "reconnect the address" refused by the engine's own
   * invariant (a disabled mailbox holds no credential), the authorized takeover on the Cloud
   * webapp only. Measured on a released build against a claim whose last heartbeat was 25
   * minutes old: the only cure left was deleting a message from an IMAP folder by hand. `available` is correct — BECOMING an organizer always requires an
   * explicit human action; the defect was that this door offered none. IT AUTHORIZES, IT DOES
   * NOT SEIZE: the engine reads the lease first, so a renewing holder keeps the mailbox.
   * LOCAL DOOR ONLY: the hosted takeover is the account's ceremony, not served here.
   */
  const reclaim = (id: string, releasedAt: string | null, heldBy: HolderWho | null): void => {
    setProblem(null);
    setRefused((m) => {
      if (!m.has(id)) return m;
      const next = new Map(m);
      next.delete(id);
      return next;
    });
    setReclaiming((q) => new Set(q).add(id));
    void (async () => {
      try {
        const res = await bridgeFetch("/local/organizer/takeover", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mailboxId: id }),
        });
        if (!res.ok) throw new Error(await reasonOf(res));
        const body = (await res.json()) as { outcome?: unknown };
        setReclaimed((m) => new Map(m).set(
          id,
          { outcome: takeoverOutcome(body.outcome), releasedAt, heldBy },
        ));
        /* No delete of the stop's memory here: the row has ANSWERED before this verb is even
           offered (the countermand needs the request on the row; a released row is a reader),
           and the effect on `facts` consumed the entry at that answer. One mechanism. */
        // The row's own state moved (`disabled` → `connected` with the stamp), so the pane must
        // re-read rather than keep rendering the stand-down it was showing.
        refresh();
      } catch (err) {
        /* ON THE ROW, because this refusal names a mailbox. The pane's one line keeps the
           failures that name none — see {@link refused}. The holder captured at the press is on
           the row beside it, so the sentence says who has the mailbox and what to press, which
           neither the engine's reason nor a poll-old row could say on its own. */
        setRefused((m) => new Map(m).set(id, err instanceof Error ? err.message : String(err)));
        /* A PRESS WITHDRAWS THE INTENTION, and a refused one is exactly when the sentence is
           needed back: somebody who asked to organize the mailbox here is no longer reading
           along on purpose, whatever they pressed earlier. */
        clearReadingAlong(id, scope);
      } finally {
        setReclaiming((q) => {
          const next = new Set(q);
          next.delete(id);
          return next;
        });
      }
    })();
  };

  /**
   * STOP ORGANIZING THIS MAILBOX HERE, AND KEEP THE MAIL — the mirror of `reclaim`.
   * `POST /mailboxes/:id/release`, the shared route, because the act is the same on both
   * doors: it records a request on the caller's own row and the organizing gate honours it on
   * its next pass. Nothing here expunges anything — the claim lives in the mailbox itself, so
   * only the process holding that connection can give it up, which is why the copy says
   * "within a minute" rather than reporting it done. `refresh` on the answer, so the row
   * moves as soon as the gate has acted; a failure lands in the pane's one problem line.
   */
  const release = (id: string): void => {
    setProblem(null);
    setReleasingIds((q) => new Set(q).add(id));
    void (async () => {
      try {
        const res = await bridgeFetch(`/mailboxes/${encodeURIComponent(id)}/release`, {
          method: "POST",
        });
        if (!res.ok) throw new Error(await reasonOf(res));
        const body = (await res.json()) as { outcome?: unknown };
        setReleased((m) => new Map(m).set(
          id,
          body.outcome === "requested" ? "requested" : "not_organizing",
        ));
        /* ── A STOP IS A NEWER PRESS ABOUT THE SAME MAILBOX ────────────────────────────────
         *
         * Cleared HERE as well as by the stamp comparison in `takeoverStanding`, and the two are
         * not redundant: the stamp only moves once the release has actually been recorded, which
         * is a poll away, and in the meantime this pane would go on showing a promise the person
         * has just withdrawn. This is the press's own answer to its own press. */
        setReclaimed((m) => {
          if (!m.has(id)) return m;
          const next = new Map(m);
          next.delete(id);
          return next;
        });
        refresh();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        setReleasingIds((q) => {
          const next = new Set(q);
          next.delete(id);
          return next;
        });
      }
    })();
  };

  /**
   * REMOVE THIS MAILBOX FROM THIS COMPUTER — and until now this door had no way to do it.
   * The route has existed since removal was made to mean removal (release the claim, wipe
   * this machine's mirror, stop the timer, close the login) and NO CLIENT CALLED IT: the
   * pane's own footnote promised "you can remove it" with no control behind it.
   * `DELETE /local/mailboxes/:id`, NOT the shared route — the shared one is `stepUp: true`,
   * a permanent refusal on this door; the local route's authority is the per-launch bearer.
   * LOCAL DOOR ONLY, structurally: the hosted removal is the ACCOUNT's ceremony, in the
   * browser. `refresh()`, not an optimistic splice: the poller says what this install holds.
   */
  /**
   * IS THIS THE ONLY MAILBOX THIS COMPUTER STILL HOLDS — the condition the sign-out below
   * hangs on, stated in the confirmation as a sixth consequence. LIVE rows: a tombstone
   * (`disabled` with no reason) must not count, or a remove-and-re-add install permanently
   * believes it has several; `foldByAddress` is a rendering question, not this one. A LEGACY
   * STAND-DOWN COUNTS: filtering on `status !== "disabled"` alone excluded the pre-role
   * stand-down shape (`disabled` WITH a reason), which `claimable` includes — removing the
   * one live mailbox announced "the only mailbox on this computer" with the other visibly a
   * row away, then signed the door out. The test is "is this row a TOMBSTONE" (`isRemovedMailbox`).
   */
  const isLastLive = (m: MailboxFacts): boolean => {
    const live = (facts ?? []).filter((r) => !isRemovedMailbox(r));
    return live.length === 1 && live[0]!.id === m.id;
  };

  const remove = (m: MailboxFacts): void => {
    setProblem(null);
    setRemoveBusy(true);
    const last = isLastLive(m);
    const stillHere = () => removalDoor?.active ?? true;
    void (async () => {
      try {
        forgetStartList();
        const res = await bridgeFetch(`/local/mailboxes/${encodeURIComponent(m.id)}`, {
          method: "DELETE",
        });
        if (!stillHere()) return;
        if (!res.ok) {
          /* ── THE ONE REFUSAL THIS PANE SAYS IN ITS OWN WORDS ──────────────────────────────
           * The engine refuses when it could not take this computer's copy of the mailbox's
           * mail off the disk. Nothing was removed: the mailbox keeps its runtime and its row,
           * and the remedy is this same press again — which the confirmation panel below is
           * still showing, because the catch leaves it open. Every other refusal keeps the
           * engine's own sentence, which is the honest one for it. */
          const refusal = await refusalOf(res);
          throw new Error(
            refusal.code === "local_mirror_not_cleared"
              ? t("desktopRemovedNotCleared")
              : refusal.message,
          );
        }
        /* ── THE MAILBOX IS GONE; ITS CLAIM ON THE MAIL SERVER MAY NOT BE ─────────────────
         * The route releases this install's organizer claim out of `ohmail/_meta` before it
         * stops the runtime, and that release can fail on its own — the mail server can
         * refuse the search. Then the claim STAYS, and until it goes stale any other install
         * connecting this mailbox stands itself down with no visible cause. The route reports
         * the outcome because it is the only thing that knows it; the removal committed, what
         * is reported is the tidying that did not. THREE STATES, why this reads `=== false`:
         * `true` released; `false` attempted and not completed; ABSENT is an engine that
         * predates the field — "older engine", not a claim left behind. */
        const outcome = await res.json().catch(() => null) as { claimReleased?: boolean } | null;
        if (!stillHere()) return;
        if (outcome?.claimReleased === false) setProblem(t("desktopRemovedClaimLeftBehind"));
        /* ── AND THE WINDOW'S OWN MIRROR, BEFORE THE PANE SAYS THE REMOVAL HAPPENED ────────
         * The route deletes the mailbox's mail from the engine's store; this window renders a
         * SEPARATE mirror that learns only from the change log it drains. Measured before the
         * engine wrote a receipt: the removal reported success and the messages, their cached
         * bodies and the unsent draft stayed on screen. The receipt exists now, so one drain
         * here is what makes the sentence below true at the moment it is said.
         * SWALLOWED on failure rather than reported: the receipt is a durable change-log row,
         * so an engine that could not be drained this second applies it at the next ordinary
         * poll — the screen is late, never wrong, and there is nothing for a person to do. */
        await engine?.syncOnce().catch(() => { /* the receipt is durable; the next poll applies it */ });
        /* ── THE SINGLE-MAILBOX SIGN-OUT STOOD HERE — this is the deletion its note asked
         * for, and the measurement it was built on stands: on the released 0.13.7 a removal
         * cleared the row, credential, claim and mirror and NOT `config.json`, so the next
         * launch minted a fresh row for the same address and the window opened on a mailbox
         * the person had removed; `engine_logout` is still the command that ends it. What
         * changed is the PREDICATE: `servedMailboxId === m.id && every other row disabled`
         * was correct for one mailbox and wrong for several (`servedMailboxId` now means "the
         * seed") — it would sign the whole install out while mailboxes were running, or skip
         * the sign-out once the seed was gone. `isLastLive` above is the roster's own answer,
         * and the sign-out it gates runs below, after the route rather than inside it. */
        if (!stillHere()) return;
        setRemoving(null);
        /**
         * ── WHEN IT WAS THE LAST ONE, STOP BEING CONFIGURED FOR IT ──────────────────────
         * The route's three acts are all about the ENGINE's store; none touches the SHELL's
         * settings file, which the engine dials from at every launch — so removing the only
         * mailbox left a door still naming an address, and the next launch re-created the row
         * as a consent-less reader (filed as `REMOVE-DOES-NOT-SURVIVE-A-RELAUNCH`). The
         * shell's own sign-out (`DELETE /local/stored-login`) runs HERE — only when it was
         * the LAST, else it would remove mailboxes nobody asked about — and AFTER the route:
         * a stopped engine cannot release a claim or wipe a mirror.
         */
        if (last && onShellStatus && removalDoor?.version !== undefined) {
          try {
            const signedOut = await engineLogout(null, removalDoor.version);
            if (!stillHere()) return;
            onShellStatus(signedOut.status);
          } catch (logoutErr) {
            /* THE MAILBOX IS GONE EITHER WAY. The removal committed; what failed is the tidying
               that keeps it gone across a relaunch. Reported rather than swallowed, because the
               consequence is one a person can act on — the pane says so, and quitting and
               reopening is where the stale door would otherwise reappear. */
            if (!stillHere()) return;
            setProblem(logoutErr instanceof Error ? logoutErr.message : String(logoutErr));
          }
        }
        refresh();
      } catch (err) {
        /* THE PANEL STAYS OPEN ON A FAILURE, on the browser pane's rule: dropping somebody back
           to a list that still shows the mailbox says nothing about whether the removal
           happened. The sentence goes to the pane's one problem line, above the rows. */
        if (!stillHere()) return;
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        if (stillHere()) setRemoveBusy(false);
      }
    })();
  };

  /**
   * DISMISS the forwarding-detection notice for one mailbox (mail 0078) — the same route the
   * browser's pane calls, over the pipe, served on BOTH doors like the resync above. `refresh`
   * re-reads the facts so the notice leaves the pane on the answer rather than on the poller's
   * slower clock; a failure leaves it standing with the pane's one problem line saying why.
   */
  const dismissQuiet = (id: string): void => {
    setProblem(null);
    setDismissing((q) => new Set(q).add(id));
    void (async () => {
      try {
        const res = await bridgeFetch(`/mailboxes/${encodeURIComponent(id)}/inbound-quiet/dismiss`, {
          method: "POST",
        });
        if (!res.ok) throw new Error(await reasonOf(res));
        refresh();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        setDismissing((q) => {
          const next = new Set(q);
          next.delete(id);
          return next;
        });
      }
    })();
  };

  if (facts === null) {
    return (
      <SettingsSheet title={heading}>
        <p className="oh-text">{t("desktopLoading")}</p>
      </SettingsSheet>
    );
  }

  /**
   * WHICH ROWS MAY BE CLAIMED — the fix for a control offered on exactly the set the handler
   * refuses. The button was gated on the OLD schema's stand-down
   * (`status === "disabled" && disabledReason`); the backfill moved every stood-down row to
   * `status='connected', organizer_role='reader'`, so that arm named a state nothing writes
   * and the one `organizeHere` declines — claiming a tombstone would resurrect a removed
   * mailbox. A reader is CONNECTED AND SYNCING, so the test is on the role. NOT COMPLETE: the
   * server also admits `organize_consented_at IS NULL`, a field not on the DTO
   * (`organizedBy`'s `null` folds two cases), so the consent-less half waits for the field.
   */
  const claimable = (m: MailboxFacts): boolean =>
    !cloud
    && ((m.status !== "disabled" && m.organizerRole === "reader")
      /* THE LEGACY ARM, and it is not a contradiction of the paragraph above. That paragraph is
         about an engine that HAS the role column, where a `disabled` row is a tombstone and
         `organizeHere` declines it. An engine that predates the column reports a stand-down the
         old way AND runs the old handler, which accepted exactly that row — the two travel
         together, because they are the same process. So the discriminator is the engine's own
         vocabulary: no role at all, plus `disabled` with a reason. On any current engine the role
         is always present and this arm is unreachable. */
      || m.legacyStandDown === true);

  /* ── THE BANNER IS PER ROW, AND "THE FIRST CLAIMABLE ROW" IS RETIRED ─────────────────────
   * The old rule assumed a standalone install opens one mailbox; it holds as many as somebody
   * adds. What the rule COST with two readers: the banner named one holder and the claim
   * button acted on one mailbox — both the first row in list order — so the second reader was
   * a mailbox with a visible "Reading only" state, no holder and no way to take it back. Two
   * readers usually have two different holders anyway, and where they share one, saying it
   * twice is what makes the two rows separately actionable. */

  /* THE "WOULD THE LEASE REFUSE THIS?" PREDICATE IS GONE, WITH THE RULE IT ENCODED.
   *
   * It branched on the holder's KIND, because the lease ranked a live hosted claim above a local
   * one and refused a takeover of it "even with authorization" — so on those rows the pane had to
   * say the press could not take the mailbox and name the order to do it in. Kind no longer
   * ranks: what ranks is an explicit press, and a claim carrying none loses to one that does,
   * whichever machine wrote it. Every row a reader can press is a row the press can take, so
   * there is one sentence again instead of two.
   */

  /**
   * The holder's own name for a sentence, or the kind when it did not send one. `|| null` AND
   * NOT `??`, because an EMPTY name is not a name: the holder columns are written together
   * and an install that sent no display name writes `""`, so `??` put the empty string into
   * the sentence — the row read "Organized by " with the date line ending where the name
   * should be. `readerHolder` has trimmed and tested for empty since it was written, so the
   * row was correctly classified as "a holder we cannot name" and then named it blankly —
   * two halves of one fact disagreeing inside one banner.
   */
  /**
   * THE ROW'S HOLDER IN THE SENTENCE TABLE'S SHAPE — asked once, so the pane cannot describe one
   * holder two ways. `null` where nothing is recorded: `readerHolder` is the one place that
   * decides whether a holder EXISTS, and the object's presence is that fact.
   */
  const whoOf = (m: MailboxFacts): HolderWho | null =>
    readerHolder(m.organizedBy) === "nobody" ? null : {
      kind: m.organizedBy?.kind ?? "unknown",
      name: m.organizedBy?.name ?? null,
      stopped: holderStopped({ by: m.organizedBy, state: m.organizerState }),
      since: m.organizedBy?.since ?? null,
    };

  const holderOf = (m: MailboxFacts): string =>
    m.organizedBy?.name?.trim()
    || (m.organizedBy?.kind === "cloud"
      ? (managed ? "ohmail Cloud" : t("readerHolderServer"))
      : t("readerHolderUnknown"));

  /**
   * IS THE TAKEOVER PRESS MADE HERE STILL THE NEWEST WORD ON THIS MAILBOX?
   *
   * One predicate for the note and for the button it withholds, because they are two halves of
   * one answer and they used to disagree with each other after a stop: the note came back and the
   * button stayed hidden, so the row promised a takeover that was no longer wanted and offered no
   * way to ask for it again. See {@link reclaimed}'s `releasedAt`.
   */
  const takeoverStanding = (m: MailboxFacts): boolean => {
    const asked = reclaimed.get(m.id);
    return asked !== undefined && (m.organizerReleasedAt ?? null) === asked.releasedAt;
  };

  /**
   * WHY SENDING IS NOT SET UP for one mailbox, in the product's own words — or `null`. An
   * outgoing server is not a reason to stop receiving: the local door stores the incoming
   * credential when only the SUBMISSION dial is refused and records the probe's reason, so a
   * mailbox can be connected and healthy on the receiving side while sending is unavailable —
   * a state no other line on the row shows. ONE FIELD, ONE SENTENCE: the send path refuses
   * with the same reason and the setup flow's summary states the same line, so the three
   * surfaces cannot drift. Rendered from the PROBE TAXONOMY; an unrecognised code falls to
   * the `unknown` wording — a server's own words are not this pane's to print.
   */
  const sendingProblem = (m: MailboxFacts): string | null => {
    const code = m.sendingUnsettledReason;
    if (typeof code !== "string" || code === "") return null;
    const known = ["auth", "connect", "tls", "timeout"].includes(code) ? code : "unknown";
    return t("sendingUnsettled", {
      reason: t(`sendingUnsettledReason_${known}` as "sendingUnsettledReason_unknown"),
    });
  };

  /**
   * What each mailbox is doing, in one line — the SENTENCE, and apart from it the one clause
   * that TICKS. A closure so it reads the pane's own translator. TWO PARTS because the cell
   * is a live region (`role="status"`), which announces every text change: with the relative
   * stamp inside the sentence an outage read "Last answered 3 minutes ago", then "4 minutes
   * ago", once a minute — a reader told every minute what it was told the first time. So
   * `said` is what the live node holds and changes only when the STATE moves; `when` stands
   * beside it, exposed to the tree but never announced. The visible text is unchanged.
   */
  /**
   * WHETHER THIS COMPUTER FILES THIS MAILBOX — the row's own claim, in one place. The
   * description renders "Organized on this computer" from it and the state ladder reads it to
   * decide whether an ABSENT connection record is news ({@link reachUnknownForRow}); two
   * spellings of one rule is how two halves of a row contradict each other.
   * `organizeConsentedAt` and not the role alone: the column rests at `'organizer'` and the
   * mapper coerces anything not literally `"reader"` to it, so the role by itself says this
   * about a mailbox that was connected and never agreed to, while nothing is filed.
   */
  const organizesHere = (m: MailboxFacts): boolean =>
    !cloud && m.status !== "disabled" && m.organizerRole !== "reader"
    && Boolean(m.organizeConsentedAt);

  /**
   * THE SERVER BEHIND THIS DOOR IS NOT FETCHING THIS MAILBOX'S NEW MAIL: its own word on the row
   * (`fetching`), which only a hosted door's rows carry: this computer's own engine answers null,
   * and null and absent say nothing. Only where the row would otherwise read as healthy: a
   * mailbox with trouble of its own keeps its own word. The values are the catalogue's, the time
   * said as the strip says it.
   */
  const notCheckedOf = (m: MailboxFacts): { hasSince: string; since: string } | null => {
    /* With an account-level status the note above the rows says it once, and a row keeps its last sync. */
    if (m.service != null) return null;
    if (m.fetching?.behind !== true || m.status !== "connected" || m.syncBlockedSince) return null;
    const since = m.fetching.since ? waterlineStamp(m.fetching.since, new Date(now), activeFormatLocale()) : "";
    return { hasSince: since === "" ? "no" : "yes", since };
  };

  const stateOf = (m: MailboxFacts): { said: string; when: string | null } => {
    const say = (said: string): { said: string; when: null } => ({ said, when: null });
    /* Read before the error arm: the LOCAL door derives `status: "error"` from the same
       connection state this pane's own poll reads (`discloseLocalSyncFailures`), and the poll's
       sentences are the more specific ones — the refusal's own words, the unreachable arm's
       since-clock. A row whose own read answered with a specific state keeps that sentence; a
       worker-written or cloud-door error has no reach row here and keeps the code. */
    const r = reach.rows[m.id];
    /* THE COPY THIS COMPUTER COULD NOT STORE — the Cloud mirror's overlay, which is not a
       connection failure: the mailbox connects, the local store refused rows. Said with the count
       through the strip's own figure, before the generic code. */
    /* A `storage` row's sentence comes from ONE table (`storage-row-sentence.ts`): a count, this
       computer's store refusing writes on the local door, or the generic code arm below. */
    if (m.status === "error" && m.errorCode === "storage") {
      const which = storageRowSentence(paired ? "paired" : cloud ? "cloud" : "local", m.errorDetail,
        (m.storeRefusals?.count ?? 0) > 0);
      if (which === "count" && m.storeRefusals) {
        const count = storeRefusalsFigure(m.storeRefusals, (figure) => t("storeRefusalsFloor", { count: figure }));
        return say(t("desktopStateStorage", { count, n: m.storeRefusals.count }));
      }
      if (which === "storeRefused") return say(t("desktopStateStoreRefused"));
    }
    if (m.status === "error") {
      const specific = r?.answered === true
        && (r.signInRefused || r.plaintextRefused === true || r.credentialBlocked !== null
          || r.needsCredential || (!r.reachable && r.dialled));
      if (!specific) {
        return say(t("desktopStateError", { code: m.errorCode ?? t("desktopUnknownCode") }));
      }
    }
    if (m.status === "disabled") {
      return say(m.disabledReason ? t("desktopStateHandedOver") : t("desktopStateDisconnected"));
    }
    /* ── UNREACHABLE OUTRANKS BOTH THE ROLE AND THE PROGRESS ───────────────────────────────
     *
     * Above the reader arm and above every progress arm, because all of them describe mail
     * MOVING and none of it is. "Reading only" over a dead socket reads nothing; "Up to date" is
     * true of a mirror that stopped growing an hour ago. It stays BELOW `error` and `disabled`,
     * which are durable statements about the row that a live socket would not contradict.
     *
     * It says a fact and nothing else — no "signed out", no "check your connection", no advice.
     * The mailbox is untouched, the password is untouched, and the engine re-dials on its own;
     * a sentence implying the person must act would be asking for work that is not theirs. */
    /* THE ROW'S OWN ENTRY COULD NOT BE READ — first, because nothing else on `r` means anything
       when this is false, and `reachable: false` sitting under it would announce an outage at a
       mail server this read learned nothing about. Same sentence as the whole-slice arm below:
       the question about this row went unanswered, which is what both of them are. */
    if (r && !r.answered) return say(t("desktopStateUnknown"));
    /* THE SERVER ANSWERED AND SAID NO — above the unreachable arm, because it is a MORE specific
       answer to the same question and the generic one would send somebody to check a network
       that is working perfectly. */
    if (r?.signInRefused) {
      /* A Google App Password ends with a Google password change: said so, on a Google mailbox. */
      const refusedKey = r.localServer ? "desktopStateSignInRefusedLocal"
        : signsInWithAppPassword(m.address) ? "desktopStateSignInRefused_gmail" : "desktopStateSignInRefused";
      return say(t(refusedKey));
    }
    /* NOTHING WAS DIALLED: the consented server's name left the person's own network. */
    if (r?.plaintextRefused) return say(t("desktopStatePlaintextRefused"));
    /* ── THE PASSWORD ON THIS COMPUTER, NOT THE SERVER — and it outranks the outage arm below.
     *
     * No socket was opened at all: the stored password could not be read, or it was proved
     * against a different server and withheld. "Can't reach the mail server" would send somebody
     * to look at a network that is working, and "Up to date" — which is what this row said until
     * the engine learned to record it — is a mailbox that stopped syncing wearing its healthy
     * state. The ADVICE waits for `confirmed`: a store that was not ready on one reading is not a
     * password anybody needs to re-type, and asking for work that is not theirs is the thing this
     * pane's sentences exist to avoid. */
    if (r?.credentialBlocked) {
      const { state, confirmed } = r.credentialBlocked;
      if (state === "foreign-host") return say(t("desktopStateCredentialForeign"));
      return say(t(confirmed ? "desktopStateSignInAgain" : "desktopStateCredentialUnreadable"));
    }
    /* ── NO PASSWORD AT ALL ON THIS COMPUTER — beside the block above and above the outage arm.
     *
     * The same family and a different fact: `credentialBlocked` is a stored row that will not
     * open, this is no row. Above the outage arm because no socket was opened, so "Can't reach
     * the mail server" would send somebody to look at a network that is working; and it must be
     * said at all because `reachable` used to answer true here and the row read "Up to date"
     * over a mailbox nothing had ever read — measured by signing out with two mailboxes and
     * reconnecting only the primary. The sentence carries the remedy: it is a person's, and
     * nothing is retrying in the meantime. */
    if (r?.needsCredential) return say(t("desktopStateNeedsCredential"));
    /* ── THE ENGINE COULD NOT SAY, AND THAT IS ITS OWN SENTENCE ──────────────────────────
     * Only when the row has no answer of its own, and only when the absence is NEWS —
     * {@link reachUnknownForRow} owns that, because this arm used to read `reach.faulted`
     * alone: a throwing transport and a 404 engine both fell through to "Up to date" (the
     * Windows reading of 2026-09-09). NOT `desktopStateUnreachable`: that claims the PERSON's
     * server is down, when the local engine merely refused to answer about its own sockets —
     * a stale bearer 401s every poll, announcing a provider outage while mail arrives.
     * "Can't check the mail server right now" is honest; a transient 5xx costs one poll, and
     * no debounce — a delay holds a true outage back as long as a false one. */
    /* ── THE SIGN-IN ON THIS COMPUTER EXPIRED, AND THAT IS NOT "CANNOT CHECK" ──────────────
     *
     * Above the shared silence below and gated on nothing else: the engine mints its bearer per
     * launch and has no way to refresh it, so a day in, every poll 401s and no mail arrives.
     * This pane said "Can't check the mail server right now" — true, useless, and read as "no
     * new mail" — while the one action that ends the state was refusing on the same bearer.
     * Said, with the remedy, because it is this install's own state and a person can act on it. */
    if (reach.reason === "session-expired") return say(t("desktopStateSessionExpired"));
    if (!r && reachUnknownForRow(reach, organizesHere(m), now)) {
      return say(t("desktopStateUnknown"));
    }
    /* A RUNTIME THAT DIALLED NOTHING falls through: nothing was tried, nothing failed, and the
       mirror's age below is the true sentence. */
    if (r && !r.reachable && r.dialled) {
      /* A SERVER ON THIS COMPUTER that went quiet mid-sign-in is a gateway still signing in, not a
         network fault: said so, with nothing for the person to fix here. */
      if (r.localServer && r.signInWentQuiet) return say(t("err_timeout_local"));
      /* `agoStamp(...).rel` AND NOT `day(...)`: an outage is a DURATION, and the neighbouring
         `day` stamp is deliberately date-only because the sentences it serves are standing facts
         somebody reads once. "Unreachable since 5 Sep 2026" tells a person nothing about an
         outage that began twenty minutes ago; "unreachable since 20 minutes ago" is the whole
         answer. It is the same stamp the quiet-mailbox line already uses on this pane. The
         stamp's clause is the `when` half — see the header — so the sentence the live node
         announces is the verdict alone, once. */
      return r.unreachableSince
        ? {
            said: t("desktopStateUnreachable"),
            when: t("desktopStateLastAnswered", { when: agoStamp(r.unreachableSince, Date.now()).rel }),
          }
        : say(t("desktopStateUnreachable"));
    }
    /* ── AN ANSWER HAS AN AGE, AND AN OLD ONE IS NOT AN ANSWER ──────────────────────
     *
     * BELOW the outage arm, so a detected outage keeps its own sentence however old the roster
     * is, and above the role and progress arms for the reason those sit under the outage: all of
     * them describe mail MOVING and this pane can no longer say that it is. No `organizesHere`
     * gate, unlike the absence rule above: a roster that NAMED this row proves the engine holds a
     * connection for it, so the silence since is this row's own news. */
    if (r && reachStale(reach, now)) return say(t("desktopStateUnknown"));
    if (m.organizerRole === "reader") return say(t("stateReading"));
    if (m.syncBlockedSince) return say(t("desktopStatePaused"));
    /* THE SETTINGS CANNOT BE READ, AND THAT IS NOT A PROGRESS STATE. Above all three progress
     * arms and below every socket arm, which is what the fact is: the server answers, mail comes
     * down, and the document saying where it should GO refuses every read. Each arm below would be
     * true and be the wrong sentence — Up to date most of all, which is what this row said at the
     * 0.18.0 rc while `list_profiles` refused on every drain and eight messages sat in INBOX. The
     * engine raises this only once settled (two drains, or one at boot), so a provider that was
     * not ready on a single pass says nothing here.
     *
     * A FACT AND A NAME, no advice: nothing a person does fixes a folder read, the engine keeps
     * trying, and the code is what makes a support conversation one exchange instead of three. */
    if (r?.profileBlocked) {
      return say(t("desktopStateSettingsUnreadable", {
        code: r.profileBlocked.code ?? t("desktopUnknownCode"),
      }));
    }
    /* NOT CHECKED — above the progress arms and "Up to date", each of which says mail is moving
       or has arrived, and below everything that is this mailbox's or this computer's own. The
       row's own line says it, with since when; a second "Not checked" beside it would say one
       fact twice, so the state says nothing. */
    if (notCheckedOf(m)) return say("");
    if (mailboxCheckedAt(m) === null) return say(t("desktopStateFirstOpen"));
    if (m.lastSyncAt === null) return say(t("status_connected"));
    if (m.initialImportCompletedAt === null) return say(t("desktopStateCatchingUp"));
    /* OLDER MAIL STILL BEING INDEXED — below catching up (mail arriving outranks words being
       indexed) and above "Up to date", which would otherwise be said of a search that is still
       filling in. The store's own counts; gone at 100 %. */
    if (searchIndex.state === "indexing") {
      return say(t("desktopStateIndexing", { percent: indexingPercent(searchIndex) }));
    }
    return say(t("desktopStateUpToDate"));
  };

  /**
   * WHO ORGANIZES THIS MAILBOX, AND THE ONE VERB THAT CHANGES IT — for one row, permanently.
   * A closure, on the pane's rule (it reads the translator and the pane's own records). It
   * renders UNDER the row: the row answers "is my mail coming down?", this answers which
   * machine files it, and it never goes away. Three states, one shape: ORGANIZING HERE
   * (verb: release), READING ONLY (verb: takeover), NOBODY (takeover as the primary). ONE
   * CHIP for all three — caption is the fact, the since-when sentence its accessible
   * DESCRIPTION (`Gloss`), loudness tells them apart. The consequence is stated BEFORE the
   * press: both verbs open a well with one sentence and the confirm, verb withheld meanwhile.
   */
  const organizerBlock = (m: MailboxFacts): ReactNode => {
    /* WHAT THIS ROW IS, in the vocabulary the block renders. `released` is not merely
       "reader with no holder": a mailbox nobody has ever agreed to organize is a fresh
       connection whose next screen is the agreement — `claimable` keeps that rule. "HOLDER"
       IS THE OBJECT'S PRESENCE, not `kind || name`: an `organizedBy` object with both empty
       (a lease read but not attributed) was classified `released`, so this pane said
       "Nothing organizes this mailbox" while the browser said "Organized by another install"
       for the same wire. The projection emits the object only when a holder column was
       written (`mailbox-service.ts`), so presence IS the recorded-holder fact;
       `readerHolder` is the one place that says so. NOT the routing predicate —
       `deriveOnboardingStep`'s row 3 keeps its own test: it decides a SCREEN, this a sentence. */
    const holder = readerHolder(m.organizedBy) !== "nobody";
    /* THE LEGACY ARM IS TESTED BEFORE THE HOLDER, and getting that order wrong is not cosmetic.
       A pre-role engine records a stand-down as `disabled` + a reason and carries NO holder
       columns at all, so it looks exactly like a mailbox nobody organizes — and it is the
       opposite: something else took it. Reading it as `released` would put "nothing organizes
       this mailbox" over a row whose own state column says it was handed over, and would lose the
       one sentence that says the frozen install is not even reading it. */
    const role: "organizer" | "reader" | "released" =
      !claimable(m) ? "organizer"
        : m.legacyStandDown === true || holder ? "reader" : "released";
    /* A HOLDER WHOSE LEASE LAPSED ORGANIZES NOTHING, by the refusal's own decider: no sentence
       here may say it organizes or will stop. A claim that names neither kind nor machine is one
       this build cannot read, and a legacy row carries no holder: both keep their sentences. */
    const attributed = Boolean(m.organizedBy && (m.organizedBy.kind || m.organizedBy.name));
    const lapsed = m.legacyStandDown !== true && attributed
      && !holderIsLive({ by: m.organizedBy, state: m.organizerState });
    /* THE RELEASE IS A STANDALONE-DOOR CONTROL. On the hosted door these rows are a mirror of an
       account whose organizing is the service's, and the browser's own pane is where that is
       given up — offering it here would be a second door onto one decision, with this one unable
       to report what the account's worker then did. */
    const offerRelease = !cloud && role === "organizer" && m.status !== "disabled"
      && Boolean(m.organizeConsentedAt);
    /* ── THE BLOCK CARRIES A STANDING ASK EVEN WHERE IT CARRIES NO CONTROL ────────────────
     * This read `if (role === "organizer" && !offerRelease) return null`, and the consent
     * stamp inside `offerRelease` made that a false state: an install promoted by the gate's
     * own pass (role written, stamp not — `engine.ts`) and a row from before the column
     * existed both organize the mailbox and can be asked to stop through another door, and on
     * both the whole banner vanished — a standing request showed nowhere (measured on a
     * release build, a stop pressed while the link was cut). The ask is a FACT and the
     * release is a CONTROL; only the control needs the stamp (the route refuses a release the
     * consent never authorized), so the block renders whenever there is something standing to
     * say, and `action` below still withholds the verb. */
    /* THE DTO'S OWN ROLE, never the derived one. `role` above answers `organizer` for anything
       `claimable` refuses, and `claimable` refuses EVERY row on the hosted door — so a hosted row
       the wire calls a `reader` was reclassified here, and a retained release stamp on it made
       this block say "Organizing · Stopping on the next pass" about the service's organizer. The
       stamp can outlive the role that wrote it (a local install organizes, a stop is asked for,
       the row goes back to being organized in the cloud), and a stamp is not an authority on who
       organizes anything: it says a request was made, and the ROLE says whose it was. A reader
       row with a stamp renders as a reader here and offers nothing. */
    const pendingStop = m.organizerRole !== "reader" && Boolean(m.releaseRequestedAt);
    if (role === "organizer" && !offerRelease && !pendingStop) return null;

    const open = claimFor === m.id;
    const releasing = releaseFor === m.id;
    /* ── THE STOP, ASKED FOR AND THEN STANDING — two clocks, one chip ──────────────────────────
       This window's own "requested" note used to render as a verdict line under the banner while
       the banner still read "Organizing"; a poll later the row's request stamp replaced the
       banner's sentence. They are the same fact on two clocks — the press made here, then the
       server's confirmation — so both wear one chip that reads "Stopping", and its sentence says
       which clock it is on. The conditions are the note's and the description's, unchanged: the
       note's while the row has not yet answered (`released` says requested, the role is still
       organizer, no stamp on the row); the row's own once the stamp is there. */
    /* No `!takeoverStanding(m)` term here, and its absence is measured rather than assumed: a
       takeover is offered only on a row that has ANSWERED the stop (it carries the request, or
       it is a reader), and the effect on `facts` consumed this row's `released` entry at that
       answer — so "a stop note standing while a takeover made here stands" is unreachable.
       Removing the term changed no answer in 113 rows. The consumption is the whole fix. */
    const stopQueued = released.get(m.id) === "requested" && role === "organizer"
      && !m.releaseRequestedAt;
    const stopState: "queued" | "pending" | undefined =
      stopQueued ? "queued" : role === "organizer" && m.releaseRequestedAt ? "pending" : undefined;
    /* THE CONNECTION'S OWN ANSWER for this row — `stateOf`'s outage arm, read from the same row. */
    const reached = reach.rows[m.id];
    const offline = reached !== undefined && reached.answered && !reached.reachable && reached.dialled;
    /* IS THE HOLDER A PHONE, asked once for this row. `mobile` is the third `OrganizerKind` and
       this pane had arms for two, so a phone took `readerSinceUnknown` — "Since <date>. This
       computer reads the mailbox" — which names no holder and promises a schedule a phone does
       not keep. `phoneHolderKey` picks between its two sentences; this file writes neither. */
    const phone = phoneHolder(m.organizedBy, holderStopped({ by: m.organizedBy, state: m.organizerState }));
    /* THE CHIP'S LABEL, computed once: it is the chip's caption AND the text of the live node
       beside the chip (below), and the two must never disagree. A holder that stopped organizes
       nothing: the caption reads that from `organizerSituation`, the liveness the rail and the
       sentence under the chip read, never "Organized by" a machine that stopped. */
    const standing = standingOf(organizerSituation(m));
    const refusal = refused.get(m.id);
    const refusalHolder = refusal === undefined ? null : whoOf(m);
    const refusalRemedy = refusalHolder ? holderSentence({ who: refusalHolder, verb: "reclaim", managed }) : null;
    const chipLabel =
      role === "organizer"
        ? (stopState ? t("chipStopping") : t("stateOrganizing"))
        /* A legacy row carries no holder columns at all — the pre-role engine recorded only
           `disabled_reason` — so there is no name to put in `readerLabel`. */
        : m.legacyStandDown === true
          ? t("readerLabelLegacy")
          : role === "released" || (standing.kind === "nothing_organizes" && standing.lapsed !== null)
            ? t("stateNotOrganized")
            : t("readerLabel", { name: holderOf(m) });
    /* THE NAMED PLACE THE ANSWER ALWAYS IS. Reading along here silences the strip that repeats it,
       never this — "always readable in the mailbox's settings" is only a promise if the block a
       person comes here to read is labelled as the thing they came to read. */
    return (
      <div
        data-organizer=""
        data-role={role}
        data-state={stopState}
        role="group"
        aria-label={t("readerAlongWho")}
      >
        <SettingLine label="">
        {/* THE CHIP IS THE (i). One button: its caption is the role's label, the sentence that
            stood under the label is its accessible description, and hover, focus or a press opens
            that sentence beside it. The banner rendered label and sentence as two sibling text
            nodes inside one note, and on Linux a reader of the accessibility tree heard the label
            and never the sentence; `aria-describedby` is what a reader computes a description
            from, and the primitive sets it from the caption. */}
        <Gloss
          placement="chip"
          caption={<Tag>{chipLabel}</Tag>}
          text={
            /* THE ORGANIZER'S SENTENCE, NEWEST WORD FIRST: this window's own stop press
               (`stopQueued`), then the row's standing stop — pending, or refused by a live
               same-id copy (`releaseRefusal`, mail 0121, naming the holder through `lapse`) — and
               only then what this computer does. While it cannot reach the mail server it says
               what happens when the server answers, never that mail is moving now: the same
               reach row the state cell reads (`stateOf`). */
            role === "organizer"
              ? (stopQueued
                ? t("stopOrganizingQueued")
                : m.releaseRequestedAt
                  ? (m.releaseRefusal === "sibling_lapse"
                    ? t(lapse.key, lapse.params)
                    : t("stopOrganizingPending"))
                  : offline ? t("stateOrganizingHereUnreachable") : t("stateOrganizingHere"))
              : role === "released"
                /* THE ONE SENTENCE THAT DATES SOMETHING THE PERSON HERE DID. A mailbox whose
                   holder simply vanished and one this install released look identical from every
                   other column; only `organizerReleasedAt` tells them apart, and only the second
                   is worth a sentence in the second person. Absent — an engine that predates the
                   column — falls back to the holder-less reader line rather than inventing a
                   date. */
                ? (m.organizerReleasedAt
                  ? t("stateReleased", { when: day(m.organizerReleasedAt) })
                  /* ── NO HOLDER MEANS NO DATE LINE, AND THIS ROW PRINTED ONE ANYWAY ──────
                     Measured on the released build, on a mailbox connected here and never
                     agreed to: the holder columns are unwritten, `day(null)` is an em dash,
                     and the row read "Since —. This computer reads the mailbox…" — a date the
                     row does not have, and a sentence stopping one clause before the fact that
                     nothing organizes the mailbox. UNCONDITIONAL, no longer a
                     `readerHolder(...) === "nobody"` test: `released` now MEANS no holder was
                     recorded, so the other side of that test was unreachable — and a condition
                     whose contrary state cannot occur reads as a kept guarantee. A row with a
                     `since` and nothing else IS a holder, classified `reader` above. */
                  : t("readerNobodyReads"))
              /* ── A LEGACY STAND-DOWN IS FROZEN, AND SAYING IT READS WOULD CONTRADICT ITS OWN ROW ──
                 The modern reader is CONNECTED AND SYNCING, which is what every sentence below is
                 about. A pre-role engine's stand-down did the opposite: it closed the IMAP handle and
                 stopped the poll timer, so that row is not reading anything — and its own state
                 column says "Handed over to another install" three lines to the right. It also needs
                 the restart, which the sentence says, because that engine spends the stamp at its
                 next process assembly rather than on a tick. */
              : m.legacyStandDown === true
                ? t("readerLegacyStandDown")
                /* ── ONE TABLE FOR EVERY HOLDER, AND IT NOW SAYS WHAT TO PRESS (issue #5) ──
                   Seven arms stood here — a phone's two through `phoneHolderKey`, a stopped
                   holder, an undated one, and one per kind — and only the LAST of them, the arm
                   for a mailbox nobody organizes, told a person what to do about it. The rows
                   that name a holder are the rows somebody is stuck on, and they named no way
                   out; the rail, first run and the restore card each spelled the same ladder
                   again. `holderSentence` is that ladder, asked once, and the VERB is this
                   pane's own: the row's button reads "Organize here instead", so the sentence
                   may promise exactly that press and no other. The date arms and their order are
                   unchanged — they moved, they were not rewritten. */
                : (() => {
                  const said = holderSentence({
                    who: {
                      kind: m.organizedBy?.kind ?? "unknown",
                      /* THIS PANE'S OWN WORD for a holder it cannot name, which is what keeps
                         its dated sentence reading "Since 30 Aug · another install" rather than
                         dropping the clause. The CLAIM's namedness rides beside it for the phone
                         arm, where a fallback spelling would describe a phone as a computer. */
                      name: holderOf(m),
                      claimNamed: Boolean(m.organizedBy?.name?.trim()),
                      stopped: holderStopped({ by: m.organizedBy, state: m.organizerState }),
                      /* RAW for the question, FORMATTED for the sentence — `day(null)` is an em
                         dash, and asking on it makes the undated arm unreachable. */
                      since: m.organizedBy?.since ?? null,
                      shown: day(m.organizedBy?.since ?? null),
                    },
                    verb: "reclaim",
                    managed,
                  });
                  /* `holderOf` still supplies the NAME, because it is the one place that decides
                     what an unnamed holder is called on this pane (`ohmail Cloud`, or the
                     catalogue's word) — the table decides the SENTENCE, not the spelling of a
                     machine nobody named. */
                  return t(said.key, { ...said.params, name: holderOf(m) });
                })()
          }
        />
        {/* ── THE PRESS IS ANNOUNCED ────────────────────────────────────────────────────────────
            The "asked for" note used to be a verdict with a live region, so a screen reader heard
            the stop's answer at the press. The chip carries that answer now, and a caption inside
            a button cannot be a live region — a button's descendants are presentational, and its
            card would be announced a second time each time it opened. So the chip's LABEL is
            repeated here in a polite live node a sighted person never sees: silent at rest, it
            speaks when the label moves — "Stopping" at the press, then the role the row settles
            into. The same `chipLabel`, so it cannot say something the chip does not. */}
        <span className="oh-vh" role="status">{chipLabel}</span>
        {/* WHAT THE STOP LEFT IN THE SETTINGS DOCUMENT, once the claim is no longer this computer's:
            the stop itself went through, and this computer's decisions may be here only. */}
        {role !== "organizer" && reached?.settingsLeft ? (
          <span className="oh-text">
            {t(reached.settingsLeft === "kept_other" ? "stateReleasedSettingsOther" : "stateReleasedSettingsUnsaved")}
          </span>
        ) : null}
        {/* ── AND THE PERSON WHO MEANT IT THIS WAY CAN SAY SO ONCE (issue #5) ──────────────
            One press, this install, this mailbox, this holder. It silences the sentence on the
            rail — the surface that repeats it on every poll — and NEVER the line below, which is
            what "always readable in the mailbox's settings" means: the fact stays exactly where
            somebody would go to look it up. A different install taking the mailbox over re-shows
            everything, because the intention was about the one that was there. Offered only on a
            reader row with a holder to be reading along WITH. */}
        {role === "reader" && whoOf(m) && !lapsed ? (
          readingAlong(m.id, whoOf(m), scope, alongSaid) ? (
            <span className="oh-text">{t("readerAlongSet", { name: holderOf(m) })}</span>
          ) : (
            <Button
              kind="quiet"
              size="s"
              onPress={() => {
                setReadingAlong(m.id, whoOf(m), scope);
                /* See {@link alongSaid}: the record moved, and only this makes the pane read it
                   again. `refresh()` is the SHARED poller and answers a different question. */
                setAlongSaid((n) => n + 1);
              }}
            >
              {t("readerAlongHere")}
            </Button>
          )
        ) : null}
        {/* THE VERB, WITHHELD WHILE ITS OWN WELL IS OPEN — one place to answer, and no button
            that re-asks a question already on screen.

            THE TAKEOVER'S BUTTON IS ALWAYS OFFERED NOW, and the arithmetic that used to hide it
            is gone with the rule it rested on. A press used to be refusable by the lease on the
            holder's KIND, so the pane tracked whether a request had been made and whether it had
            been blocked, to keep the retry reachable in the case where the answer said "come back
            later". Kind no longer ranks: an explicit press outranks a claim that carries none,
            and the holder stands down on its next pass. There is no blocked case to keep a
            retry reachable for, so `reclaimed` gates the button and nothing else does. */}
        {open || releasing ? null
          : role === "organizer" ? (
            /* ── THE COUNTERMAND, WHICH HAD NO DOOR ────────────────────────────────────────
               While the row carries the request, the STOP verb is withheld — it would write the
               very ask the chip says is being carried out — and until now nothing stood in its
               place, so the engine's "stop, then organize here before the release lands" arm was
               unreachable from the product. The takeover is what reaches it: the door admits an
               organizer row with a pending release (it is `already_organizing` only when the
               request is null) and stamps the authorization the engine's release arm compares
               against, so the later press stands and nothing is recorded as released. */
            /* LOCAL DOOR ONLY, as `reclaim` is: a hosted or paired door serves no takeover, and
               the organizer its gloss says keeps organizing is not this computer there. */
            m.releaseRequestedAt ? (cloud ? null : (
              <SettingActs>
                <Button kind="quiet" size="s" onPress={() => setClaimFor(m.id)}>{t("organizeHere")}</Button>
                <Gloss placement="chip" text={t("organizeHereCountermandWhat")} />
              </SettingActs>
            )) : (
              <SettingActs>
                <Button kind="quiet" size="s" onPress={() => setReleaseFor(m.id)}>
                  {t("stopOrganizingHandBack")}
                </Button>
                {/* WHAT FOLLOWS THE PRESS, for the person who has not made it: this computer
                    goes on reading and stops filing — moves nothing, screens nothing, applies
                    none of the rules — and NOTHING takes the mailbox over by itself; another
                    install has to press Organize here. The verb hands the mailbox back, to be
                    taken; it never promises a hand-over that happens. The confirm well under it
                    says what stays where it is, which is the other half of the same decision. */}
                <Gloss placement="chip" text={t("stopOrganizingHandBackWhat")} />
              </SettingActs>
            )
          ) : takeoverStanding(m) ? null : (
            <Button
              size="s"
              kind="quiet"
              onPress={() => setClaimFor(m.id)}
            >
              {/* ── "INSTEAD" NEEDS SOMETHING TO BE INSTEAD OF ────────────────────────
                  One key served both states and its words were written for the one with a
                  holder, so a row nothing organizes offered an alternative to nobody — while
                  its own sentence two lines up names the press as "Organize here". The
                  catalogue and the button disagreed on one screen. The browser pane's only
                  call site is its released row, so `organizeHere` keeps the plain wording it
                  always should have had there and the takeover gets its own key. */}
              {role === "released" ? t("organizeHere") : t("organizeHereInstead")}
            </Button>
          )}
        </SettingLine>
        {/* AND WHY A DECISION CANNOT BE MADE HERE, on the mailboxes where the answer is the
            sign-in rather than a version somebody can update. A password mailbox lets both
            installs derive the same signing key from the credential they already share; an OAuth
            one has no such shared secret. Only on a reader row — on a mailbox this install
            organizes there is no refusal to explain — and only where the field says so, so a
            build that cannot tell says nothing. */}
        {role !== "organizer" && m.authKind === "oauth" ? (
          <SettingNote>{t("oauthDecideElsewhere")}</SettingNote>
        ) : null}
        {/* ── THE HANDOVER, AND WHAT IT COSTS THE OTHER SIDE, BEFORE IT IS TAKEN ───────────
            The other install is not killed: it becomes a reader on its next pass and keeps
            its copy of the mail — saying so is the difference between a button somebody
            presses and one they hesitate over for the wrong reason. THE SENTENCE PROMISES
            WHAT THIS ENGINE WILL DO, and the two engines differ: the modern one says "within
            a minute" (the gate re-reads the stamp at the top of every cycle); a pre-role
            engine spends the stamp at its next process assembly, so that sentence says to
            quit and reopen — and names no holder, because a legacy row carries none. */}
        {open ? (
          <>
            <p className="oh-text" data-organizer-confirmation="">
              {/* THE WELL NAMES A HOLDER, so a row that has none may not use this sentence: it
                  promises that "{name} stops organizing it on its next pass", and with nothing
                  organizing the mailbox `holderOf` supplies "another install" — a consequence
                  described for a machine that does not exist, one press behind the button this
                  row's own wording was just corrected on. The released arm states what actually
                  happens instead, and names nobody. */}
              {m.legacyStandDown === true
                ? t("organizeHereWhatLegacy")
                : role === "released" || lapsed
                  ? t("organizeHereWhatNobody")
                  : t("organizeHereWhat", { name: holderOf(m) })}
            </p>
            <SettingActs>
              <Button
                kind="ink"
                disabled={reclaiming.has(m.id)}
                onPress={() => {
                  setClaimFor(null);
                  /* THE HOLDER, READ HERE — in the statement that makes the request, so the note
                     under it names the install that was there when the button was pressed rather
                     than whatever the next poll brings back. */
                  reclaim(m.id, m.organizerReleasedAt ?? null, whoOf(m));
                }}
              >
                {t("organizeHereConfirm")}
              </Button>
              <Button kind="quiet" onPress={() => setClaimFor(null)}>{t("cancel")}</Button>
            </SettingActs>
          </>
        ) : null}
        {/* ── AND THE OTHER DIRECTION, WHICH IS THE ONE THAT WAS MISSING ─────────────────────
            Until this control existed the only way to make an install stop organizing a mailbox
            was to remove the mailbox — which deletes the stored password and stops the mail. The
            sentence's whole job is to say that this is not that: the folders and everything in
            them stay exactly where they are, and any install can take the mailbox afterwards,
            including this one. Nothing about it is destructive, and nothing about it is red. */}
        {releasing ? (
          <>
            <p className="oh-text" data-organizer-confirmation="">{t("stopOrganizingWhat")}</p>
            <SettingActs>
              <Button
                kind="ink"
                disabled={releasingIds.has(m.id)}
                onPress={() => {
                  setReleaseFor(null);
                  release(m.id);
                }}
              >
                {t("stopOrganizingConfirm")}
              </Button>
              <Button kind="quiet" onPress={() => setReleaseFor(null)}>{t("cancel")}</Button>
            </SettingActs>
          </>
        ) : null}
        {/* WHAT THE ENGINE ANSWERED — and the ROW is what ends it, for real now (0.14.1).
            The comment here used to claim "the row is what ends them" while nothing did: both
            notes rendered on the row's every later state, so "Asked for … within a minute" stood
            beside a release that had finished an hour ago — or had lapsed — which is a promise
            about a clock that has long since run out. Each note now renders only while the row
            has NOT answered: the takeover's while the role is not yet `organizer`; the stop's
            while the role is still `organizer` AND the row does not yet carry the request (once
            it does, the chip's own pending sentence says the same thing from the row's clock,
            which is the one that is true). The stop's note is the CHIP now — see `stopQueued`
            above — so only the "was not organizing" answer still renders as a line here. */}
        {/* `off`, NEVER `wait`. A spinner claims something is in flight, and nothing is: the
            route RECORDS a request and returns. The gate acts on it at its next tick, which may
            be a minute away and is not this window's to watch. And not `ok`
            either: this window has not been told the mailbox moved, and a tick would say it had. */}
        {/* ── WHAT THE PRESS ANSWERED, AND IT NO LONGER PROMISES WHAT THE LEASE DECIDES ──────
            `organizeHereQueued` said "This computer takes over on its next pass — the other
            install becomes a reader", which this door cannot know: it AUTHORIZES, it does not
            seize, and the engine reads the lease first — a holder still renewing keeps the
            mailbox. The same outcome's command-line wording has always said so. The sentence now
            says it too, and names the install it is about from the holder CAPTURED AT THE PRESS
            (`reclaimed`'s `heldBy`), never from a row a poll may have moved since. With nobody
            recorded there is no install to name and the released row's own sentence is the true
            one, so the name falls back to the catalogue's word for a holder we cannot name. */}
        {takeoverStanding(m) ? (
          reclaimed.get(m.id)!.outcome === "authorized" ? (
            role !== "organizer" ? (
              <SettingNote said>
                {m.legacyStandDown === true ? t("organizeHereQueuedLegacy") : t("organizeHereQueued", {
                  name: reclaimed.get(m.id)!.heldBy?.name?.trim()
                    || (reclaimed.get(m.id)!.heldBy?.kind === "cloud"
                      ? "ohmail Cloud"
                      : t("readerHolderUnknown")),
                })}
              </SettingNote>
            ) : null
          ) : (
            /* The other three outcomes take the same predicate rather than bare `reclaimed.has`:
               "this mailbox is not here any more" is an answer to a press too, and one that has
               been superseded is as stale as the queued one. */
            <SettingNote>{t(`desktopOrganizeHere_${reclaimed.get(m.id)!.outcome}`)}</SettingNote>
          )
        ) : null}
        {/* ── A REFUSED PRESS, ON THE ROW IT IS ABOUT ──────────────────────────────────────────
            The engine's own reason, and under it the one sentence the reason never carries: who
            has the mailbox and what to press for it. Both halves are needed — the reason says
            what went wrong, the sentence says what to do — and neither was on screen before
            (issue #5): the reason went to the pane's line above every row, and the holder went
            nowhere at all. */}
        {refusal === undefined ? null : (
          <SettingNote>{[
            t("organizeHereRefused", { reason: refusal }),
            refusalRemedy ? t(refusalRemedy.key, refusalRemedy.params) : "",
          ].filter(Boolean).join(" ")}</SettingNote>
        )}
        {released.has(m.id) && released.get(m.id) !== "requested" ? (
          <SettingNote>{t("stopOrganizingNot")}</SettingNote>
        ) : null}
      </div>
    );
  };

  /* A REMOVED mailbox's tombstone is still listed, and on this door its mail left with it: its
     block would be an address with no control and nothing behind it. The Cloud door lists the
     account's own disconnected mailboxes, whose copy stays on the server. */
  const listed = cloud ? facts : facts.filter((m) => !isRemovedMailbox(m));
  return (
    <>
    <SettingsSheet title={heading}>
      {listed.length === 0 ? (
        <p className="oh-text">
          {paired
            ? t("desktopNoneHost", { host: host! })
            : selfHosted && server ? t("desktopNoneServer", { host: server })
            : !cloud ? t("desktopNoneLocal")
            : managedWeb ? t("desktopNoneCloud") : t("noneYet")}
        </p>
      ) : null}
      {/* SETUP IN THE BROWSER for a Cloud account with nothing connected. The page leads on to the
          purchase step, so a store build keeps the sentence alone. */}
      {listed.length === 0 && managedWeb && linksOutToBilling() ? (
        <SettingActs>
          <Button
            kind="ink"
            onPress={() => void openWeb("setup").catch(() => setProblem(t("desktopNoBrowser")))}
          >
            {t("desktopOpenSetup")}
          </Button>
        </SettingActs>
      ) : null}
      {/* ── ADD MAILBOX — ABOVE THE LIST, because it is about the list, not a row. The route
          (`POST /local/mailboxes`) writes the row, proves its password against its own server
          and starts a runtime; this is the only control that reaches it — without one the
          capability is a claim with nothing behind it, the shape this pane already had once.
          IT OPENS THE GUIDED FLOW rather than a form of its own: the flow already asks every
          question (server and password with a real verdict, who organizes, consent, how far
          back to screen); a second form would be a second write path into
          `mailbox_credentials`. `#/first-run/add` is the intent — the walk is
          1, 2, 3, 4, 7, 8, 9, no welcome and no AI question. THE STANDALONE DOOR ALONE:
          hosted mailboxes are the ACCOUNT's, managed in the browser. */}
      {firstRunDoorFor(statusOf(door)) === "local" ? (
        <SettingLine
          label={t("desktopAdd")}
          description={t("desktopAddWhy")}
        >
          <Button kind="ink" onPress={() => goToSetup?.("add")}>
              {t("desktopAddAction")}
            </Button>
        </SettingLine>
      ) : null}

      {/* Above the rows rather than inside one: both things that can fail here — a refused resync
          and a refused browser — are about the pane, and a sentence that moves around as the
          failure changes is harder to find than one that does not. */}
      {problem && !removing ? <RefusalLine alert>{problem}</RefusalLine> : null}

    </SettingsSheet>

      {/* ── ONE ROW PER ADDRESS, folded with the SAME key the rail and the browser pane use.
          A stood-down mailbox is taken back with the row's own "Organize from this machine"
          (`reclaim`); connecting the address again mints a SECOND row (the partial unique
          index permits it), leaving the dead row behind — and the door chooser refuses a
          disabled mailbox, so naming reconnect as the remedy was circular (it cost a QA lane
          an afternoon). Rendering `facts` raw put "Handed over to another install" beside "Up
          to date" for one address, and the rail and this pane disagreed on one screen. Live
          row wins; a group with no live row keeps its own row and its reason. `addressKey`,
          not a local copy — a third fold rule would be the same divergence in new clothes. */}
      {/* ONE CARD PER MAILBOX — the row, the quiet role line under it, the wells and the removal
          panel — so the rule between mailboxes runs between cards. The settings grammar draws its
          rules with sibling combinators (`.set-row + .set-row`), which cannot see past the sending
          note and the organizer block that stand between one mailbox's row and the next; the
          browser's pane wraps its rows in `.mbx-entry` for the same reason. */}
      {foldByAddress(listed).map(({ shown, superseded }) => (
        <section data-mailbox="" key={shown.id}>
        <SettingsSheet>
          <SettingLine
            label={shown.address}
            description={
              /* ── THE ROLE, BESIDE WHEN IT LAST LOOKED ──────────────────────────────────
                 With one mailbox the role was implicit; with several it is the fact that
                 tells the rows apart — which of these this computer files, and which it only
                 reads — so it belongs on every row, not only where it is bad news. ONLY THE
                 ORGANIZING SENTENCE IS HERE: a reader's role, holder and since are one
                 statement, made together in the banner under the row (`organizerBlock`) —
                 printing "Reading only" here too would say it twice, once without the half
                 that matters. The hosted door says neither: its rows mirror an account whose
                 organizing is the service's. */
              /* ── CONSENT IS THE CONDITION, NOT THE ROLE ────────────────────────────────────
                 `organizerRole` rests `'organizer'` — the column's default, and the mapper coerces
                 anything that is not literally `"reader"` to it — so the role alone says
                 "Organized on this computer" about a mailbox that has been connected and never
                 agreed to, while nothing is filed and `ohmail/*` does not exist. Reachable from
                 this pane's own Add mailbox: connect, then cancel at the consent screen.
                 `organizeConsentedAt` is the truth-condition and it is already on the facts. */
              /* A MAILBOX THE SERVER IS NOT CHECKING leads with that and since when: "Last
                 checked" read as news of the day before for 26 hours. */
              organizesHere(shown) ? [
                t("desktopLastChecked", { when: when(mailboxCheckedAt(shown)) }),
                t("desktopRoleOrganizer"),
              ].join(" · ") : notCheckedOf(shown) ? t("notChecked", notCheckedOf(shown)!)
                : t("desktopLastChecked", { when: when(mailboxCheckedAt(shown)) })
            }
          >
            {(() => {
              const s = stateOf(shown);
              /* Nothing to say and nothing set aside: no state cell, rather than an empty one. */
              if (s.said === "" && !((reach.rows[shown.id]?.setAside ?? 0) > 0)) return undefined;
              return (
                <span className="oh-settingline-facts">
                  {s.said === "" ? null : <span data-reach="" role="status">{s.said}</span>}
                  {s.when ? <> <span role="note">{s.when}</span></> : null}
                  {/* MESSAGES SET ASIDE ON THIS COMPUTER: a second line, a count and nothing else. */}
                  {(reach.rows[shown.id]?.setAside ?? 0) > 0 ? (
                    <span data-set-aside="" role="note">
                      {t("desktopSetAside", { n: reach.rows[shown.id]!.setAside })}
                    </span>
                  ) : null}
                </span>
              );
            })()}
            {/* ── THE CLAIM IS NOT A ROW CONTROL ANY MORE — it was offered here on the OLD
                 schema's stand-down (`status === "disabled" && disabledReason`). The role is
                 its own column now and the backfill moved every stood-down row to
                 `connected` + `organizer_role='reader'`, so this arm named a state nothing
                 writes; and `organizeHere` REFUSES a `disabled` row (a tombstone — the button
                 does not resurrect removed mailboxes). The control was offered on exactly the
                 set the handler declines. It lives in the banner UNDER THIS ROW now (see
                 `claimable`, `organizerBlock`). What stays here is Sync now, withheld on a
                 disconnected mailbox: nothing is opening it, so a pass cannot be asked for. */}
            {shown.status === "disabled" ? undefined : (
                <>
                  <Button
                    kind="quiet" size="s"
                    onPress={() => resync(shown.id)}
                    disabled={queued.has(shown.id)}
                  >
                    {queued.has(shown.id) ? t("syncQueued") : t("syncNow")}
                  </Button>
                  {/* ── SIGN IN AGAIN, IN EVERY STATE — because a password is changed at the
                      provider BEFORE this mailbox is refused, and a control that appeared only
                      after the refusal would arrive a sync too late. Until it existed the only
                      way back from a changed password was Remove and Add — which discards this
                      machine's copy, an hour and a half of re-import on a large mailbox — since
                      Add refuses a mailbox already connected and Run setup never asks for a
                      password. THE STANDALONE DOOR ALONE: the hosted door's own PATCH is behind
                      the account's second factor, which a desktop session cannot satisfy. */}
                  {!cloud ? (
                    <Button
                      kind="quiet" size="s"
                      onPress={() => {
                        setProblem(null);
                        setSignedIn(null);
                        setNewPassword("");
                        setServerAsk(null);
                        setPlaintextAsk(null);
                        setSigningIn(shown);
                      }}
                    >
                      {t("signInAgainAction")}
                    </Button>
                  ) : null}
                  {/* ── RUN SETUP AGAIN, ON THE ROW IT IS ABOUT — one row at the pane's foot
                      was right for one mailbox and wrong for two: the flow writes a consent
                      stamp and a screening window for a NAMED mailbox, and a control at the
                      foot of a list of three names none of them. `?mailbox=<id>` says which,
                      and `AppShell` resolves the run's subject from it. `#/first-run/again`,
                      never the bare hash: a finished install derives to "nothing to do", so
                      the RE-RUN INTENT must ride the route or the stage would open and close
                      on the same render. THE STANDALONE DOOR ALONE — the only door this
                      window gives the flow a host on (`local-first-run.ts`). */}
                  {firstRunDoorFor(statusOf(door)) === "local" ? (
                    <Button
                      kind="quiet" size="s"
                      onPress={() => goToSetup?.("again", shown.id)}
                    >
                      {t("setupAgainAction")}
                    </Button>
                  ) : null}
                  {/* ── REMOVE — the door out, and this door had none. Ghost beside the
                      resync, the row cluster's own ranking: Sync now is the ordinary verb and
                      this is the one somebody should have to mean. NO KEYCAP — the registry
                      is checked: the two other verbs here carry none, and a keycap on the
                      destructive press that deletes a stored password would be the only
                      shortcut on the surface. It opens a CONFIRMATION, never the removal: on
                      the hosted door the destructive press sits behind the account's second
                      factor; here there is none, so the statement of consequences IS the
                      ceremony and it has to carry its weight. */}
                  {!cloud ? (
                    <Button
                      size="s"
                      kind="quiet"
                      onPress={(event) => {
                        removeOpener.current = event.currentTarget;
                        setProblem(null);
                        setRemoving(shown);
                      }}
                    >
                      {t("remove")}
                    </Button>
                  ) : null}
                </>
              )}
          </SettingLine>
          {!cloud && !isRemovedMailbox(shown) ? (
            naming?.id === shown.id ? (
              <SettingsSheet title={t("editTitle", { address: shown.address })}>
                <form onSubmit={(event) => { event.preventDefault(); saveMailboxName(shown); }}>
                  <Field
                    label={t("senderNameLabel")}
                    value={nameValue}
                    placeholder={t("senderNamePlaceholder")}
                    autoComplete="name"
                    refusal={nameProblem ?? undefined}
                    onChange={(value) => { setNameValue(value); setNameProblem(null); }}
                  />
                  <SettingNote>{t("senderNameNote")}</SettingNote>
                  <SettingActs>
                    <Button kind="ink" type="submit" disabled={nameBusy || nameValue === (shown.displayName ?? "")}>
                      {nameBusy ? t("senderNameSaving") : t("save")}
                    </Button>
                    <Button
                      kind="quiet"
                      type="button"
                      disabled={nameBusy}
                      onPress={() => { setNaming(null); setNameValue(""); setNameProblem(null); }}
                    >
                      {t("cancel")}
                    </Button>
                  </SettingActs>
                </form>
              </SettingsSheet>
            ) : (
              <SettingLine
                label={t("senderNameLabel")}
                description={shown.displayName ?? t("senderNameUnset")}
              >
                <Button
                  kind="quiet"
                  size="s"
                  onPress={() => { setNaming(shown); setNameValue(shown.displayName ?? ""); setNameProblem(null); }}
                >
                  {t("edit")}
                </Button>
              </SettingLine>
            )
          ) : null}
          {/* ── SENDING, WHEN IT IS NOT SET UP ───────────────────────────────────────────────
              Its own line rather than folded into the state value, because the state value is
              about RECEIVING and this mailbox is receiving perfectly. `set-note-inline` is the
              pane's quiet standing-fact line — not `join-error`, which is for something that just
              failed here; this is a condition the mailbox has been carrying since it connected. */}
          {sendingProblem(shown)
            ? <p className="oh-text">{sendingProblem(shown)}</p>
            : null}
          {/* WHO IS NOT CHECKING IT, and that nothing is lost: the strip's sentence, for this
              mailbox. ohmail Cloud or the server somebody runs; a paired computer's rows carry no
              such word of a service, so that door says the row's line alone. */}
          {notCheckedOf(shown) && (filer === "cloud" || filer === "server")
            ? <p className="oh-text">{t(filerKey("notChecked", filer), notCheckedOf(shown)!)}</p>
            : null}
          {/* ── WHO ORGANIZES THIS ONE, UNDER THE ROW IT IS ABOUT ────────────────────────────
              Per row, because the pane holds several and each can be held by somebody different.
              On a row this machine organizes it is the release; on every other one it is the fact and
              the way back — see `organizerBlock`. */}
          {organizerBlock(shown)}
          {/* ── THE FILINGS THAT WAIT, UNDER THIS ROW'S OTHER LINES ──────────────────────────
              They used to stand below every row, in a sheet of their own, so a pane with four
              mailboxes put one mailbox's wait after all four — the strip's link landed on a
              heading that was not beside the row it named. The block draws its lines in the row's
              own sheet now; it asks for nothing while nothing waits, and a press that cleared the
              wait keeps the lines standing to say what the press did. */}
          {filingsFor ? filingsFor(shown) : null}
          {/* ══ THE PASSWORD THIS MAILBOX IS REFUSED WITH — one field, because the engine merges
              the server, the port and the username from what it keeps; asking again would be
              asking somebody to re-type what is already right. The server fields appear ONLY
              for a mailbox an earlier version signed out with nothing kept and no provider fact
              to place it (`serverAsk`), pre-filled. Under the row: a machine with two addresses
              must never show a form with an ambiguous subject. */}
        </SettingsSheet>
          {signingIn?.id === shown.id ? (
            <SettingsSheet title={t("signInAgainTitle", { address: shown.address })}>
            <form
              aria-label={t("signInAgainTitle", { address: shown.address })}
              onSubmit={(e) => { e.preventDefault(); signInAgain(shown, newPassword); }}
            >
              <p className="oh-text">
                {serverAsk?.id === shown.id ? t("signInAgainAskWhy")
                  : t(signsInWithAppPassword(shown.address) ? "signInAgainWhy_gmail" : "signInAgainWhy")}
              </p>
              {/* A consent is about one server: an edit of the asked-for server retires the offer and
                  the tick, as the setup stage does (`FirstRun.tsx`'s `retireConsent`). */}
              {serverAsk?.id === shown.id ? (
                <>
                  <Field
                    label={t("signInAgainAskServer")}
                    hint={serverAsk.ask.outgoingHost
                    ? t("signInAgainAskServerHint", { host: serverAsk.ask.outgoingHost })
                    : undefined}

                    id="mbx-server-host"
                      type="text"
                      autoComplete="off"
                      value={serverAsk.ask.host}
                      onChange={(host) => {
                        setServerAsk((a) => (a ? { ...a, ask: { ...a.ask, host } } : a));
                        setPlaintextAsk(null);
                      }}
                      disabled={signInHeld}
                  />
                  <Field
                    label={t("signInAgainAskPort")}
                    id="mbx-server-port"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      value={serverAsk.ask.port}
                      onChange={(port) => {
                        setServerAsk((a) => (a ? { ...a, ask: { ...a.ask, port } } : a));
                        setPlaintextAsk(null);
                      }}
                      disabled={signInHeld}
                  />
                  <Field
                    label={t("signInAgainAskUser")}
                    id="mbx-server-user"
                      type="text"
                      autoComplete="off"
                      value={serverAsk.ask.user}
                      onChange={(user) => {
                        setServerAsk((a) => (a ? { ...a, ask: { ...a.ask, user } } : a));
                        setPlaintextAsk(null);
                      }}
                      disabled={signInHeld}
                  />
                </>
              ) : null}
              <Field
                    label={t(signsInWithAppPassword(shown.address) ? "signInAgainPassword_gmail" : "signInAgainPassword")}
                    hint={serverAsk?.id === shown.id ? t("signInAgainAskHint") : t("signInAgainHint")}

                    id="mbx-new-password"
                  type="password"
                  autoComplete="off"
                  value={newPassword}
                  onChange={setNewPassword}
                  disabled={signInHeld}
                  />
              {plaintextAsk?.id === shown.id ? (
                <Consents
                  lines={[
                    ...plaintextConsentLines(plaintextAsk.offer, plaintextAsk.checked, plaintextAsk.sameHost === true),
                    ...certificateConsentLines(plaintextAsk.trustOffer ?? {}, plaintextAsk.trusted ?? {}, plaintextAsk.sameHost === true),
                  ]}
                  words={t}
                  checkboxId={(line) => `${SIGN_IN_CONSENT_ID[line.kind]}-${line.legs}`}
                  tick={(line, on) => setPlaintextAsk((ask) => {
                    if (ask === null) return ask;
                    const legs = line.legs;
                    if (line.kind === "plain") {
                      const checked = legs === "both" ? { imap: on, smtp: on } : { ...ask.checked, [legs]: on };
                      return { ...ask, checked };
                    }
                    const fingerprint = on ? line.sha256 : undefined;
                    const trusted = { ...ask.trusted };
                    for (const leg of legs === "both" ? (["imap", "smtp"] as const) : [legs]) {
                      if (fingerprint === undefined) delete trusted[leg];
                      else trusted[leg] = fingerprint;
                    }
                    return { ...ask, trusted };
                  })}
                />
              ) : null}
              <SettingActs>
                <Button
                  kind="quiet" type="button"
                  disabled={signInHeld}
                  onPress={() => {
                    setSigningIn(null); setNewPassword(""); setServerAsk(null); setPlaintextAsk(null);
                  }}
                >
                  {t("signInAgainCancel")}
                </Button>
                <Button
                  kind="ink"
                  type="submit"
                  disabled={signInHeld || newPassword === ""
                    || (serverAsk?.id === shown.id && incomingFromAsk(serverAsk.ask) === null)}
                >
                  {signInHeld ? t("signInAgainWorking") : t("signInAgainConfirm")}
                </Button>
              </SettingActs>
            </form>
            </SettingsSheet>
          ) : null}
          {signedIn === shown.id ? <SettingNote>{t("signInAgainDone")}</SettingNote> : null}
          {removing?.id === shown.id ? (
            <Dialog
              open
              inline
              alert
              hot
              title={t("removeTitle", { address: shown.address })}
              keysOn="cancel"
              keysShown
              returnFocus={() => removeOpener.current}
              onClose={() => { if (!removeBusy) setRemoving(null); }}
              dismissOnScrim={!removeBusy}
              said={problem ? { line: problem, refused: true } : undefined}
              confirm={{
                label: removeBusy ? t("removeWorking") : t("removeConfirm"),
                onPress: () => remove(shown),
                disabled: removeBusy,
                keyHint: "↵",
              }}
              cancel={{ label: t("removeCancel"), disabled: removeBusy, keyHint: t("removeCancelKey") }}
            >
              <ul className="oh-dialog-facts" data-removal-consequences="">
                {/* ── THE FIRST BULLET USED TO CLAIM WORK THIS INSTALL NEVER DID ─────────────
                    "ohmail stops organizing this mailbox." — measured on the released 0.13.7 on
                    an install that had never organized it, one pane away from the banner saying
                    so. The reader's bullet also has to answer the question the organizer's does
                    not raise: if it was not organizing, what actually changes at the mailbox?
                    Nothing, and the sentence says that rather than leaving it to be guessed.

                    `readerStandDown` on THIS ROW, not the roster-wide `screenerReadOnly` the
                    panes above use — this confirmation is about one mailbox, and it is the row
                    the pane already has in hand. Same predicate underneath. */}
                <li><Tag>{readerStandDown(shown) ? t("removeStopsReader") : t("removeStops")}</Tag></li>
                <li>{t("removeMailSafe")}</li>
                <li><Tag>{t("removeCredential")}</Tag></li>
                <li><Tag>{t("removeScheduled")}</Tag></li>
                {/* No keep-or-erase choice on this door: the store is both server and mirror, so
                    the removal IS the erase of this computer's copy (`local-mirror.ts`). */}
                <li>{t("removeCopyLocal")}</li>
                {/* ── THE UNSENT DRAFTS, NAMED ───────────────────────────────
                    Their words are on no server, so the removal keeps them in Drafts here
                    (`local-mirror.ts#deleteMailboxRows`). Counted from the window's mirror;
                    absent at zero. Discard on each draft is the way to delete one. */}
                {removingDrafts > 0 ? (
                  <li>{t(isLastLive(shown) ? "removeDraftsKeptLast" : "removeDraftsKept", { count: removingDrafts })}</li>
                ) : null}
                {/* ── AND THE SIXTH, ON THE LAST MAILBOX ONLY ────────────────────────────────
                    Removing the only mailbox leaves nothing for this install to open, so the
                    pane signs the door out afterwards and the app returns to the setup screen.
                    That is a bigger consequence than the five above and it is stated before the
                    press, not discovered after it. Withheld while other mailboxes remain, where
                    it would be false: the install stays configured and keeps organizing them. */}
                {isLastLive(shown) ? <li>{t("removeLastDoor")}</li> : null}
              </ul>
              <p className="oh-text">{t("removeReconnect")}</p>
            </Dialog>
          ) : null}
          {/* THE ANSWER TO A PRESS IS INSIDE `organizerBlock` NOW, under the banner whose verb
              raised it. It used to stand here, three constructions away from the fact it was
              about, and it carried a third arm for a takeover the lease would refuse — a state
              that no longer exists. */}
          {superseded > 0 ? <SettingNote>{t("superseded")}</SettingNote> : null}
          {/* ── THE FORWARDING-DETECTION NOTICE (mail 0078), the browser pane's twin ─────────
              `showInboundQuiet` (shared shell, one rule for both surfaces) gates it: a standing
              quiet episode on a HEALTHY row, not dismissed since this episode's evidence. Its
              own row rather than a longer description, because the description line is the sync
              stamp and a notice folded into it would vanish with the next tick. Two keys —
              "the last mail came {when}" is false for a mailbox that never received any, and
              the pass stamps `createdAt` there, told apart by identity. */}
          {showInboundQuiet(shown, Date.now()) ? (
            <SettingLine
              label=""
              description={shown.inboundQuietSince === shown.createdAt
                ? t("inboundQuietNever")
                : t("inboundQuiet", { when: agoStamp(shown.inboundQuietSince!, Date.now()).rel })}
            >
              <Button
                  size="s"
                  onPress={() => dismissQuiet(shown.id)}
                  disabled={dismissing.has(shown.id)}
                >
                  {t("inboundQuietDismiss")}
                </Button>
            </SettingLine>
          ) : null}

        </section>
      ))}

      <SettingsSheet>

      {/* THE HAND-OFF, ON THE HOSTED DOOR ONLY. See this file's header for why there is no edit
          form to offer beside the resync above: the account asks for a fresh second factor before
          it will store a mailbox password, and this install cannot assert one. The browser can,
          and is already signed in. A standalone install edits its mailbox on this machine through
          the door chooser and needs none of this. */}
      {/* ── WHERE A MAILBOX IS ACTUALLY MANAGED, per door ─────────────────────────────────
          The hosted door sends somebody to a browser, because the account asks for a fresh second
          factor before it will store a mailbox password and this window cannot assert one.

          THE PAIRED DOOR HAS NOWHERE TO SEND THEM, and saying so is the whole row. "Open
          ohmail.app" here would be a door out to a service this install has no account with, over
          a mailbox that lives on the person's own server — the wrong place twice. There is no
          button because this window cannot open another computer's window; what it can do is name
          the machine and the pane. */}
      {/* NO `{machine}` IN THESE TWO SENTENCES, and the reason is a payload boundary rather than
          a style choice: this pane is in the SERVED host client's import graph
          (`desktop-messages.test.ts` proves it), and the machine's own word — "Mac" / "PC" /
          "computer" — lives in `desktopDoor`, which is window-only. Reading it here would ship
          that whole namespace to a phone loading the served client, or draw raw keys there. The
          plain noun is the honest substitute; every other paired sentence in the WINDOW's own
          panes still says "this Mac". */}
      {paired ? (
        <SettingLine
          label={t("desktopManageOnHost", { host: host! })}
          description={t("desktopManageOnHostWhy", { host: host! })}
        />
      ) : selfHosted && server ? (
        <SettingLine
          label={t("desktopManageOnServer")}
          description={t("desktopManageOnServerWhy", { host: server! })}
        >
          <Button
              onPress={() =>
                void (openServer?.() ?? Promise.reject()).catch(() =>
                  setProblem(t("desktopNoBrowserServer", { host: server! })))
              }
            >
              {t("desktopOpenServer", { host: server! })}
            </Button>
        </SettingLine>
      ) : managedWeb ? (
        <SettingLine
          label={t("desktopManageOnWeb")}
          description={t("desktopManageOnWebWhy")}
        >
          <Button
              onPress={() =>
                void openWeb("mailboxes").catch(() => setProblem(t("desktopNoBrowser")))
              }
            >
              {t("desktopOpenWeb")}
            </Button>
        </SettingLine>
      ) : null}

      {/* ── HOW MUCH OF THE ACCOUNT IS ON THIS COMPUTER — a fact, not an alarm. This was a
          warning triangle at the foot of the RAIL, removed 2026-08-30 (`deviceHoldings` in
          the shared shell carries the argument): a windowed copy in front of working
          reach-past doors is correct behaviour, and alarming about it trains people to
          ignore real alarms. Stated here, where somebody asking "what is on this machine"
          stands, with no icon (`set-note-inline`, not `SettingNote`). THE CLAIM IS PINNED: it
          promises behaviour: `cloud-read.ts` does NOT answer `GET /messages` from the mirror
          and `cloud-engine.ts` falls a body read through — served locally, this sentence must
          go. `deviceHoldings` is the SHARED derivation, so this pane cannot disagree with the
          strip; `null` renders nothing at all, the resting case. */}
      {(() => {
        /* TWO GATES IN FRONT OF THE ARITHMETIC, both cases where the pair is comparable and
           the SENTENCE is false at the moment it would be said: `cloud` — the claim promises
           the rest loads FROM THE ACCOUNT, which only the hosted door can do; a standalone
           engine reports no hosted counts, so the arithmetic would withhold anyway, and this
           gate makes the DOOR the thing that decides rather than the shape of the data.
           `holdingsSpeak` — the mirror has actually been read and the loop is not frozen; a
           cold launch would otherwise announce "holds 0 of your M messages" about a machine
           whose store already holds them, and a stopped session cannot keep the promise. */
        const held = cloud && holdingsSpeak(mailState, freshness)
          ? deviceHoldings(facts, mirrored)
          : null;
        /* THE SENTENCE NAMES WHERE THE REST COMES FROM, and on this door that is not "your
           account" — it is the other computer. The promise is the same and it is still true: the
           reach-past doors are served by whatever is on the far side, which here is a host. */
        return held === null ? null : (
          <p className="oh-text">
            {paired
              ? t("desktopHoldsCountHost", { count: held.count, total: held.total, host: host! })
              : t("desktopHoldsCount", { count: held.count, total: held.total })}
          </p>
        );
      })()}

      {/* ── "RUN SETUP AGAIN" IS ON THE ROWS NOW, AND THIS IS WHERE IT WAS ────────────────
          One row at the foot of the pane, gated on `firstRunDoorFor` and `facts.length > 0`,
          navigating to `#/first-run/again`. Both gates were right and the PLACE stopped being:
          the flow writes a consent stamp and a screening window for one named mailbox, and a
          control at the foot of a list of three names none of them — it would have re-run setup
          for whichever row happened to be first. It is a row control now, carrying
          `?mailbox=<id>`. */}
      <SettingNote>
        {/* WHERE THE MAIL ACTUALLY IS, said on the screen that lists it. The claim is the
            product's own and is true on both doors: the master copy is the mailbox on the server,
            and what is on this machine is a copy that can be deleted without losing anything. */}
        {t("desktopCopyIsACopy")}
      </SettingNote>
    </SettingsSheet>
    </>
  );
}
