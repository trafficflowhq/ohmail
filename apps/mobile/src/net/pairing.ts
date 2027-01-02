/**
 * The pairing seam — every flavor through one mechanism: `GET /hello`
 * negotiates, the credential is `${origin}/pair#${token}`, and the token is
 * spent exactly once, in the `POST /pair/redeem` body — it rides the link's
 * fragment ({@link parsePairLink} refuses query or path) and appears in no
 * URL, header, log or error sentence. {@link admitOrigin} refuses cleartext
 * to a network address and an address no pin can verify. The API base is
 * measured before the burn ({@link resolveApiBase}, `net/server-base.ts`);
 * {@link resolveAccountId} takes the server's word — a door naming no account is refused.
 */
import {
  clientHeaders, mirrorDbName, originNeedsPin, pairLink, type OhmailEngine, type ScheduleFilesAnswer,
  type SqlMirrorStore,
} from "@ohmail/client-engine";
import {
  FORWARD_PARTS_HELLO_MS,
  IDENTITY_PROBE_DEADLINE_MS,
  bootEngine,
  forgetMirror,
  heldWhileOffline,
  helloFeatures,
  identityProbe,
  localEngineTransport,
  mirrorExists,
  mirrorOwnerKey,
  normalizeOrigin,
  LOCAL_ENGINE_ORIGIN,
  type HelloFeatures,
  type IdentityVerdict,
  type LocalEngineDoor,
  type MobileEngineDeps,
} from "../engine/boot";
import {
  holdStandaloneDoor, releaseStandaloneLaunch, takeStandaloneLaunch, type SettingsKeptHere,
} from "../engine/organizer-session";
import type { ReopenOutcome, StandaloneEngine } from "../engine/standalone-door";
import { eraseShellKeeper, fenceCalendarWipe, payShellWipe, type ShellStores } from "../shell/take-back";
import { oldCopyDoor, type OldCopyDoor } from "../shell/old-copy";
import { accountRows } from "../state/account-rows";
import { ServerProfileStore, StoreFault, type PendingSignOut, type ServerProfile } from "../state/servers";
import { CREDENTIAL_CHECK, CREDENTIAL_PROBE, logoutConfirmed, requestSignOut, type BearerManagerRN, type FetchLike, type RefreshVault, type SessionDeath, type SignOutOutcome } from "./bearer";
import { bearers as processBearers, type BearerRegistry } from "./bearer-registry";
import { deathRefusal } from "./session-death";
import { withinApprovalDeadline } from "./approval-deadline";
import { accessSessionIsCurrent, withAccessLock } from "./access-lock";
import { withUpdateAnswer } from "./update-answer";
import { forgetAccessFeed } from "./account";
import { networkNow } from "./network-door";
import {
  canPin, isNotTls, isPinFailure, pin as installPin, unpin, unreachableClause,
} from "./host-pinning";
/* Every sentence this module hands back reaches a screen, so they live in the copy deck and are
   translated with everything else. The `throw new Error(…)` messages below do not: they are
   programming faults nobody but a developer ever reads. */
import { Copy } from "../copy";
import { faultDetail, refuse, type Refusal, type RefusalArg } from "../refusal";
import { dropWakeRow, type UnifiedPushDistributor } from "./push.js";
import { resolveApiBase } from "./server-base.js";
import type { HelloAnswer as WireHelloAnswer, Untrusted } from "@ohmail/wire";

import { sameOrigin, apiBaseOf } from "./request-base";
export { mirrorOwnerKey };
export { MANAGED_ORIGIN } from "./bearer";

/* ── /hello negotiation ─────────────────────────────────────────────────────────────────────── */

/** What the picker acts on, narrowed from the frozen /hello wire. */
export interface HelloAnswer {
  flavor: string;
  /** `features.pairing` — the one capability the picker's choices gate on. */
  pairing: boolean;
  needsSetup: boolean;
  apiVersion: string;
}

export type Negotiation =
  | { kind: "hello"; hello: HelloAnswer }
  /** Something answered, but not an ohmail server (the `product` probe failed). */
  | { kind: "not-ohmail" }
  /* `detail` is a refusal ARGUMENT, not a sentence: it is rendered where it is shown, so a
     language change reaches inside `Copy.unreachable`/`Copy.pairUnreachable` too. */
  | { kind: "unreachable"; detail: RefusalArg };

/**
 * WHY A DIAL REACHED NOTHING, AS A CLAUSE — `null` where this build cannot name the cause, and
 * then the sentence ends at its full stop rather than quoting the platform's exception at a
 * person ({@link Copy.unreachable}). The keys are spelled out because every `refuse` call is read
 * out of the source by a census, and one it cannot read is one nothing checks. Both producers of
 * an unreachable sentence come through here — the self-host door and the pairing probe.
 */
export function unreachableSaid(detail: RefusalArg): Refusal | null {
  switch (unreachableClause(detail)) {
    case "unreachableDns": return refuse("unreachableDns");
    case "unreachableRefused": return refuse("unreachableRefused");
    case "unreachableTimeout": return refuse("unreachableTimeout");
    default: return null;
  }
}

/**
 * WHAT THIS SESSION'S SERVER ANNOUNCES — `features.forwardParts` and `features.staging`. The phone's
 * own engine sends the named parts and never stages; `null` is no answer ({@link helloFeatures}).
 */
export async function helloAnnounced(session: Pick<ConnectedSession, "standalone" | "fetch" | "profile">): Promise<HelloFeatures | null> {
  return session.standalone
    ? { forwardParts: true, staging: false, scheduleFiles: false, scheduleFilesDays: null }
    : helloFeatures(session.fetch, normalizeOrigin(session.profile.origin), FORWARD_PARTS_HELLO_MS);
}

/** Does this session's server send only the forwarded parts a send names. */
export async function forwardPartsAnnounced(session: Pick<ConnectedSession, "standalone" | "fetch" | "profile">): Promise<boolean | null> {
  return (await helloAnnounced(session))?.forwardParts ?? null;
}

/**
 * THE SESSION'S ANSWER, HELD — read at once, and asked again, one read at a time, whenever it is read
 * while still unanswered: a launch without the network does not latch "no" for the whole session.
 */
export function helloReader(session: Pick<ConnectedSession, "standalone" | "fetch" | "profile">): {
  said: () => boolean | null; staging: () => boolean | null; settled: () => Promise<void>;
  /** Whether Send later keeps a letter's files here, and how many days ahead; `null` until answered. */
  scheduleFiles: () => ScheduleFilesAnswer | null;
} {
  let said: HelloFeatures | null = null;
  let asking: Promise<void> | null = null;
  const ask = (): void => {
    if (asking !== null) return;
    asking = helloAnnounced(session)
      .then((v) => { said = v; }, () => undefined)
      .finally(() => { asking = null; });
  };
  ask();
  const now = (): HelloFeatures | null => { if (said === null) ask(); return said; };
  return {
    said: () => now()?.forwardParts ?? null,
    staging: () => now()?.staging ?? null,
    settled: () => asking ?? Promise.resolve(),
    scheduleFiles: () => {
      const h = now();
      return h === null ? null : { kept: h.scheduleFiles, days: h.scheduleFilesDays };
    },
  };
}

export async function negotiate(fetchImpl: FetchLike, origin: string): Promise<Negotiation> {
  let res: Response;
  try {
    res = await fetchImpl(`${normalizeOrigin(origin)}/hello`);
  } catch (err) {
    return { kind: "unreachable", detail: faultDetail(err) };
  }
  if (!res.ok) return { kind: "unreachable", detail: refuse("helloStatus", res.status) };
  let body: Untrusted<WireHelloAnswer>;
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { kind: "not-ohmail" };
  }
  if (body.product !== "ohmail" || typeof body.flavor !== "string") return { kind: "not-ohmail" };
  return {
    kind: "hello",
    hello: {
      flavor: body.flavor,
      // `=== true` and nothing looser: an absent or malformed capability is an absent ceremony.
      pairing: body.features?.pairing === true,
      needsSetup: body.needsSetup === true,
      apiVersion: typeof body.apiVersion === "string" ? body.apiVersion : "",
    },
  };
}

/**
 * What the picker OFFERS for a negotiated server — the whole gating rule in one function, so
 * the dead-button discipline is testable: a pairing step exists exactly when the server said
 * `features.pairing: true`. The managed card is honest about the hosted service: today its
 * /hello answers `pairing: false` because it mounts no redeem, so the card says
 * sign-in-arrives-later; the moment the hosted service mounts the ceremony and flips the
 * descriptor, the SAME rule starts offering the pair step with zero client change.
 */
export type PickerStep =
  | { kind: "pair" }
  | { kind: "managed-signin-later" }
  | { kind: "no-pairing"; flavor: string };

export function nextStep(hello: HelloAnswer): PickerStep {
  if (hello.pairing) return { kind: "pair" };
  if (hello.flavor === "managed") return { kind: "managed-signin-later" };
  return { kind: "no-pairing", flavor: hello.flavor };
}

/* ── the pairing link ───────────────────────────────────────────────────────────────────────── */

/**
 * Parse `${origin}/pair#${fragment}` — the QR/copy-link shape, whose definition lives in
 * `@ohmail/client-engine` because the DESKTOP composes it and this parses it, and a composer and
 * a parser that disagree is a QR code nobody can scan with nothing on either machine to look at.
 *
 * Re-exported here rather than imported at every call site so that the screens keep one import,
 * and so this module's own header keeps documenting the token discipline it enforces.
 */
export { pairLink, parsePairLink, shortPin, type PairLink } from "@ohmail/client-engine";

/* ── the picker's origin handoff ────────────────────────────────────────────────────────────── */

/**
 * The address the manual screen opens on — held in this process, never in a
 * URL. The `ohmail` scheme is a browsable deep link, so a route parameter let
 * any web page open `ohmail://connect?origin=<anything>` and choose the server
 * a pairing token would be sent to — and the token is the credential:
 * `POST /pair/redeem` is public+anonymous and hands a bearer pair to whoever
 * presents it, within the five-minute TTL. A module-level value is unreachable
 * from outside the process, so the address is one this app negotiated in this
 * launch. Read, not consumed: returning to the screen shows the same address.
 */
let stashedPairOrigin: string | null = null;

/** The picker hands the manual screen the address `/hello` answered for. Not a URL, not a param. */
export function stashPairOrigin(origin: string): void {
  stashedPairOrigin = normalizeOrigin(origin);
}

/** What the manual screen opens on: an address this app negotiated, or nothing at all. */
export function pendingPairOrigin(): string {
  return stashedPairOrigin ?? "";
}

/* ── the server-verified account id ─────────────────────────────────────────────────────────── */

/**
 * Ask the server whose session this is — the session read first, the server's
 * own rows where that route is not mounted. `null` = this door could name no
 * account. `/auth/session` is routed at the bare origin everywhere (the
 * self-host Caddyfile names `/auth/*`), while the row reads are `/sync`
 * family, which a one-origin self-host stack serves only under `/api` — this
 * read is the one place the fallback runs on the door that needs the prefix.
 * See `net/server-base.ts`.
 */
export async function resolveAccountId(
  fetchImpl: FetchLike,
  origin: string,
  authHeaders: () => Record<string, string>,
  /** Where the `/sync` family answers. Absent ⇒ the origin, which is right for two of three. */
  apiBase?: string,
  calendarOnly = false,
): Promise<{ accountId: string; via: "session" | "rows"; deviceLabel?: string; deviceId?: string } | null> {
  /* THE ONE RESOLVER, not a second spelling of its rule — `request-base.ts`. */
  const base = apiBaseOf(origin, apiBase ?? null);
  try {
    const res = await fetchImpl(`${origin}/auth/session`, { headers: authHeaders() });
    if (res.ok) {
      const body = (await res.json()) as { user?: { accountId?: unknown }; device?: { id?: unknown; label?: unknown } };
      const id = body.user?.accountId;
      const label = body.device?.label;
      const deviceId = body.device?.id;
      if (typeof id === "string" && id !== "") return {
        accountId: id, via: "session", ...(typeof label === "string" && label && { deviceLabel: label }),
        ...(typeof deviceId === "string" && deviceId && { deviceId }),
      };
    }
  } catch {
    /* fall through to the rows — a dead route and a dead network read the same here */
  }
  const id = calendarOnly
    ? (await resolveCalendarAccount(fetchImpl, base, authHeaders)).accountId
    : await resolveAccountFromRows(fetchImpl, base, authHeaders);
  return id === null ? null : { accountId: id, via: "rows" };
}

async function resolveCalendarAccount(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, base: string, authHeaders: () => Record<string, string>,
): Promise<{ accountId: string | null; unavailable?: true }> {
  try {
    const res = await fetchImpl(`${base}/calendar/sync/snapshot?limit=1`, { headers: authHeaders() });
    if (res.status === 404 || res.headers.get("content-type")?.includes("text/html")) {
      return { accountId: null, unavailable: true };
    }
    if (!res.ok) return { accountId: null };
    const body = (await res.json()) as { changes?: Array<{ type?: unknown; entity?: { accountId?: unknown } }> };
    const named = body.changes?.find((row) => row.type === "settings")?.entity?.accountId;
    const header = res.headers.get("x-ohmail-account") ?? res.headers.get("x-ohmail-mirror-account");
    if (header !== null && named !== header) return { accountId: null };
    return { accountId: typeof named === "string" && named !== "" ? named : null };
  } catch {
    return { accountId: null };
  }
}

async function resolveAccountFromRows(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  base: string,
  authHeaders: () => Record<string, string>,
  expected?: string,
): Promise<string | null> {
  const named = (res: Response, entity: unknown) => {
    const id = (entity as { accountId?: unknown } | undefined)?.accountId;
    const header = expected === undefined ? null : res.headers.get("x-ohmail-account");
    if (header !== null && header !== expected) return header;
    return typeof id === "string" && id !== "" ? id : header;
  };
  try {
    const res = await fetchImpl(`${base}/sync/snapshot?limit=1`, { headers: authHeaders() });
    if (res.ok) {
      const body = (await res.json()) as { changes?: Array<{ entity?: unknown }> };
      const id = named(res, body.changes?.[0]?.entity);
      if (id !== null) return id;
    }
  } catch {
    /* snapshot unavailable — the delta read below is the last word */
  }
  try {
    const res = await fetchImpl(`${base}/sync?since=0&limit=1&types=message`, { headers: authHeaders() });
    if (res.ok) {
      const body = (await res.json()) as { changes?: { creates?: Array<{ entity?: unknown }> } };
      return named(res, body.changes?.creates?.[0]?.entity);
    }
  } catch {
    /* nothing left to ask */
  }
  return null;
}

