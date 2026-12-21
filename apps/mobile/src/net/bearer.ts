/**
 * The bearer manager, on React Native — this app's whole credential, in one small object. A
 * port of `apps/desktop/src/host-client/bearer.ts` semantics — single-flight rotation, one reading
 * of the refresh answer, generation-bound replay, refusal-only sign-out — with the refresh token in
 * the device keystore and no `navigator.locks`: one manager per pairing slot for the whole process,
 * held by `bearer-registry.ts`, is what keeps a token from being presented twice. An activity
 * recreate rebuilds the React tree in the same runtime while a rotation can be in flight, so a
 * manager per session is two presenters. Every attempt carries a name persisted before it submits.
 * A death is this manager's own fact: settled once, and told to a listener that subscribes late.
 */

import {
  ACCOUNT_ERASED, clientHeaders, ERASED_ANSWER_HEADER, isCredentialRefusal, isDesktopApprovalConfirm, isSessionRefusal, readRefreshAnswer,
  REFRESH_REVOKED, sessionEndedResponse,
} from "@ohmail/client-engine";
import type { SessionRenewalDoor } from "@ohmail/client-engine";
import type { RefreshWrite } from "../state/servers";
import { sameOrigin } from "./request-base";

/** The hosted service — the managed picker card negotiates against this and nothing else. */
export const MANAGED_ORIGIN = "https://api.ohmail.app";

/** The wire pair the redeem and the refresh both answer — the desktop manager's exact shape. */
export interface BearerTokens {
  accessToken: string;
  refreshToken: string;
  /** The access window in seconds, where the issuing door stated one. Held in memory only. */
  expiresIn?: number;
}

/**
 * Where the refresh token survives an app kill. The profile store binds this to the profile's
 * slot in expo-secure-store; tests bind a recorder. `save` is awaited by the rotation before it
 * resolves; `clear` is a refusal's take-back. Every write carries `held`, every token this
 * manager has held, and the store writes only over one of them: a re-pair's newer family is not
 * this manager's to touch, and a write that failed is caught up by the next one.
 */
export interface RefreshVault {
  save(refreshToken: string, held: ReadonlySet<string>): Promise<RefreshWrite>;
  /** `why` is the death this clear follows; with `removesCopy` the account's copy is owed before the token goes. */
  clear(held: ReadonlySet<string>, why: SessionDeath, removesCopy: boolean): Promise<RefreshWrite>;
  /**
   * Persist the name of the attempt about to be submitted, beside `head`, the token it will
   * spend — written together, so a failed save is repaired here and a kill after this write
   * relaunches on a pair the server can answer. Adopting clears the name.
   */
  armAttempt(attemptId: string, head: string, held: ReadonlySet<string>): Promise<RefreshWrite>;
  /**
   * Keep a sign-out the server was not told, to be sent at the next connection
   * (`pairing.ts#drainPendingSignOuts`); answers whether it was kept, read back.
   */
  oweSignOut(refreshToken: string): Promise<boolean>;
}

/**
 * What became of a sign-out's half at the server: said, owed for the next connection, or neither.
 * `ended`: the server had already ended this session (a Devices revoke), so there was nothing to say.
 */
export type SignOutOutcome = "told" | "owed" | "untold" | "ended";

/**
 * WHY A SESSION ENDED, for the surface that has to say it. `revoked` is the server withdrawing
 * this family because a spent token was presented by somebody — the one case a person meets as
 * "pair again" with no reason at all, and the one this app now names. `signedOutElsewhere` is the
 * refresh door's `refresh_revoked`: this pairing was ended from another device (Devices, sign out
 * everywhere, a credential change).
 */
export type SessionDeath = "refused" | "revoked" | "signedOutElsewhere" | "erased";

/**
 * Name an attempt. NOT a credential — it authorizes nothing, names no row without the token
 * beside it, and the server's window on it is a minute — but unguessable all the same, so that
 * holding a stolen token is not also holding the retry arm. `Math.random` twice plus the clock,
 * because a native crypto module is a `require` this bundle cannot afford to have missing.
 */