/* ── pair + connect ─────────────────────────────────────────────────────────────────────────── */

/** What the connection layer holds while a profile is live. */
export interface ConnectedSession {
  profile: ServerProfile;
  /**
   * THE ROTATING CREDENTIAL — or `null` ON THE STANDALONE DOOR, where there is no family to rotate.
   *
   * Named rather than filled in. A BearerManager built over the engine's own per-launch token would
   * be a manager whose `rotate()` has no server to ask and whose `onSessionDead` can never fire, so
   * every caller reading it would believe it had a credential lifecycle it has not got. The two
   * readers that genuinely want the MANAGER — the dead signal and the logout — ask for it and skip
   * their work when it is absent; everything that only wanted a transport uses {@link fetch}.
   */
  bearer: BearerManagerRN | null;
  /**
   * EVERY AUTHENTICATED REQUEST THIS SESSION MAKES — the manager's on a paired door, the engine's
   * `handle` on the standalone one.
   *
   * The app's own reads (`net/mailboxes.ts`, the release route, consent, the folder verbs) used to
   * reach through `bearer.fetch`, which made a manager the precondition for talking to a server at
   * all. None of them wants rotation; they want the transport this session is on, and the local
   * door has one — `localEngineTransport` — that is the same composition the engine's own adapter
   * rides. One field, so a screen cannot be written against a door it will not work on.
   */
  fetch: FetchLike;
  engine: OhmailEngine;
  store: SqlMirrorStore;
  ownerKey: string;
  /**
   * The deferred bearer/account judgment ({@link IdentityVerdict}) — the boot no longer waits
   * on the wire (boot-from-local, `engine/boot.ts`), so the connection layer starts this AFTER
   * adoption, once the dead signal is subscribed, and tears the session down on `mismatch`.
   */
  verifyIdentity: () => Promise<IdentityVerdict>;
  /**
   * IS THIS SESSION THE ENGINE IN THIS APP — the standalone door, rather than a server on a wire.
   *
   * Derived from the ORIGIN and nothing else, HERE rather than by the reader: `bootEngine` refuses
   * a local engine handed any other address, so the origin is the door's identity, and deriving it
   * in the layer that composes the session keeps the screens out of `engine/` (`privacy.test.ts`
   * — the connection layer is the one door to the network seam).
   */
  standalone: boolean;
}

/** The two kinds this app can truthfully be — the hosted device vocabulary's mobile half. */
export type MobileDeviceKind = "mobile-android" | "mobile-ios";

/**
 * What THIS phone is, from the platform React Native reports. A pure mapping, deliberately not
 * an import of `react-native` here: this module runs under node in the suite, and the OS is the
 * composition's fact to hand in (`connection.tsx` passes `Platform.OS`), the same way the
 * transport is.
 */
export function mobileDeviceKind(os: string): MobileDeviceKind {
  return os === "ios" ? "mobile-ios" : "mobile-android";
}

/* ── the transport gate ─────────────────────────────────────────────────────────────────────── */

/** Loopback, in the two spellings a phone could ever see one. */
function isLoopback(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127\./.test(host);
}

/**
 * May this phone talk to this origin at all, and on what terms? Called before
 * the first request, in both places a session begins ({@link pairWithServer},
 * {@link buildSession}), so the pin installs before `/hello`. Three refusals:
 * cleartext to a network address (the OS would kill it obscurely; loopback is
 * exempt — not a network hop, and where the test servers live); an IP literal
 * with no pin (unverified TLS is worth nothing); a pin this build cannot
 * install (`canPin()` false — today iOS; connecting unpinned defeats the pin).
 * The pass: a DNS-named https origin — the platform's trust store verifies it.
 */
export type Admitted =
  /**
   * `enforcedPin` is the key the TLS stack is now enforcing for this origin, or
   * `null` where the platform's own trust store verifies it. It is not "the pin
   * that was in the link" — the distinction is this type's reason: a fingerprint
   * for a DNS-named origin installs nothing (`originNeedsPin` is false there),
   * yet the confirmation once rendered that unenforced value under "Its key" —
   * an attacker with a real certificate for their own name and the victim's
   * fingerprint in the fragment got a matching comparison from the very screen
   * built to catch them. Only an enforced key leaves here, so only one is shown.
   */
  | { ok: true; enforcedPin: string | null }
  | { ok: false; reason: Refusal };