/**
 * The refusal the server gives a family it has just SWEPT. Pinned on the server side by the auth-flow suite ("a REFUSAL
 * still clears the jar — and now NAMES which refusal it was") and on this side by the
 * bearer-retry suite: the sentence is the wire, and both halves have to move together.
 */
const REUSE_REFUSAL = "refresh token reuse detected";

/**
 * Which death a refusal names. Anything else is the ORDINARY refusal — a guess would be worse
 * than the plain sentence, and this decides only which line the log carries, never whether the
 * session ends or whether the copy goes ({@link REFRESH_REVOKED} decides that, beside an erasure).
 */
function deathOf(answer: { code: string; message: string | null }): SessionDeath {
  if (answer.message === REUSE_REFUSAL) return "revoked";
  return answer.code === REFRESH_REVOKED ? "signedOutElsewhere" : "refused";
}

function mintAttemptId(): string {
  const chunk = (): string => Math.floor(Math.random() * 36 ** 8).toString(36).padStart(8, "0");
  return `r${Date.now().toString(36)}${chunk()}${chunk()}`;
}

/**
 * Does this answer say THIS profile's account was erased? `410 account_erased` naming `accountId`
 * in `X-Ohmail-Account`. Reads a clone. A 410 naming nobody or another account says nothing here.
 */
async function erasesAccount(res: Response, accountId: string | null): Promise<boolean> {
  if (res.status !== 410 || accountId === null) return false;
  try {
    const code = ((await res.clone().json()) as { error?: { code?: unknown } } | null)?.error?.code;
    return code === ACCOUNT_ERASED && res.headers.get("X-Ohmail-Account") === accountId;
  } catch {
    return false;
  }
}

/** Only the logout protocol can confirm that a family has ended. */
export async function logoutConfirmed(res: Response, refreshDoor: boolean): Promise<boolean> {
  if (res.status === 204) return true;
  // A refusal at the access door can mean only that the access token expired.
  if (!refreshDoor || res.status !== 401) return false;
  try {
    const code = ((await res.json()) as { error?: { code?: unknown } } | null)?.error?.code;
    return isSessionRefusal(res.status, typeof code === "string" ? code : null);
  } catch {
    return false;
  }
}

/** Start and finish a logout at the selected origin using the redirect-refusing transport. */
export async function requestSignOut(
  fetchImpl: FetchLike, origin: string, path: "/auth/logout" | "/auth/refresh/logout", init: RequestInit,
): Promise<Response | null> {
  const res = await fetchImpl(`${origin}${path}`, { ...init, method: "POST", credentials: "omit", redirect: "error" });
  if (res.redirected || res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return null;
  if (res.url && new URL(res.url).origin !== new URL(origin).origin) return null;
  return res;
}

/**
 * THE ROUTES WHOSE 401 IS AN ANSWER: a wrong code, a wrong password, a spent single-use token. A
 * server older than `credential_refused` gives a lapsed access token the same 401, so a renewal there
 * would send the credential twice: two attempts against the sign-in throttle and a rotated session per
 * wrong code. The code is read first ({@link isCredentialRefusal}); this list is the belt. Held to the
 * server by `test/factor-routes-never-refresh.test.ts`, which drives this transport over every
 * route the server checks such a credential on. `/auth/logout` is not here: a cold launch sends it
 * with no access token, and the renewal is what lets it land.
 */
const NEVER_RENEW = [
  "/auth/login", "/auth/register", "/auth/refresh", "/auth/verify-email", "/auth/2fa/", "/auth/step-up/",
  "/pair/redeem", "/pair/handoff", "/admin/staff/", "/auth/desktop-claim", "/auth/desktop-approval/claim", "/oauth/token",
  "/auth/password",
];

/** What a handoff's rotation asks beside the refresh token: the receiving app's challenge and its word. */
export interface HandoffAsk {
  readonly challenge: string;
  readonly target: "ohmail" | "ohcal";
}
/** The single-use code the server minted for the sibling, and its life in seconds. */
export interface HandedOff {
  readonly token: string;
  readonly expiresIn: number;
}

/** The answer's `handoff`, read strictly: a 43-character code and a positive life, or nothing. */
function handoffOf(body: unknown): HandedOff | null {
  const h = (body as { handoff?: unknown } | null)?.handoff as { token?: unknown; expiresIn?: unknown } | null | undefined;
  if (typeof h !== "object" || h === null) return null;
  return typeof h.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(h.token) && typeof h.expiresIn === "number" && h.expiresIn > 0
    ? { token: h.token, expiresIn: h.expiresIn } : null;
}

/** A stated window this close to its end counts as lapsed: the answer's transit, on this clock. */
const WINDOW_LEAD_MS = 30_000;

/** The instant a stated window ends, from now; `null` where the door stated none. */
function windowEndOf(expiresIn: number | undefined): number | null {
  return typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0
    ? Date.now() + expiresIn * 1000 : null;
}

/** May a 401 here be renewed and the request sent again? Read below the origin and the `/api` mount. */
function mayRenewFor(url: string): boolean {
  const route = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").replace(/^\/api(?=\/)/, "");
  return !isDesktopApprovalConfirm(route) && !NEVER_RENEW.some((p) => route.startsWith(p));
}

/** The same loose-init fetch shape the engine's HttpAdapter and the desktop manager ride. */
export type FetchLike = (url: string, init?: unknown) => Promise<Response>;

/** A native caller can check the credential about to be stamped, including on a replay. */
export const CREDENTIAL_CHECK = Symbol("credentialCheck");

/** Native identity probes wait for an existing rotation and cancel any rotation they start. */
export const CREDENTIAL_PROBE = Symbol("credentialProbe");

interface LooseInit {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  [CREDENTIAL_PROBE]?: true;
  [CREDENTIAL_CHECK]?: (generation: number | null) => boolean;
}

export class BearerManagerRN implements SessionRenewalDoor {
  private access: string | null;
  /** When the held access token's stated window ends ({@link windowEndOf}); never persisted, no timer. */
  private accessExpiresAt: number | null = null;
  private refresh: string | null;
  /** Requests are ABSOLUTE on this platform — there is no served origin to be relative to. */
  private readonly origin: string;
  // This manager belongs to one server. Recheck support on the next app launch.
  private legacyReads = false;
  /** This server predates a list's words in a body: its lists are read without them. */
  private legacyListWords = false;
  /** The account this pairing is for (`ServerProfile.accountId`) — what an erased answer must name. */
  private readonly accountId: string | null;
  private readonly vault: RefreshVault;
  private readonly fetchImpl: FetchLike;
  private readonly signOutFetchImpl?: FetchLike;
  /** `x-ohmail-client: phone/<release>`, on every ask this manager makes of its own origin. */
  private readonly clientPair: Readonly<Record<string, string>>;
  /** The single flight — one rotation at a time, because a duplicate presentation reads as theft. */
  private rotating: Promise<boolean> | null = null;
  /**
   * Which token era a stamp belongs to — bumped on every adoption. A 401 carrying a stamp from
   * an era a rotation already replaced is STALE: the right recovery is a restamp, never another
   * rotation (the desktop manager's rule, kept verbatim).
   */
  private generation = 0;
  /**
   * The name of the attempt in flight, or the one a previous attempt left UNANSWERED — loaded
   * from the keystore at construction, which is what makes a retry survive an app kill between
   * submit and adopt. Cleared by every adoption and every death.
   */
  private attempt: string | null;
  private readonly deadListeners = new Set<(why: SessionDeath) => void>();
  private readonly renewedListeners = new Set<() => void>();
  /** Every refresh token this manager has held, in order: the one it was built with, then each adopted. */
  private readonly chain: string[] = [];
  /** The death, settled after its listeners heard it; `null` while this manager lives. */
  private settled: SessionDeath | null = null;
  /** The death in progress or settled; `null` for a manager that has not died. */
  private dying: Promise<SessionDeath> | null = null;
  /** Set by the death before its vault clear and its listeners: {@link removesCopy}. */
  private copyGoes = false;

  constructor(opts: {
    /** `https://host` or plain `http://192.168…` — the door this credential belongs to. */
    origin: string;
    /** The pair the redeem just minted (fresh pairing), or null access on a cold app launch. */
    accessToken?: string | null;
    /** The persisted refresh token the profile store loaded — the family's head. */
    refreshToken: string | null;
    /**
     * The attempt the store had armed — `ServerProfile.refreshAttempt`. Present only where a
     * rotation was submitted and never adopted, which is precisely the case the retry is for:
     * a relaunch resumes that attempt rather than starting one the server cannot recognise.
     */
    refreshAttempt?: string | null;
    /** The profile's account id. Absent: an erased answer is never this manager's to act on. */
    accountId?: string | null;
    vault: RefreshVault;
    fetchImpl?: FetchLike;
    signOutFetchImpl?: FetchLike;
    /** The app's release (`app.json`), read by the composition and handed in: no expo import here. */
    clientRelease?: string;
  }) {
    this.clientPair = clientHeaders("phone", opts.clientRelease);
    this.origin = opts.origin.replace(/\/+$/, "");
    this.accountId = opts.accountId ?? null;
    this.access = opts.accessToken ?? null;
    this.refresh = opts.refreshToken;
    if (opts.refreshToken !== null) this.chain.push(opts.refreshToken);
    this.attempt = opts.refreshAttempt ?? null;
    this.vault = opts.vault;
    // Bind the global — RN's fetch is a plain function today, but the illegal-invocation trap
    // the desktop manager documents costs nothing to keep closed.
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch.bind(globalThis) as FetchLike);
    this.signOutFetchImpl = opts.signOutFetchImpl ?? opts.fetchImpl;
  }

  /** Whether this manager holds a pairing at all — what the connection layer renders on. */
  paired(): boolean {
    return this.refresh !== null;
  }

  /** How this manager died, or `null` while it lives — set once every listener has heard it. */
  get death(): SessionDeath | null {
    return this.settled;
  }

  /**
   * Does this death take the account's copy off the phone? An erasure, and any refusal the server
   * coded `refresh_revoked` (its reuse sweep included); never a lapse, the legacy code or a sign-out
   * pressed here. Readable from the moment the death begins.
   */
  get removesCopy(): boolean {
    return this.copyGoes;
  }

  /** The death in progress or settled, resolving to its cause; `null` for a manager that has not died. */
  deathSettled(): Promise<SessionDeath> | null {
    return this.dying;
  }

  /** The chain as a write carries it: the store admits a write only over one of these tokens. */
  private held(): ReadonlySet<string> {
    return new Set(this.chain);
  }

  /**
   * Adopt a freshly minted pair — every successful rotation's answer. Memory is updated
   * synchronously (the next stamp must carry the new token); the returned promise is the vault
   * write, which `rotate()` awaits and other callers may ignore.
   */
  adopt(tokens: BearerTokens): Promise<void> {
    // The chain before this pair: the row holds one of its tokens, whichever write last landed.
    const held = this.held();
    this.chain.push(tokens.refreshToken);
    this.access = tokens.accessToken;
    this.accessExpiresAt = windowEndOf(tokens.expiresIn);
    this.refresh = tokens.refreshToken;
    this.generation++;
    // THE ATTEMPT IS ANSWERED. In memory first, for the stamp's reason; the store clears it in
    // the same write `save` makes, so there is no window where a new token stands beside an old
    // attempt's name. A `fetch` resolves once or throws, so one attempt never has two answers.
    this.attempt = null;
    // A read the old token was refused on asks again now; a reader's fault is not the credential's.
    for (const cb of [...this.renewedListeners]) {
      try { cb(); } catch { /* the pair is adopted either way */ }
    }
    return this.vault.save(tokens.refreshToken, held).then(() => undefined, () => {
      /* A keystore refusal: the session lives until the next kill, then one scan re-pairs. */
    });
  }

  /** The store reads' renewal door (`createSessionReask`): ask a rotation, single-flighted. */
  renew(): void {
    void this.rotate();
  }

  /** The code the last handoff's rotation answered, taken once by {@link renewForHandoff}. */
  private handedOff: HandedOff | null = null;

  /**
   * A ROTATION THAT ALSO ASKS FOR A HANDOFF to the sibling app (`POST /pair/handoff`): a flight already in the air is
   * waited out, then one rotation flies with the same attempt discipline and the same reading of its answer, and the
   * code it answered is handed back. A server without the door (404) or any answer that is not a verdict keeps the
   * pair and the attempt's name, and hands back nothing; a refusal ends the session as a rotation's refusal does.
   */
  async renewForHandoff(ask: HandoffAsk): Promise<HandedOff | null> {
    while (this.rotating !== null) await this.rotating.catch(() => false);
    this.handedOff = null;
    await this.rotate(ask);
    const code = this.handedOff;
    this.handedOff = null;
    return code;
  }

  /** Hear every adopted pair. Returns the unsubscribe. */
  onRenewed(cb: () => void): () => void {
    this.renewedListeners.add(cb);
    return () => this.renewedListeners.delete(cb);
  }

  /** No credential left: a refusal is said, never waited on. */
  ended(): boolean {
    return !this.paired();
  }

  /** The extra-headers seam's value — `HttpAdapterOptions.headers` calls this per request. */
  headers(): Record<string, string> {
    // Every ask declares it understands `410 account_erased` (the server answers 401 otherwise).
    const declared = { [ERASED_ANSWER_HEADER]: ACCOUNT_ERASED, ...this.clientPair };
    return this.access !== null ? { ...declared, authorization: `Bearer ${this.access}` } : declared;
  }

  credentialGeneration(): number | null {
    return this.access === null ? null : this.generation;
  }

  /**
   * End the session locally and tell the connection layer. Never throws, and IDEMPOTENT: the
   * routed logout below can die inside its own recovery (the refresh refused mid-logout), and
   * the funeral must not be held twice — one dead signal per session, whoever reports it. The
   * death is settled AFTER the listener loop: a listener that subscribed during the clear is
   * told by the loop, one that subscribes afterwards by `onSessionDead`, and nobody twice.
   */
  private die(why: SessionDeath, removesCopy: boolean): Promise<void> {
    if (this.access === null && this.refresh === null) {
      return this.dying === null ? Promise.resolve() : this.dying.then(() => undefined);
    }
    this.access = null;
    this.accessExpiresAt = null;
    this.refresh = null;
    this.attempt = null;
    this.copyGoes = removesCopy;
    const dying = (async (): Promise<SessionDeath> => {
      await this.vault.clear(this.held(), why, removesCopy).catch(() => {
        /* already gone, or the keystore refused — either way this session is over locally */
      });
      for (const cb of [...this.deadListeners]) cb(why);
      this.settled = why;
      return why;
    })();
    this.dying = dying;
    return dying.then(() => undefined);
  }

  /**
   * Subscribe to the session ending. The callback is told WHY, because "pair again" with no
   * reason is what a person meets today and `revoked` is the one death worth naming: somebody
   * presented a token this family had already spent. A subscriber to a manager that has already
   * died is told once, on a microtask: never synchronously, so a caller that paints `live` right
   * after subscribing is not painted over.
   */
  onSessionDead(cb: (why: SessionDeath) => void): () => void {
    this.deadListeners.add(cb);
    const settled = this.settled;
    if (settled !== null) {
      void Promise.resolve().then(() => {
        if (this.deadListeners.has(cb)) cb(settled);
      });
    }
    return () => this.deadListeners.delete(cb);
  }

  /**
   * Rotate the pair once, single-flighted. Resolves `true` when a fresh pair is held. A REFUSAL
   * (`readRefreshAnswer`) clears the session; everything else — a network failure, a 503, a
   * sign-in page, a firewall's 403 — clears nothing and resolves `false`.
   * No lock and no storage re-read around the critical section: the registry holds one
   * manager per slot for the process, so this flight is the slot's only presenter.
   */
  private rotate(handoff?: HandoffAsk, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return (this.rotating ??= (async (): Promise<boolean> => {
      const presented = this.refresh;
      if (presented === null) return false;
      // THE NAME GOES DOWN BEFORE THE REQUEST GOES OUT, and a retry of an attempt whose answer
      // never arrived carries the SAME one — resumed from the field the store loaded at
      // construction, so an app killed between submit and adopt still retries as itself rather
      // than as a stranger holding a spent token. A fresh name only where none is owed. The
      // vault write is AWAITED: a name on the wire that is not yet in the keystore is the one
      // ordering a retry cannot recover from.
      const attemptId = this.attempt ?? mintAttemptId();
      this.attempt = attemptId;
      await this.vault.armAttempt(attemptId, presented, this.held()).catch(() => {
        /* The keystore refused. The attempt is still named on the wire and in memory, so a retry
           inside this process is recognised; only one that outlives the process is not — which
           is exactly where every phone stood before the name existed. */
      });
      if (signal?.aborted) return false;
      let res: Response;
      try {
        // A handoff's rotation is the same rotation at the handoff's door, the sibling's challenge beside it.
        res = await this.fetchImpl(`${this.origin}${handoff ? "/pair/handoff" : "/auth/refresh"}`, {
          method: "POST",
          ...(signal ? { signal } : {}),
          headers: { "content-type": "application/json", [ERASED_ANSWER_HEADER]: ACCOUNT_ERASED, ...this.clientPair },
          body: JSON.stringify({ refreshToken: presented, attemptId, ...(handoff ? { challenge: handoff.challenge, target: handoff.target } : {}) }),
        });
      } catch {
        // Never CONFIRMED presented — usually never sent at all. Nothing to conclude, nothing
        // cleared; the lost-response case is the documented residual in the header.
        return false;
      }
      if (signal?.aborted) return false;
      const copy = handoff ? res.clone() : null;
      const answer = await readRefreshAnswer(res);
      if (signal?.aborted) return false;
      if (answer.kind === "minted") {
        await this.adopt(answer.tokens);
        if (copy !== null) this.handedOff = handoffOf(await copy.json().catch(() => null));
        return true;
      }
      if (answer.kind === "erased") {
        // The account is gone — only when the server named THIS pairing's account. Else the pair stays.
        if (answer.account !== null && answer.account === this.accountId) await this.die("erased", true);
        return false;
      }
      if (answer.kind === "refused") {
        // The server judged the presented token and said no, by name. Definitive: sign out, and
        // say WHICH no — a family swept for reuse reads apart from a token that merely expired.
        // A session ended at the server (`refresh_revoked`) takes this account's copy, as the web's does.
        await this.die(deathOf(answer), answer.code === REFRESH_REVOKED);
        return false;
      }
      // Not the server's verdict: a 503, a sign-in page, a firewall's 403, an unreadable 200. Keep
      // the pair and the attempt's name; the caller gets its original 401, and the next episode
      // retries as the same attempt, which the server answers if it had already rotated.
      return false;
    })().finally(() => {
      this.rotating = null;
    }));
  }

  /**
   * The transport the engine's `HttpAdapter` and the pairing probes run on: the platform fetch
   * with the Authorization header stamped by the MANAGER on every attempt, plus ONE recovery —
   * a 401 rotates the pair and replays once, never where the 401 is an answer ({@link NEVER_RENEW}).
   * The recovery is bound to the GENERATION the refused attempt was stamped in; a stale 401
   * restamps and replays WITHOUT rotating (the desktop header's cascade). The manager's header
   * merges LAST, so a rotation landing between the adapter building its headers and this call
   * wins over the stale copy; everything else the caller set, the Idempotency-Key included,
   * travels as it was. An arrow property so it can be handed to `HttpAdapterOptions.fetch` bare.
   */
  fetch: FetchLike = async (url, init) => {
    /* ITS OWN ORIGIN ONLY: a URL elsewhere (a staged upload's grant) is passed through unstamped and
       never renewed, so the bearer cannot leave the server that minted it. */
    if (!this.ownOrigin(url)) return this.fetchImpl(url, init);
    const { [CREDENTIAL_CHECK]: check, [CREDENTIAL_PROBE]: probe, ...options } = (init ?? {}) as LooseInit;
    const originalUrl = url;
    let request = options;
    /* A list read (Trash, a folder) is private only with a person's words (`q`). Its words never go in the URL: an
       older host, which refuses them in a body, is asked the list without them, and its answer says so. */
    let withoutWords: string | null = null;
    if ((options.method ?? "GET").toUpperCase() === "GET" && url.includes("?")) {
      const read = new URL(url);
      if (/^\/(?:api\/)?messages\/?$/.test(read.pathname) && (read.searchParams.get("q") ?? "").trim() !== "") {
        const plain = new URL(read.href);
        plain.searchParams.delete("q");
        withoutWords = plain.href;
      }
      if (withoutWords !== null && (this.legacyReads || this.legacyListWords)) url = withoutWords;
      else if (withoutWords !== null
        || (!this.legacyReads && /^\/(?:api\/)?(?:search|screener\/junk\/search|trash\/window\/search|img)\/?$/.test(read.pathname))) {
        request = {
          ...options, method: "POST",
          headers: { ...options.headers, "content-type": "application/json" },
          body: JSON.stringify({ query: read.search.slice(1) }),
        };
        read.search = "";
        url = read.href;
      }
    }
    const signal = options.signal;
    const checkAbort = () => {
      if (signal?.aborted) throw signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" });
    };
    // A canceled probe's refresh may still be settling. Join it before sending another probe.
    while (probe && this.rotating !== null) {
      checkAbort();
      await this.rotating;
    }
    const rotationSignal = probe ? signal : undefined;
    const attempt = (): Promise<Response> => {
      if (probe) checkAbort();
      return check && !check(this.credentialGeneration())
        ? Promise.resolve(new Response(null, { status: 503 }))
        : this.fetchImpl(url, { ...request, headers: { ...request.headers, ...this.headers() } });
    };
    const send = async (): Promise<Response> => {
      const response = await attempt();
      // Only an older host's explicit method refusal permits a query in the URL.
      if (response.status !== 405 || request === options || sameOrigin(url, MANAGED_ORIGIN)) return response;
      const error = await response.clone().json().catch(() => null);
      if (error?.error?.code !== "method_not_allowed") return response;
      checkAbort();
      if (withoutWords !== null) this.legacyListWords = true;
      else this.legacyReads = true;
      url = withoutWords ?? originalUrl;
      request = options;
      return attempt();
    };
    // A press whose 401 is never renewed leaves on a live token: a lapsed window rotates FIRST,
    // then the press is sent once, so a correct code is not refused for a session that only
    // needed renewing. An unstated window with a token held is today's path.
    if (!mayRenewFor(url) && this.refresh !== null && this.windowLapsed()) await this.rotate(undefined, rotationSignal);
    const stampedIn = this.generation;
    const first = await this.heard(await send());
    if (first.status !== 401 || this.refresh === null || !mayRenewFor(url)) return first;
    // The server named the CREDENTIAL (a wrong code): the answer itself, never a lapsed session.
    if (await isCredentialRefusal(first)) return first;
    if (this.generation === stampedIn && !(await this.rotate(undefined, rotationSignal))) return first;
    checkAbort();
    // Either the rotation minted a fresh pair, or one had ALREADY happened since this request
    // was stamped — both mean the same thing: replay once under the current generation.
    return this.heard(await send());
  };

  /** Is this request for the origin this pair was minted by. An unreadable URL is not. */
  private ownOrigin(url: string): boolean {
    return sameOrigin(url, this.origin);
  }

  /** No access token to send, or its stated window has run out ({@link WINDOW_LEAD_MS} early). */
  private windowLapsed(): boolean {
    return this.access === null
      || (this.accessExpiresAt !== null && Date.now() >= this.accessExpiresAt - WINDOW_LEAD_MS);
  }

  /**
   * THE READ PATH'S ERASED ANSWER, heard before the engine sees it: the session dies as `erased`
   * FIRST, and the engine is handed the dead session's refusal. The 410 itself reads to the
   * adapter as a cursor expiry, whose remedy — discard and re-bootstrap — would loop on a gone
   * account every cadence instead of the door's wipe.
   */
  private async heard(res: Response): Promise<Response> {
    if (!(await erasesAccount(res, this.accountId))) return res;
    await this.die("erased", true);
    return sessionEndedResponse();
  }

  /**
   * Sign this device out on purpose: tell the server (best-effort — the local clear must not
   * hang on an unreachable server), then clear. `allDevices` stays step-up-gated there, so this
   * can only ever end itself. The desktop's `revokeHeldSession` contract: `/auth/logout` with a
   * held access token, and on its 401, or with none held, `/auth/refresh/logout` with the refresh
   * token, which names the family in any state — after a rotation whose answer was lost too.
   * NEVER A RENEWAL, and a rotation in flight is not waited for: a renewal mints the pair this
   * ends, and one whose answer is lost leaves the family live with a tail nobody holds.
   */
  async logout(): Promise<boolean> {
    // Answers whether the server was actually told — the whole reason for the return. The
    // local half happens either way, but the server half is what revokes the session and, on
    // the hosted tier, takes this device's wake registration down; reporting a forget over a
    // logout that never landed leaves both alive with nothing left to retry them.
    return (await this.signOut()) === "told";
  }

  /**
   * {@link logout}, saying what became of the server's half: a sign-out the server was not told is
   * OWED — its refresh token kept through the vault before the credential goes, and sent at the
   * next connection — and `untold` is one this phone could not even keep a note of.
   */
  async signOut(dial = true): Promise<SignOutOutcome> {
    let told = true;
    const held = this.refresh;
    if (this.access !== null || held !== null) {
      told = false;
      try {
        told = dial && await this.endAtServer();
      } catch {
        /* unreachable server — owed below; this device is out now */
      }
    }
    // A rotation already in flight may have supplied a newer token.
    const owing = this.refresh ?? held;
    const owed = !told && owing !== null && await this.vault.oweSignOut(owing).catch(() => false);
    // "refused", not "revoked": a deliberate sign-out is not a family somebody replayed, and the
    // surface must not tell the person their key was presented twice when they pressed the button.
    await this.die("refused", false);
    return told ? "told" : owed ? "owed" : "untold";
  }

  /** Did the server end the session, or did its refresh door confirm it was already over? */
  private async endAtServer(): Promise<boolean> {
    const fetchImpl = this.signOutFetchImpl;
    if (!fetchImpl) return false;
    const refresh = this.refresh;
    if (this.access !== null) {
      const answer = await requestSignOut(fetchImpl, this.origin, "/auth/logout", { headers: this.headers() });
      if (!answer) return false;
      const res = await this.heard(answer);
      // `heard` ended an erased account's manager: nothing is left to end.
      if (await logoutConfirmed(res, false) || this.refresh === null) return true;
      if (res.status !== 401) return false;
    }
    if (refresh === null) return false;
    const door = await requestSignOut(fetchImpl, this.origin, "/auth/refresh/logout", {
      headers: { "content-type": "application/json", ...this.clientPair },
      body: JSON.stringify({ refreshToken: refresh }),
    });
    return door !== null && await logoutConfirmed(door, true);
  }
}