export function admitOrigin(
  origin: string,
  pin: string | null,
  /**
   * The pin this phone already enforces for this origin, when it has one —
   * read from the stored profile by the caller so this function stays pure.
   * A different pin for an origin paired under another key is refused, never
   * installed: `installPin` replaces the registry's (host, port) entry, so a
   * probe nobody confirmed could rewrite the trust of a live pairing and the
   * next refresh would hand the existing bearer to an attacker's machine. A
   * key change is a deliberate re-pair — forget and pair again — never a side
   * effect of looking at a code.
   */
  knownPin?: string | null,
): Admitted {
  const normalized = normalizeOrigin(origin);
  const host = normalized.replace(/^https?:\/\//, "").replace(/:\d+$/, "");
  if (normalized.startsWith("http://") && !isLoopback(host)) {
    return {
      ok: false,
      reason: refuse("admitCleartext"),
    };
  }
  if (originNeedsPin(normalized)) {
    if (pin === null) {
      return {
        ok: false,
        reason: refuse("admitNoPin"),
      };
    }
    /**
     * A KEY CHANGE IS NOT AN INSTALL, and it is judged BEFORE `canPin()` on purpose.
     *
     * `installPin` replaces the registry's entry for a (host, port), so admitting this rewrites a
     * live pairing's trust before anybody confirms. Two reasons the order is this way round:
     * refusing a changed key is right whether or not this build can pin at all, and the sentence
     * a person needs is about their computer's identity rather than about a missing platform half.
     * Behind `canPin()` the check was also unreachable in the node suite, which is a guard nobody
     * could watch fail.
     */
    if (knownPin !== undefined && knownPin !== null && knownPin !== pin) {
      return { ok: false, reason: refuse("pinChanged") };
    }
    if (!canPin()) {
      return {
        ok: false,
        reason: refuse("admitCannotPin"),
      };
    }
    if (!installPin(normalized, pin)) {
      return {
        ok: false,
        reason: refuse("admitPinNotStored"),
      };
    }
    return { ok: true, enforcedPin: pin };
  }
  /**
   * An origin that needs no pin enforces none, and the two cases diverge.
   * Either way the admission carries no key — nothing was enforced, and only
   * an enforced key may be drawn. A DNS name is refused: the desktop composes
   * a key into a code only for its same-network address, so a pinned code
   * naming a host is a mistake or the attack (a real certificate plus the
   * victim's fingerprint), and admitting it leaves a person believing they
   * compared a key. Loopback is admitted with the pin dropped — no network
   * path exists to attack, and it is where this suite's own servers live.
   */
  if (pin !== null && !isLoopback(host)) {
    return { ok: false, reason: refuse("admitPinUnenforceable") };
  }
  return { ok: true, enforcedPin: null };
}

export interface PairingEnv {
  calendarOnly?: boolean;
  profiles: ServerProfileStore;
  engineDeps: MobileEngineDeps;
  /** Override the transport (tests). Absent, RN's global fetch. */
  fetchImpl?: FetchLike;
  /** The native transport that can refuse a redirect, including when a browser sign-out is retried. */
  approvalFetchImpl?: FetchLike;
  /**
   * The app's release (`app.json`'s version), named to every server in `x-ohmail-client`. Read by the
   * composition and handed in, so this module imports nothing native. Absent reads `dev`.
   */
  clientRelease?: string;
  /**
   * The kind this phone declares in the redeem body, so the server's device list and its
   * staleness attribution say WHICH install a row is ("mobile-android", not "Web"). Composed by
   * the provider from {@link mobileDeviceKind}(Platform.OS). Absent means the field is omitted
   * and the server defaults the row to `"web"` — exactly what every redeem sent before the
   * vocabulary existed.
   */
  deviceKind?: MobileDeviceKind;
  /**
   * The UnifiedPush connector, so a forget can take down the registration that belongs to the
   * pairing it is forgetting — see {@link forgetProfile}.
   *
   * A PORT, absent by default, for the reason `push.ts` states: this module runs under node in the
   * suite and must not reach a native module. The composition hands the real one in; every test
   * that does not care about wakes omits it and forgets exactly as before.
   */
  distributor?: Pick<UnifiedPushDistributor, "unregister">;
  /**
   * The mailbox on this phone, as a port — the fourth door's half of
   * {@link buildSession}. Two members because a launch and a door press arrive
   * in opposite states: a press has already opened the engine (the door screen
   * holds it), a cold launch has a profile row and nothing running — `door()`
   * answers the first, `reopen()` the second. A port for `distributor`'s reason:
   * opening the engine needs the platform's SQLite, key ring and install marker,
   * none importable here. Absent means this build cannot organize a mailbox;
   * the arm refuses in words, never a silent fall-through to the chooser.
   */
  standalone?: {
    /** The engine this process holds, or `null` — `organizerDoor()` in the app. */
    door: () => StandaloneEngine | null;
    /** Open it again from what it sealed for itself. `reopenStandaloneMailbox` in the app. */
    reopen: () => Promise<ReopenOutcome>;
    /**
     * TAKE THE ENGINE'S OWN STORE AND ITS KEY — the third member, and required rather than
     * optional for `MobileEngineDeps.deleteDatabase`'s reason: a build that can open a mailbox
     * on this phone and cannot remove one is not complete, and that gap is exactly what shipped
     * (the removal deleted the client mirror and left the engine store, its account, its mailbox
     * row, its mail and the sealed password — so the next mailbox's bootstrap attached both).
     * `removeStandaloneEngine` in the app; the suite drives it against a real store.
     */
    removeEngine: () => Promise<void>;
    /**
     * THE MAILBOX ON THIS PHONE IS NOT OPEN ANY MORE — hand its lease back and stop its engine.
     *
     * `endStandaloneHere()` in the app. Run when a session is built for ANOTHER account: the
     * standalone promise is "organizes while open" (stated in onboarding), and a mailbox somebody
     * switched away from is not open. Without it the engine stayed up, kept the claim, and its
     * state was read by the surface of the account that replaced it. REQUIRED rather than
     * optional, so TypeScript is the census over every composition: a port that omitted it would
     * leave the engine running and nothing would say so.
     */
    standDownAway: () => Promise<void>;
  };
  /**
   * THE SHELL'S STORES OF A SCOPE: its keeper and the web view's copy (`shell/take-back.ts`). They share the
   * mirror's fate: every wipe of a mirror below pays them too, before the debt is cleared. A port for
   * `distributor`'s reason (the shell's native module); absent in a build that shows mail in its own screens.
   */
  shell?: ShellStores;
  calendar?: {
    open?(id: string): Promise<void>;
    fenceWidgets?(id: string): Promise<boolean>;
    revoke(id: string): Promise<boolean>;
    close?(): Promise<boolean>;
  };
  /** The slot registry (`bearer-registry.ts`). Absent: the process's own — tests pass one. */
  bearers?: BearerRegistry;
  /**
   * The server's `hashToken` of a refresh token — SHA-256, base64url, unpadded — which a re-pair
   * sends as `previousSession` so the server ends the family this phone held there. A port for
   * `distributor`'s reason (expo-crypto in the app); absent, no previous family is named.
   */
  familyDigest?: (refreshToken: string) => Promise<string>;
}

/** A bearer pair a server minted for this phone. */
export interface MintedPair {
  accessToken: string;
  refreshToken: string;
}

export type PairOutcome =
  | { kind: "paired"; session: ConnectedSession }
  | { kind: "refused"; reason: Refusal };

/**
 * A session for the shell's web view: the transport opened, no engine booted on this side and the
 * old mirror never opened. What {@link connectShellById} and {@link pairForShell} answer.
 */
export type ShellOutcome =
  | { kind: "shell"; session: ShellSession }
  | { kind: "refused"; reason: Refusal; needsRepair?: boolean; died?: SessionDeath; removesCopy?: boolean };

export type ConnectOutcome =
  | { kind: "connected"; session: ConnectedSession }
  /**
   * `needsRepair`: the credential is gone (a refusal cleared it) — one scan re-pairs. `died`: the
   * slot's manager died in this process with nobody listening, and this is how; the connection
   * layer answers it as its dead-signal listener would. `removesCopy`: that death owes the Forget.
   */
  | { kind: "refused"; reason: Refusal; needsRepair?: boolean; died?: SessionDeath; removesCopy?: boolean };

/** A connect answered by a death of the slot's manager: said by the one function; re-paired unless it takes the copy. */
function diedOutcome(died: SessionDeath, removesCopy: boolean): Exclude<ConnectOutcome, { kind: "connected" }> {
  return { kind: "refused", reason: deathRefusal(died), died, removesCopy, needsRepair: !removesCopy };
}

const bareFetch = (): FetchLike => globalThis.fetch.bind(globalThis) as FetchLike;

/**
 * THE FETCH THE PRE-SESSION ASKS GO OUT ON — the hello, the pairing probe, the redeem, the sign-out
 * debts: no manager holds a credential yet, so each names this phone (`x-ohmail-client`) itself, here
 * and nowhere else. A manager's own asks are named by the manager (`bearer.ts`).
 */
export function pairingFetch(env: Pick<PairingEnv, "fetchImpl" | "clientRelease">): FetchLike {
  const inner = env.fetchImpl ?? bareFetch();
  const named = clientHeaders("phone", env.clientRelease);
  return (url, init) => {
    const asked = (init ?? {}) as { headers?: Record<string, string> };
    return inner(url, { ...asked, headers: { ...(asked.headers ?? {}), ...named } });
  };
}

function signOutFetch(env: PairingEnv): FetchLike {
  // On the phone this is Expo's fetch, the same TLS and redirect transport as browser sign-in.
  const transport = env.approvalFetchImpl ?? env.fetchImpl;
  return transport ? pairingFetch({ ...env, fetchImpl: transport }) : async () => { throw new Error("sign-out transport unavailable"); };
}

/**
 * The BearerManager's persistence, bound to one profile's slot in the keystore — the ONLY caller
 * of the store's three credential writes, each of which lands only over a token its manager held.
 * A death that removes the copy (an erasure, a coded revoke) owes the forget BEFORE the credential
 * goes, so a kill between the two leaves the debt the next launch pays before it connects
 * (`drainPendingWipes`). The debt names the account, not the family, so it is not fenced. A mark
 * that cannot be written skips the clear: the next launch presents the token, hears the same
 * answer again, and marks it again.
 */
function vaultFor(profiles: ServerProfileStore, row: Pick<ServerProfile, "id" | "origin" | "accountId" | "pin">): RefreshVault {
  const { id } = row;
  return {
    save: (t, held) => profiles.saveRefreshToken(id, t, held),
    clear: async (held, why, removesCopy) => {
      if (removesCopy) await profiles.markPendingWipe(id, mirrorOwnerKey(row.origin, row.accountId), why === "erased");
      return profiles.clearRefreshToken(id, held);
    },
    armAttempt: (a, head, held) => profiles.armRefreshAttempt(id, a, head, held),
    oweSignOut: (t) => oweSignOutTo(profiles, row, t),
  };
}

/** Keep a sign-out `row`'s server was not told ({@link drainPendingSignOuts} sends it); `false` when it could not be kept. */
function oweSignOutTo(
  profiles: ServerProfileStore, row: Pick<ServerProfile, "origin" | "pin"> & { id?: string }, refreshToken: string,
): Promise<boolean> {
  return profiles.markPendingSignOut({
    origin: row.origin, pin: row.pin, refreshToken,
    ...(row.id && { profileId: row.id }),
  })
    .then(() => true, () => false);
}

async function rememberSignOut(env: PairingEnv, row: ServerProfile): Promise<void> {
  const digest = row.refreshToken ? await env.familyDigest?.(row.refreshToken).catch(() => null) : null;
  const previousSession = digest && row.refreshToken && calendarCredential(row.refreshToken) ? `cal.${digest}` : digest;
  await env.profiles.markSignOutNotice({
    profileId: row.id, origin: row.origin, ...(row.deviceLabel && { deviceLabel: row.deviceLabel }),
    ...(row.deviceId && { deviceId: row.deviceId }),
    ...(previousSession && { previousSession }),
  });
}

export function signOutNoticeText(origin: string, label: string | undefined, id: string | undefined, canReplace: boolean): string {
  if (id) return label ? Copy.serversSignOutDevice(origin, label, id) : Copy.serversSignOutById(origin, id);
  return canReplace ? Copy.serversSignOutLegacy(origin) : Copy.serversSignOutRecovery(origin);
}

/**
 * The admission — what a probe measured about a door, and the only way to
 * reach a redeem. A pairing is two acts with a person between them: find out
 * what is at this address (no credential spent), show them, then spend the
 * code. A type, not a screen's discipline — a confirmation any call site can
 * forget is not a gate: {@link pairWithServer} accepts only an admission, only
 * {@link probePairing} makes one, so an unconfirmed pairing is unrepresentable
 * (a census names the one component allowed to redeem). Every field is
 * measured, never the link's, except `origin` and `pin` — the question itself.
 */
export interface PairAdmission {
  /** Lower-cased scheme+host(+port) — where the redeem and every later request will go. */
  origin: string;
  /**
   * The key the TLS stack is ENFORCING for this origin — `admitOrigin`'s `enforcedPin` — and
   * never the raw value out of the link. `null` where the platform's trust store verifies the
   * origin on its own, which is also the only state in which the confirmation shows no key row.
   */
  pin: string | null;
  /** What `GET /hello` said this is — "local", "desktop-host", "selfhost", "managed". */
  flavor: string;
  /** Where the `/sync` family answers, measured (`server-base.ts`). */
  apiBase: string;
  /**
   * THE KEY THIS PROBE INSTALLED AND NOBODY HAS AGREED TO YET — true when the transport gate
   * wrote this origin's entry into the TLS registry during THIS probe and no stored profile
   * owns one. The install cannot wait for the press (`/hello` is already a request, and a
   * self-signed door fails the trust store), so it is a LEASE: {@link discardAdmission} takes
   * it back on a dismiss or a refusal, which is what makes looking at a code leave no trust
   * behind. False where a stored pairing's own key was re-installed — that one is not this
   * probe's to drop.
   */
  readonly provisionalPin: boolean;
  /**
   * The brand. Not security — a phone cannot keep a secret from its own code — but a value with
   * this field can only have come from {@link probePairing}, so a call site cannot assemble one
   * out of a scanned link and skip the person.
   */
  readonly probed: true;
}

/**
 * GIVE BACK WHAT THE PROBE INSTALLED — the dismiss, and every refusal after the gate. A person
 * who reads the confirmation and declines must leave the phone exactly as they found it, and
 * the one thing a probe changes is the TLS registry's entry for that (host, port). Narrow on
 * purpose: an admission whose key a stored profile owns is left alone, because dropping it
 * would un-pin a live pairing on the strength of somebody having looked at a second code.
 */
export function discardAdmission(admission: PairAdmission): void {
  if (admission.provisionalPin) unpin(admission.origin);
}

export type ProbeOutcome =
  | { kind: "offers"; admission: PairAdmission }
  | { kind: "refused"; reason: Refusal };

/**
 * Ask an address what it is, spending nothing. Steps 0, 1 and 1b of the
 * ceremony in order — the transport gate, `/hello`, and where the mail API
 * answers. Every step is credential-free, which is what lets them run before
 * the person has decided anything and makes a refusal cost a sentence instead
 * of a spent code. The token is not a parameter: it stays with whoever
 * scanned it until the confirmation is pressed, so nothing on this path can
 * log it, send it or hold it.
 */
export async function probePairing(
  env: PairingEnv,
  input: { origin: string; pin?: string | null },
): Promise<ProbeOutcome> {
  const fetchImpl = pairingFetch(env);
  const origin = normalizeOrigin(input.origin);
  if (!/^https?:\/\/\S+$/.test(origin)) {
    return { kind: "refused", reason: refuse("pairBadAddress", input.origin) };
  }

  // 0 — THE TRANSPORT, BEFORE THE FIRST REQUEST AND NOT BEFORE THE REDEEM. `/hello` below is
  // already a request to this origin, so a pin installed after it would leave the negotiation
  // judged by the platform trust store — which for a self-signed door means it fails, and the
  // person is told the server is unreachable. See {@link admitOrigin} for each refusal.
  const pin = input.pin ?? null;
  /**
   * THE PIN THIS PHONE ALREADY ENFORCES FOR THIS ORIGIN, if any. A stored pairing's key is not
   * this probe's to replace — see `admitOrigin`'s `knownPin`. Read before the first request,
   * because the install happens before `/hello`.
   */
  const stored = (await env.profiles.list()).find((row) => row.origin === origin) ?? null;
  const admitted = admitOrigin(origin, pin, stored?.pin ?? null);
  if (!admitted.ok) return { kind: "refused", reason: admitted.reason };

  /**
   * THE LEASE, AND THE TWO SENTENCES A FAILED HANDSHAKE CAN BE.
   *
   * `provisional` = the gate just wrote a key nobody has agreed to; every refusal below gives it
   * back, so a probe that ends in a sentence leaves no trust behind. `keyRefusal` splits what was
   * one sentence: with a key this phone AGREED to, the computer's identity changed; with none,
   * the CODE claimed a key and the machine at that address presented another — first contact, so
   * "pair again with a fresh code" would walk somebody into it a second time.
   */
  const provisional = admitted.enforcedPin !== null && (stored?.pin ?? null) === null;
  const refusedProbe = (reason: Refusal): ProbeOutcome => {
    if (provisional) unpin(origin);
    return { kind: "refused", reason };
  };
  const keyRefusal = (): Refusal =>
    (stored?.pin ?? null) !== null ? refuse("pinChanged") : refuse("pairKeyMismatch");

  // 1 — what is this server, and does it pair? The gate is the same rule the picker renders
  // by, so a flow that reached this line cannot die on a route the descriptor said is absent.
  const negotiated = await negotiate(fetchImpl, origin);
  if (negotiated.kind === "unreachable") {
    // A HANDSHAKE FAILURE IS NOT "UNREACHABLE", and telling somebody it is sends them to look at
    // their wifi over a computer whose key changed. The platform's own words for it are
    // unreadable and, worse, indistinguishable from a dead network — so the shape is recognised
    // and the sentence says what happened and what to do (`host-pinning.ts`).
    if (pin !== null && isPinFailure(negotiated.detail)) {
      return refusedProbe(keyRefusal());
    }
    // AND THE SAME DIAL FAILS THE OTHER WAY: a peer whose first bytes are not a TLS record at
    // all — plain http on the port that was typed or scanned. `isNotTls` recognises that shape,
    // which `HANDSHAKE` deliberately does not, so it gets a sentence instead of the platform's
    // exception nested inside "could not reach that server".
    if (isNotTls(negotiated.detail)) {
      return refusedProbe(refuse("notEncrypted"));
    }
    /* AND EVERY OTHER DIAL IS CLASSIFIED RATHER THAN QUOTED — the same rule as the self-host
       door's (`ui/Doors.tsx#sentenceFor`), because this is the same dial reached by the other
       route and a fix that lands on one of a pair ships the other. */
    const clause = unreachableSaid(negotiated.detail);
    return refusedProbe(
      clause === null ? refuse("pairUnreachable") : refuse("pairUnreachableWhy", clause),
    );
  }
  if (negotiated.kind === "not-ohmail") {
    return refusedProbe(refuse("pairNotOhmail"));
  }
  const step = nextStep(negotiated.hello);
  if (step.kind !== "pair") {
    return refusedProbe(
      refuse(step.kind === "managed-signin-later" ? "pairManagedDeferred" : "pairNoPairing"),
    );
  }

  // 1b — where is this server's mail API? Measured before the burn: a
  // one-origin self-host stack serves `/hello` and the `/pair` and `/auth`
  // routes at its root and the `/sync` family only under `/api`, so a pairing
  // could succeed and then mirror nothing forever, with an HTML 404 as the
  // only clue (`net/server-base.ts` documents and closes it). Measured rather
  // than derived from the door or flavor — a QR carries an origin and no door
  // — and placed before the redeem so a server whose API cannot be found
  // costs a sentence, not a spent code.
  const resolved = await resolveApiBase(fetchImpl, origin, { calendarOnly: env.calendarOnly });
  if (resolved.kind === "refused") {
    // A HANDSHAKE FAILURE HERE READS AS A PIN FAILURE too — the probe is a request to the same
    // socket the negotiation used, so a key that changed between them is the same event and gets
    // the same sentence rather than a second, vaguer one about a missing API.
    if (pin !== null && isPinFailure(resolved.reason)) {
      return refusedProbe(keyRefusal());
    }
    return refusedProbe(env.calendarOnly && resolved.reason.say === "baseApiNotFound"
      ? refuse("calendarServerUnavailable") : resolved.reason);
  }

  return {
    kind: "offers",
    admission: {
      origin,
      // `admitted.enforcedPin`, NOT `pin`: what the screen may show is what the socket checks.
      pin: admitted.enforcedPin,
      flavor: negotiated.hello.flavor,
      apiBase: resolved.base,
      provisionalPin: provisional,
      probed: true,
    },
  };
}

/**
 * Prefer the newest visible sign-out notice. A queued retry has its own way to end its family.
 * With no visible notice, use the newest retry, then the active or only pairing at this origin.
 */
async function previousFamily(env: PairingEnv, origin: string, owedHere: PendingSignOut[]): Promise<string | null> {
  const notices = await env.profiles.signOutNotices().catch(() => []);
  const saved = notices.reverse().find((row) => row.origin === origin && row.previousSession
    && !owedHere.some((entry) => entry.profileId === row.profileId))?.previousSession;
  if (saved) return saved;
  const newestOwed = owedHere.reduce<PendingSignOut | null>((n, e) => (n === null || e.owedSince >= n.owedSince ? e : n), null);
  let token = newestOwed?.refreshToken ?? null;
  if (token === null) {
    try {
      const active = await env.profiles.active();
      const here = (await env.profiles.list()).filter((p) => p.origin === origin && p.refreshToken !== null);
      token = (active !== null && active.origin === origin ? active.refreshToken : null)
        ?? (here.length === 1 ? here[0]!.refreshToken : null);
    } catch {
      return null;
    }
  }
  if (token === null || env.familyDigest === undefined) return null;
  const digest = await env.familyDigest(token).catch(() => null);
  return digest === null || !calendarCredential(token) ? digest : "cal." + digest;
}

/**
 * THE FAMILY A NEW PAIR AT `origin` REPLACES, after the sign-out this phone still owes there is paid: the redeem's
 * `previousSession`, and the browser approval's claim's.
 */
export async function familyReplacedAt(env: PairingEnv, origin: string): Promise<string | null> {
  const owedAt = async (): Promise<PendingSignOut[]> =>
    (await env.profiles.pendingSignOuts().catch(() => [] as PendingSignOut[])).filter((e) => e.origin === origin);
  let owedHere = await owedAt();
  if (owedHere.length > 0) {
    await drainPendingSignOuts(env, { origin });
    owedHere = await owedAt();
  }
  return previousFamily(env, origin, owedHere);
}

/**
 * END A PAIR THIS PHONE WAS HANDED AND DOES NOT KEEP — the desktop's `revokeHeldSession` order:
 * `/auth/logout` with its bearer, and on that 401 only `/auth/refresh/logout` with its refresh
 * token, never a renewal. A successful reply or the refresh door's own session refusal
 * confirms the family is over.
 * Never throws.
 */
export async function endMintedPair(
  fetchImpl: FetchLike, origin: string, pair: { accessToken: string; refreshToken: string },
): Promise<boolean> {
  try {
    const bearer = await requestSignOut(fetchImpl, origin, "/auth/logout", {
      headers: { authorization: `Bearer ${pair.accessToken}` },
    });
    if (!bearer) return false;
    if (await logoutConfirmed(bearer, false)) return true;
    if (bearer.status !== 401) return false;
    const door = await requestSignOut(fetchImpl, origin, "/auth/refresh/logout", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: pair.refreshToken }),
    });
    return door !== null && await logoutConfirmed(door, true);
  } catch {
    return false;
  }
}

/**
 * SPEND THE CODE against a door a person has just confirmed: redeem, learn the account, settle
 * any owed deletion, persist the profile (active), boot the engine. Every refusal is a sentence
 * the screen can show; none of them carries the token.
 *
 * It takes an {@link PairAdmission} rather than an origin, which is what makes the confirmation
 * structural: there is no way to reach this function from a scanned string alone.
 */
async function pairWithServer(
  env: PairingEnv,
  /**
   * `handoff`: the code is the sibling app's single-use handoff, spent with the verifier of the challenge this app
   * made for it (`grant: "app-handoff"`); the phone's kind is always declared and never retried without.
   */
  input: { admission: PairAdmission; token: string; handoff?: { verifier: string } },
  /** Which surface the session is for: the screens' boots the engine here, the shell's never does. */
  to: "screens" | "shell",
): Promise<PairOutcome | ShellOutcome> {
  const fetchImpl = pairingFetch(env);
  const { origin, pin } = input.admission;
  const token = input.token.trim();
  /**
   * A REFUSED PAIRING GIVES THE LEASE BACK — the probe installed this key only so it could dial,
   * and a redeem that ends in a sentence stored no profile, so nothing owns it. Past
   * `profiles.add` the row owns the key and this stops being used: a boot that fails must not
   * un-pin a pairing the keystore now holds.
   */
  const refusedRedeem = (reason: Refusal): { kind: "refused"; reason: Refusal } => {
    discardAdmission(input.admission);
    return { kind: "refused", reason };
  };
  if (token === "") return refusedRedeem(refuse("pairEmptyToken"));

  /* A SIGN-OUT THIS PHONE STILL OWES THIS ORIGIN goes first, under its own pin (the admission's is
     re-installed just below), and the family this phone held here is named in the redeem
     (`previousSession`) so the server ends it with the mint. A visible sign-out notice takes precedence
     over a retry that can still be delivered on its own. */
  const previousSession = await familyReplacedAt(env, origin);

  /**
   * THE ADMISSION'S PIN IS RE-INSTALLED HERE, and it is not belt-and-braces.
   *
   * The registry is keyed by host and port and REPLACES. A second probe between this admission
   * being shown and this press — another scan, another paste — rewrites the entry, so the socket
   * the redeem would open could be checked against a key nobody was shown. Re-installing binds
   * the request to the admission the person actually looked at. `null` ⇒ nothing to install, which
   * is the trust store's case.
   */
  if (pin !== null && !installPin(origin, pin)) {
    return refusedRedeem(refuse("admitPinNotStored"));
  }

  // 2 — spend the token: its one appearance, in the redeem body. `kind` is this phone's own
  // declaration (the server's whitelist now carries the mobile vocabulary), omitted only when
  // the composition handed none in — the server then defaults the row to "web" as it always has.
  //
  // ONE RETRY, for one refusal: an OLDER server whose whitelist predates the mobile kinds
  // answers the declaration `validation_failed` naming "device kind" — and it refuses BEFORE
  // the burn (every version that has ever validated the field checks it ahead of consuming the
  // token; the versions before that ignore unknown body fields entirely), so the single-use
  // token is still live and the same redeem without the declaration is exactly the request that
  // server has always accepted. Honesty degrades to silence, never to a dead pairing code.
  const redeem = async (declare: boolean): Promise<Response> =>
    fetchImpl(`${origin}/pair/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input.handoff ? {
        grant: "app-handoff", token, verifier: input.handoff.verifier, kind: env.deviceKind,
      } : {
        grant: env.calendarOnly ? "calendar-pair" : "device-pair",
        token,
        ...(declare && env.deviceKind ? { kind: env.deviceKind } : {}),
        ...(previousSession !== null ? { previousSession } : {}),
      }),
    });
  type RedeemAnswer = {
    scope?: unknown;
    tokens?: { accessToken?: unknown; refreshToken?: unknown };
    error?: { code?: unknown; message?: unknown };
  };
  const parse = async (res: Response): Promise<RedeemAnswer> => {
    try {
      return (await res.json()) as RedeemAnswer;
    } catch {
      return {};
    }
  };
  let redeemed: Response;
  let answer: RedeemAnswer;
  try {
    redeemed = await redeem(true);
    answer = await parse(redeemed);
    const kindRefused =
      input.handoff === undefined &&
      env.deviceKind !== undefined &&
      redeemed.status === 400 &&
      answer.error?.code === "validation_failed" &&
      typeof answer.error?.message === "string" &&
      answer.error.message.includes("device kind");
    if (kindRefused) {
      redeemed = await redeem(false);
      answer = await parse(redeemed);
    }
  } catch {
    return refusedRedeem(refuse("pairRedeemUnreachable"));
  }
  const tokens = answer.tokens;
  if (!redeemed.ok || typeof tokens?.accessToken !== "string" || typeof tokens.refreshToken !== "string") {
    // A wrong, spent or expired token gets the remedy sentence (the desktop PairScreen's
    // exact judgment); anything else shows the server's own words.
    const message =
      answer.error?.code === "pairing_invalid" || typeof answer.error?.message !== "string"
        ? refuse("pairCodeRejected")
        : refuse("verbatimDetail", answer.error.message);
    return refusedRedeem(message);
  }

  return pairApproved(env, {
    admission: input.admission,
    approved: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken },
    scope: answer.scope,
  }, to);
}

/** Keep an unfinished browser sign-out in the same queue as any other sign-out this server hasn't heard. */
export async function revokeBrowserPair(
  env: PairingEnv, admission: Pick<PairAdmission, "origin" | "pin">, pair: MintedPair, fetchImpl: FetchLike,
): Promise<boolean> {
  const closed = await withinApprovalDeadline((signal) => endMintedPair(
    (url, init) => fetchImpl(url, { ...(init as RequestInit), credentials: "omit", redirect: "error", signal }),
    admission.origin, pair,
  )).catch(() => false);
  if (!closed) await oweSignOutTo(env.profiles, admission, pair.refreshToken);
  return closed;
}

interface BrowserAdoption {
  readonly signal: AbortSignal;
  current(): boolean;
  persisting(): void;
  readonly fetchImpl?: FetchLike;
}

/** Adopt the native session minted by either redeeming a pairing code or claiming a browser approval. */
export async function pairApproved(
  env: PairingEnv, input: { admission: PairAdmission; approved: MintedPair; scope?: unknown }, to: "screens" | "shell",
  browser?: BrowserAdoption,
): Promise<PairOutcome | ShellOutcome> {
  const { origin, pin, apiBase, flavor } = input.admission;
  const minted = input.approved;
  const fetchImpl = browser?.fetchImpl ?? pairingFetch(env);
  const refusedAdoption = (reason: Refusal): { kind: "refused"; reason: Refusal } => {
    discardAdmission(input.admission);
    return { kind: "refused", reason };
  };

  const abandoned = () => browser !== undefined && (browser.signal.aborted || !browser.current());
  const revoke = async () => {
    if (browser !== undefined) return revokeBrowserPair(env, input.admission, minted, fetchImpl);
    const closed = await endMintedPair(signOutFetch(env), origin, minted);
    if (!closed) await oweSignOutTo(env.profiles, input.admission, minted.refreshToken);
    return closed;
  };
  const cancelled = async () => {
    await revoke();
    return refusedAdoption(refuse("connectSuperseded"));
  };
  if (abandoned()) return cancelled();
  if (env.calendarOnly && (input.scope !== "calendar" ||
      !calendarCredential(minted.accessToken) || !calendarCredential(minted.refreshToken))) {
    await revoke();
    return refusedAdoption(refuse("calendarServerUnavailable"));
  }

  // Whose mailbox did this open? The server's word, or no mirror at all.
  const authHeaders = () => ({ authorization: `Bearer ${minted.accessToken}` });
  const identity = browser === undefined
    ? await resolveAccountId(fetchImpl, origin, authHeaders, apiBase, env.calendarOnly)
    : await withinApprovalDeadline((signal) => resolveAccountId(
      (url, init) => signal.aborted ? Promise.reject() : fetchImpl(url, {
        ...(init as RequestInit), credentials: "omit", redirect: "error", signal,
      }), origin, authHeaders, apiBase, env.calendarOnly,
    ), browser.signal).catch(() => null);
  if (abandoned()) return cancelled();
  if (identity === null) {
    // A door with no session read and zero rows (a fresh desktop engine) can name no account,
    // and the mirror's name, its __owner stamp and the drain-time guard all require the
    // server's word — a placeholder owner here would be a wrong default standing in for a
    // missing fact. The token above is single-use and is now spent, so the sentence says so,
    // and the session it minted is ended: nothing here will ever hold it.
    // (An identity read on the desktop-host door would let this name the account; not today.)
    await revoke();
    return refusedAdoption(env.calendarOnly && flavor === "desktop-host"
      ? refuse("calendarServerUnavailable") : refuse("pairNoAccountName"));
  }

  // 3b — an owed forget for this mirror is settled before the pairing is
  // adopted. A forget whose deletion failed leaves `{oldId, owner}` in the
  // durable queue, and a re-pair of the same (origin, account) resolves to
  // the same owner — adopting it would boot the surviving mirror and let the
  // next launch's drain delete a database the person just re-authorized. So
  // the debt is paid here: mirror deleted and read back, the pairing starts
  // from empty. If the deletion still cannot land the pairing is refused —
  // the token is already spent, so the sentence says what to do next.
  const ownerKey = mirrorOwnerKey(origin, identity.accountId);
  const owed = (await env.profiles.pendingWipes()).find((w) => w.owner === ownerKey);
  if (abandoned()) return cancelled();
  if (owed) {
    try {
      if (env.calendarOnly && owed.erased) {
        const clearErasedView = await eraseCalendarCopies(env, ownerKey, owed.id);
        await clearErasedView();
      } else if (env.calendarOnly && env.shell) {
        try {
          await payShellWipe(env.shell, ownerKey);
        } catch (err) {
          // The newly verified pairing owns the same queue and can recover it.
          if (!pendingCalendarEdits(err)) throw err;
        }
        await forgetMirror(env.engineDeps, ownerKey);
      } else {
        await forgetMirror(env.engineDeps, ownerKey);
        if (env.shell) await payShellWipe(env.shell, ownerKey);
      }
      await env.profiles.clearPendingWipe(ownerKey);
    } catch (err) {
      await revoke();
      return refusedAdoption(refuse("pairOwedDeletion", faultDetail(err)));
    }
  }

  // 4 — persist (same (origin, account) re-pairs in place), then boot over the manager.
  // The keystore write can REFUSE, and by this line the single-use token is
  // already burned and a server session already minted — so a failure here must resolve to a
  // sentence, not escape as a throw that strands the screen on "Pairing…", and the minted
  // session is revoked rather than abandoned live under nobody's control. Whether that
  // revocation LANDED decides which sentence is told; see the arm itself.
  if (abandoned()) return cancelled();
  browser?.persisting();
  let profile: ServerProfile;
  try {
    profile = await env.profiles.add({
      origin,
      flavor,
      accountId: identity.accountId,
      ...(identity.deviceLabel && { deviceLabel: identity.deviceLabel }),
      ...(identity.deviceId && { deviceId: identity.deviceId }),
      refreshToken: minted.refreshToken,
      // The pin is persisted with the credential, because it has to be re-installed on every
      // launch before the first request — a pin that lived only in this process would pair
      // perfectly and fail on the next cold start.
      pin,
      // The MEASURED base, persisted for the pin's reason: every later launch composes its drains
      // against it and must not pay for a probe to learn it. Stored even when it equals the origin
      // — recording what was measured is not the same as recording nothing, and a later build that
      // wanted to tell "measured, and it is the root" from "never measured" would have no way to.
      apiBase,
    });
  } catch (err) {
    // THE COMPENSATION IS ONLY CLAIMED IF IT LANDED: a 500 or a dead network is not "the session
    // was closed" — a take-back asserted on the strength of a request having been sent.
    const closed = await revoke();
    return refusedAdoption(
      refuse(closed ? "pairNotStoredClosed" : "pairNotStoredOpen", faultDetail(err)),
    );
  }
  /* A REDEEM IS A NEW FAMILY FOR THE SLOT, and a re-pair keeps the row id (`add`): the slot's
     manager — dead after a sign-out, or alive — is replaced by one holding the redeem's pair.
     Only after `add` resolved: a pairing that was not stored replaces nothing. */
  (env.bearers ?? processBearers).adoptRedeem(profile.id, {
    origin,
    accessToken: minted.accessToken,
    refreshToken: minted.refreshToken,
    accountId: identity.accountId,
    vault: vaultFor(env.profiles, profile),
    signOutFetchImpl: signOutFetch(env),
    ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}),
    ...(env.clientRelease ? { clientRelease: env.clientRelease } : {}),
  });
  /* THE SHELL BOOTS NO ENGINE HERE: its page builds the one client engine, and the old mirror stays shut. */
  if (to === "shell") return shellOf(await openTransport(env, profile), env);
  const connected = await buildSession(env, profile);
  if (connected.kind === "refused") return { kind: "refused", reason: connected.reason };
  return { kind: "paired", session: connected.session };
}

/** The screens' way in: the ceremony, then the session over the engine this layer boots. */
function pairForScreens(env: PairingEnv, input: { admission: PairAdmission; token: string }): Promise<PairOutcome> {
  return pairWithServer(env, input, "screens") as Promise<PairOutcome>;
}
export { pairForScreens as pairWithServer };

/**
 * THE SHELL'S TWO WAYS IN. The same ceremony and the same refusals as the screens' ({@link
 * openTransport} is the one place every session is opened), and then no engine: the shell's page
 * builds the one client engine, so a second one here would be two clients of one queue, and the old
 * mirror stays shut until it is handed across.
 */
export function pairForShell(env: PairingEnv, input: { admission: PairAdmission; token: string }): Promise<ShellOutcome> {
  return pairWithServer(env, input, "shell") as Promise<ShellOutcome>;
}

/**
 * THE SIBLING APP'S HANDOFF, SPENT: the same ceremony as a scanned code's (the admission a probe made of the link's
 * origin and pin, the same refusals, the same storing of the pairing), redeemed as the handoff's grant with the
 * verifier of this app's own challenge. Only the switch's receiving step calls it, with a verifier it holds.
 */
export function pairByHandoff(
  env: PairingEnv, input: { admission: PairAdmission; token: string; verifier: string }, to: "screens" | "shell",
): Promise<PairOutcome | ShellOutcome> {
  return pairWithServer(env, { admission: input.admission, token: input.token, handoff: { verifier: input.verifier } }, to);
}

/**
 * THE PAIRINGS THIS PHONE HOLDS LIVE: each paired row whose credential stands, and this phone's own mailbox. An app
 * holding any of them takes no handoff; their digests are what its switch provider answers the sibling from.
 */
export async function livePairings(env: Pick<PairingEnv, "profiles">): Promise<ServerProfile[]> {
  return (await env.profiles.list()).filter((p) => p.origin === LOCAL_ENGINE_ORIGIN || p.refreshToken !== null);
}

/**
 * THE SENDER'S HALF OF A HANDOFF, for a session on a paired door only (this phone's own mailbox mints nothing): one
 * rotation of its refresh token that also asks for a code bound to the sibling's challenge, answered as the pairing
 * link the code rides in (this pairing's origin and pin, the code in the fragment), or null where no code came.
 */
export function handoffMinter(
  session: { readonly profile: Pick<ServerProfile, "origin" | "pin">; readonly bearer: BearerManagerRN | null; readonly standalone: boolean },
  target: "ohmail" | "ohcal",
): ((challenge: string) => Promise<string | null>) | undefined {
  const { bearer } = session;
  if (session.standalone || bearer === null) return undefined;
  return async (challenge) => {
    const code = await bearer.renewForHandoff({ challenge, target });
    return code === null ? null : pairLink(session.profile.origin, code.token, session.profile.pin);
  };
}

export async function connectShellById(env: PairingEnv, id: string): Promise<ShellOutcome> {
  const profile = (await env.profiles.list()).find((p) => p.id === id);
  if (profile === undefined) return { kind: "refused", reason: refuse("notPairedHere") };
  return shellOf(await openTransport(env, profile), env);
}

function shellOf(opened: OpenedTransport | Exclude<ConnectOutcome, { kind: "connected" }>, env: PairingEnv): ShellOutcome {
  if (opened.kind !== "paired" && opened.kind !== "local") return opened;
  return { kind: "shell", session: shellSessionOf(opened, env.calendarOnly ? null : env.engineDeps, undefined, env.calendarOnly) };
}

/** The profile's old mirror as the shell hands it across: its door, over the engine's own probe and removal. */
function oldMirrorOf(deps: MobileEngineDeps, ownerKey: string): OldCopyDoor {
  return oldCopyDoor({
    ownerKey,
    exists: () => mirrorExists(deps, ownerKey),
    open: async () => deps.openExecutor(mirrorDbName(ownerKey)),
    forget: () => forgetMirror(deps, ownerKey),
  });
}

/**
 * Best-effort SERVER-SIDE revocation of a profile's session — what "forget this server" owes
 * beyond deleting the local row: without it the refresh family stays live on the server until
 * it ages out. Ridden through the slot's manager, or a throwaway one when this process holds
 * none: a cold manager presents the refresh token at the refresh door, which ends its family in
 * any state and renews nothing (`allDevices` stays step-up-gated server-side, so this can only end
 * ITSELF). Never throws, and ANSWERS: `false` means the server was not told. The slot is then
 * nobody's. See {@link forgetProfile}.
 */
export async function revokeProfile(env: PairingEnv, profile: ServerProfile): Promise<boolean> {
  return (await signOutProfile(env, profile)) === "told";
}

/**
 * {@link revokeProfile}, saying what became of the server's half: told, owed (kept for the next
 * connection, {@link drainPendingSignOuts}) or neither. What a forget reports on.
 */
export async function signOutProfile(env: PairingEnv, profile: ServerProfile): Promise<SignOutOutcome> {
  /**
   * A cleared token is not a completed revocation. The token is null because
   * the server refused the family (a reuse judgment, a device revoke): that
   * kills the sessions and nothing else — the push row is pruned only by
   * `AuthService.logout` or a Devices-pane revoke, neither of which ran, so
   * the registration stays live on a distributor endpoint the phone still
   * answers. Answering `true` here reported a complete forget over exactly
   * that; `ended` says the server ended it and keeps the Devices-list remedy.
   */
  if (profile.refreshToken === null) return "ended";
  const slots = env.bearers ?? processBearers;
  const bearer = slots.managerFor(profile.id, () => ({
    origin: profile.origin,
    refreshToken: profile.refreshToken,
    refreshAttempt: null,
    accountId: null,
    // A throwaway vault, used only when no manager holds the slot: the profile is being
    // forgotten, so nothing persists into it — the armed attempt included. A sign-out the server
    // was not told is the one thing kept, apart from the profile, for the next connection.
    vault: {
      save: async () => "no_row", clear: async () => "no_row", armAttempt: async () => "no_row",
      oweSignOut: (t) => oweSignOutTo(env.profiles, profile, t),
    },
    signOutFetchImpl: signOutFetch(env),
    ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}),
    ...(env.clientRelease ? { clientRelease: env.clientRelease } : {}),
  }));
  try {
    // A manager that already died holds nothing to revoke with — the same answer as a cleared row.
    if (bearer.ended()) return "ended";
    // What counts as told is `BearerManagerRN.logout`'s rule.
    const active = await env.profiles.active();
    const conflictingPin = active !== null && active.id !== profile.id && active.origin === profile.origin
      && active.pin !== profile.pin;
    const dial = !conflictingPin && (profile.pin === null
      ? !originNeedsPin(profile.origin)
      : canPin() && installPin(profile.origin, profile.pin));
    return await bearer.signOut(dial);
  } catch {
    /* unreachable server — the server-side session ages out; the phone forgot it already */
    return "untold";
  } finally {
    slots.evict(profile.id);
  }
}

/* ── forget: the take-back, and it is three stores ──────────────────────────────────────────── */

export type ForgetOutcome =
  /** The credential is gone from the keystore and the mail is gone from the device. */
  | { kind: "forgotten" }
  /**
   * Something the user was told would go is still here. `reason` is a showable sentence naming
   * WHAT remains and what happens next; the deletion stays owed in the profile index either way.
   */
  | { kind: "partial"; reason: Refusal }
  /** NOTHING WAS TOUCHED: the store says what the mailbox does not (`settings`), and nobody said remove anyway. */
  | { kind: "kept"; settings: SettingsKeptHere };

/**
 * Forget a pairing — the whole ceremony at the seam, not in the React
 * provider. It spans three stores — keystore, the mirror's SQLite, the server
 * (session + wake registration) — performed at every place the thing exists,
 * verified there, honest when it cannot be: an outcome type, never `void`.
 * Forced order: mark the wipe owed (durable intent, drained each launch by
 * {@link drainPendingWipes}); wait for the store handle to close; remove the
 * credential, reading the keystore back; revoke server-side, awaited (hosted
 * `logout` prunes the device's push row); delete the mail, read back ({@link forgetMirror}).
 */
type ForgetProfileOptions = {
  closed?: Promise<void>;
  beforeForget?: () => Promise<void>;
  revoke?: (() => Promise<boolean | SignOutOutcome>) | null;
  settingsKept?: SettingsKeptHere | null;
  anyway?: boolean;
  erased?: boolean;
};

const pendingCalendarEdits = (err: unknown): boolean =>
  err instanceof StoreFault && err.code === "calendar_queue_pending";

export async function forgetProfile(
  env: PairingEnv,
  profileId: string,
  /**
   * `revoke` answers `true` (told), `false` (not told), or what became of the sign-out. `settingsKept`: what
   * the removal's hand-back left only in this phone's store (`endStandaloneForRemoval`); `anyway` is the
   * person's answer to it. `erased`: the account was erased, so its own keystore rows go too (`account-rows.ts`).
   */
  opts: ForgetProfileOptions = {},
): Promise<ForgetOutcome> {
  /* ── THE STORE STAYS WHILE IT SAYS WHAT THE MAILBOX DOES NOT ─────────────────────────────────
     The hand-back's own write is the one that finds a full mailbox, so this is read after it and
     before anything here: the credential, the mirror and the engine's store all stay. */
  const kept = opts.settingsKept ?? null;
  if (kept !== null && opts.anyway !== true) {
    await (opts.closed ?? Promise.resolve()).catch(() => undefined);
    return { kind: "kept", settings: kept };
  }
  const row = (await env.profiles.list()).find((p) => p.id === profileId) ?? null;
  /**
   * A second forget of a row the first already removed is not automatically
   * done. Two taps before the row re-renders both reach here: the first
   * writes the debt, removes the credential and may return `partial` with the
   * mail still on the phone; the second then found no row and returned
   * `forgotten` — an unearned success that replaced the honest warning and,
   * on the last pairing, sent the screen to Welcome over a mirror still
   * there. A missing row is not the end of the question: the durable queue is
   * asked whether this profile still owes a forget, and that debt is finished.
   */
  const owner = row === null ? null : mirrorOwnerKey(row.origin, row.accountId);
  const owed = (row === null || env.calendarOnly)
    ? (await env.profiles.pendingWipes()).find((w) => owner === null ? w.id === profileId : w.owner === owner)
    : undefined;
  const ownerKey = owner ?? owed?.owner ?? null;
  const erased = opts.erased === true || owed?.erased === true;
  let release: (() => Promise<void>) | undefined;
  if (env.calendarOnly && ownerKey !== null && !erased) {
    try {
      if (!env.shell) return { kind: "partial", reason: refuse("calendarQueueUnknown") };
      release = await fenceCalendarWipe(env.shell, ownerKey);
    } catch (err) {
      return { kind: "partial", reason: pendingCalendarEdits(err)
        ? refuse("calendarQueuePending") : refuse("calendarQueueUnknown") };
    }
  }
  try {
    await opts.beforeForget?.();
    return await finishProfileForget(env, profileId, row, ownerKey, { ...opts, erased });
  } finally {
    await release?.();
  }
}

async function eraseCalendarCopies(
  env: PairingEnv, ownerKey: string, profileId: string, closed?: Promise<void>,
): Promise<() => Promise<void>> {
  const [shell, mirror, projection] = await Promise.allSettled([
    eraseShellKeeper(env.shell, ownerKey),
    Promise.resolve(closed).then(() => forgetMirror(env.engineDeps, ownerKey)),
    profileId === "" ? undefined : env.calendar?.revoke(profileId),
  ]);
  if (shell.status === "rejected") throw shell.reason;
  if (mirror.status === "rejected") throw mirror.reason;
  if (projection.status === "rejected" || projection.value === false) {
    throw new StoreFault("shell_view_not_cleared", "the native calendar copy is still on the phone");
  }
  return shell.value;
}

/** At launch, an unreadable keeper or WebView must not hold up deletion of a confirmed account's local copies. */
export async function erasePendingCalendarCopies(env: PairingEnv): Promise<boolean> {
  if (!env.calendarOnly) return false;
  const erased = (await env.profiles.pendingWipes()).filter((owed) => owed.erased);
  for (const owed of erased) {
    await eraseCalendarCopies(env, owed.owner, owed.id).catch(() => undefined);
  }
  return erased.length > 0;
}

async function finishProfileForget(
  env: PairingEnv, profileId: string, row: ServerProfile | null, ownerKey: string | null, opts: ForgetProfileOptions,
): Promise<ForgetOutcome> {
  forgetAccessFeed(profileId);
  if (ownerKey !== null && profileId !== "" && env.calendar?.fenceWidgets) {
    // Close publication immediately. The durable removal still has to run if storage is unavailable.
    await env.calendar.fenceWidgets(profileId).catch(() => false);
  }
  // The intent names BOTH stores. An owner key alone made this crash boundary RESURRECT the
  // pairing: a kill here left the profile standing and still active, and the next launch
  // deleted the mirror, cleared the debt, then reconnected and drained the mailbox back.
  if (ownerKey !== null) {
    try {
      await env.profiles.markPendingWipe(profileId, ownerKey, opts.erased === true);
    } catch (err) {
      // NOTHING HAS BEEN TOUCHED YET, and that is why this refusal is safe: the queue is full
      // of forgets whose mail could not be deleted, and recording one more would mean evicting
      // one — stranding a mirror whose only remaining name is the entry being dropped. So the
      // forget does not start. The credential stays, which is the recoverable state.
      return {
        kind: "partial",
        reason: refuse("forgetCannotStart", faultDetail(err)),
      };
    }
  }

  if (opts.erased === true && ownerKey !== null) {
    try {
      await env.profiles.forgetRows(accountRows(ownerKey));
    } catch {
      /* best-effort: a leftover preference holds no mail and opens nothing, so the Forget is not partial */
    }
  }

  const erasure = env.calendarOnly && opts.erased && ownerKey !== null
    ? await eraseCalendarCopies(env, ownerKey, profileId, opts.closed).then(
      (clear) => ({ clear }), (error: unknown) => ({ error }),
    ) : null;
  // Other removals require native to revoke the pairing before changing its stores.
  if (erasure === null && env.calendarOnly && env.calendar && !await env.calendar.revoke(profileId).catch(() => false)) {
    return { kind: "partial", reason: refuse("calendarCopyRemains") };
  }

  // The server half is awaited and its answer shapes the result: the logout both revokes the
  // session and (hosted) takes the device's wake registration down, and reporting a forget over a
  // logout that never landed would leave both alive unsaid. A server out of reach is OWED the
  // sign-out: the manager keeps the refresh token apart from the profile (the only thing the
  // refresh door's sign-out accepts, never presented for a renewal) and the next connection sends
  // it ({@link drainPendingSignOuts}). That is a second durable home for the secret the forget
  // removes. The notice has a separate lifetime and keeps the Devices remedy available if the
  // retry credential cannot be kept.
  /* NOBODY TO TELL ON THE STANDALONE DOOR, and `revokeProfile` would say the opposite. It answers
     `false` for a credential-less row — right for a pairing whose token a server judged, and a
     false negative here: the session this row names was minted by the engine in this process and
     ends with it. Reported as "the server was not told", a forget of the phone's own mailbox would
     show the Devices-list remedy for a server that does not exist. */
  const localOnly = (row?.origin ?? "") === LOCAL_ENGINE_ORIGIN
    || (ownerKey ?? "").startsWith(`${LOCAL_ENGINE_ORIGIN}::`);
  if (row !== null && !localOnly && !opts.erased) {
    try {
      await rememberSignOut(env, row);
    } catch (err) {
      return { kind: "partial", reason: refuse("forgetKeystoreRefused", faultDetail(err)) };
    }
  }
  const asOutcome = (v: boolean | SignOutOutcome): SignOutOutcome => (v === true ? "told" : v === false ? "untold" : v);
  const said: SignOutOutcome = localOnly || opts.erased ? "told"
    : opts.revoke ? asOutcome(await opts.revoke().catch(() => false))
    : row !== null ? await signOutProfile(env, row)
    : "told";
  const told = said === "told";
  if (told) await env.profiles.clearSignOutNotice(profileId).catch(() => undefined);
  const notTold = (): Refusal =>
    said === "owed" ? refuse("forgetServerOwed") : said === "ended" ? refuse("forgetServerEnded") : NOT_TOLD();
  // The slot's manager has presented its logout (or never existed): nobody holds this slot now.
  (env.bearers ?? processBearers).evict(profileId);

  /* ── THE MAILBOX ON THIS PHONE HAS A FOURTH STORE, AND IT IS THE AUTHORITY ────────────────
   *
   * A pairing's forget spans three stores; a standalone install adds the engine's own —
   * `ohmail-engine.db`, holding the account the next bootstrap reuses, the mailbox row, the mail
   * and the sealed password. None of it was in this ceremony, so "Stop and remove" left it all.
   *
   * ORDER: record, key, store, identity. The record is durable and goes FIRST so a kill below is
   * finished by the engine's bootstrap; the identity row goes last, because while it stands the
   * launch refuses it and the person can press remove again. A failure here is a PARTIAL
   * take-back: nothing below runs, and the sentence says the mail is still on the phone. */
  /* NO KEEP-OR-ERASE CHOICE ON THIS PHONE: here the removal already erases ohmail's copy — the
     engine's store goes below — and a paired phone cannot ask a server to erase one, because its
     bearer carries no second factor and that removal is step-up gated. The note says where it lives. */
  if (localOnly && env.standalone) {
    try {
      /* The ACCOUNT ID, which is the identity the bootstrap would otherwise reuse — never the
         address. A durable note of which mailbox somebody had is what a removal exists to end.
         Read off the OWNER KEY, not the row: a second press on a row the first already removed
         arrives here with the row gone and the owed entry standing, and an empty value would
         write a record `engineRemoval()` reads as no record at all — the belt disarmed on the
         one path that needs it most. `localOnly` is only true where the key is one of ours. */
      await env.profiles.markEngineRemoval((ownerKey ?? "").slice(`${LOCAL_ENGINE_ORIGIN}::`.length));
    } catch (err) {
      /* NOTHING HAS BEEN TOUCHED YET — `forgetCannotStart`'s argument exactly, one store over. */
      return { kind: "partial", reason: refuse("forgetCannotStart", faultDetail(err)) };
    }
    try {
      await env.standalone.removeEngine();
    } catch (err) {
      return { kind: "partial", reason: refuse("forgetEngineRemains", faultDetail(err)) };
    }
  }

  // ── AND IT RUNS BEFORE THE CREDENTIAL IS DESTROYED, WHICH IS THE ORDER THAT SURVIVES A KILL ──
  //
  // This used to remove the keystore row first. A kill in the window that opened — after the
  // credential was gone and before the logout landed — stranded the server session and its push
  // row PERMANENTLY: the launch drain finds the profile already absent, so it has no token to
  // revoke with, and it clears the debt on the local halves alone. Revoking first means a kill
  // before it leaves the profile standing and OWED, which the launch drain can still spend (see
  // {@link drainPendingWipes}) — and the profile is non-bootable meanwhile, because
  // `buildSession` refuses anything the queue names.
  try {
    await env.profiles.remove(profileId);
    // THE TLS PIN GOES WITH THE CREDENTIAL. Best-effort and deliberately un-awaited-for-verdict:
    // a leftover pin can only ever NARROW what this phone accepts (it names one key for one
    // host), so it cannot be a residue that opens anything, and holding the forget open over it
    // would be a take-back refused for a reason nobody could act on.
    if (row !== null) unpin(row.origin);
    /**
     * The wake registration goes too — per-pairing now. Step 4's `logout` prunes
     * the server's `push_subscriptions` row, but the distributor end is the
     * phone's and no server can reach it: forgetting one of two pairings would
     * leave an instance registered for an account this phone can no longer open.
     * `wake.tsx` sweeps only when the last pairing goes (the distributor choice
     * is app-wide) and `forgetWake` is reached only by turning wakes off — neither
     * is this path. Best-effort for the pin's reason: an endpoint nothing POSTs to
     * opens nothing, and a forget must not fail in somebody's face over it.
     */
    if (env.distributor) {
      await env.distributor.unregister(profileId).catch(() => undefined);
    }
  } catch (err) {
    return {
      kind: "partial",
      reason: refuse("forgetKeystoreRefused", faultDetail(err)),
    };
  }

  if (ownerKey === null) return told ? { kind: "forgotten" } : { kind: "partial", reason: notTold() };
  try {
    if (erasure !== null) {
      if ("error" in erasure) throw erasure.error;
      await erasure.clear();
    } else {
      await (opts.closed ?? Promise.resolve());
      await forgetMirror(env.engineDeps, ownerKey);
      if (env.shell) await payShellWipe(env.shell, ownerKey, env.calendarOnly === true);
    }
    if (!env.calendarOnly && env.calendar && !await env.calendar.revoke(profileId).catch(() => false)) {
      return { kind: "partial", reason: refuse("calendarCopyRemains") };
    }
    // INSIDE the try, because its read-back can refuse. A debt that survives being cleared is
    // collected by a later launch against whatever mirror that owner key names THEN — which,
    // after a re-pair, is the mailbox the person just re-authorized. Reporting a completed
    // forget over a debt that is still recorded would arm exactly that.
    await env.profiles.clearPendingWipe(ownerKey);
    /* AND THE REMOVAL RECORD LAST OF ALL, once every store has read back empty. Its own read-back
       is in the store: a record that survived being cleared would make the engine's bootstrap
       refuse the NEXT mailbox the person opens, for ever. */
    if (localOnly && env.standalone) await env.profiles.clearEngineRemoval();
  } catch (err) {
    // HONEST. The pairing and its credential are gone — that half is done, and it is the half
    // that could still open the mailbox — but the mail is still here and the wipe is still owed.
    return {
      kind: "partial",
      reason: refuse("forgetMailRemains", faultDetail(err)),
    };
  }
  return told ? { kind: "forgotten" } : { kind: "partial", reason: notTold() };
}

/** See {@link forgetProfile}: everything local is gone; the server was not told. A GETTER over
 *  the deck rather than a captured string — this module is imported at the top of the graph, long
 *  before a language is resolved, and a constant would freeze the sentence in English. */
const NOT_TOLD = (): Refusal => refuse("forgetServerUnreachable");

/**
 * Finish the forgets that did not finish — run once at launch, before any
 * profile is read. The credential goes first here too: an owed entry means
 * Forget was pressed and the process died before the keystore row went, and
 * deleting only the mirror would leave an active profile whose next launch
 * reconnects and drains the whole mailbox back onto the phone. So the row is
 * removed first, then the mirror deleted and read back. A refusal keeps the
 * debt — the entry stays and the next launch retries; that is why the intent
 * is durable. Answers the mirror keys whose mail remains, for the caller's log.
 */
export async function drainPendingWipes(env: PairingEnv): Promise<string[]> {
  const stillOwed: string[] = [];
  const rows = await env.profiles.list();
  for (const owed of await env.profiles.pendingWipes()) {
    const stillHere = owed.id === "" ? undefined : rows.find((p) => p.id === owed.id);
    const calendarErasure = env.calendarOnly && owed.erased;
    let release: (() => Promise<void>) | undefined;
    try {
      if (env.calendarOnly && !owed.erased) {
        if (!env.shell) {
          stillOwed.push(owed.owner);
          continue;
        }
        try {
          release = await fenceCalendarWipe(env.shell, owed.owner);
        } catch (err) {
          if (!pendingCalendarEdits(err) || !stillHere) throw err;
          // An older build recorded the debt without checking the queue. Reopen the pairing to sync.
          await env.profiles.clearPendingWipe(owed.owner);
          continue;
        }
      }
      const clearErasedView = calendarErasure ? await eraseCalendarCopies(env, owed.owner, owed.id) : undefined;
      if (!calendarErasure && env.calendarOnly && owed.id !== "" && env.calendar && !await env.calendar.revoke(owed.id)) {
        stillOwed.push(owed.owner);
        continue;
      }
      // THE SERVER HALF FIRST, while the credential to do it with still exists. A debt whose
      // profile row survives is a forget that died before its logout, and this is the only
      // moment anything can still spend that token — after the removal below there is nothing
      // left to revoke with, for ever. Best-effort: an unreachable server must not hold the
      // local deletion hostage. An unconfirmed sign-out is kept separately for retry.
      if (owed.erased) {
        await env.profiles.forgetRows(accountRows(owed.owner)).catch(() => undefined);
      } else if (stillHere && stillHere.origin !== LOCAL_ENGINE_ORIGIN) {
        await rememberSignOut(env, stillHere);
        const result = await signOutProfile(env, stillHere);
        if (result === "told") await env.profiles.clearSignOutNotice(stillHere.id);
      }
      // Idempotent: `remove` on a row that is already gone touches nothing and its read-back
      // passes, so a debt whose credential half landed before the kill costs one no-op.
      if (owed.id !== "") await env.profiles.remove(owed.id);
      if (clearErasedView) {
        await clearErasedView();
      } else {
        await forgetMirror(env.engineDeps, owed.owner);
        if (env.shell) await payShellWipe(env.shell, owed.owner, env.calendarOnly === true);
      }
      if (!env.calendarOnly && owed.id !== "" && env.calendar && !await env.calendar.revoke(owed.id)) {
        stillOwed.push(owed.owner);
        continue;
      }
      // Its read-back can refuse, and a debt that survives being cleared stays owed rather than
      // being reported paid — the next launch tries again.
      await env.profiles.clearPendingWipe(owed.owner);
    } catch {
      stillOwed.push(owed.owner);
    } finally {
      await release?.();
    }
  }
  return stillOwed;
}

/** How long, in all, a launch waits on the sign-outs only a launch may send. */
const LAUNCH_SIGN_OUT_MS = 2_000;

/** One drain at a time: each juggles a pin for the origin it dials. */
let signOutDrain: Promise<unknown> = Promise.resolve();

/**
 * SEND THE SIGN-OUTS THIS PHONE OWES — at launch after {@link drainPendingWipes}, when the network
 * comes back, and before a pairing with the origin (`origin`). Each goes to `/auth/refresh/logout`
 * (never a renewal) with the pairing's own pin installed for the dial, and is forgotten on a 2xx,
 * the door's own refusal, or a server without the door (404, 405: a debt is never renewed); kept on
 * anything else, and dropped unsent after thirty days. `atLaunch: false` (the network coming back,
 * and the drain behind a launch) never installs a pin over a live pairing's different one at that
 * origin. `atLaunch: true` sends only those, before any session holds the origin, and answers within
 * {@link LAUNCH_SIGN_OUT_MS} whatever the network does, a drain still running ahead included: a
 * server that does not answer never holds the mail back. Answers how many are still owed. Never throws.
 */
export function drainPendingSignOuts(
  env: PairingEnv, opts: { origin?: string; atLaunch?: boolean } = {},
): Promise<number> {
  const until = opts.atLaunch === true ? Date.now() + LAUNCH_SIGN_OUT_MS : null;
  let began = false;
  const now = (): Promise<number> => { began = true; return drainSignOutsNow(env, opts, until); };
  const run = signOutDrain.then(now, now);
  signOutDrain = run.catch(() => undefined);
  if (until === null) return run;
  // Past `until` this drain dials nothing, so the launch need not wait for one ahead of it to end.
  const owedNow = (): Promise<number> => env.profiles.pendingSignOuts().then((l) => l.length, () => 0);
  return new Promise<number>((resolve) => {
    const timer = setTimeout(() => { if (!began) resolve(owedNow()); }, LAUNCH_SIGN_OUT_MS);
    void run.then(resolve, () => resolve(owedNow())).finally(() => clearTimeout(timer));
  });
}

async function drainSignOutsNow(
  env: PairingEnv, opts: { origin?: string; atLaunch?: boolean }, until: number | null,
): Promise<number> {
  const fetchImpl = signOutFetch(env);
  let owed: PendingSignOut[];
  let live: ServerProfile[];
  try {
    owed = await env.profiles.pendingSignOuts();
    live = (await env.profiles.list()).filter((p) => p.refreshToken !== null);
  } catch {
    return 0;
  }
  let left = 0;
  for (const entry of owed) {
    if (opts.origin !== undefined && entry.origin !== opts.origin) { left += 1; continue; }
    const livePin = live.find((p) => p.origin === entry.origin && p.pin !== null)?.pin ?? null;
    const swapsPin = entry.pin !== null && livePin !== null && livePin !== entry.pin;
    // A launch sends only what swaps a live pairing's key in; any other drain never does.
    const notNow = opts.atLaunch === true ? !swapsPin : opts.atLaunch === false && swapsPin;
    const dialMs = until === null ? SIGN_OUT_DIAL_MS : Math.min(SIGN_OUT_DIAL_MS, until - Date.now());
    if (notNow || dialMs <= 0 || (entry.pin === null && originNeedsPin(entry.origin))) {
      left += 1;
      continue;
    }
    if (entry.pin !== null && (!canPin() || !installPin(entry.origin, entry.pin))) { left += 1; continue; }
    const settled = (await dialSignOut(fetchImpl, entry, dialMs)) === true;
    // The registry holds what it held before this dial: the live pairing's key, or none.
    if (entry.pin !== null && livePin !== entry.pin) {
      if (livePin !== null) installPin(entry.origin, livePin);
      else unpin(entry.origin);
    }
    if (settled) {
      const cleared = await (async () => {
        if (entry.profileId) await env.profiles.clearSignOutNotice(entry.profileId);
        await env.profiles.clearPendingSignOut(entry.id);
      })().then(() => true, () => false);
      if (!cleared) left += 1;
    } else {
      left += 1;
    }
  }
  return left;
}

/** How long one owed sign-out may take; the next chance retries it. */
const SIGN_OUT_DIAL_MS = 8_000;

/** Whether the refresh door's sign-out for `refreshToken` settles the debt; `null` when nothing answered within `ms`. */
async function dialSignOut(
  fetchImpl: FetchLike, { origin, refreshToken }: PendingSignOut, ms: number,
): Promise<boolean | null> {
  const abort = typeof AbortController === "function" ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => { abort?.abort(); resolve(null); }, ms);
  });
  // The answer's body is read inside the bound too: a launch may be waiting on it.
  const answered = (async () => {
    const res = await requestSignOut(fetchImpl, origin, "/auth/refresh/logout", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      ...(abort ? { signal: abort.signal } : {}),
    });
    return res !== null && await logoutConfirmed(res, true);
  })().catch(() => null);
  try {
    return await Promise.race([answered, expired]);
  } finally {
    clearTimeout(timer);
  }
}


/**
 * Pay the owed wake-row deletions — run at launch, beside
 * {@link drainPendingWipes}. A profile switch or a superseded registration
 * used to fire the delete and discard id and verdict, so a refusal left a row
 * nothing could name again, waking a phone for an account it no longer syncs.
 * Ridden through a manager on the profile's own vault (unlike
 * {@link revokeProfile} — load-bearing): the first attempt 401s, recovery
 * spends the stored refresh token, and the rotation must be kept because this
 * launch boots that same profile. A gone or refused entry is dropped. Never throws.
 */
export async function drainPendingWakeDrops(env: PairingEnv): Promise<string[]> {
  const stillOwed: string[] = [];
  /**
   * THE SLOT'S OWN MANAGER, for every debt of it — the registry's, which the session this launch
   * boots then uses too. A manager per debt was the collision: the first rotates, the second
   * presents the consumed token, and the reuse signal revoked a good pairing during launch. A
   * slot whose manager already died is the null arm, like a row with no token: the debt is
   * dropped, never retried on a dead credential.
   */
  const slots = env.bearers ?? processBearers;
  const managerFor = async (
    profileId: string,
  ): Promise<{ bearer: BearerManagerRN; profile: ServerProfile } | null> => {
    const profile = (await env.profiles.list()).find((p) => p.id === profileId);
    if (profile === undefined || profile.refreshToken === null) return null;
    const bearer = slots.managerFor(profile.id, () => ({
      origin: profile.origin,
      refreshToken: profile.refreshToken,
      accountId: profile.accountId,
      /* The attempt this phone may still owe an answer for — a launch that pays these debts is
         exactly where a rotation killed mid-flight comes back, and the retry has to be the same
         attempt or the server reads it as a replay. */
      refreshAttempt: profile.refreshAttempt,
      /**
       * The profile's real vault — a throwaway one here killed pairings.
       * `revokeProfile` uses a throwaway correctly: the profile it spends is
       * being forgotten. This drain is the opposite case — the profile is
       * about to be booted by the same launch. A cold manager 401s, recovery
       * spends the stored refresh token, the server rotates it; discarding
       * the replacement leaves a consumed token in the keystore, and
       * presenting a consumed token is the reuse signal that revokes the
       * family — paying a "stop waking me" debt would end a good pairing.
       */
      vault: vaultFor(env.profiles, profile),
      signOutFetchImpl: signOutFetch(env),
      ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}),
      ...(env.clientRelease ? { clientRelease: env.clientRelease } : {}),
    }));
    return bearer.paired() ? { bearer, profile } : null;
  };

  for (const owed of await env.profiles.pendingWakeDrops()) {
    const held = await managerFor(owed.profileId);
    if (held === null) {
      await env.profiles.clearPendingWakeDrop(owed.subscriptionId);
      continue;
    }
    const { bearer, profile } = held;
    const dropped = await dropWakeRow(
      /* `fetch` beside the manager, because that is the member `dropWakeRow` reads now. A cast
         through `unknown` compiles either way, so the omission would have been a runtime throw on
         the launch path that pays these debts. */
      { profile, bearer, fetch: bearer.fetch } as unknown as ConnectedSession,
      owed.subscriptionId,
    );
    if (dropped.ok) await env.profiles.clearPendingWakeDrop(owed.subscriptionId);
    else stillOwed.push(owed.subscriptionId);
  }
  return stillOwed;
}

/**
 * Boot a STORED profile — app launch and profile switch. No token is spent here. The
 * null-credential refusal lives in {@link buildSession}, the one place every session is
 * built, so this is a plain delegation.
 */
export async function connectProfile(env: PairingEnv, profile: ServerProfile): Promise<ConnectOutcome> {
  return buildSession(env, profile);
}

/**
 * {@link connectProfile}, keyed by id — the form every SCREEN must use. A profile object held
 * in React state goes stale the moment a rotation lands (its `refreshToken` is the CONSUMED
 * one, and presenting it is the reuse signal that revokes the family), so the row is re-read
 * from the keystore at the last moment and the held copy never reaches a wire.
 */
export async function connectProfileById(env: PairingEnv, id: string): Promise<ConnectOutcome> {
  const profile = (await env.profiles.list()).find((p) => p.id === id);
  if (profile === undefined) {
    return { kind: "refused", reason: refuse("notPairedHere") };
  }
  return connectProfile(env, profile);
}

/**
 * A profile's transport, opened and not yet booted: everything a session is built from before an
 * engine exists. The paired door hands over its manager, the transport every authenticated request
 * rides and the measured base; the standalone door hands over the engine's own door.
 */
export type OpenedTransport =
  | {
    kind: "paired";
    profile: ServerProfile;
    bearer: BearerManagerRN;
    fetch: FetchLike;
    apiBase: string | null;
  }
  | { kind: "local"; profile: ServerProfile; door: LocalEngineDoor };

/** Each paired session owns the verdicts heard on its authenticated transport. */
function pairedTransport(opened: Extract<OpenedTransport, { kind: "paired" }>, lifetime?: AbortSignal): FetchLike {
  const { origin } = opened.profile;
  const current = () => accessSessionIsCurrent(lifetime);
  return withUpdateAnswer(withAccessLock(opened.fetch, (url) => current() && sameOrigin(url, origin)), origin, current);
}

/**
 * THE SHELL'S SESSION: a profile's transport opened and no engine booted on this side. The shell's
 * page builds the session's one client engine; this side keeps what a web view must never hold: the
 * credential and its rotation, the pin, the base, and on a phone that organizes its own mailbox the
 * engine's door. No old screen can reach one: the connection layer holds it in its own state.
 */
export interface ShellSession {
  readonly profile: ServerProfile;
  /** The rotating credential on a paired door; null on this phone's own mailbox. */
  readonly bearer: BearerManagerRN | null;
  /** Every request this session makes, stamped here: the manager's transport, or the engine's door. */
  readonly fetch: FetchLike;
  /** A request the page named, by its root-relative path: composed against this session's base. */
  send(pathAndQuery: string, init: RequestInit): Promise<Response>;
  readonly ownerKey: string;
  readonly standalone: boolean;
  /** Verify the current credential's account over native's transport. */
  verifyIdentity(): Promise<IdentityVerdict | { kind: "calendarUnavailable" }>;
  /** The account this session may serve to the page. Null until positively bound. */
  boundAccount(): string | null;
  /**
   * A paired door's credential, checked: waits for a check that runs, as at the start, where the page opens before the
   * server has answered. Once this session was bound, a renewal unbinds it until its account is asked again. Asks (one
   * check at a time) and answers the bound account, or null.
   */
  rebind?(): Promise<string | null>;
  /** Ends synchronously when native leaves this session. */
  readonly lifetime: AbortSignal;
  /** Retire the page's binding, including any probe still in flight. */
  leave(): void;
  /** The screens' old copy of this mailbox, handed to the page once (`shell/old-copy.ts`); null with no engine deps. */
  readonly oldCopy: OldCopyDoor | null;
}

/** How long reads answer at once after a check of a renewed sign-in could not confirm it, before one asks again. */
export const REBIND_SPACING_MS = 5_000;

export function shellSessionOf(
  opened: OpenedTransport,
  deps: MobileEngineDeps | null = null,
  deadlineMs = IDENTITY_PROBE_DEADLINE_MS,
  calendarOnly = false,
): ShellSession {
  const { profile } = opened;
  const { accountId } = profile;
  const lifetime = new AbortController();
  const leave = () => lifetime.abort();
  if (opened.kind === "local") {
    // A send pressed with no network waits in the page's outbox for it (`engine/send-waits.ts`).
    const fetch = heldWhileOffline(localEngineTransport(opened.door).fetch, networkNow) as FetchLike;
    const ownerKey = mirrorOwnerKey(LOCAL_ENGINE_ORIGIN, profile.accountId);
    return {
      profile,
      bearer: null,
      fetch,
      send: (pathAndQuery, init) => fetch(`${LOCAL_ENGINE_ORIGIN}${pathAndQuery}`, init),
      ownerKey,
      oldCopy: deps === null ? null : oldMirrorOf(deps, ownerKey),
      standalone: true,
      // The engine in this app minted the bearer and serves one account: there is nothing to ask.
      verifyIdentity: async () => ({ kind: "unverified" }),
      boundAccount: () => lifetime.signal.aborted ? null : accountId,
      lifetime: lifetime.signal,
      leave,
    };
  }
  const { bearer } = opened;
  const fetch = pairedTransport(opened, lifetime.signal);
  const base = apiBaseOf(profile.origin, opened.apiBase);
  const ownerKey = mirrorOwnerKey(profile.origin, profile.accountId);
  let verified: number | null = null;
  let wasBound = false;
  /** A renewal that answered for another account: said again to whoever asks after the session left. */
  let mismatched: ShellIdentity | null = null;
  /** When the last check after a renewal could not confirm it: reads wait a moment before asking again. */
  let recheckFailedAt: number | null = null;
  type ShellIdentity = Awaited<ReturnType<ShellSession["verifyIdentity"]>>;
  let checking: Promise<ShellIdentity> | null = null;
  const authorized = (generation: number | null) =>
    !lifetime.signal.aborted && generation !== null && generation === verified;
  function verifyIdentity(): Promise<ShellIdentity> {
    if (lifetime.signal.aborted) return Promise.resolve(mismatched ?? { kind: "unverified" });
    if (checking !== null) return checking;
    let stamped: number | null = null;
    let calendarUnavailable = false;
    const probe = (url: string, init?: RequestInit) => fetch(url, {
      ...init, credentials: "omit",
      [CREDENTIAL_PROBE]: true,
      [CREDENTIAL_CHECK]: (generation: number | null) => {
        stamped = generation;
        return !lifetime.signal.aborted && init?.signal?.aborted !== true;
      },
    });
    const authHeaders = () => bearer.headers();
    const desktopAccount = profile.flavor === "desktop-host"
      ? () => calendarOnly
        ? resolveCalendarAccount(probe, base, authHeaders).then((answer) => {
          calendarUnavailable = answer.unavailable === true;
          return answer.accountId;
        })
        : resolveAccountFromRows(probe, base, authHeaders, accountId)
      : undefined;
    checking = identityProbe(probe, profile.origin, authHeaders, accountId, deadlineMs, desktopAccount, lifetime.signal)
      .then((identity): ShellIdentity => {
        if (lifetime.signal.aborted || stamped === null || stamped !== bearer.credentialGeneration()) {
          return { kind: "unverified" };
        }
        if (identity.kind === "mismatch") {
          mismatched = { kind: "mismatch", reason: refuse("bootAccountMismatch", identity.serverSays, accountId) };
          leave();
          return mismatched;
        }
        verified = identity.kind === "verified" ? stamped : null;
        if (verified !== null) wasBound = true;
        return { kind: calendarUnavailable ? "calendarUnavailable" : identity.kind };
      })
      .finally(() => { checking = null; });
    return checking;
  }
  return {
    profile,
    bearer,
    fetch,
    send: (pathAndQuery, init) => fetch(`${base}${pathAndQuery}`, { ...init, [CREDENTIAL_CHECK]: authorized }),
    ownerKey,
    oldCopy: deps === null ? null : oldMirrorOf(deps, ownerKey),
    standalone: false,
    verifyIdentity,
    boundAccount: () => authorized(bearer.credentialGeneration()) ? accountId : null,
    rebind: async () => {
      const spaced = recheckFailedAt === null || Date.now() - recheckFailedAt >= REBIND_SPACING_MS;
      // A check that runs, the first one too, is waited for: it ends by its own deadline.
      if (!authorized(bearer.credentialGeneration()) && (checking !== null || (wasBound && spaced))) {
        await verifyIdentity();
        recheckFailedAt = authorized(bearer.credentialGeneration()) ? null : Date.now();
      }
      return authorized(bearer.credentialGeneration()) ? accountId : null;
    },
    lifetime: lifetime.signal,
    leave,
  };
}

/**
 * The engine composition, fed through the manager's two seams instead of a hand-typed static
 * header — the same shape the desktop's host client uses. The manager is the slot's (the
 * registry's): a pairing's redeem put its pair there, a cold launch builds one with no access
 * token, and the first 401 buys one through the rotation — the machine `bearer.test.ts` pins.
 */
async function buildSession(
  env: PairingEnv,
  profile: ServerProfile,
): Promise<ConnectOutcome> {
  const opened = await openTransport(env, profile);
  if (opened.kind === "local") return buildLocalSession(env, opened.profile, opened.door);
  if (opened.kind !== "paired") return opened;
  const { bearer, apiBase } = opened;
  const paired = pairedTransport(opened);
  const boot = await bootEngine(env.engineDeps, {
    origin: profile.origin,
    // WHERE THIS SERVER'S `/sync` FAMILY ANSWERS — measured at pairing time and stored on the
    // profile, so no launch pays for a probe and the boot still touches no wire. Absent on every
    // row written before it existed, which `bootEngine` reads as the origin: exactly what those
    // rows have always used, and right for the two doors that serve their API at their root.
    //
    // THE LOCAL, NOT `profile.apiBase`: the self-host repair above may have just measured one for a
    // row that had none, and reading the held copy would store the base and then boot without it —
    // a repair that runs, persists, and changes nothing until the launch after.
    apiBase,
    accountId: profile.accountId,
    auth: {
      headers: () => bearer.headers(), fetch: paired,
      credentialGeneration: () => bearer.credentialGeneration(),
    },
    /* Cloud's request body carries 3 MiB; a send past it stages there, and only there. */
    stageAttachments: profile.flavor === "managed",
  });
  if (boot.kind === "refused") return { kind: "refused", reason: boot.reason };
  // The boot makes NO request, but the manager is the slot's, so another holder's last request
  // (a torn-down tree's) can end it while the boot runs. That death still reaches the session:
  // `onSessionDead` tells a subscriber that arrives after the death once, on a microtask, so
  // `adopt`'s listener tears down to the same one-gesture sentence either way. A revoked cold
  // profile boots ready over its own cached mirror and dies on its first wire touch, which the
  // connection layer starts only after it subscribes. `pairing.test.ts` pins that ordering.
  return {
    kind: "connected",
    session: {
      profile,
      bearer,
      /* THE MANAGER'S OWN TRANSPORT — the same function the adapter above rides, so the app's reads
         and the drain's pages carry one credential and one rotation, and one wall. */
      fetch: paired,
      engine: boot.engine,
      store: boot.store,
      ownerKey: mirrorOwnerKey(profile.origin, profile.accountId),
      verifyIdentity: boot.verifyIdentity,
      standalone: profile.origin === LOCAL_ENGINE_ORIGIN,
    },
  };
}

/**
 * Everything {@link buildSession} and {@link buildLocalSession} do before `bootEngine`: the
 * refusals, the pin, the base, the manager and the door. A session without the Hermes engine (the
 * shell's) is built from this alone.
 */
function calendarCredential(value: string | null): boolean {
  return value?.startsWith("cal.") === true;
}

/** Retire credentials issued before the server could give ohcal a calendar session. */
export async function clearUnscopedCalendarCredentials(env: PairingEnv): Promise<void> {
  if (!env.calendarOnly) return;
  for (const profile of await env.profiles.list()) {
    if (profile.refreshToken === null || calendarCredential(profile.refreshToken)) continue;
    await vaultFor(env.profiles, profile).clear(new Set([profile.refreshToken]), "refused", false);
  }
  for (const owed of await env.profiles.pendingSignOuts()) {
    if (!calendarCredential(owed.refreshToken)) await env.profiles.clearPendingSignOut(owed.id);
  }
}

export async function openTransport(
  env: PairingEnv,
  profile: ServerProfile,
): Promise<OpenedTransport | Exclude<ConnectOutcome, { kind: "connected" }>> {
  /**
   * A profile the person asked to forget is not bootable. A forget whose
   * credential removal was refused leaves the row and the debt — correctly,
   * the launch retries — but the launch must not then read that row as the
   * active profile and connect it: the retry mechanism would be a
   * resurrection path showing the mailbox they pressed Forget on. Here, not
   * at call sites: this is the one place every session is built, so launch,
   * switch and re-pair inherit it. A re-pair is not caught here because
   * `pairWithServer` settles the owed forget before it arrives.
   */
  /**
   * ══ THE MAILBOX ON THIS PHONE STANDS DOWN WHEN THE PHONE GOES SOMEWHERE ELSE ═══════════════
   *
   * Here because this is the one place every session is built. A switch tore nothing down, so the
   * engine went on polling and reporting and the world read that module state under the account
   * that had replaced it — the OTHER mailbox's "Connection lost" over a healthy one. The call is
   * the forget's own hand-back-and-stop, so the lease goes back at once; switching back is an
   * ordinary cold resume. Before the refusals below: the caller has already left the outgoing
   * session, so a connect that then refuses must not leave an engine holding a hidden mailbox.
   */
  if (profile.origin !== LOCAL_ENGINE_ORIGIN && env.standalone?.door() != null) {
    await env.standalone.standDownAway();
  }
  /* A SLOT WHOSE MANAGER DIED IN THIS PROCESS answers with that death, whoever was listening; the
     read builds nothing, and one function says every cause. A death that removes the copy (an
     erasure, a coded revoke) answers ahead of the owed-forget refusal, because it owes a Forget
     nobody pressed; any other death answers after it, so a Forget somebody pressed is still said
     as one. */
  const slots = env.bearers ?? processBearers;
  const known = slots.deathOf(profile.id);
  const removes = slots.removesCopyOf(profile.id);
  if (known !== null && removes) return diedOutcome(known, true);
  if (await env.profiles.isOwedForget(profile.id)) {
    return {
      kind: "refused",
      reason: refuse("forgetStillPending"),
    };
  }
  if (known !== null) return diedOutcome(known, removes);
  /**
   * The mailbox on this phone — this arm's position is load-bearing. Ahead of
   * the admission: `LOCAL_ENGINE_ORIGIN` is `http://sidecar` and `admitOrigin`
   * correctly refuses cleartext to a non-loopback name — a network rule
   * applied to a door that never reaches one. Ahead of the refresh-token
   * refusal: this row holds no refresh token by design. Behind the
   * owed-forget refusal: a person who pressed Forget on this phone's own
   * mailbox must not have it re-opened by the next launch — the same
   * resurrection the queue prevents one door over.
   */
  if (profile.origin === LOCAL_ENGINE_ORIGIN) return openLocalDoor(env, profile);
  /**
   * The pin is re-installed on every launch, here, before any wire touch.
   * The native registry is process-local and empty at launch, so a cold
   * start of a phone paired with a desktop host holds no pin until this
   * runs. `buildSession` is the one place every session is built (launch,
   * switch, re-pair) — a new caller cannot forget it. A refusal is a refusal
   * to boot, never a boot without the pin: the alternative is a phone that,
   * after one restart, accepts any key on the local network.
   */
  /* The stored pin is BOTH the pin to install and the known one, so a launch can never be read
     as a key change: a profile's own key is what it is paired under. */
  const admitted = admitOrigin(profile.origin, profile.pin, profile.pin);
  if (!admitted.ok) return { kind: "refused", reason: admitted.reason };

  /**
   * The one population an upgrade cannot fix by itself, repaired here: a
   * self-hosted pairing made before the measured base stored none, which reads
   * as the origin — exactly what never worked (an HTML 404 on every drain) —
   * and nothing re-probes, so those profiles stay broken until told to re-pair.
   * Not a blanket re-probe: gated on `flavor === "selfhost"` and
   * `apiBase === null`, precisely the profiles that never mirrored a message, so
   * `bootEngine`'s wire-free contract holds for everyone else. A failure here
   * is not fatal: the profile boots against the origin as before, no worse than it was.
   */
  let apiBase = profile.apiBase;
  const calendarComputer = env.calendarOnly === true && profile.flavor === "desktop-host";
  if (apiBase === null && (calendarComputer || profile.flavor === "selfhost")) {
    const measured = await resolveApiBase(pairingFetch(env), profile.origin, { calendarOnly: env.calendarOnly });
    if (calendarComputer && measured.kind === "refused" && measured.reason.say === "baseApiNotFound") {
      return { kind: "refused", reason: refuse("calendarServerUnavailable") };
    }
    if (measured.kind === "base") {
      apiBase = measured.base;
      /* Persisted, so the next launch is wire-free again. A refusal from the keystore is not worth
         failing the boot over — the session works either way and the repair simply retries. */
      await env.profiles.setApiBase(profile.id, measured.base).catch(() => undefined);
    }
  }

  const needsPairing = () => ({ kind: "refused" as const, needsRepair: true, reason: refuse("pairEnded") });
  if (env.calendarOnly && !calendarCredential(profile.refreshToken)) return needsPairing();
  const bearer = slots.managerFor(profile.id, () => ({
    origin: profile.origin,
    refreshToken: profile.refreshToken,
    // The attempt a rotation killed between submit and adopt left owed: the relaunch repeats it.
    refreshAttempt: profile.refreshAttempt,
    // What an erased answer must name for this session to end as `erased` (`bearer.ts`).
    accountId: profile.accountId,
    vault: vaultFor(env.profiles, profile),
    signOutFetchImpl: signOutFetch(env),
    ...(env.fetchImpl ? { fetchImpl: env.fetchImpl } : {}),
    ...(env.clientRelease ? { clientRelease: env.clientRelease } : {}),
  }));
  // A CREDENTIAL-LESS BEARER IS REFUSED HERE, STRUCTURALLY — not left to the caller's guard.
  // `connectProfile` already refuses a `refreshToken: null` row, but the property must hold
  // wherever a session could be built, because a null-credential bearer is the one shape the
  // "dies on first wire touch" rule below cannot catch: with no refresh token to present,
  // `rotate()` returns false without ever firing `onSessionDead`, and an adopted session
  // would render cached mail behind an endless quiet 401 instead of routing to re-pair. A held
  // manager that died since the read above (another holder's last request) answers as its death.
  if (!bearer.paired()) {
    const dying = bearer.deathSettled();
    if (dying !== null) return diedOutcome(await dying, bearer.removesCopy);
    return needsPairing();
  }
  return { kind: "paired", profile, bearer, fetch: bearer.fetch, apiBase };
}

/**
 * The standalone door's session — the engine in this process, as a session
 * like any other; this is `bootEngine`'s once-missing caller. It does not give
 * this install a second copy of the mailbox: the mirror is keyed
 * (`LOCAL_ENGINE_ORIGIN`, accountId) with the id the engine reports, and the
 * id on the row is compared against it rather than trusted — a restored backup
 * can leave a row naming an account this store no longer serves, and opening
 * a mirror under that name would be the second copy, quietly.
 */
async function buildLocalSession(env: PairingEnv, profile: ServerProfile, door: LocalEngineDoor): Promise<ConnectOutcome> {
  const boot = await bootEngine(env.engineDeps, {
    origin: LOCAL_ENGINE_ORIGIN,
    accountId: profile.accountId,
    localEngine: door,
    // A send pressed with no network waits in the outbox for it (`engine/send-waits.ts`).
    network: networkNow,
  });
  if (boot.kind === "refused") return { kind: "refused", reason: boot.reason };
  return {
    kind: "connected",
    session: {
      profile,
      /* NO MANAGER, and that is the state rather than a gap: the engine mints its own bearer per
         launch, there is no family to rotate and nothing can refuse it. The two readers that want a
         manager check for it. */
      bearer: null,
      fetch: localEngineTransport(door).fetch,
      engine: boot.engine,
      store: boot.store,
      ownerKey: mirrorOwnerKey(LOCAL_ENGINE_ORIGIN, profile.accountId),
      verifyIdentity: boot.verifyIdentity,
      standalone: profile.origin === LOCAL_ENGINE_ORIGIN,
    },
  };
}

/** The part of {@link buildLocalSession} before `bootEngine`: the engine's own door, opened or found. */
async function openLocalDoor(
  env: PairingEnv,
  profile: ServerProfile,
): Promise<OpenedTransport | Exclude<ConnectOutcome, { kind: "connected" }>> {
  const port = env.standalone;
  if (port === undefined) return { kind: "refused", reason: refuse("standaloneNoEngine") };
  let door = port.door();
  if (door === null) {
    /* A COLD LAUNCH. Nothing is running, the form that took the password is long gone, and what
       opens the mailbox is what the engine sealed for itself — see `reopenStandaloneMailbox`.

       THE SLOT, BECAUSE THE OTHER OPENER IS NOT IN THIS GATE. Every arm of the connection layer is
       serialized, and the fourth door's Connect opens its engine BEFORE it enters one — so a
       relaunch reading `door()` as null while that press is mid-launch is the second engine over
       one device store, by the one road the door check cannot see. */
    if (takeStandaloneLaunch() === "standing") {
      return { kind: "refused", reason: refuse("standaloneAlreadyOpen") };
    }
    let opened;
    try {
      opened = await port.reopen();
      /**
       * Held here, not by the port: this is the one place a door becomes the session's. A port
       * implementation that forgot would leave `organizerDoor()` null with an engine running, so
       * a second connect in the same launch opens a second engine — two organizers of one mailbox
       * — the forget finds nothing to hand back, and the engine keeps polling a mailbox the person
       * removed. First-start-wins, so a port that holds it itself is not a conflict. INSIDE THE
       * SLOT, so the two are never both open: releasing first would leave a gap in which the door
       * is still null and the slot free again.
       */
      if (opened.ok) holdStandaloneDoor(opened.door);
    } finally {
      releaseStandaloneLaunch();
    }
    if (!opened.ok) return { kind: "refused", reason: opened.reason };
    door = opened.door;
  }
  const says = door.accountId.trim();
  if (says !== profile.accountId.trim()) {
    return { kind: "refused", reason: refuse("standaloneOtherMailbox") };
  }
  return { kind: "local", profile, door };
}

/**
 * LIST THE STORE A REFUSED CONNECT FOUND HOLDING ANOTHER MAILBOX, where no row names this phone's
 * mailbox: the person's own Stop and remove is then the way out. Never made active, never opened,
 * never deleted; nothing for an empty id or beside a local row already listed.
 */
export async function listHeldStandalone(env: Pick<PairingEnv, "profiles">, accountId: string): Promise<void> {
  const id = accountId.trim();
  if (id === "" || (await env.profiles.list()).some((p) => p.origin === LOCAL_ENGINE_ORIGIN)) return;
  await env.profiles.addStandalone({ origin: LOCAL_ENGINE_ORIGIN, flavor: "local", accountId: id }, { activate: false });
}
