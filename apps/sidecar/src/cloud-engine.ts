import { existsSync, mkdirSync, readFileSync, rmSync, truncateSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { StaticKeyProvider, type KeyProvider } from "@trafficflow/core/mail";
import { eq } from "drizzle-orm";
import type { AnswerOf, SyncResponse } from "@ohmail/wire";
import { mailboxes, recordMailboxRemoved, type LedgerTx, type Tx } from "@trafficflow/db";
import { deleteMailboxRows } from "./local-mirror.js";
import { wipeCalendarCopy } from "./cloud-mirror-calendar.js";
import { calendarFeed } from "@trafficflow/services/calendar";
import { hostedAction, hostedDevices } from "./cloud-mirror-devices.js";
import {
  resolveSession, syncService, ServiceError, dbFor, isUuid,
  type EntityType, type ServiceContext,
} from "@trafficflow/services/mail";
import {
  closeAfterFailedStart, openLocalDb, type LocalDb, type LocalDbOpenPhase, type MigrationProgress,
  type OpenLocalDb,
} from "./db.js";
import { ensureLocalWorld, type LocalWorld } from "./identity.js";
import { unboundOf } from "./store-binding.js";
import { launchSessionExpiredResponse, mintLaunchBearer } from "./launch-bearer.js";
import {
  createCloudAuth, openSealedTokens, readSessionMarker, sealTokens, ACCOUNT_ERASED, REFUSAL_CODES,
  REUSE_CAUSE, SESSION_MARKER_FILE, type CloudAuth, type CloudSessionReading, type CloudTokens, type SealOpen,
} from "./cloud-auth.js";
import { removeAtomic, removeStagedLeftovers, writeAtomic, writeAtomicIfNew } from "./fs-atomic.js";
import { forgetStoreCopies, markProven, storeCopiesStand } from "./store-copies.js";
import { readMachineBinding } from "./machine-binding.js";
import {
  cloudIdentity,
  cloudSignIn,
  CloudSignInError,
  desktopDeviceKind,
  newDesktopLinkPair,
  pollDesktopApproval,
  redeemPairingToken,
  requestDesktopApproval,
  type CloudSignInRequest,
} from "./cloud-signin.js";
import { createCloudMirror, integrityLogFields, CLOUD_SYNC_TYPES, FOLLOW_UP_CAP_MS, type CloudMirror, type HostedFetching, type HostedFiling, type HostedGap } from "./cloud-mirror.js";
import { startCloudWake, type CloudWake } from "./cloud-wake.js";
import { matchReadRoute } from "./cloud-read.js";
import { answerAccountFirst } from "./cloud-account-first.js";
import {
  handleWindowConsentReadFailure, handleWindowSearchPhases, handleWindowSyncFailure,
  WINDOW_ATTENTION_ROUTE, WINDOW_CONSENT_READ_FAILED_ROUTE, WINDOW_SEARCH_PHASES_ROUTE, WINDOW_SYNC_FAILED_ROUTE,
} from "./window-report.js";
import {
  WINDOW_OUTBOX_ROUTE, adoptLegacyWindowOutbox, createWindowOutbox, windowOutboxFilesOf, windowOutboxOwnerKey,
} from "./window-outbox.js";
import { createWriteThroughProxy, type WriteThroughProxy } from "./cloud-proxy.js";
import { createStagedUploads, STAGED_UPLOAD_PATH_PREFIX, type StagedUploads } from "./cloud-staged-upload.js";
import {
  accountAnswer,
  accountIsForeign,
  baseIsForeign,
  decodeMirrorRecord,
  encodeMirrorRecord,
  normalizeBase,
  mirrorIsForeign,
  MANAGED_CLOUD_BASE,
} from "./cloud-origin.js";
import { createHostFetch } from "./host-pin-probe.js";
import { doorFetch } from "./tailnet-fetch.js";
import { createAdoptedDoor, DoorFileError, serialTail } from "./adopted-door.js";
import { operatorCaFiles } from "./operator-ca-fetch.js";
import { answerCloudProbe, CLOUD_PROBE_ROUTE } from "./cloud-probe.js";
import { ATTACHMENT_FILE_ROUTE, relayAttachmentToFile } from "./attachment-file.js";
import { isPersonRequest } from "./attention.js";
import { forWindow } from "./store-lanes.js";
import { createStatisticsUpkeep } from "./store-statistics.js";
/* Re-exported so the probe's existing importers keep one address for it. */
export { describeProbeFailure, probeCloudDoor, probeCloudServer, PROBE_DEADLINE_MS } from "./cloud-probe.js";
import type { Diagnostic } from "./log.js";
import { startEngineVitals } from "./vitals.js";
import { createSessionWatch, heldReadingOf, sameReading } from "./session-watch.js";
import {
  boundForUnwaited, deadlineIn, pairFlights, REVOKE_RESERVE_MS, revokeHeldSession, settledBy, SIGN_OUT_AT_HOST_MS,
} from "./pair-undo.js";
import { openApprovalReturn, type ApprovalReturn } from "./approval-return.js";
import { approvalAt, approvalPending, type ApprovalVerdict } from "./approval-verdict.js";

/**
 * The cloud engine — a read-only mirror of a hosted account, in the same stdio process the shell
 * spawns. Unlike `engine.ts` (the LOCAL organizer), a Cloud install must never become a second
 * organizer, so this module's import graph reaches NO IMAP adapter, lease or sync loop
 * (`cloud-engine-census.test.ts` fails the moment one enters), and `main.ts` refuses Cloud mode if
 * any `OHMAIL_IMAP_*` is set. It pulls (`cloud-mirror.ts`) over a bearer client and serves READS
 * from the mirror (`cloud-read.ts`), forwarding every WRITE to Cloud (`cloud-proxy.ts`; a failed
 * pull answers `503 offline_read_only`). Signed-out is a served STATE: it comes up pre-auth serving
 * `/health` and `/cloud/signin` (the PKCE verifier in memory only), and secrets travel the bridge.
 */

export interface CloudSidecarConfig {
  /** The desktop entry supplies its threaded store. */
  store?: typeof openLocalDb;
  /** Where the local mirror lives. Created if absent; locked while open. */
  dataDir: string;
  /** The shell's staging folder for a save (`OHMAIL_ATTACHMENT_STAGING_DIR`); absent, a save is refused. */
  attachmentStagingDir?: string;
  /** The hosted API base — the managed service's public default origin. */
  cloudUrl: string;
  /** The release this engine is a build of (`BAKED_ENGINE_VERSION`), named to the server in `x-ohmail-client`. */
  engineRelease?: string;
  /**
   * THE ONE SERVER A BROWSER HAND-OFF MAY BE PERFORMED AGAINST. Absent ⇒ {@link MANAGED_CLOUD_BASE}.
   *
   * A value rather than a constant for the reason `cloudUrl` is one — a test, and a staging
   * deployment, are talking to a hosted service at an address that is not the production one, and a
   * hardcoded comparison would refuse the ceremony there while claiming to be about the ceremony's
   * meaning. Production never sets it; `main.ts` composes no such variable.
   */
  handoffBase?: string;
  /** The bearer/refresh pair the shell passes on FIRST launch. Absent on later launches (sealed). */
  tokens?: CloudTokens;
  /**
   * The mailbox address this account mirrors — the local identity's address.
   *
   * **`null` ONLY on a paired door or the pending door** — a link names a computer, and the pending
   * door's first claim names its account (`identityPending`). It is `null` and never `""`, because
   * an empty string is an address that was configured and is blank — `sameOwner("")` matches
   * nothing, and a mirror recorded that way is thrown away on every launch.
   */
  address: string | null;
  /**
   * THE HOSTED DOOR BOOTED BEFORE ITS ACCOUNT IS KNOWN — the browser approval's first boot, with
   * `address: null`. The first sign-in adopts the account it reads from the hosted service: it
   * CREATES `doorFile` (this install's `config.json`) once and records the mirror's owner. Absent
   * on every other door. See `adopted-door.ts`.
   */
  identityPending?: { doorFile: string };
  displayName?: string;
  /** The per-install key ring, for the token seal. Absent ⇒ tokens live in memory for this launch. */
  keks?: Record<number, Buffer>;
  /**
   * A TEST SEAM: the computer the seal is bound to, null for one that cannot name itself. Absent,
   * the engine reads the platform's (`machine-binding.ts`). Never from the environment, the bridge
   * or `main.ts`.
   */
  machineBinding?: string | null;
  log?: Diagnostic;
  now?: () => Date;
  /** Injected for tests; production dials the real hosted API. */
  fetchImpl?: typeof fetch;
  /**
   * The fingerprint of the desktop this install paired with — present only on the desktop-host
   * door, turning every connection into a pinned one. No CA vouches for a machine on someone's
   * network, so trust comes from the pairing ceremony: the link carried `SHA-256(SubjectPublicKeyInfo)`
   * of the door's key, which is all this install accepts (see `host-pin-probe.ts` — the cert is a
   * cache, the KEY is the identity). ABSENT means UNPINNED, correct for the hosted service and a
   * self-host box (verified against the platform trust store); a desktop-host door refuses a link
   * with no fingerprint. An explicit {@link fetchImpl} wins — the test seam, unreachable from config.
   */
  hostPin?: string;
  /** The paired desktop is reached by its tailnet name, with no pin: `tailnet-fetch.ts` dials it. */
  tailnetDoor?: boolean;
  /**
   * Where the operator's certificate authority is read from — the shell's one path
   * (`OHMAIL_OPERATOR_CA_FILE`), named by every refusal about it. Absent on an engine started by
   * hand, which reads `cloud-ca.pem` in {@link dataDir}; see `operator-ca-fetch.ts`.
   */
  operatorCaFile?: string;
  pageLimit?: number;
  pollIntervalMs?: number;
  /** Test-only, the mirror's wait after a refused account's pull; production takes its minute. */
  walledPollMs?: number;
  /** How long `/search` waits for the account before the mirror answers; absent, `ACCOUNT_FIRST_BOUND_MS`. */
  accountFirstBoundMs?: number;
  /**
   * Told what the boot is about to spend its time on — the same narration, and the same consumer
   * (`main.ts` turning it into `phase` frames), as the local engine's. See `SidecarConfig.onPhase`.
   */
  onPhase?: (phase: CloudBootPhase, progress?: MigrationProgress) => void;
  /** Told once when the mirror's store ends under it — the local engine's `SidecarConfig.onStoreFatal`. */
  onStoreFatal?: (fatal: Error) => void;
  /**
   * Told the mailbox this launch serves when `ready` could not name one (a paired install, or a
   * store with no mailbox yet: the world has no row until the first mailbox list lands) —
   * `main.ts` writes it as a `mailbox` frame. Awaited before any answer that depends on it goes out.
   */
  onServedMailbox?: (mailboxId: string) => Promise<void>;
  /** The same signed-in state /health reports, on activation and loss. */
  onSignedIn?: (signedIn: boolean) => void;
  /** A sign-in's or pairing's wait for that name — {@link PAIR_SERVED_WAIT_MS}; a test shortens it. */
  pairServedWaitMs?: number;
}

/** The cloud door's boot phases. Identical to the local door's: the two share `openLocalDb`. */
export type CloudBootPhase = LocalDbOpenPhase | "preparing";

export interface CloudSidecar {
  readonly db: LocalDb;
  readonly world: LocalWorld;
  /** The mailbox this launch serves: `world.mailboxId`, or the one named after it (`onServedMailbox`). */
  servedMailboxId(): string;
  /** The per-launch bearer token for the LOCAL bridge. In memory only. */
  readonly sessionToken: string;
  /** `Request → Response` over the mirror (reads) + the write-through proxy — the stdio surface. */
  handle(req: Request): Promise<Response>;
  /** Pull the hosted feed now, then poll. A signed-out engine does nothing and does not throw. */
  start(): Promise<void>;
  /** Stop polling, close and unlock the database. */
  stop(): Promise<void>;
  /** Is the hosted account reachable? Surfaced in `/health` and the ready frame. */
  online(): boolean;
  /** Is there a session at all? False on a pre-auth launch and after a sign-out. */
  signedIn(): boolean;
  /**
   * Is the mirror mid-pull right now? For the shutdown line, which used to report only the stdio
   * host's in-flight request count — a number that is zero precisely when a drain is what the quit
   * is waiting for, so it said "nothing in flight" about the thing holding everything up.
   */
  mirrorDraining(): boolean;
  /** Answer every held `GET /cloud/session/wait` now and hold no new one — before a quit waits. */
  releaseHeld(): void;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const quiet = (r: SyncResponse): boolean =>
  !r.hasMore && r.changes.creates.length + r.changes.updates.length + r.changes.moves.length + r.changes.deletes.length === 0;

/**
 * THE DRAIN THAT WAITS ON A FOLLOW-UP CHAIN. A window drain with nothing new, while a write the
 * echo bound cut is still being pulled, is asked again at every page the mirror commits, so the
 * drain that follows the answer carries the write the moment this copy holds it. It ends with the
 * last live chain and never past `capMs` from the ask; a second drain on the same `key` (cursor,
 * limit, types) shares the first one's wait.
 */
export function drainOnFollowUp(
  held: Map<string, Promise<SyncResponse>>,
  key: string,
  mirror: Pick<CloudMirror, "followUps" | "awaitFollowUp">,
  ask: () => Promise<SyncResponse>,
  first: SyncResponse,
  capMs: number = FOLLOW_UP_CAP_MS,
): Promise<SyncResponse> {
  if (!quiet(first) || mirror.followUps() === 0) return Promise.resolve(first);
  const live = held.get(key);
  if (live) return live;
  const wait = (async (): Promise<SyncResponse> => {
    const end = performance.now() + capMs;               // monotonic: a step back cannot stretch the hold
    let result = first;
    while (quiet(result) && mirror.followUps() > 0 && performance.now() < end) {
      if (!(await mirror.awaitFollowUp(end - performance.now()))) break;
      result = await ask();
    }
    return result;
  })().finally(() => { held.delete(key); });
  held.set(key, wait);
  return wait;
}

/**
 * A QUEUE ANSWER READ WHILE THIS MIRROR BOOTSTRAPS. The queue relays live from the account, so it
 * stops listing a sender decided on another device long before the replay brings the rule here.
 * The answer says so (`copyBehind`), and the window then keeps that sender's held mail at the gate
 * rather than in the Ohbox; the rules are asked for again, so the rule lands at the next page. A
 * body that is not a queue page passes untouched. The answer is rebuilt as JSON, so the upstream
 * headers do not travel with it; nothing reads one on this route.
 */
export async function queueAheadOfTheCopy(
  res: Response,
  mirror: Pick<CloudMirror, "askRulesRefresh">,
): Promise<Response> {
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  if (body === null || typeof body !== "object" || !Array.isArray((body as { items?: unknown }).items)) return res;
  mirror.askRulesRefresh();
  // The mark is the wire's own name for it: renamed there alone, or here alone, this line does not compile.
  return json({ ...(body as object), copyBehind: true } satisfies Pick<AnswerOf<"GET /screener">, "copyBehind">, res.status);
}

/**
 * Add the hosted message count to a local `GET /mailboxes` answer, per mailbox that has one. The
 * window's status strip needs two numbers; in Cloud mode only one is local (`cloud-read.ts` serves
 * the list from the mirror), and the other is what the mirror drains toward, learned from the hosted
 * `?counts=1` on its own cadence. It writes `hostedMessageCount`, NOT `messageCount`: the latter is
 * the shared DTO field, so filling it here would make the strip compare the mirror against itself.
 * ABSENT, NEVER ZERO — a mailbox the map has nothing for is left as the read produced it, since `0`
 * asserts an empty account. A non-JSON or non-list body passes through untouched (a decoration).
 */
async function decorateHostedCounts(
  res: Response,
  counts: ReadonlyMap<string, number>,
): Promise<Response> {
  if (counts.size === 0) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    const id = (row as { id?: unknown })?.id;
    const n = typeof id === "string" ? counts.get(id) : undefined;
    return typeof n === "number" ? { ...(row as object), hostedMessageCount: n } : row;
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * Add the hosted first-import stamp to a local `GET /mailboxes` answer, per mailbox that has one
 * (`CloudMirror.hostedImports`). The row's own `initialImportCompletedAt` is this MIRROR's first
 * pull; the Screener dates a Cloud claim against the ACCOUNT's import, so the shell reads this one
 * for that (`hostedImportCompletedAt`). Absent when the map has nothing for a row.
 */
async function decorateHostedImports(
  res: Response,
  imports: ReadonlyMap<string, string | null>,
): Promise<Response> {
  if (imports.size === 0) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    const id = (row as { id?: unknown })?.id;
    return typeof id === "string" && imports.has(id) ? { ...(row as object), hostedImportCompletedAt: imports.get(id) } : row;
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * Put the ACCOUNT's gap offer (mail 0151, 0158) on a local `GET /mailboxes` answer, both counts, per mailbox the last
 * refresh carried one for (`CloudMirror.hostedGaps`). The row read from this store says nothing about
 * it: the window is the account's and the mirror stores none of it, so without this the offer the
 * account counted reached no Cloud-paired window. A row the map has nothing for is left as read.
 */
async function decorateHostedGaps(
  res: Response,
  gaps: ReadonlyMap<string, HostedGap | null>,
): Promise<Response> {
  if (gaps.size === 0) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    const id = (row as { id?: unknown })?.id;
    if (typeof id !== "string" || !gaps.has(id)) return row;
    const gap = gaps.get(id) ?? null;
    return { ...(row as object), gapLetters: gap?.letters ?? null, gapStrangers: gap === null ? null : gap.strangers ?? 0 };
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * WHO IS ASKED FOR A SENDER NAME IS THE ACCOUNT'S TO SAY. This store's own read would work an offer out of the local
 * user's name, so whatever it says is dropped, and the account's offer (`CloudMirror.hostedNameOffers`) stands on a row
 * that mirrors neither a name nor a decision: an answer given here writes the row before the next refresh.
 */
async function decorateHostedNameOffers(res: Response, offers: ReadonlyMap<string, string>): Promise<Response> {
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row: { id?: unknown; displayName?: unknown; senderNameDecidedAt?: unknown }) => {
    const { senderNameOffer: _own, ...rest } = row as Record<string, unknown>;
    const offer = typeof row.id === "string" && !row.displayName && !row.senderNameDecidedAt ? offers.get(row.id) : undefined;
    return offer === undefined ? rest : { ...rest, senderNameOffer: offer };
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * Put the ACCOUNT's own scan stamp on every row of a Cloud-door `GET /mailboxes` answer
 * (`CloudMirror.hostedSyncs`): the row's `lastSyncAt` is this mirror's pull, not Cloud's check of
 * the mailbox. The key is set on EVERY row, `null` while the map has nothing for it (before the
 * first hosted refresh), so the Ohbox's "Checked" line never falls back to the pull time.
 */
async function decorateHostedSyncs(
  res: Response,
  syncs: ReadonlyMap<string, string | null>,
): Promise<Response> {
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    if (row === null || typeof row !== "object") return row;
    const id = (row as { id?: unknown }).id;
    return { ...(row as object), hostedLastSyncAt: typeof id === "string" ? syncs.get(id) ?? null : null };
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * Put the server's word on fetching on a hosted-door `GET /mailboxes` answer
 * (`CloudMirror.hostedFetching`): this store's own read answers `null` on every row (nothing here
 * fetches), so without it the window showed a healthy account while its server fetched nothing,
 * and only the pull's relayed answer said so. A row the map has nothing for is left as read.
 */
async function decorateHostedFetching(
  res: Response,
  fetching: ReadonlyMap<string, HostedFetching>,
): Promise<Response> {
  if (fetching.size === 0) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    const id = (row as { id?: unknown })?.id;
    return typeof id === "string" && fetching.has(id) ? { ...(row as object), fetching: fetching.get(id) ?? null } : row;
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * Put Cloud's filing figures on a Cloud-door `GET /mailboxes` answer (`CloudMirror.hostedFilings`):
 * the mirror writes every filing it copies as settled, so its own `filing` always reads "none wait"
 * and the strip and the Settings block never showed what Cloud holds stuck. A row the map has nothing
 * for is left as read. Try again and Leave are relayed to Cloud, which refreshes the map.
 */
async function decorateHostedFilings(
  res: Response,
  filings: ReadonlyMap<string, HostedFiling>,
): Promise<Response> {
  if (filings.size === 0) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const decorated = items.map((row) => {
    const id = (row as { id?: unknown })?.id;
    const f = typeof id === "string" ? filings.get(id) : undefined;
    return f === undefined ? row : { ...(row as object), pendingMoves: f.pendingMoves, filing: f.filing };
  });
  return json({ ...(body as object), items: decorated }, res.status);
}

/**
 * This computer's copy refused its own pull, beside `storage`. Not the local door's
 * `MAILBOX_STORE_REFUSED`: a paired host's own token is copied into the mirror and says the host's store.
 */
export const MIRROR_STORE_REFUSED_DETAIL = "MIRROR_STORE_REFUSED";

/**
 * THE STORE-STUCK DISCLOSURE. The mirrored rows carry the HOSTED account's status — healthy —
 * so a mirror that cannot STORE what it pulls looked settled (the released 0.20.0's first-sync
 * 23503 wedge). While the mirror holds refused rows, every served row is overlaid `status:
 * "error", errorCode: "storage"` and `storeRefusals` — how many, how many "Sync now" retries,
 * and whether the count is exact — so the strip and both Settings panes can say the number.
 * The count is the ACCOUNT's (one mirror), hence on every row. Derived at read time, never written.
 * A store that refuses the pull itself ({@link CloudMirror.storeFault}) holds no count and copies
 * nothing new: every live row then says this computer's copy is stuck instead.
 */
async function decorateStoreStuck(
  res: Response,
  quarantined: { count: number; retrying: number; exact: boolean },
  storeFaultSince: string | null = null,
): Promise<Response> {
  if (quarantined.count === 0 && storeFaultSince === null) return res;
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return res;
  }
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) return res;
  const overlaid = items.map((row) => {
    if (!row || typeof row !== "object") return row;
    if (storeFaultSince !== null) {
      return (row as { status?: unknown }).status === "disabled" ? row
        : { ...(row as object), status: "error", errorCode: "storage", errorDetail: MIRROR_STORE_REFUSED_DETAIL };
    }
    return {
      ...(row as object), status: "error", errorCode: "storage",
      storeRefusals: { count: quarantined.count, retrying: quarantined.retrying, exact: quarantined.exact },
    };
  });
  return json({ ...(body as object), items: overlaid }, res.status);
}

/**
 * The file recording which hosted account this cloud mirror was bootstrapped for: one JSON object
 * naming the ADDRESS, the SERVER's base URL and, once a server named it, the account
 * (`encodeMirrorRecord` in `cloud-origin.ts`; a legacy one-line record is still read).
 *
 * It held the address alone until there was a third door. See `cloud-origin.ts` for why the server
 * had to join it — in one sentence: the mirror directory is keyed by MODE, so `me@example.com` on
 * the hosted service and `me@example.com` on an operator's own server were the same owner by this
 * file's own comparison, and shared one database.
 */
export const MIRROR_OWNER_FILE = "mirror-owner";

/**
 * How two addresses are compared for the purpose of "is this the same account".
 *
 * One function rather than two spellings, because the launch check and the sign-in check must
 * agree exactly: a difference of case or padding that one of them read as a change of owner and
 * the other did not would be a discard on every launch, or a foreign session admitted.
 */
const sameOwner = (v: string): string => v.trim().toLowerCase();

/**
 * The address this mirror was bootstrapped for, or null when the marker file is ABSENT. Written by
 * {@link enforceMirrorOwner} at construction, so from the moment the engine serves it holds exactly
 * the address the local world was built for and reads are scoped by. A file that EXISTS AND IS
 * EMPTY returns `""`, deliberately distinct: absent means "predates the marker" (adopted), empty
 * means "a write was torn" (an owner that cannot be established and must never read as a match) —
 * collapsing the two would turn a crash between the discard and the rewrite into the one thing this
 * whole mechanism exists to refuse.
 */
export function readMirrorOwner(dataDir: string): string | null {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? null : decodeMirrorRecord(raw).address;
}

/**
 * The SERVER this mirror was bootstrapped against, or null when the record does not name one.
 *
 * Null is a real and common answer rather than a defect, and it is the whole reason
 * {@link baseIsForeign} defaults to "not foreign": every install written before this line existed
 * has a one-line record, and there was only ever one server for it to have been written by.
 */
export function readMirrorBase(dataDir: string): string | null {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? null : decodeMirrorRecord(raw).base;
}

/**
 * The ACCOUNT this directory's mail belongs to, as a server named it, or null when none has.
 *
 * Null is the ordinary answer for every install that predates the pairing door and for every
 * composition that does not name accounts — see `MirrorRecord.account`, and `accountIsForeign`,
 * which is the only thing allowed to decide anything from it.
 */
export function readMirrorAccount(dataDir: string): string | null {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? null : decodeMirrorRecord(raw).account;
}

/**
 * Is this directory waiting for a discard that has not happened yet? The DURABLE answer, read from
 * the record rather than a process flag — the flag says what THIS process did, and every caller
 * here asks what state the DIRECTORY is in. A pairing stages a discard by stamping the record;
 * until a construction performs it, the mail on disk belongs to the world being left while the
 * record already names the world being arrived at. An EMPTY record is pending too: a removal is owed
 * and could not be written ({@link orderMailRemoved}). `false` for an absent or damaged record: the
 * next launch settles that one, and no pairing is refused for it.
 */
export function readMirrorDiscardPending(dataDir: string): boolean {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? false : decodeMirrorRecord(raw).discardPending;
}

function readMirrorRecordRaw(dataDir: string): string | null {
  const ownerPath = join(dataDir, MIRROR_OWNER_FILE);
  if (!existsSync(ownerPath)) return null;
  return readFileSync(ownerPath, "utf8");
}

/** Torn by a full disk or a power cut, it names nobody, and the next launch throws the copy away and signs the person out. */
function writeMirrorRecord(dataDir: string, ...record: Parameters<typeof encodeMirrorRecord>): void {
  writeAtomicIfNew(join(dataDir, MIRROR_OWNER_FILE), encodeMirrorRecord(...record), 0o600);
}

/**
 * The record that has the next launch remove the mail. Where the disk refuses it, the old one would stand and keep that
 * mail: it is emptied instead, which needs no room, names nobody, lets nobody in and has everything removed.
 */
function orderMailRemoved(dataDir: string, ...record: Parameters<typeof encodeMirrorRecord>): void {
  try {
    writeMirrorRecord(dataDir, ...record);
  } catch (err) {
    try { truncateSync(join(dataDir, MIRROR_OWNER_FILE)); } catch { /* the refusal below is said */ }
    throw err;
  }
}

/**
 * One mirror, one account — enforced before the database is opened. The cloud directory is keyed by
 * MODE, not account, and `ensureLocalWorld` reuses one `accounts` row, so re-pointing the door at a
 * DIFFERENT hosted address would reopen a database holding the previous account's mail under the
 * `accountId` the new session reads by — the worst failure shape this product has (measured). The
 * mirror is a CACHE, so the answer is to discard and re-bootstrap, never reconcile two accounts (the
 * sealed session and cursor go with it). Called under the directory's lock, idempotent, marker-less
 * installs adopted. A mirror belongs to an account on a SERVER, so `cloudUrl` is compared as hard as the
 * address; sign-in and pair-redeem re-ask after the database is open (this settles only a launch).
 */
export function enforceMirrorOwner(
  dataDir: string,
  /** `null` on a paired door, which is configured with no mailbox address — see below. */
  address: string | null,
  /** The base this launch is configured to dial — `CloudSidecarConfig.cloudUrl`. */
  cloudUrl: string,
  log?: Diagnostic,
  /** The pending door: `address` is null because nobody knows it yet, not because none is owed. */
  opts: { identityPending?: boolean } = {},
): boolean {
  /* ── THE ADDRESS IS COMPARED ONLY WHEN BOTH SIDES CARRY ONE ─────────────────────────────
     A paired door is configured with no address at all: a pairing link names a computer, and which
     mailboxes this install reads is the host's answer. So `null` here is not an owner that fails to
     match — it is the absence of a claim, and a comparison against it would discard a healthy
     mirror on every single launch. The SERVER half is untouched and is what protects this door:
     `cloudUrl` is the host's own origin, unique per machine, and re-pointing at a different one
     still discards. The ACCOUNT recorded by the pairing redeem is the third, and it is the only
     one that can see a host reinstalled at the same address. */
  const served = address === null ? null : sameOwner(address);
  // Whoever the copy belongs to, a half-finished write of an earlier launch outlives neither its owner nor a sign-out.
  removeStagedLeftovers(dataDir, ["cloud-cursor.json", "cloud-tokens.seal", MIRROR_OWNER_FILE]);
  /* NULL WHEN IT DOES NOT PARSE, never the raw value. A base that is not a URL cannot be compared
     with anything, so recording it would be recording a fact this file's own predicate must then
     ignore — and it would put an arbitrary string into the record for no reader. `null` says
     exactly what is true: this launch's server could not be established, so no future launch is
     told it disagreed with one. `baseIsForeign`'s one-sided default is the same answer. */
  const servedBase = normalizeBase(cloudUrl);
  const priorRaw = readMirrorRecordRaw(dataDir);
  const priorRecord = priorRaw === null ? null : decodeMirrorRecord(priorRaw);
  const prior = priorRecord?.address == null ? null : sameOwner(priorRecord.address);
  const addressChanged = prior !== null && served !== null && prior !== served;
  /**
   * Which server the state already in this directory belongs to. `null` means "nothing here to
   * protect" and is the only reading that may skip the comparison; everything else resolves to a
   * base, because a Cloud directory holding anything was filled by SOME server. A record naming one
   * is the ordinary case; a record naming NONE is an earlier one-line marker (compared against that);
   * NO record but state on disk is a real upgrade state (the seal predates the marker), which gating
   * the comparison on the record missed — that profile kept its seal and had the hosted bearer
   * activated against whatever server the door pointed at; a genuinely empty directory is adopted.
   */
  /* A COPY OF A STORE, OR A FOLDER ONE WAS MOVED ASIDE INTO, IS STATE TOO (`store-copies.ts`): a
     directory holding nothing else is judged by it, never adopted as empty. */
  const holdsCloudState = ["pgdata", "cloud-cursor.json", "cloud-tokens.seal"].some((f) =>
    existsSync(join(dataDir, f)),
  ) || storeCopiesStand(dataDir);
  const serverChanged = mirrorIsForeign(priorRecord, holdsCloudState, servedBase ?? cloudUrl.trim());
  /* ── A DISCARD THE LAST RUN ASKED FOR, EXPLICITLY ────────────────────────────────────────────
     A pairing told to start over cannot throw the mirror away itself: at redeem time `pgdata` is an
     OPEN database, and removing it under the process holding it corrupts that process. So it stages
     the discard here, where the constructor already does one correctly, before anything is opened.
     It is a POSITIVE flag written by one route on one explicit instruction — never inferred, and
     never a default. */
  const askedToStartOver = priorRecord?.discardPending === true;
  /* WHOSE THE WINDOW'S QUEUED CHANGES ALREADY HERE ARE: the prior record's account and server (a
     legacy record's server is the managed one, as `mirrorIsForeign` reads it); with no record, this
     launch's; nobody's when the record cannot establish one. The ownerless file an earlier build
     wrote goes to that owner before anything below reads or removes a file, or is set aside unread. */
  const priorBase = priorRecord === null
    ? servedBase ?? cloudUrl.trim()
    : priorRecord.legacy ? normalizeBase(MANAGED_CLOUD_BASE) : priorRecord.base === null ? null : normalizeBase(priorRecord.base);
  const priorAddress = priorRecord === null ? address : priorRecord.address;
  const priorOwnerKey = priorBase === null || (priorRecord?.legacy === true && priorAddress === "")
    ? null
    : windowOutboxOwnerKey({ address: priorAddress, base: priorBase });
  adoptLegacyWindowOutbox(dataDir, priorOwnerKey, log);
  const foreign = addressChanged || serverChanged || askedToStartOver;
  /* A REVOKED SESSION'S COPY, owed by the record (a run that removed the mail and stopped short of
     its files) or by a kept revoke with no seal beside it (a crash before the discard, an older
     build): gone before anything opens it. The rewrite below drops the flag once the files are gone. */
  let revokedCopyLeft = false;
  if (!foreign && (priorRecord?.revoked === true || refusalOwesCopy(dataDir))) {
    for (const name of REVOKED_COPY_FILES) rmSync(join(dataDir, name), { recursive: true, force: true });
    /* …AND EVERY EARLIER COPY OF THAT MAIL BESIDE IT, before either flag is dropped. One that
       cannot be removed keeps both flags, so the next launch comes back here. */
    try {
      forgetStoreCopies(dataDir, "session_revoked", log);
      markRefusalCopyRemoved(dataDir);
    } catch {
      /* A copy left: said by the removal's own line; the record keeps `revoked` and the next launch returns here. */
      revokedCopyLeft = true;
    }
    log?.("cloud_revoked_copy_removed", {
      reason: "the hosted session was revoked, so the database it left on this computer was removed before this launch opened it",
    });
  }
  if (foreign) {
    /* THE SEAL SURVIVES A STAGED DISCARD, and this is the one asymmetry in this function. A
       start-over pairing has ALREADY sealed the new world's session — that is what it was for —
       and it is sitting in this directory waiting for this launch. Removing it here would spend
       somebody's single-use pairing code and then throw away the session it bought, leaving them
       at a sign-in screen with a code that no longer works. The mirror and cursor are the previous
       world's and go; the credential is the NEW world's and stays.

       On every other path nothing has been sealed for the world being arrived at, so the seal
       there belongs to the world being left and must go — an EMPTIED record among them, which
       owes a removal and was written by no pairing. */
    const pairedAnew = askedToStartOver && priorRecord?.legacy !== true;
    const stale = pairedAnew && !addressChanged && !serverChanged
      ? ["pgdata", "cloud-cursor.json"]
      : ["pgdata", "cloud-cursor.json", "cloud-tokens.seal", SESSION_MARKER_FILE, SESSION_REFUSED_FILE];
    /* THE WINDOW'S QUEUED CHANGES ARE THEIR OWNER'S, not the directory's: a launch for another account
       or server opens and removes none, and they wait for their own sign-in. Only the person's own
       start-over, on the same account and server, takes the changes of the record that asked for it. */
    if (askedToStartOver && !addressChanged && !serverChanged && priorOwnerKey !== null) {
      stale.push(...windowOutboxFilesOf(priorOwnerKey));
    }
    // The database, its cursor and (usually) the previous account's sealed session are all stale.
    // Remove them so the new account bootstraps from empty rather than inheriting a stranger's mail.
    for (const name of stale) {
      rmSync(join(dataDir, name), { recursive: true, force: true });
    }
    /* EVERY EARLIER COPY OF THE PREVIOUS WORLD'S MAIL GOES WITH ITS MIRROR, before the record below
       names the new owner: no account inherits a copy another account's mail was kept in. One
       that cannot be removed fails this launch here, with the record still naming the old world. */
    forgetStoreCopies(dataDir, addressChanged || serverChanged ? "owner_changed" : "started_over", log);
    // Never the addresses, and never the two SERVERS either. Which mailbox was served before and
    // which is served now are the exact identifying signal the sidecar log census exists to keep
    // off the line — and an operator's own hostname identifies them at least as sharply as their
    // address does. An operator needs to know a foreign mirror was discarded, not whose it was.
    //
    // WHICH of the two comparisons demanded it does go on the line, because it tells "I switched
    // accounts" from "I moved this install to another server" and an operator reading a wiped
    // mirror needs to know which of those they did. It travels as `reason` — one of two FIXED
    // sentences chosen here, never composed from either value — rather than as two new field
    // names, so nothing about this widens `ALLOWED_FIELDS`. `prior`/`served` stay local.
    log?.("cloud_mirror_reset_on_owner_change", {
      changed: true,
      reason: addressChanged
        ? "the mailbox address this mirror was bootstrapped for is not the one being served"
        : serverChanged
          ? "this install has been pointed at a different server than the mirror was bootstrapped " +
            "against, so the mirror and the session sealed for the previous server are discarded"
          : "the last pairing was told to start over, so the mail this install held for the " +
            "previous account is discarded and the newly paired session keeps its place",
    });
  }
  mkdirSync(dataDir, { recursive: true });
  /* THE ACCOUNT IS CARRIED FORWARD, NOT REWRITTEN — this rewrite happens on EVERY launch, and a
     record composed from what this launch happens to know would drop the account the pairing
     redeem wrote and silently un-bind the directory. Carried only when the mirror SURVIVED: a
     discard is a new world, and keeping the previous world's account would then refuse the very
     re-pairing the discard exists to allow. */
  /* THE FLAG IS CLEARED BY BEING REWRITTEN WITHOUT IT — a staged discard that survived its own
     launch would throw the mirror away on every launch afterwards, which is a mailbox that never
     finishes syncing and no message anywhere saying why.

     AND THE ACCOUNT SURVIVES A STAGED DISCARD, unlike the other two: a start-over pairing wrote the
     NEW world's account id in the same breath as the flag, so it is not the discarded world's and
     clearing it would un-bind the directory the pairing had just bound. */
  /* THE PENDING DOOR KEEPS THE ACCOUNT IT FOUND. It launches knowing no address, and rewriting the
     record with none would make a directory holding another account's mail read as unowned — which
     the first claim would then adopt. A surviving mirror keeps its owner; a discarded one has none. */
  const recordedAddress = opts.identityPending === true && !foreign
    ? priorRecord?.address ?? null
    : served;
  writeMirrorRecord(
    dataDir,
    recordedAddress,
    servedBase,
    addressChanged || serverChanged ? null : priorRecord?.account ?? null,
    false,
    // AN ERASED ACCOUNT IS SAID ACROSS THE DISCARD that removed its mirror, until a session writes
    // a record of its own. Another address or server is another world with nothing to say.
    !addressChanged && !serverChanged && priorRecord?.erased === true,
    revokedCopyLeft,
  );
  return foreign;
}

/** Did this directory's hosted account get erased? From the record; `false` for none. */
export function readMirrorErased(dataDir: string): boolean {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? false : decodeMirrorRecord(raw).erased;
}

/** Drop the erased flag from the record and keep every other field; nothing to do when unset. */
export function clearMirrorErased(dataDir: string): void {
  const raw = readMirrorRecordRaw(dataDir);
  if (raw === null) return;
  const r = decodeMirrorRecord(raw);
  if (!r.erased) return;
  writeMirrorRecord(dataDir, r.address, r.base, r.account, r.discardPending, false, r.revoked);
}

/** Does a revoked session still owe this directory's database files? From the record; `false` for none. */
export function readMirrorRevoked(dataDir: string): boolean {
  const raw = readMirrorRecordRaw(dataDir);
  return raw === null ? false : decodeMirrorRecord(raw).revoked;
}

/** Drop the revoked flag from the record and keep every other field; nothing to do when unset. */
function clearMirrorRevoked(dataDir: string): void {
  const raw = readMirrorRecordRaw(dataDir);
  if (raw === null) return;
  const r = decodeMirrorRecord(raw);
  if (!r.revoked) return;
  writeMirrorRecord(dataDir, r.address, r.base, r.account, r.discardPending, r.erased, false);
}

/** What a revoked session's copy leaves on disk once its mail is out of the database. */
const REVOKED_COPY_FILES = ["pgdata", "cloud-cursor.json"] as const;

/** The refresh door's code for a session ended at its server: Devices, signing out everywhere, a credential change, a reuse sweep. */
const SESSION_REVOKED = "refresh_revoked";

/**
 * THE REFUSAL AN EARLIER RUN HEARD, for the next launch: its teardown removes the seal, so that
 * launch is pre-auth and would greet the person as a first run. The code, its time and a reuse
 * sweep's cause, nothing more.
 */
const SESSION_REFUSED_FILE = "cloud-session-refused.json";

/** The kept refusal, or null; a file that does not read as one says nothing, and only {@link REUSE_CAUSE} is a cause. */
function readSessionRefused(dataDir: string): { code: string; since: string; cause?: typeof REUSE_CAUSE } | null {
  try {
    const raw = readFileSync(join(dataDir, SESSION_REFUSED_FILE), "utf8");
    const v = JSON.parse(raw) as { code?: unknown; since?: unknown; cause?: unknown } | null;
    if (typeof v?.code !== "string" || !REFUSAL_CODES.has(v.code)) return null;
    if (typeof v.since !== "string" || !Number.isFinite(Date.parse(v.since))) return null;
    return { code: v.code, since: v.since, ...(v.cause === REUSE_CAUSE ? { cause: REUSE_CAUSE } : {}) };
  } catch {
    return null;
  }
}

/**
 * Does the kept refusal still owe this directory's copy? A revoke an earlier run heard, no seal beside
 * it (a later sign-in seals one), and not yet marked removed — so the database a launch makes after
 * the removal is that launch's, and the next one does not remove it again.
 */
function refusalOwesCopy(dataDir: string): boolean {
  if (existsSync(join(dataDir, "cloud-tokens.seal"))) return false;
  try {
    const v = JSON.parse(readFileSync(join(dataDir, SESSION_REFUSED_FILE), "utf8")) as { code?: unknown; copyRemoved?: unknown } | null;
    return v?.code === SESSION_REVOKED && v.copyRemoved !== true;
  } catch {
    return false;
  }
}

/** Mark a kept revoke's copy removed; the refusal itself is still said at the next launch. */
function markRefusalCopyRemoved(dataDir: string): void {
  const path = join(dataDir, SESSION_REFUSED_FILE);
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> | null;
    if (v === null || typeof v !== "object" || v.code !== SESSION_REVOKED || v.copyRemoved === true) return;
    writeAtomic(path, JSON.stringify({ ...v, copyRemoved: true }), 0o600);
  } catch {
    /* none kept, or unreadable: it owes nothing */
  }
}

/**
 * A revoked session's database files and every earlier copy of that mail beside them, then the
 * record's flag and the kept refusal's mark, in that order: a copy left keeps both.
 */
function removeRevokedCopy(dataDir: string, log?: Diagnostic): void {
  for (const name of REVOKED_COPY_FILES) rmSync(join(dataDir, name), { recursive: true, force: true });
  forgetStoreCopies(dataDir, "session_revoked", log);
  clearMirrorRevoked(dataDir);
  markRefusalCopyRemoved(dataDir);
}

/** How long a sign-out waits for the server to end the session it held. */
export { SIGN_OUT_AT_HOST_MS };

/**
 * How long a pairing's answer waits for the first mailbox list to name the served mailbox. One
 * hosted read on the network the link named; past this the answer goes without it and the
 * window's lifecycle poll opens the mail when the name arrives.
 */
export const PAIR_SERVED_WAIT_MS = 10_000;


export async function createCloudSidecar(config: CloudSidecarConfig): Promise<CloudSidecar> {
  /**
   * The transport for a question about somebody else's address — the injected seam, NEVER the one
   * this door is pinned to. Captured before the pinning below, because after it `config.fetchImpl`
   * is either the test seam or the transport built for the CONFIGURED host: a candidate probe that
   * read it asked "is there an ohmail server at the address I just typed" over the transport of the
   * door the person is trying to LEAVE, so a self-hosted server that was up read as unreachable
   * (`cloud-probe-candidate-transport.test.ts`). The NO-CANDIDATE arm still reads `config.fetchImpl`
   * — it asks about the door this engine IS on, which belongs on that door's pinned connection.
   */
  const injectedFetch = config.fetchImpl;
  /* THE ONE SEAM. Everything this engine says to its server goes through the `fetchImpl` the
     bearer client, the mirror, the proxy and the wake channel are all handed — so pinning is done
     once, here, rather than at four call sites where the fifth would be the one that forgot. */
  const hostFetch = config.fetchImpl !== undefined ? undefined
    : (config.hostPin ?? "").trim() !== "" ? createHostFetch({
        origin: config.cloudUrl,
        pin: config.hostPin!.trim(),
        dataDir: config.dataDir,
        ...(config.log ? { log: config.log } : {}),
      })
    : config.tailnetDoor ? doorFetch(config.cloudUrl)
    : undefined;
  if (hostFetch) config = { ...config, fetchImpl: hostFetch };
  const log = config.log;
  const now = config.now ?? ((): Date => new Date());

  /**
   * The server's base, canonicalized once — nothing below reads the raw value. Every URL is
   * `${base}${path}`, and the base is a string the WINDOW can choose (`engine_configure`), so a base
   * carrying a FRAGMENT turns concatenation into a different request — `http://host#/` + `/hello` is
   * `http://host#//hello`, the fragment is never sent, and `GET /` goes out instead (every route
   * collapses the same way). So the base is parsed and re-composed as scheme + host + path, so a
   * query, fragment or embedded credentials cannot survive into any request. A base that will not
   * parse REFUSES THE LAUNCH — continuing with the raw value is the hazard, and a default would
   * silently point the install at a server nobody chose.
   */
  const cloudBase = normalizeBase(config.cloudUrl);
  if (cloudBase === null) {
    throw new Error(
      "OHMAIL_CLOUD_URL is not a server address this engine can dial: it must be http or https, " +
        "with no query, fragment or embedded credentials.",
    );
  }
  /** The release this engine names itself with, spread into every door that dials a server (`client-name.ts`). */
  const engineNamed: { clientRelease?: string } = config.engineRelease ? { clientRelease: config.engineRelease } : {};

  // ── THE BOOT CLOCK — the same bracket `engine.ts` puts round its own constructor ─────────
  //
  // Started before `enforceMirrorOwner` because the shell is already showing "Opening your
  // mailbox" by then: the window waits on this whole function, so the total has to include the
  // mirror-owner check, and on a launch that DOES discard a foreign mirror it includes the delete.
  const tBoot = Date.now();
  // Read beside the store's open; awaited only where the seal is opened.
  const machineRead = config.machineBinding !== undefined
    ? Promise.resolve(config.machineBinding) : readMachineBinding();

  // The mirror belongs to exactly one hosted account ON ONE SERVER; discard it whole if either has
  // changed. Run UNDER the data directory's lock and before the database opens — a second engine
  // is refused before it can remove a running one's seal or store (see {@link enforceMirrorOwner}).
  const opened: OpenLocalDb = await (config.store ?? openLocalDb)(config.dataDir, {
    ...(log ? { log } : {}),
    ...(config.onPhase ? { onPhase: config.onPhase } : {}),
    ...(config.onStoreFatal ? { onFatal: config.onStoreFatal } : {}),
    /* A MIRROR 1.0 FILLED IS SET ASIDE WHOLE, never moved in place: the account's server is its
       master, so 2.0 fills a new one from it, and the old one is kept until that fill's first
       window has landed. */
    transition: { way: "set-aside" },
    underLock: () => {
      enforceMirrorOwner(config.dataDir, config.address, cloudBase, log, {
        identityPending: config.identityPending !== undefined,
      });
    },
  });
  config.onPhase?.("preparing");
  try {
    const db = opened.db;
    /* The planner statistics as the copy takes mail in: PGlite has no autovacuum, and a foreign-key
       check planned on the empty store reads every letter of the account for each one it files. */
    const statisticsUpkeep = createStatisticsUpkeep(() => opened.analyzeSearchIfStale());
    const tWorld = Date.now();
    const world = await ensureLocalWorld(db, {
      address: config.address,
      ...(config.displayName ? { displayName: config.displayName } : {}),
      now: now(),
      door: "cloud",
    });
    const session = await mintLaunchBearer(db, world, now(), log);
    // One phase, both identity writes — see the same two lines in `engine.ts`.
    const worldMs = Date.now() - tWorld;

    /* THE MAILBOX THIS LAUNCH SERVES. A paired install, or a store holding no mailbox yet, names no
       row, and `ready` says "" — the window then waits for ever on a mailbox the mirror already holds.
       Named ONCE, when a mailbox list first gives this world a row, by the rule a relaunch applies
       (`ensureLocalWorld` again), and told to the shell before a sign-in's or pairing's answer goes out. */
    let served = world.mailboxId;
    /* The window's outbox, scoped to the mailbox this launch serves. Built after
       `enforceMirrorOwner`, so it never reads a file that check discarded; the launch bearer is
       read by the request pipeline before this door is reached. */
    const windowOutbox = createWindowOutbox({
      dataDir: config.dataDir, authorized: async () => true, log: log ?? (() => undefined), scope: () => served,
      owner: { address: config.address ?? null, base: cloudBase },
      calendar: config.address !== null,
    });
    /* The window's writes the account answered 2xx, for this engine's life: their rows wait only for
       their echo, so the count leaves them out. The count is null when the file cannot be read, and
       neither `/health` nor a sign-out fails over it. */
    const appliedWrites = new Set<string>();
    const queuedCount = (): Promise<number | null> =>
      windowOutbox.count((key) => appliedWrites.has(key)).catch(() => null);
    const servedWaiters = new Set<() => void>();
    const nameServedMailbox = async (): Promise<void> => {
      if (served !== "") return;
      try {
        const again = await ensureLocalWorld(db, {
          address: config.address,
          ...(config.displayName ? { displayName: config.displayName } : {}),
          now: now(),
          door: "cloud",
          listed: true,
        });
        if (again.mailboxId === "" || served !== "") return;
        served = again.mailboxId;
        log?.("cloud_serving_mailbox", { mailboxId: served });
        await config.onServedMailbox?.(served);
      } catch (err) {
        log?.("cloud_serving_mailbox_failed", { err, reason: "the served mailbox could not be named; a relaunch names it" });
      } finally {
        if (served !== "") {
          for (const wake of servedWaiters) wake();
          servedWaiters.clear();
        }
      }
    };
    /** Resolves once a mailbox is served, or after `ms` — the caller answers with what there is. */
    const servedWithin = (ms: number): Promise<void> => {
      if (served !== "") return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => { servedWaiters.delete(wake); resolve(); }, ms);
        timer.unref?.();
        const wake = (): void => { clearTimeout(timer); resolve(); };
        servedWaiters.add(wake);
      });
    };

    // ── TOKENS: SEALED WINS OVER ENVIRONMENT, THE SAME PRECEDENCE THE IMAP CREDENTIAL FOLLOWS ──
    //
    // A durable key lets a rotated token pair be sealed to disk, so a later launch resumes with no
    // token in its environment. Without a key, tokens live for this launch only and the shell must
    // pass one every time — the honest degradation, identical to the IMAP no-key case.
    const ring = config.keks ?? {};
    const versions = Object.keys(ring).map(Number).filter((v) => Number.isInteger(v) && v >= 1);
    const keyProvider: KeyProvider | undefined = versions.length > 0 ? new StaticKeyProvider(ring) : undefined;
    /* The pending door's claim hands its session to the relaunch through the seal, so a pending
       launch with no key could adopt an account and keep no sign-in for it. Refused by name. */
    if (config.identityPending !== undefined && keyProvider === undefined) {
      throw new Error("OHMAIL_IDENTITY_PENDING needs OHMAIL_KEK: the first claim seals its session for the relaunch.");
    }
    const sealPath = join(config.dataDir, "cloud-tokens.seal");
    const refusedPath = join(config.dataDir, SESSION_REFUSED_FILE);
    /** A session, or the person's own sign-out, makes the kept refusal old news. */
    const forgetRefusal = (): void => {
      try { rmSync(refusedPath, { force: true }); } catch { /* the next sign-in or sign-out removes it */ }
    };

    const machine = await machineRead;
    const sealOpen: SealOpen = keyProvider
      ? await openSealedTokens(sealPath, keyProvider, machine)
      : existsSync(sealPath) ? { kind: "unreadable" } : { kind: "none" };
    const sealed = sealOpen.kind === "opened" ? sealOpen.tokens : null;
    /* A SEAL ON DISK THAT THIS KEY CANNOT OPEN is the one seal fault a sign-in is owed for — the
       key ring changed or the file was damaged — and the dialog says so rather than greeting the
       person as a first run. Read before anything else can write the path. A seal bound to another
       computer reads the same: it is never presented here, and this computer's sign-in replaces it. */
    const sealUnreadable = sealOpen.kind === "unreadable" || sealOpen.kind === "elsewhere";
    if (sealOpen.kind === "elsewhere") {
      log?.("cloud_seal_elsewhere", {
        reason: "the saved sign-in was made on another computer, so this one presents nothing and asks for its own",
      });
    }
    /** Every seal this launch writes is bound to this computer. */
    const writeSeal = async (tokens: CloudTokens): Promise<void> => {
      if (keyProvider) await sealTokens(sealPath, keyProvider, tokens, now(), undefined, machine);
    };

    /**
     * THE AUTHED HALF, assembled from a token pair — at construction when there is one, and from
     * `POST /cloud/signin` when there is not.
     *
     * `null` is the pre-auth state and is the ONLY thing the signed-in checks below read, so there
     * is no second flag that could disagree with it.
     */
    interface Authed {
      auth: CloudAuth;
      mirror: CloudMirror;
      proxy: WriteThroughProxy;
      /** The `/events` subscription that kicks the mirror per commit. See `cloud-wake.ts`. */
      wake: CloudWake;
      /** This session's staged-upload grants; a sign-out drops them with the session. */
      staged: StagedUploads;
    }
    let authed: Authed | null = null;
    /** Pairing redeems between spending the token and keeping what came back — see `pair-undo.ts`. */
    const flights = pairFlights();
    /** Waiting drains by `since`/`limit`/`types`: a second drain on one cursor shares the first's wait. */
    const heldDrains = new Map<string, Promise<SyncResponse>>();

    /**
     * THE PKCE VERIFIER FOR A BROWSER HANDOFF — this process's memory, and the whole of where it
     * lives. See the file header for why it is here rather than on the sign-in body.
     *
     * `null` until `POST /cloud/signin/challenge` mints one. A second mint REPLACES it rather than
     * keeping both: the browser page a person is looking at is the last one that was opened, and
     * remembering an older commitment would only make a code from an abandoned page claimable.
     */
    let linkVerifier: string | null = null;

    /**
     * THE BROWSER APPROVAL this install is waiting on, in two halves behind ONE writer. The secret
     * half is the request id and the verifier, in this process's memory only, beside `linkVerifier`
     * and for its reason; the said half is the verdict `/health` carries (`approval-verdict.ts`).
     * A new request replaces both; an ended or stopped request holds no secret; an activated session
     * and a sign-out clear both (a pending door's sign-in ends in a relaunch, which forgets them).
     */
    type ApprovalSecret = { id: string; verifier: string; listener?: ApprovalReturn; promptAt?: number };
    type ApprovalEnded = Extract<ApprovalVerdict, { state: "ended" }>;
    let approval: ApprovalSecret | null = null;
    let approvalVerdict: ApprovalVerdict | null = null;
    /** THE ONE WRITER, typed so an ended request cannot hold a secret. */
    const holdApproval = (
      next: { secret: ApprovalSecret; verdict: Extract<ApprovalVerdict, { state: "pending" }> } | ApprovalEnded | null,
    ): void => {
      if (!next || !("secret" in next) || next.secret !== approval) approval?.listener?.close();
      if (next === null) { approval = null; approvalVerdict = null; }
      else if ("secret" in next) { approval = next.secret; approvalVerdict = next.verdict; }
      else { approval = null; approvalVerdict = next; }
    };
    /** The verdict as it stands NOW: a wait past its expiry is ended here, and its secret dropped. */
    const readApproval = (): ApprovalVerdict | null => {
      const read = approvalAt(approvalVerdict, now().getTime());
      if (read !== null && read.state === "ended" && read !== approvalVerdict) holdApproval(read);
      return read;
    };

    /**
     * THE ACCOUNT A PENDING ENGINE ADOPTED, or null — set by the first sign-in in the same
     * synchronous step that created the door file, so a second claim in this process meets it
     * (and the recorded owner) rather than a directory that still reads as nobody's.
     */
    let adoptedAddress: string | null = null;

    /**
     * WHAT THIS INSTALL IS, in the hosted device vocabulary — this process's own fact, read once
     * from the platform the binary runs on and carried on both sign-in paths so the hosted
     * account can name the install (`desktop-linux` / `desktop-macos` / `desktop-windows`).
     * `null` on a platform the vocabulary has no word for: the declaration is then omitted and
     * the hosted side keeps its legacy reading. Never read from the bridge body, for the
     * verifier's exact reason.
     */
    const declaredDeviceKind = desktopDeviceKind(process.platform);

    /**
     * THE HOSTED SESSION'S READING, kept past a refusal's teardown so `/health` can name the cause
     * (`cloud-auth.ts`). `null` is no session — a first run, or a sign-out the person asked for.
     * `sessionExpired` is DERIVED from it (`refused` and nothing else), so no second flag can say a
     * session ended that the refresh door never refused.
     */
    let hostedSession: CloudSessionReading | null = null;
    /* EVERY WRITE GOES THROUGH HERE, so a window holding `GET /cloud/session/wait` hears each move
       (`session-watch.ts`); a bare assignment would be a reading no held question learns of. */
    const sessionWatch = createSessionWatch();
    const setHostedSession = (next: CloudSessionReading | null): void => {
      hostedSession = next;
      sessionWatch.moved();
    };
    /**
     * A pairing finished here and cannot take effect until this process is replaced. Set by a
     * `startOver` redeem, which seals the new world's session and stages the old mirror's discard —
     * a discard only the constructor can perform (`pgdata` is open here). Between that answer and the
     * relaunch every other reading is a LIE: `signedIn: false` alone renders the hosted PASSWORD
     * FORM for an account that does not exist, and `sessionExpired: true` (deliberately NOT set)
     * would say this machine is no longer paired — the opposite of what happened. So the state says
     * what it is. PROCESS-LOCAL and never read back: the on-disk flag is cleared by the launch that
     * acts on it, and a fresh process is by definition one where this window has passed.
     */
    let restartRequired = false;
    /**
     * The in-flight session-death teardown, retained so a shutdown that races it can wait.
     * `onSessionRefused` fires from inside a pull's own refresh and cannot await the teardown
     * (its stop() resolves only after that pull fails out — awaiting there is the deadlock),
     * so the teardown runs detached — and a `stop()` that found `authed` already null would
     * otherwise close the database under a mirror still draining its last page.
     */
    let sessionTeardown: Promise<void> | null = null;
    /* EVERY TEARDOWN IS KEPT UNTIL IT ENDS. A sign-out now arrives twice (the window's, then the
       shell's), and a teardown answered at the deadline may still be out: a later one joins it rather
       than replacing it, so the stop that closes the database waits for both. */
    const retainTeardown = (work: Promise<unknown>): void => {
      const kept: Promise<void> = Promise.all([sessionTeardown, work]).then(() => undefined, () => undefined)
        .finally(() => { if (sessionTeardown === kept) sessionTeardown = null; });
      sessionTeardown = kept;
    };
    /**
     * THE HOSTED ACCOUNT WAS DELETED — latched by the session's `account_erased` refusal and
     * cleared only when a new session is activated. It outlives the teardown that discards the
     * seal, so `/health` keeps saying it after `authed` is gone, and the record carries it across
     * a relaunch (`readMirrorErased`) until a new session clears it there too.
     */
    let accountErasedLatch = readMirrorErased(config.dataDir);

    /**
     * ONE `GET /hello` PER LAUNCH, at the first pull the server answers. A server counts the builds
     * in use by that request (it names this engine and its release, as every request does), and
     * nothing else a signed-in engine does at a start asks there. The answer is not read. A request
     * that never arrived is asked again at the next served pull; one the server answered, however
     * it answered, is not, and a later session of the same launch says nothing more.
     */
    let greeted = false;
    const greetOnce = (auth: CloudAuth): void => {
      if (greeted) return;
      greeted = true;
      void auth.authedFetch("/hello").then(
        (res) => { void res.body?.cancel().catch(() => undefined); },
        () => { greeted = false; },
      );
    };

    const activate = (tokens: CloudTokens): Authed => {
      // Signed in: a browser request still on /health would be resumed over the session.
      holdApproval(null);
      // A NEW session is a new answer about its account: a sign-in after the card starts clean,
      // on disk as well, so a later launch with no session does not show the card again. A write
      // that fails costs only that: the next `account_erased` answer latches it back regardless.
      accountErasedLatch = false;
      try { clearMirrorErased(config.dataDir); } catch { /* see above */ }
      // …and the database this session fills is not a revoked one's to remove at the stop.
      try { clearMirrorRevoked(config.dataDir); } catch { /* a refused write leaves an empty copy to remove */ }
      forgetRefusal();
      const auth = createCloudAuth({
        baseUrl: cloudBase,
        ...engineNamed,
        tokens,
        ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
        ...(keyProvider ? { keyProvider } : {}),
        sealPath,
        machine,
        now,
        ...(log ? { log } : {}),
        onSessionState: (reading, next) => {
          setHostedSession(reading);
          log?.("cloud_session_state", {
            state: reading.state, code: reading.code, attempt: next.attempt, retryInMs: next.retryInMs,
          });
          // BACK FROM A FAULT: the mirror's own backoff may be minutes long by now.
          if (reading.state === "live") authed?.mirror.kick();
        },
        onSessionRefused: (code, cause) => {
          // The refresh door REFUSED; nothing this process can send will renew it. Tear down to the
          // pre-auth state (stop the pulls, drop the spent seal) so the window renders the sign-in
          // surface. Fire-and-forget: this fires from inside a pull's own refresh, and the
          // teardown's stop() resolves only after that pull fails out — awaiting is the deadlock.
          // A DELETED account takes the same teardown and latches first, so the window says so.
          const erased = code === ACCOUNT_ERASED;
          // A session REVOKED at its server takes this computer's copy as well; a lapse keeps it.
          const revoked = code === SESSION_REVOKED;
          if (erased) accountErasedLatch = true;
          // Kept for the next launch, which finds no seal; a failed write loses only the sentence.
          else if (REFUSAL_CODES.has(code)) {
            try {
              writeAtomic(refusedPath, JSON.stringify({ code, since: now().toISOString(), ...(cause ? { cause } : {}) }), 0o600);
            } catch { /* see above */ }
          }
          log?.("cloud_session_renewal_failed", {
            code,
            reason: erased
              ? "the hosted account was deleted; the engine discards its session and asks the " +
                "hosted API nothing more, and this computer's copy of that account's mail is removed"
              : revoked
                ? "the hosted API revoked the session; the engine returns to sign-in and this " +
                  "computer's copy of the account's mail is removed"
                : "the hosted API refused to renew the session; the engine returns to sign-in " +
                  "and the mirror keeps serving what it holds",
          });
          // AFTER the teardown, never beside it: `signOut` awaits the mirror's stop, so no drain
          // is writing when the copy is removed.
          retainTeardown(signOut().then(() => (erased ? discardErasedMirror() : revoked ? discardRevokedCopy() : undefined)));
        },
      });
      setHostedSession(auth.session());

      /* The wake is started below the mirror, so the mirror's served hook reads it through this
         binding when it fires, never a value captured here (that would be `undefined` for good). */
      let wake: CloudWake | undefined;
      const mirror: CloudMirror = createCloudMirror({
        db,
        world,
        auth,
        onMailboxes: nameServedMailbox,
        /* A mailbox erased on the account: no earlier copy of this install's mirror keeps its mail. */
        onMailboxErased: () => forgetStoreCopies(config.dataDir, "mailbox_erased", log),
        /* The new mirror's first window has landed: the 1.0 mirror set aside for it is done with,
           and the next start removes it. */
        onFirstWindow: () => markProven(config.dataDir, "refill"),
        onLanded: (rows) => statisticsUpkeep.noteIngested(rows),
        cursorPath: join(config.dataDir, "cloud-cursor.json"),
        ...(log ? { log } : {}),
        now,
        ...(config.pageLimit !== undefined ? { pageLimit: config.pageLimit } : {}),
        ...(config.pollIntervalMs !== undefined ? { pollIntervalMs: config.pollIntervalMs } : {}),
        ...(config.walledPollMs !== undefined ? { walledPollMs: config.walledPollMs } : {}),
        onServed: () => { wake?.rearm(); greetOnce(auth); },
        wakeLive: () => wake?.live() ?? false,
      });

      const proxy: WriteThroughProxy = createWriteThroughProxy({
        auth,
        mirror,
        ...(log ? { log } : {}),
        /* The catch-all relay must not carry the HOSTED sign-in ceremony to a server the person
           runs — see `HANDOFF_CLAIM_PATHS`. Computed from the same comparison the two route guards
           use, so all three agree by sharing a predicate rather than by three readings of it. */
        handoffForeign: baseIsForeign(cloudBase, config.handoffBase ?? MANAGED_CLOUD_BASE),
        applied: appliedWrites,
      });

      /**
       * THE PUSH CHANNEL, beside the poll it accelerates. The SIDECAR holds the stream — it is
       * the process with the session (`authedFetch`), and the webapp inside the desktop window
       * talks only to this local engine, which serves no `/events`. Every `sync` frame kicks
       * one bounded pull; with the stream refused (a host with streaming off answers 503) the
       * mirror's own poll carries the door exactly as before this existed, and a refused ACCOUNT
       * (402) parks it until the mirror's next served pull re-arms it.
       */
      const started = startCloudWake({
        auth,
        onWake: () => { mirror.kick(); },
        ...(log ? { log } : {}),
      });
      wake = started;

      authed = {
        auth, mirror, proxy, wake: started,
        staged: createStagedUploads({ ...(injectedFetch ? { fetchImpl: injectedFetch } : {}), ...(log ? { log } : {}) }),
      };
      config.onSignedIn?.(true);
      return authed;
    };

    const launchTokens = sealed ?? config.tokens;
    /* A PENDING LAUNCH HOLDS NO SESSION BY CONSTRUCTION: its account is the claim's answer, and a
       seal left here (a claim that crashed before its door was written) is replaced by that claim. */
    if (launchTokens && config.identityPending === undefined) {
      // FIRST LAUNCH: seal the environment token so no later launch needs one. Skipped without a
      // key, and skipped when a sealed pair already exists — which keeps this idempotent.
      if (!sealed && keyProvider) {
        await writeSeal(launchTokens);
      } else if (sealOpen.kind === "opened" && !sealOpen.bound && machine !== null) {
        // An older install's unbound seal is bound here, before anything renews from it.
        try {
          await writeSeal(launchTokens);
        } catch (err) {
          log?.("cloud_seal_bind_failed", {
            err, reason: "the saved sign-in could not be bound to this computer; the next renewal writes it bound",
          });
        }
      }
      // NO IDENTITY ROUND TRIP HERE, and that is a decision rather than an omission. The mirror-owner
      // check the sign-in path runs (see `POST /cloud/signin`) would have to dial the hosted
      // service before this engine could serve anything, which would make a launch with no
      // network a launch with no mailbox — and reading your own mirrored mail offline is the
      // point of a mirror. It is safe to skip because a SEALED pair cannot be foreign: it is
      // written inside this data directory, and `enforceMirrorOwner` deletes it, above, in the
      // same breath as the mirror whenever that address changes. `config.tokens` is the same pair
      // arriving from the environment on a launch that has no seal yet, against a directory that
      // check has just adopted or emptied.
      activate(launchTokens);
    } else {
      if (sealUnreadable) setHostedSession({ state: "seal_failed", code: "seal_unreadable", since: now().toISOString() });
      else if (config.identityPending === undefined) {
        // Said as a cause, never as `sessionExpired`: that one is a refusal THIS process heard.
        const before = readSessionRefused(config.dataDir);
        if (before !== null) setHostedSession({ state: "refused_before", ...before });
      }
      // NOT A FAILURE. See the pre-auth section in this file's header: the engine serves
      // `/health` and `/cloud/signin`, and the shell renders a sign-in surface rather than an
      // error about a process that would not start.
      log?.("cloud_pre_auth", {
        reason: config.identityPending !== undefined
          ? "this door is waiting for a browser confirmation, and the first sign-in names its account"
          : "no session is sealed on this install and none was supplied, so the engine serves " +
            "the sign-in surface until one is established",
      });
    }

    const ctxFor = (accountId: string, userId: string | null, sessionId: string | null): ServiceContext => ({
      db: dbFor(db, accountId),
      accountId,
      userId,
      sessionId,
      now,
      requestId: "",
      ip: "",
      userAgent: undefined,
      origin: undefined,
    });

    /**
     * DROP THE HOSTED SESSION — the bridge-reachable half of signing out.
     *
     * Three things, and deliberately not a fourth. The poll stops, the sealed pair is removed, and
     * the engine returns to the pre-auth state it launches in. **The mirror is left exactly where
     * it is.** A door switch freezes the directory it leaves rather than deleting it: the mail is
     * still on the hosted account, and a mirror thrown away here is a full re-pull the next time
     * somebody signs back in — for no gain, since nothing can be read out of it while signed out.
     */
    const signOut = async (): Promise<void> => {
      const live = authed;
      authed = null;
      if (live) config.onSignedIn?.(false);
      holdApproval(null);
      // THE SPENT SEAL GOES FIRST — before the awaits, not after them. This teardown's tail
      // used to remove the seal after waiting out the mirror, and a sign-in completing inside
      // that window sealed a FRESH pair the old rmSync then deleted. Removing it up front is
      // safe in every ordering: these tokens are dead (or leaving) either way, and a crash
      // right after leaves a pre-auth launch, which is the correct next state.
      try {
        removeAtomic(sealPath);
      } catch (err) {
        log?.("cloud_seal_removal_failed", {
          err,
          reason: "the sealed session could not be deleted; it is no longer used by this process " +
            "and a later sign-in overwrites it",
        });
      }
      // The wake next — a frame arriving mid-sign-out must not kick a pull into a mirror that
      // is being asked to leave — and the renewal clock with it.
      live?.auth.stop();
      live?.wake.stop();
      // AWAITED. A drain that outlived the sign-out would go on writing the previous account's mail
      // into a database this process has just declared signed out.
      await live?.mirror.stop();
      // AGAIN, after the mirror is out: a request that was mid-refresh when the early removal
      // ran can have PERSISTED its rotated pair between the two — a "signed out" answer with a
      // live seal that signs back in on relaunch. This second, serialized deletion runs when
      // nothing of the old session can write any more; and it can never eat a NEW sign-in's
      // seal, because `POST /cloud/signin` awaits `sessionTeardown` (every teardown is retained
      // there, the user-initiated one included) before it seals anything.
      try {
        removeAtomic(sealPath);
      } catch {
        /* logged by the first attempt's arm if it matters; nothing of this session reads it */
      }
      log?.("cloud_signed_out", { mailboxId: served });
    };

    /**
     * EVERY MAILBOX'S MAIL OUT OF THIS COMPUTER'S DATABASE (`deleteMailboxRows`, the walk a hosted
     * mailbox erasure runs here) with a removal receipt each, in ONE transaction, so a mounted window
     * and any phone paired to this door drop it; then the cursor. Answers the count, or the fault.
     */
    const removeMirroredMail = async (): Promise<{ count: number } | { err: unknown }> => {
      try {
        let count = 0;
        await db.transaction(async (tx) => {
          const rows = await tx.select({ id: mailboxes.id }).from(mailboxes)
            .where(eq(mailboxes.accountId, world.accountId));
          for (const row of rows) {
            await deleteMailboxRows(tx as unknown as Tx, row.id, { unsentDrafts: "delete" });
            await recordMailboxRemoved(tx as unknown as LedgerTx, world.accountId, row.id);
          }
          // The calendar's copy hangs on no mailbox: it goes whole, each record told to the local feed.
          await wipeCalendarCopy(tx, world.accountId);
          count = rows.length;
        });
        return { count };
      } catch (err) {
        return { err };
      } finally {
        rmSync(join(config.dataDir, "cloud-cursor.json"), { force: true });
      }
    };

    /**
     * THE ERASED ACCOUNT'S COPY GOES — every piece of it a cache of an account that no longer
     * exists. Now: the mail ({@link removeMirroredMail}), the cursor and the window's outbox. At the
     * next launch: the database whole, through the staged discard. Stays: the key, `config.json`, a
     * local-mode directory (never this one) and the mail server's mailbox, which nothing here can reach.
     */
    const discardErasedMirror = async (): Promise<void> => {
      const removed = await removeMirroredMail();
      if ("err" in removed) {
        log?.("cloud_account_erased_discard_failed", {
          err: removed.err, reason: "the deleted account's mail could not be removed now; the next launch removes the database",
        });
      }
      await windowOutbox.discard().catch(() => undefined);
      /* Every earlier copy of that account's mail goes now too; one that cannot is removed with
         the database at the next start, by the staged discard this stamps below. */
      try {
        forgetStoreCopies(config.dataDir, "account_erased", log);
      } catch { /* said by the removal's own line; it stays owed */ }
      const prior = readMirrorRecordRaw(config.dataDir);
      const record = prior === null ? null : decodeMirrorRecord(prior);
      orderMailRemoved(config.dataDir, record?.address ?? config.address, record?.base ?? cloudBase, null, true, true);
      log?.("cloud_account_erased_discarded", {
        count: "count" in removed ? removed.count : 0,
        reason: "the hosted account was deleted, so its mail was removed from this computer and the " +
          "database is removed at the next start",
      });
    };

    /**
     * A SESSION REVOKED AT ITS SERVER TAKES THIS COMPUTER'S COPY, as the web's and the phone's do:
     * the mail now ({@link removeMirroredMail}), the database's files at the stop, or before the next
     * launch opens them (the record's `revoked`). Never `discardPending`, which `/health` reads as a
     * pairing waiting for a relaunch. The window's queued changes stay for this account's next
     * sign-in, as Sign out keeps them; the record keeps the address, the server and the account.
     */
    const discardRevokedCopy = async (): Promise<void> => {
      const removed = await removeMirroredMail();
      if ("err" in removed) {
        log?.("cloud_session_revoked_discard_failed", {
          err: removed.err, reason: "the revoked session's mail could not be removed now; its database is removed at the stop",
        });
      }
      /* Every earlier copy of that mail goes now too; one that cannot is removed with the database's
         files, at the stop or before the next launch opens anything, while the record's flag stands. */
      try {
        forgetStoreCopies(config.dataDir, "session_revoked", log);
      } catch { /* said by the removal's own line; it stays owed */ }
      const prior = readMirrorRecordRaw(config.dataDir);
      const record = prior === null ? null : decodeMirrorRecord(prior);
      orderMailRemoved(
        config.dataDir,
        record?.address ?? config.address, record?.base ?? cloudBase, record?.account ?? null,
        record?.discardPending ?? false, record?.erased ?? false, true,
      );
      log?.("cloud_session_revoked_discarded", {
        count: "count" in removed ? removed.count : 0,
        reason: "the hosted session was revoked, so its mail was removed from this computer and the " +
          "database is removed at the stop",
      });
    };

    /**
     * THE PENDING DOOR'S ADOPTION, in one synchronous step so no other request in this process
     * sees half of it: the door file first (the commit — created once, refused when any door is
     * there), then the mirror-owner record when it names nobody. A record that fails to write is
     * logged and not fatal: the next launch records the account from the door. Null once adopted.
     */
    const adoptIdentity = (address: string, unowned: boolean): Response | null => {
      try {
        createAdoptedDoor(config.identityPending!.doorFile, config.cloudUrl, address);
      } catch (err) {
        const refusal = err instanceof DoorFileError
          ? err
          : new DoorFileError("door_not_saved", "ohmail could not save which account this install is for", err);
        log?.("cloud_door_write_failed", {
          err: refusal.underlying ?? refusal,
          reason: refusal.code === "door_changed"
            ? "a door was chosen while the browser confirmation was pending, so this claim is refused"
            : "the door file could not be created, so this claim is refused and nothing is sealed",
        });
        return json(
          { error: { code: refusal.code, message: refusal.message } },
          refusal.code === "door_changed" ? 409 : 500,
        );
      }
      if (unowned) {
        try {
          writeMirrorRecord(config.dataDir, address, cloudBase, readMirrorAccount(config.dataDir));
        } catch (err) {
          log?.("cloud_door_write_failed", {
            err,
            reason: "the mirror-owner record could not be written; the next launch records it from the door",
          });
        }
      }
      adoptedAddress = address;
      log?.("cloud_identity_adopted", { changed: true });
      return null;
    };

    const handle = async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      const path = url.pathname;

      // `/health` is public: a readiness probe carries no credential, exactly as the hosted host's.
      // `online` is the live mirror state — the shell polls this to tell "offline mirror" apart from
      // "slow first pull", the same distinction the ready frame's `online` records at launch. A
      // pre-auth engine is not online: there is no session to be reachable with.
      if (req.method === "GET" && path === "/health") {
        return json({
          ok: true,
          mode: "cloud",
          schemaTier: "mail",
          mailboxId: served,
          signedIn: authed !== null,
          online: authed !== null && authed.mirror.online(),
          // The reason `signedIn` is false, when the reason is the server ending the session
          // rather than nobody having signed in yet. The shell words its sign-in surface off it.
          sessionExpired: hostedSession?.state === "refused" && hostedSession.code !== ACCOUNT_ERASED,
          // Where the session stands and why — the dialog's cause and the rail's notice.
          session: hostedSession,
          // …and the OTHER reason it can be false: a pairing that has succeeded and is waiting for
          // a relaunch. See the declaration — without this the shell shows a password form or a
          // "no longer paired" card, and both are false statements about a pairing that worked.
          //
          // THE RECORD IS THE AUTHORITY AND THE FLAG IS THE FAST PATH. They agree by construction
          // today — a construction clears the stamp, so only the process that staged it can see one
          // — and they are OR-ed rather than one being trusted, because the question is about the
          // DIRECTORY's state and only the record can answer that. A flag alone would report an
          // in-flight discard as an ordinary signed-out engine the moment this process was not the
          // one that staged it.
          restartRequired: restartRequired || readMirrorDiscardPending(config.dataDir),
          /* IS THIS INSTALL'S SIGN-IN ON DISK. A rotation whose seal could not be written leaves a
             session that works until the quit and a next launch with no credential — reported here
             as a state so the account pane can say it, rather than as a log line nobody reads.
             `true` before any rotation and on an install with no key, which is honest: there is no
             refused write. The reason is the thrown value's CLASS, never its message. */
          sealed: authed === null ? true : authed.auth.sealState().sealed,
          sealFailure: authed === null ? null : authed.auth.sealState().reason,
          /* THE MIRROR'S OWN STOP. `online: false` alone reads as a network blip a later poll
             clears; this one says the hosted account was deleted and nothing more will arrive.
             Its copy of the mail is removed from this computer (`discardErasedMirror`); the
             mailbox on the mail server is untouched. */
          accountErased: accountErasedLatch || (authed !== null && authed.mirror.accountErased()),
          /* THE PENDING DOOR, and whether its claim has adopted an account yet. `adopted` means the
             door on disk now names that account and the window relaunches this engine behind it. */
          identityPending: config.identityPending !== undefined && adoptedAddress === null,
          adopted: adoptedAddress !== null,
          /* THE BROWSER APPROVAL'S WAIT, states and codes only — what a reopened window resumes and a
             support read sees. Never the request id or the verifier: the verdict does not hold them. */
          approval: readApproval(),
          /* HOW MANY OF THE WINDOW'S CHANGES WAIT for this launch's account and server — a count only,
             read before any session so the sign-in card can say it across a restart. */
          queued: { count: await queuedCount() },
        });
      }

      // Everything else requires the launch bearer: held in memory (`launch-bearer.ts`), and any
      // other token asks the same `resolveSession` the hosted chain runs. This launch's own bearer,
      // ended, is refused BY NAME — the local door's code, so the window reads one state on both.
      const header = req.headers.get("authorization");
      const token = header && /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, "").trim() : "";
      const decided = token ? await session.decide(token, now()) : "unknown";
      if (decided === "refused") return launchSessionExpiredResponse();
      const core = !token ? null
        : decided === "unknown" ? await resolveSession(unboundOf(db), token, now()) : decided.held;
      if (!core) return json({ error: { code: "unauthorized", message: "authentication required" } }, 401);

      // A PERSON'S INPUT AT THE WINDOW: `queued` already took it as a person's request (`personSeen`).
      if (req.method === "POST" && path === WINDOW_ATTENTION_ROUTE) return new Response(null, { status: 204 });

      // THE WINDOW'S SEARCH TIMINGS, into this log (`window-report.ts`); the bearer was read above.
      if (req.method === "POST" && path === WINDOW_SEARCH_PHASES_ROUTE) {
        return handleWindowSearchPhases(req, { authorized: async () => true, log: log ?? (() => undefined) });
      }

      /* THE WINDOW'S OWN REPORTS, into THIS log — the local engine's two doors, served here too.
         Unrouted, both fell to the relay, which refuses a `/local/*` path (`cloud_relay_refused`),
         so a paired window's failed pull and failed consent read reached no log at all. */
      if (req.method === "POST" && (path === WINDOW_SYNC_FAILED_ROUTE || path === WINDOW_CONSENT_READ_FAILED_ROUTE)) {
        const deps = { authorized: async () => true, log: log ?? (() => undefined) };
        if (path === WINDOW_SYNC_FAILED_ROUTE) return handleWindowSyncFailure(req, deps);
        return handleWindowConsentReadFailure(req, deps);
      }

      /* THE WINDOW'S QUEUED CHANGES, kept on this machine (`window-outbox.ts`). Every write on this
         door waits for the hosted account, so a change made while it is out of reach lives here
         until it reaches it — the one local write this door makes. */
      if (path === WINDOW_OUTBOX_ROUTE) return windowOutbox.handle(req);

      /* THE WINDOW'S HELD QUESTION (`session-watch.ts`): answered the moment the session reading
         differs from the one it names, else at the hold bound with `changed: false`. Served before
         the signed-in check, because a refusal is exactly the move the window is waiting to hear. */
      if (req.method === "GET" && path === "/cloud/session/wait") {
        const held = heldReadingOf(url.searchParams);
        await sessionWatch.wait(() => sameReading(hostedSession, held));
        return json({ changed: !sameReading(hostedSession, held), session: hostedSession });
      }

      // Signing in, and signing out — both addressed to THIS process over the pipe the shell holds;
      // the password and code are exchanged for a token pair, sealed, and never seen again (the
      // shell composes no credential). The browser handoff's first half answers the CHALLENGE and
      // keeps the verifier here, so the code the browser mints is spendable only by this process;
      // it is refused once signed in. `/cloud/probe` is a question about somebody else's machine,
      // asked here because the window's CSP admits no address off this machine; `cloud-probe.ts` holds it for
      // both engines, behind the launch bearer.
      if (req.method === "POST" && path === CLOUD_PROBE_ROUTE) {
        return answerCloudProbe(req, {
          dataDir: config.dataDir,
          ...(config.operatorCaFile ? { operatorCaFile: config.operatorCaFile } : {}),
          ...(injectedFetch ? { fetchImpl: injectedFetch } : {}),
          ...engineNamed,
          ...(log ? { log } : {}),
          configured: {
            base: cloudBase,
            fetchImpl: config.fetchImpl ?? fetch,
            ...(config.hostPin || config.tailnetDoor ? {} : { caFile: operatorCaFiles(config).file }),
          },
        });
      }

      if (req.method === "POST" && path === "/cloud/signin/challenge") {
        /* A browser hand-off only ever makes sense against the hosted service. Its other half is a
           PAGE, and the only page the shell can open is one whose address it owns — all ohmail.app's
           — so on a self-hosted base the sign-in surface would send the browser to OUR service, mint
           a code there, and claim it against the OPERATOR's server. And the claim carries the
           VERIFIER (`cloudSignIn` posts `{code, verifier}`), so it would hand a third party a
           complete account-takeover primitive for the person's HOSTED account from a screen that
           says "Sign in". REFUSED here rather than hidden in the window, whose wording is not a guard
           — an expired self-hosted session renders the shared hosted sign-in surface. */
        if (baseIsForeign(cloudBase, config.handoffBase ?? MANAGED_CLOUD_BASE)) {
          return json(
            {
              error: {
                code: "handoff_not_available",
                message:
                  "Signing in through a browser only works with the hosted ohmail service. On " +
                  "your own server, sign in with your password and authenticator code.",
              },
            },
            409,
          );
        }
        if (authed) {
          return json(
            { error: { code: "already_signed_in", message: "this install already holds a session" } },
            409,
          );
        }
        const pair = newDesktopLinkPair();
        linkVerifier = pair.verifier;
        // The CHALLENGE is a log-safe fact — it is the value that is about to travel in a URL —
        // and the verifier is not logged here or anywhere else. Neither is emitted as a field:
        // `challenge` is not on the allowlist, so writing it would be dropped rather than shown,
        // and a line that says a handoff was started is the whole of what an operator needs.
        log?.("cloud_link_challenge_minted", { mailboxId: served });
        return json({ challenge: pair.challenge });
      }

      /* THE ONE-CONFIRM SIGN-IN: ask the hosted service for a request this install can claim, and
         hand the window the id for the page's URL. The same two refusals the challenge has, for its
         reasons; the name the page shows is this machine's own hostname, never a bridge value. */
      if (req.method === "GET" && path === "/cloud/signin/approval") {
        return readApproval()?.state === "pending" && approval ? json({ approvalId: approval.id }) : json({}, 410);
      }
      if (req.method === "POST" && path === "/cloud/signin/approval") {
        if (baseIsForeign(cloudBase, config.handoffBase ?? MANAGED_CLOUD_BASE)) {
          return json(
            {
              error: {
                code: "handoff_not_available",
                message:
                  "Signing in through a browser only works with the hosted ohmail service. On " +
                  "your own server, sign in with your password and authenticator code.",
              },
            },
            409,
          );
        }
        if (authed) {
          return json(
            { error: { code: "already_signed_in", message: "this install already holds a session" } },
            409,
          );
        }
        const pair = newDesktopLinkPair();
        const listener = await openApprovalReturn();
        try {
          const started = await requestDesktopApproval(
            {
              baseUrl: cloudBase,
              ...engineNamed,
              label: hostname(),
              proofReturn: listener?.destination ?? "manual",
              ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
              ...(log ? { log } : {}),
              ...(declaredDeviceKind ? { deviceKind: declaredDeviceKind } : {}),
            },
            pair.challenge,
          );
          if (started.returnsProof) listener?.arm(started.approvalId, started.expiresIn);
          else listener?.close();
          holdApproval({
            secret: { id: started.approvalId, verifier: pair.verifier,
              ...(started.returnsProof && listener ? { listener } : {}) },
            verdict: approvalPending(now().getTime(), started.expiresIn),
          });
          log?.("cloud_approval_requested", { mailboxId: served });
          return json(started);
        } catch (err) {
          listener?.close();
          if (err instanceof CloudSignInError) {
            return json({ error: { code: err.code, message: err.message } }, err.status);
          }
          throw err;
        }
      }

      /* THE STOP: Back, Cancel and "Type a code instead" end the wait here, so a reopened window does
         not resume a request somebody left. Nothing is asked of the hosted service — a request
         nobody claims runs out on its own. Never pressed by an unmount or a re-route. */
      if (req.method === "DELETE" && path === "/cloud/signin/approval") {
        holdApproval(null);
        log?.("cloud_approval_stopped", { mailboxId: served });
        return new Response(null, { status: 204 });
      }

      if (req.method === "POST" && path === "/cloud/signin") {
        // An expiry teardown may still be draining its last mirror request; its tail removes
        // the seal. Sealing a FRESH pair before that tail runs hands the new session to the
        // old teardown's rmSync — recovery looks successful until the next launch signs out
        // again. Waiting here is bounded by one in-flight request and one page apply.
        await sessionTeardown;
        if (authed) {
          return json(
            { error: { code: "already_signed_in", message: "this install already holds a session" } },
            409,
          );
        }
        let body: CloudSignInRequest;
        try {
          body = (await req.json()) as CloudSignInRequest;
        } catch {
          return json({ error: { code: "invalid_request", message: "the sign-in body is not JSON" } }, 400);
        }

        /* And the code itself is refused here, not only the ceremony that mints one. Guarding
           `/cloud/signin/challenge` stops this install STARTING a hand-off on a self-hosted door; it
           does not stop one being FINISHED, because the browser path also accepts a code typed in by
           hand, and a typed code came from the hosted service. Sent to an operator's server it is a
           live, spendable credential for the person's hosted account. So the CODE is refused,
           wherever it came from, on any base that is not the hand-off's own; a password sign-in is
           unaffected, since that credential belongs to the server being dialled. */
        /* PRESENT AT ALL, not "present and a non-empty string". The narrower test would have to
           agree with `cloudSignIn`'s own branch predicate (`trimmed(req.handoffCode) !== ""`, which
           yields "" for any non-string) across two files, and a later change to either — a coercion
           added there, a shape widened here — would separate them silently. Refusing on presence
           cannot diverge from anything, and it is the correct answer for every value: a request
           naming this field on a self-hosted door is a hand-off attempt whatever the field holds. */
        const namesHandoff =
          (body as { handoffCode?: unknown }).handoffCode !== undefined &&
          (body as { handoffCode?: unknown }).handoffCode !== null;
        if (namesHandoff && baseIsForeign(cloudBase, config.handoffBase ?? MANAGED_CLOUD_BASE)) {
          return json(
            {
              error: {
                code: "handoff_not_available",
                message:
                  "That code is an ohmail Cloud sign-in code and this install opens a server you " +
                  "run. Sign in with your password and authenticator code instead.",
              },
            },
            409,
          );
        }

        /* THE APPROVAL ARM: `{approval: true}` asks this install to poll the request it is holding
           once. The id and the verifier come from memory, never the body; a pending answer goes
           back to the window with the wait, and an approved one joins the tail below unchanged. */
        const namesApproval = (body as { approval?: unknown }).approval === true;
        if (namesApproval && baseIsForeign(cloudBase, config.handoffBase ?? MANAGED_CLOUD_BASE)) {
          return json(
            {
              error: {
                code: "handoff_not_available",
                message:
                  "Signing in through a browser only works with the hosted ohmail service. On " +
                  "your own server, sign in with your password and authenticator code.",
              },
            },
            409,
          );
        }
        if (namesApproval) readApproval();
        if (namesApproval && !approval) {
          return json(
            { error: { code: "approval_expired", message: "This request has expired. Start again from your computer." } },
            410,
          );
        }

        /* THE REQUEST THIS POLL ASKS ABOUT. A stop or a new request can land while the poll is on
           the wire; its answer is written only while this is still the request held. */
        const asked = namesApproval ? approval : null;
        /* THE FAMILY THIS INSTALL HELD, from its own disk and never from `body`: a sign-out the server
           never heard, or a seal this key cannot open, left it live, and the server ends what this names. */
        const previousSession = readSessionMarker(config.dataDir, machine);
        let tokens: CloudTokens;
        try {
          if (namesApproval && approval) {
            const { browserCode } = body as { browserCode?: unknown };
            const returned = approval.listener?.code;
            const polled = await pollDesktopApproval(
              {
                baseUrl: cloudBase,
                ...engineNamed,
                verifier: approval.verifier,
                ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
                ...(log ? { log } : {}),
                ...(declaredDeviceKind ? { deviceKind: declaredDeviceKind } : {}),
                ...(previousSession ? { previousSession } : {}),
              },
              approval.id,
              returned ?? (typeof browserCode === "string" && /^\d{6}$/.test(browserCode) ? browserCode : undefined),
            );
            if (polled.status === "pending") {
              // Give the automatic return a turn before showing a field. Retry a busy claim, never a rejected proof.
              if (polled.browserCodeRequired && asked?.listener) {
                if (returned) delete asked.listener.code;
                asked.promptAt ??= now().getTime() + 4000;
                if (!returned && now().getTime() < asked.promptAt) delete polled.browserCodeRequired;
              }
              if (asked && approval === asked) holdApproval({
                secret: asked,
                verdict: {
                  state: "pending", note: polled.note ?? null,
                  expiresAt: approvalVerdict?.expiresAt ?? now().toISOString(),
                },
              });
              return json(polled, 202);
            }
            holdApproval(null);
            log?.("cloud_approval_claimed", { mailboxId: served });
            tokens = polled.tokens;
          } else tokens = await cloudSignIn(
            {
              baseUrl: cloudBase,
              ...engineNamed,
              ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
              ...(log ? { log } : {}),
              // FROM THE BINDING ABOVE, NEVER FROM `body`. The verifier is an OPTION and not a
              // request field precisely so that this line is the only way one can reach the claim
              // — a caller over the bridge names the code and nothing else about how it is spent.
              ...(linkVerifier ? { verifier: linkVerifier } : {}),
              // FROM THE PROCESS, NEVER FROM `body`, for the verifier's reason: what platform
              // this install runs on is this process's own fact — see `declaredDeviceKind`.
              ...(declaredDeviceKind ? { deviceKind: declaredDeviceKind } : {}),
              ...(previousSession ? { previousSession } : {}),
            },
            body,
          );
        } catch (err) {
          if (err instanceof CloudSignInError) {
            // A refused request is over, with its code: a new one starts from the window, never a retry.
            if (namesApproval && approval === asked) {
              holdApproval({
                state: "ended", code: err.code, expiresAt: approvalVerdict?.expiresAt ?? now().toISOString(),
              });
            }
            return json({ error: { code: err.code, message: err.message } }, err.status);
          }
          throw err;
        }
        // SPENT. The commitment it was made against belongs to a code that has just been consumed,
        // so keeping it would only mean a later handoff silently reusing a digest the browser has
        // already published. Cleared once the pair EXISTS — which is the moment the code was
        // burned — and not once the sign-in has been admitted below: a claim that FAILED did not
        // consume the code (the hosted side's binding is a predicate on the burn) and leaves this
        // line unreached, so the person whose browser is still showing that code can press the
        // button again, while a claim that succeeded and is then turned away at the mirror-owner check
        // has still spent it.
        linkVerifier = null;
        /* A PAIR THIS INSTALL DOES NOT KEEP IS SIGNED OUT THERE before the refusal is answered, as the
           pairing redeem's refusal does: a turned-away sign-in must not leave a live session behind. */
        const minted = tokens;
        const endMinted = async (): Promise<void> => {
          await revokeHeldSession(config.fetchImpl ?? fetch, cloudBase, minted, deadlineIn(SIGN_OUT_AT_HOST_MS));
        };

        // One mirror, one account — the second enforcement point. `enforceMirrorOwner` settles a
        // LAUNCH but not a sign-in, which happens after the database is open: signing out leaves the
        // mirror, cursor and marker in place, so the next `POST /cloud/signin` can carry a DIFFERENT
        // account's credentials into an engine whose `world`, `db` and cursor are still the previous
        // account's. The comparison is against the mirror's RECORDED OWNER and the resolved HOSTED
        // identity — never `body.email` or the browser path's absent address, which would check the
        // attacker's own claim. The marker always equals `config.address` from a serving engine; the
        // fallback covers only a marker gone missing under a running engine.
        let hostedAddress: string;
        try {
          hostedAddress = await cloudIdentity(
            {
              baseUrl: cloudBase,
              ...engineNamed,
              ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
              ...(log ? { log } : {}),
            },
            tokens,
          );
        } catch (err) {
          // The same mapping the sign-in itself gets, and the same refusal: an identity that could
          // not be established is not a session. Nothing has been sealed and nothing activated.
          await endMinted();
          if (err instanceof CloudSignInError) {
            return json({ error: { code: err.code, message: err.message } }, err.status);
          }
          throw err;
        }
        const recordedOwner = readMirrorOwner(config.dataDir) ?? adoptedAddress ?? config.address;
        /* THE PENDING DOOR'S FIRST CLAIM is the one sign-in an owner nobody recorded is ADOPTED
           from: the account is the hosted service's answer above, never the person's typing. */
        const adopting = config.identityPending !== undefined && adoptedAddress === null;
        /* ── AN OWNER THAT CANNOT BE ESTABLISHED IS A REFUSAL, NOT AN ADOPTION ────────────────
           `null` here means neither the marker nor the configuration names an address, which is
           the PAIRED door's ordinary state — and a password sign-in is not that door's ceremony at
           all: it gets in with a pairing code, and its mailboxes are the host's answer. Letting an
           unestablishable owner fall through as a match would activate a hosted session over a
           directory holding a paired host's mail, which is the exact mixing this check exists to
           refuse. Every hosted and self-hosted door is unaffected: `config.address` is a string
           there, so the fallback always establishes one and this arm is unreachable. */
        if (recordedOwner === null ? !adopting : sameOwner(hostedAddress) !== sameOwner(recordedOwner)) {
          // Refused, and nothing is kept: the pair is not sealed and `activate` is not called, so
          // `authed` stays null and every read stays `409 not_signed_in` — no window in which this
          // session reaches the previous account's rows. The DISCARD is deliberately not done here:
          // removing `pgdata` under an open PGlite and rebuilding the world is what the constructor
          // already does, before the database opens. So this refuses and names the remedy, and the
          // shell re-points the door — a restart, the one code path that has always done this. One
          // discard, one place. The message never names the other account: somebody signing in with
          // their own credentials must not be told whose mail is on the machine.
          log?.("cloud_signin_owner_mismatch", { changed: true });
          await endMinted();
          return json(
            {
              error: {
                code: "mirror_owner_mismatch",
                message: adopting
                  ? "this computer holds the mail of a different ohmail account, so the browser " +
                    "cannot sign it in to this one; type the address of the account you want, and " +
                    "its mail replaces the other copy here"
                  : "this install is set up for a different ohmail account, so signing in here has " +
                    "to start that account's mail over from scratch",
              },
            },
            409,
          );
        }
        if (adopting) {
          const refused = adoptIdentity(hostedAddress, recordedOwner === null);
          if (refused) {
            await endMinted();
            return refused;
          }
        }

        // SEALED BEFORE THE MIRROR IS TOLD ABOUT IT, and after the mirror-owner check for the reason
        // above: a foreign pair must not be written into this account's directory even briefly. A
        // pair that could not be written to disk is a session that survives until the next quit and
        // then silently is not there — better to say so now, while the person who typed the
        // password is still looking at the app.
        try {
          await writeSeal(tokens);
        } catch (err) {
          await endMinted();
          throw err;
        }
        /* THE PENDING ENGINE STOPS AT THE SEAL. Its world was built with no address, so its ready
           frame named no mailbox and it cannot mount mail; the window relaunches it behind the door
           just written, and that engine activates from this seal and runs the first drain. */
        if (config.identityPending !== undefined) {
          log?.("cloud_signed_in", { mailboxId: served });
          return json({ status: "signed_in", mailboxId: served, address: adoptedAddress, adopted: true });
        }
        const live = activate(tokens);
        log?.("cloud_signed_in", { mailboxId: served });
        // NOT AWAITED, and for the reason the launch path does not await it either: a first pull of
        // a real account takes a while, and a sign-in that appears to hang for it looks broken. The
        // mirror reports its own progress through `/health.online` and the next `/sync`. Its first
        // mailbox list is awaited below, bounded, as on a pairing: it names the served mailbox.
        const firstPull = live.mirror.start().catch((err: unknown) => {
          const fk = integrityLogFields(err);
          log?.("cloud_pull_failed", {
            err,
            constraint: fk.constraint,
            table: fk.table,
            reason: "the first pull after signing in did not complete; the mirror retries with backoff",
          });
        });
        // A first pull that ended without naming one will not name one before the bound.
        await Promise.race([servedWithin(config.pairServedWaitMs ?? PAIR_SERVED_WAIT_MS), firstPull]);
        return json({ status: "signed_in", mailboxId: served, address: config.address });
      }

      /**
       * `POST /cloud/pair-redeem` — the third way in. A pairing code printed by ANOTHER machine's
       * desktop, spent here for a bearer pair; it takes its shape from `/cloud/signin` because this
       * is the one process allowed to hold a credential for the configured server. The body carries
       * the TOKEN and the computer the link was checked against (`base`, `hostPin`). This engine
       * still dials what it was configured for, and REFUSES a code that belongs to another one. The
       * KIND is not the caller's to name either (the platform is this process's own fact). It
       * is the THIRD enforcement point of one-mirror-one-account, for a host REINSTALLED at the same
       * address (same base, new world): the account it names is compared with the one recorded and a
       * disagreement is REFUSED, never merged — the remedy is the shell re-pointing the door.
       */
      if (req.method === "POST" && path === "/cloud/pair-redeem") {
        /* The pending door is ohmail Cloud's; a pairing code opens another computer's door, which
           the shell configures on its own. Refused before anything is spent. */
        if (config.identityPending !== undefined) {
          return json(
            {
              error: {
                code: "identity_pending",
                message: "this install is waiting for a browser confirmation for ohmail Cloud",
              },
            },
            409,
          );
        }
        // The expiry teardown's tail removes the seal; sealing a fresh pair before it runs hands
        // the new session to the old teardown's rmSync. `/cloud/signin`'s wait, for its reason.
        await sessionTeardown;
        if (authed) {
          return json(
            { error: { code: "already_signed_in", message: "this install already holds a session" } },
            409,
          );
        }
        let token: unknown;
        let sameComputer = false;
        let startOver = false;
        try {
          const parsed = (await req.json()) as {
            token?: unknown; base?: unknown; hostPin?: unknown; startOver?: unknown;
          };
          token = parsed.token;
          /* The same address, and the same way of knowing it. No pin on either side is not that
             by itself: a self-hosted door has none either, and trusts other authorities. */
          const pin = (config.hostPin ?? "").trim() || null;
          sameComputer = typeof parsed.base === "string" && normalizeBase(parsed.base) === cloudBase
            && (pin === null ? parsed.hostPin == null && config.tailnetDoor === true : parsed.hostPin === pin);
          /* THE EXACT BOOLEAN AND NOTHING ELSE. This flag DELETES somebody's mail, so a truthy
             value that nobody deliberately wrote — a string, a number, the word "false" — must not
             select it. Absent is the ordinary pairing, which is the safe branch. */
          startOver = parsed.startOver === true;
        } catch {
          return json({ error: { code: "invalid_request", message: "the pairing body is not JSON" } }, 400);
        }
        if (typeof token !== "string") {
          return json(
            { error: { code: "invalid_request", message: "the pairing code must be text" } },
            400,
          );
        }
        /* Before anything is sent: a fresh code buys a session at the computer that printed it, and
           the one configured here may be one paired earlier. */
        if (!sameComputer) {
          return json(
            {
              error: {
                code: "invalid_request",
                message: "that pairing link belongs to another computer than the one this install opens",
              },
            },
            400,
          );
        }
        /* A staged discard is not done until a relaunch has done it — the hole the account
           comparison cannot see: a `startOver` stamps the record with the NEW account, so from that
           moment `accountIsForeign` compares B against B and answers no. An ordinary redeem in that
           window would fall through to `activate()` and serve the new account's session over the OLD
           account's `pgdata`, still on disk because the discard has not run — the exact mixing every
           guard here refuses. REFUSED before the token is spent, so a single-use code is not burned
           to say "restart". A `startOver` is exempt: it replaces this world rather than joining it. */
        if (!startOver && readMirrorDiscardPending(config.dataDir)) {
          return json(
            {
              error: {
                code: "restart_required",
                message:
                  "this install has finished pairing and is waiting to be restarted; quit ohmail " +
                  "and open it again, then pair from there",
              },
            },
            409,
          );
        }
        /* REQUIRED, unlike on the sign-in paths. An absent kind is read by the host as "web", so a
           desktop that omitted it appears in somebody's Devices pane as a browser — a false state
           shown on the screen where a person decides what to revoke. Refused by name instead. */
        if (!declaredDeviceKind) {
          return json(
            {
              error: {
                code: "unsupported_platform",
                message:
                  "this build cannot tell the other computer what kind of machine this is, and " +
                  "pairing without that would list it there as a browser",
              },
            },
            409,
          );
        }

        /* THE UNDO LATCH. From here to what is kept, an undo marks this flight, and a redeem that
           lands marked keeps nothing and signs its bearer out there within the undo's deadline. */
        const flight = flights.open();
        const undone = async (pair: CloudTokens, by: number): Promise<Response> => {
          flight.settle(await revokeHeldSession(config.fetchImpl ?? fetch, cloudBase, pair, boundForUnwaited(by)));
          log?.("cloud_pair_undone", { changed: true });
          return json({ error: { code: "pairing_undone", message: "the pairing was undone here before it finished" } }, 409);
        };
        let redeemed: Awaited<ReturnType<typeof redeemPairingToken>>;
        // `/cloud/signin`'s previous family: this install's own fact, never the body's.
        const previousSession = readSessionMarker(config.dataDir, machine);
        try {
          redeemed = await redeemPairingToken(
            {
              baseUrl: cloudBase,
              ...engineNamed,
              deviceKind: declaredDeviceKind,
              ...(config.fetchImpl ? { fetchImpl: config.fetchImpl } : {}),
              ...(log ? { log } : {}),
              ...(previousSession ? { previousSession } : {}),
            },
            token,
          );
        } catch (err) {
          flight.settle(null);
          if (err instanceof CloudSignInError) {
            return json({ error: { code: err.code, message: err.message } }, err.status);
          }
          throw err;
        }
        /* THE RECORD FIRST, then the session: a session beside a record that does not name its world would open the
           mail of the one that is there. A session this computer cannot keep ends at the other one too, instead of
           standing on its Devices list; the pairing is over then, and no later sign-out waits for it. */
        const keep = async (record: () => void): Promise<void> => {
          try {
            record();
            await writeSeal(redeemed.tokens);
          } catch (err) {
            // A seal that got its place before the refusal would open a session that is over, and have the copy removed.
            try { removeAtomic(sealPath); } catch { /* the next launch is told by the other computer */ }
            flight.settle(await revokeHeldSession(
              config.fetchImpl ?? fetch, cloudBase, redeemed.tokens, deadlineIn(SIGN_OUT_AT_HOST_MS),
            ));
            throw err;
          }
        };
        // BEFORE ANY SEAL: a marked redeem writes nothing here and signs its bearer out there.
        const undoneBy = flight.undoneBy();
        if (undoneBy !== null) return undone(redeemed.tokens, undoneBy);

        const recordedAccount = readMirrorAccount(config.dataDir);
        /* ── THE SECOND PRESS IS THE SAME HOLE, REACHED THE OTHER WAY ──────────────────────
           `accountIsForeign` compares the RECORD against the answer, and a start-over has already
           written the new account into the record — so a SECOND start-over during the window
           compares B against B, answers no, and falls through to the ordinary path, which seals
           and ACTIVATES over the previous world's `pgdata`. Exactly the mixing the ordinary-redeem
           guard above refuses, reached through the one path that guard deliberately exempts.

           So a pending discard is a second reason to take this arm, independent of whose account
           it is: while a discard is staged, no redeem of any kind may activate.

           `accountIsForeign` covers the UNNAMED answer too since the header stopped counting as a
           match, and it belongs on this arm: a start-over is somebody saying "replace what is
           here", so staging the discard is what they asked for either way. */
        if (startOver && (accountIsForeign(recordedAccount, redeemed.accountId)
          || readMirrorDiscardPending(config.dataDir))) {
          /* The way out of the refusal below, only ever taken on purpose. Without it the mismatch is
             a dead end: the constructor discards on a change of ADDRESS or SERVER, and a host
             reinstalled at the same address changes neither, so an install refused here stays refused
             with nothing to press. This is that press — the caller's explicit `startOver`, never an
             inference from the mismatch. THE DISCARD IS STAGED, not done: `pgdata` is open, so the
             record is stamped and the next launch performs it (`enforceMirrorOwner`); the pair sealed
             below is spared, because it belongs to the world being arrived at. NOTHING IS ACTIVATED —
             reads stay `409 not_signed_in` until the relaunch. */
          await keep(() => writeMirrorRecord(config.dataDir, config.address, cloudBase, redeemed.accountId, true));
          restartRequired = true;
          flight.settle(null);
          log?.("cloud_pair_started_over", { changed: true });
          return json({
            status: "paired",
            restartRequired: true,
            mailboxId: served,
            address: config.address,
          });
        }
        const answer = accountAnswer(recordedAccount, redeemed.accountId);
        if (answer !== "admitted") {
          /* The host minted a session this install does not keep: it is signed out there too, so a
             refused pairing leaves no row on that computer's Devices list. */
          flight.settle(await revokeHeldSession(
            config.fetchImpl ?? fetch, cloudBase, redeemed.tokens, deadlineIn(SIGN_OUT_AT_HOST_MS),
          ));
          // REFUSED, AND NOTHING KEPT. The pair is not sealed and `activate` is not called, so
          // every read below stays `409 not_signed_in` — there is no window in which this session
          // reaches the previous world's rows. The DISCARD is deliberately not done here, for the
          // reason the sign-in's mismatch does not do it either: throwing a mirror away means
          // removing `pgdata` under an open database, which the constructor already does correctly
          // before anything is opened.
          //
          // TWO REFUSALS, because they are two facts and a person can act on only one of them. A
          // MISMATCH is another world at the same address and the way on is a deliberate start
          // over. UNNAMED is a host that sent no account header over a directory whose mail IS
          // bound to one: nobody can say whose this is, so it was admitted — the absence read as
          // agreement — and one world's session was served over another world's mail. The sentence
          // names the header that did not arrive, because that is the thing to go and fix.
          //
          // Neither message names an account. Somebody standing at this machine pairing with
          // their own computer must not be told whose mail is on it.
          if (answer === "unnamed") {
            log?.("cloud_pair_account_unnamed", { changed: true });
            return json(
              {
                error: {
                  code: "pair_account_unnamed",
                  message:
                    "that computer did not say which account this pairing belongs to, and this " +
                    "install already holds mail that belongs to one. Update ohmail on that " +
                    "computer and pair again, or start over from scratch here",
                },
              },
              409,
            );
          }
          log?.("cloud_pair_account_mismatch", { changed: true });
          return json(
            {
              error: {
                code: "pair_account_mismatch",
                message:
                  "this install already holds mail from a different account on that computer, so " +
                  "pairing again has to start over from scratch",
              },
            },
            409,
          );
        }

        /* THE BINDING IS WRITTEN ONLY WHEN THE HOST NAMED ONE. A composition that names no account
           leaves the field as it was rather than stamping `null` over a recorded id — "this answer
           carried no header" is not evidence about whose mail is here. What the record still owes
           stays in it, and `activate` drops it once the session is there.

           SEALED BEFORE THE MIRROR IS TOLD, and after the account check, for `/cloud/signin`'s
           reasons exactly: a pair belonging to another world must not be written into this
           directory even briefly, and a pair that could not reach the disk is a session that
           silently is not there after the next quit. */
        await keep(() => {
          if (redeemed.accountId === null) return;
          const record = readMirrorRecordRaw(config.dataDir);
          const prior = record === null ? null : decodeMirrorRecord(record);
          writeMirrorRecord(
            config.dataDir,
            prior?.address ?? config.address, prior?.base ?? cloudBase, redeemed.accountId,
            prior?.discardPending ?? false, prior?.erased ?? false, prior?.revoked ?? false,
          );
        });
        // Kept, and signed in by the next line: an undo from here signs `authed` out like any session.
        flight.settle(null);
        const live = activate(redeemed.tokens);
        log?.("cloud_paired", { mailboxId: served });
        // NOT AWAITED — a first pull takes a while and a pairing that appears to hang for it looks
        // broken. The mirror reports its own progress through `/health.online`.
        void live.mirror.start().catch((err: unknown) => {
          const fk = integrityLogFields(err);
          log?.("cloud_pull_failed", {
            err,
            constraint: fk.constraint,
            table: fk.table,
            reason: "the first pull after pairing did not complete; the mirror retries with backoff",
          });
        });
        /* …but its FIRST MAILBOX LIST is awaited, bounded: that list names the mailbox this launch
           serves, and the shell has recorded it before this answer arrives, so the window's status
           read after the pairing names the mail to open. Past the bound the answer goes anyway. */
        await servedWithin(config.pairServedWaitMs ?? PAIR_SERVED_WAIT_MS);
        return json({ status: "paired", mailboxId: served, address: config.address });
      }

      /* THE WINDOW'S TRY AGAIN — renew now rather than on the fault's own clock (the disk may
         have room again). Answers the reading it leaves; refuses nothing but a missing session. */
      if (req.method === "POST" && path === "/cloud/session/renew") {
        if (!authed) {
          return json({ error: { code: "not_signed_in", message: "there is no session to renew" } }, 409);
        }
        return json({ session: await authed.auth.renewNow() });
      }

      if (req.method === "DELETE" && path === "/cloud/session") {
        /* SIGNING OUT ENDS THE SESSION HERE FIRST, THEN AT ITS SERVER, inside ONE deadline. A redeem
           in flight is marked undone; `signOut`'s synchronous prefix forgets the session; the pair it
           held, in memory only, then asks the server to end its family. Nothing the server answers
           can keep this install signed in. `?revoke=host`, the undo's older spelling, is the same. */
        const deadline = deadlineIn(SIGN_OUT_AT_HOST_MS);
        const inFlight = await flights.undo(deadline);
        const live = authed;
        setHostedSession(null);
        forgetRefusal();
        const teardown = signOut();
        retainTeardown(teardown);
        /* THE WINDOW'S ACCEPTED WRITES LAND FIRST, under the still-live session, for a share of the
           deadline that keeps the revoke its own reserve. One still out at the share is deferred:
           the server answers it 401 after the revoke, and the window keeps it. */
        if (live !== null) await live.proxy.settled(deadline - REVOKE_RESERVE_MS);
        const held = live === null ? null : live.auth.currentTokens();
        const [atHost] = await Promise.all([
          held === null ? null : revokeHeldSession(config.fetchImpl ?? fetch, cloudBase, held, deadline),
          settledBy(teardown, deadline),
        ]);
        const queued = await queuedCount();
        if (queued !== null && queued > 0) log?.("cloud_sign_out_deferred_writes", { count: queued });
        const said = [inFlight, atHost].filter((v): v is boolean => v !== null);
        const revokedAtHost = said.length === 0 ? null : said.every((v) => v);
        if (revokedAtHost !== null) {
          log?.("cloud_signed_out_at_server", {
            changed: revokedAtHost,
            reason: revokedAtHost
              ? "the server ended the session this install held"
              : "the server did not confirm it ended the session; this install is signed out either way",
          });
        }
        return json({
          status: "signed_out", ...(revokedAtHost === null ? {} : { revokedAtHost }), ...(queued === null ? {} : { queued }),
        });
      }

      // ── EVERYTHING ELSE NEEDS A HOSTED SESSION ─────────────────────────────────────────────
      //
      // Including the reads. After a sign-out the mirror still holds the previous account's mail,
      // and answering a read out of it would hand that mail to a window that holds no hosted
      // credential — access granted by the ABSENCE of one, which is the shape this refuses.
      if (!authed) {
        /* A WRITE HERE IS NOT REFUSED, IT WAITS: nobody judged it, so it is answered retryable and
           asked again in 30 s, and the window keeps it for this account's next session. The code is
           the read's, unchanged. */
        const write = req.method !== "GET" && req.method !== "HEAD";
        return new Response(JSON.stringify({
          error: {
            code: "not_signed_in",
            message: "this install is not signed in to a hosted account yet",
            ...(write ? { retryable: true } : {}),
          },
        }), {
          status: 409,
          headers: { "content-type": "application/json", ...(write ? { "retry-after": "30" } : {}) },
        });
      }
      // Captured, not re-read: `authed` is written by `activate`, so TypeScript cannot keep a
      // narrowing across the awaits below and neither should a reader.
      const { proxy, mirror: liveMirror, staged } = authed;

      // A STAGED SEND'S BYTES (`cloud-staged-upload.ts`): the relayed ticket's signed grant stays
      // here and the window PUTs to this door, which carries the bytes to it.
      if (req.method === "PUT" && path.startsWith(STAGED_UPLOAD_PATH_PREFIX)) return staged.upload(req);
      if (req.method === "POST" && path === "/attachments/staging") return staged.rewriteMint(await proxy.forward(req));
      // The desktop's streamed save: the account's bytes relayed into the file the shell named.
      const saveTo = req.method === "POST" ? ATTACHMENT_FILE_ROUTE.exec(path) : null;
      if (saveTo) {
        if (!isUuid(saveTo[1]!)) return json({ error: { code: "validation_failed", message: "id must be an id" } }, 400);
        return relayAttachmentToFile(req, saveTo[1]!, proxy.forward, config.attachmentStagingDir);
      }

      if (req.method === "GET" && path === "/sync") {
        const since = url.searchParams.get("since") ?? undefined;
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw != null && limitRaw !== "" ? Number(limitRaw) : undefined;
        const typesRaw = url.searchParams.get("types");
        const valid = new Set<string>(CLOUD_SYNC_TYPES);
        const types = typesRaw
          ? (typesRaw.split(",").map((t) => t.trim()).filter((t) => valid.has(t)) as EntityType[])
          : undefined;
        try {
          const ctx = ctxFor(core.accountId, core.userId, core.sessionId);
          // A bootstrap (no cursor) never waits; a resumed drain waits for a send's echo, and with nothing new may wait on.
          const resumed = since !== undefined && since !== "0";
          const end = performance.now() + FOLLOW_UP_CAP_MS;
          const ask = async (): Promise<SyncResponse> => {
            if (resumed) await liveMirror.awaitLaterEchoes(end - performance.now());
            return syncService.getChanges(ctx, {
              since,
              ...(limit !== undefined && !Number.isNaN(limit) ? { limit } : {}),
              ...(types && types.length > 0 ? { types } : {}),
              // This copy's calendar, served to the window by the hosted switch it copied.
              calendar: calendarFeed,
              // The hosted account's devices, as the mirror last read them (`cloud-mirror-devices.ts`).
              devices: hostedDevices,
              hostedAction,
            });
          };
          // Sample before reading the local feed. Every change covered by this watermark
          // has already been committed to it.
          const copiedThrough = liveMirror.cloudSeq();
          let result = await ask();
          if (resumed) {
            result = await drainOnFollowUp(heldDrains, JSON.stringify([since, limitRaw, typesRaw]), liveMirror, ask, result);
          }
          const answer = json(result);
          answer.headers.set("x-ohmail-copy-seq", copiedThrough.toString());
          if (liveMirror.catchingUp()) answer.headers.set("x-ohmail-copy-catching-up", "1");
          return answer;
        } catch (err) {
          if (err instanceof ServiceError) {
            return json({ error: { code: err.code, message: err.message } }, err.httpStatus);
          }
          throw err;
        }
      }

      // THE FRESHNESS PROBE — the Freshness Contract's verdict for THIS mirror (INSTANT-ARCH
      // §6.6), served to the window so its "as of <time> · catching up" label is driven by the
      // stamp that actually ages: the WINDOW engine drains this process's local feed and is
      // always "current" relative to it, so its own stamp can never say the desktop is behind
      // the hosted account — this one can. `draining` rides along so a surface can tell "stale,
      // converging" from "stale, waiting for the next poll"; the label itself keys on `state`.
      if (req.method === "GET" && path === "/mirror/freshness") {
        return json({ ...liveMirror.freshness(), draining: liveMirror.draining(), catchingUp: liveMirror.catchingUp() });
      }

      // THE ACCOUNT FIRST — a read row marked `accountFirst` (`/search`) relays to the account and
      // is answered from the mirror only while the account cannot be reached (`cloud-account-first.ts`).
      // A quiet provider check has no new letter to ring the change stream.
      // The mirror reads the hosted mailbox list before draining the feed.
      if (req.method === "GET" && path === "/mailboxes" && url.searchParams.get("pull") === "1") {
        if (!await liveMirror.awaitFreshPull(1_200)) {
          return json({ error: { code: "service_unavailable", message: "Mailbox check pending" } }, 503);
        }
      }
      const first = matchReadRoute(req.method, path);
      if (first?.route.accountFirst) {
        return answerAccountFirst(req, first, {
          ctx: ctxFor(core.accountId, core.userId, core.sessionId),
          forward: proxy.forward,
          ...(config.accountFirstBoundMs !== undefined ? { boundMs: config.accountFirstBoundMs } : {}),
          ...(log ? { log } : {}),
        });
      }

      // THE LOCAL READ SURFACE — GET /messages/:id(+/body), /messages/bodies, /threads/:id,
      // /mailboxes, /tags, /rules, served from the mirror through read services alone.
      // The census over this file's expanded graph proves none of these handlers can reach the
      // IMAP adapter, the lease or the sync loop. The LIST route (`GET /messages`) is deliberately
      // NOT in the table — it is the reach-past door, a question about mail the mirror does not
      // hold — so it falls through to the proxy below; see `cloud-read.ts` at its former position.
      const read = matchReadRoute(req.method, path);
      if (read) {
        // Every read parameter names a uuid row. The API's door refuses a misshapen one with a
        // 400 before any query (`app.ts` `firstMisshapenParam`); this door says the same, rather
        // than letting the uuid column throw a plain error the window reads as a failed request.
        const bad = Object.keys(read.params).find((k) => !isUuid(read.params[k]));
        if (bad !== undefined) {
          return json({ error: { code: "validation_failed", message: `${bad} must be an id` } }, 400);
        }
        try {
          const answer = await read.route.handler(
            req, ctxFor(core.accountId, core.userId, core.sessionId), read.params, liveMirror.calendarReadFor(),
          );
          // THE ONE FACT THE MIRROR ADDS ABOUT SOMEWHERE ELSE. `GET /mailboxes` is served from
          // this database, so every number on those rows is a number about the COPY; a strip cannot
          // say how much of the account is here from a list whose halves both come from the same
          // store. `hostedCounts()` is what the mirror is draining toward, learned on
          // its own cadence (`cloud-mirror.ts`), and it travels under a field whose name says so.
          // Absent when the map has nothing for a row — never 0, which would claim an empty account.
          if (req.method === "GET" && path === "/mailboxes") {
            const named = await decorateHostedNameOffers(answer, liveMirror.hostedNameOffers());
            const counted = await decorateHostedFetching(await decorateHostedFilings(await decorateHostedSyncs(await decorateHostedGaps(
              await decorateHostedImports(await decorateHostedCounts(named, liveMirror.hostedCounts()), liveMirror.hostedImports()),
              liveMirror.hostedGaps()), liveMirror.hostedSyncs()), liveMirror.hostedFilings()), liveMirror.hostedFetching());
            // AFTER the counts: the overlay is the louder fact and must not be decorated away.
            return await decorateStoreStuck(counted, liveMirror.quarantined(), liveMirror.storeFault());
          }
          return answer;
        } catch (err) {
          if (err instanceof ServiceError) {
            /**
             * A body the mirror never held is a reach-past body — forward it, don't 404 it. The
             * reach-past list (`GET /messages`, forwarded above the table) hands the client rows the
             * mirror does not hold; opening one asks this route for its body, and the local read
             * honestly answers `not_found`. That is the one `not_found` that is not the end: the
             * hosted account holds the row and its body (or its `withheld` marker), so the ask
             * travels the same door the list did — a genuinely unknown id comes back as the hosted
             * 404. Scoped to the BODY read alone; every other local `not_found` stays a local 404.
             */
            if (err.code === "not_found" && req.method === "GET" && read.route.pattern === "/messages/:id/body") {
              return proxy.forward(req);
            }
            return json({ error: { code: err.code, message: err.message } }, err.httpStatus);
          }
          throw err;
        }
      }

      // THE QUEUE IS THE ACCOUNT'S, READ AHEAD OF A COPY STILL TAKING IT IN — see `queueAheadOfTheCopy`.
      if (req.method === "GET" && path === "/screener") {
        const res = await proxy.forward(req);
        return res.ok && liveMirror.bootstrapping() ? await queueAheadOfTheCopy(res, liveMirror) : res;
      }

      // EVERYTHING ELSE IS A WRITE (or an attachment/media byte read the mirror does not hold): the
      // mailbox is the hosted worker's, so it is forwarded to Cloud with the bearer. A 2xx that
      // echoes `X-Sync-Seq` waits for the mirror to pull that far before answering; offline ⇒
      // `503 offline_read_only`, and nothing is written locally.
      return proxy.forward(req);
    };

    // The same line the local door emits, from the door this install actually launched. Both are
    // needed: the two constructors share `openLocalDb` and nothing else, so a wait that shows up
    // on one and not the other is the difference between a database problem and an engine one.
    // See `engine.ts` for what the phases are and why they are one line.
    log?.("boot_phases", {
      pgliteOpenMs: opened.timings.pgliteOpenMs,
      adoptBaselineMs: opened.timings.adoptBaselineMs,
      migrateMs: opened.timings.migrateMs,
      treeSyncMs: opened.timings.treeSyncMs,
      compactMs: opened.timings.compactMs,
      searchSetupMs: opened.timings.searchSetupMs,
      // The same four the local door carries, for the reason the line itself is on both doors:
      // this door opens the same store, and the upgrade it waits for is the same upgrade.
      migrationsPending: opened.migrations?.pending ?? null,
      migrationsApplied: opened.migrations?.applied ?? null,
      slowestMigration: opened.migrations?.slowest?.migration ?? null,
      slowestMs: opened.migrations?.slowest?.ms ?? null,
      worldMs,
      totalReadyMs: Date.now() - tBoot,
    });
    /* THE SAME INSTRUMENT ON THIS DOOR, for the reason the line above it is on both: the two
       constructors share `openLocalDb` and nothing else, so a figure that shows up on one and not
       the other is the difference between a database cost and an engine one. This door runs a
       mirror rather than a mail pipeline, which makes it the closest thing to a control the
       measurement has. No-op when this install was given no logger. */
    const stopVitals = log
      ? startEngineVitals(log, { storeBytes: () => opened.storeBytes(), storeSyncs: () => opened.storeSyncs() })
      : () => { /* nothing to write to */ };

    /* ONE SIGN-IN AT A TIME, queued at the door (`serialTail`): the password, code and approval
       sign-ins and the pairing redeem each start from the previous one's outcome, so a second
       press meets its session or its adopted account instead of running beside it. */
    const signInTail = serialTail();
    const SIGN_IN_PATHS: ReadonlySet<string> = new Set(["/cloud/signin", "/cloud/pair-redeem"]);
    const serial = (req: Request): Promise<Response> =>
      req.method === "POST" && SIGN_IN_PATHS.has(new URL(req.url).pathname)
        ? signInTail(() => handle(req))
        : handle(req);
    /* A person's request holds the mirror's checkpoint off until the window is quiet (`db.ts`). Not the
       `/local/` routes (the window outbox, its reports): the local door answers those before it marks. */
    const queued = (req: Request): Promise<Response> => {
      const path = new URL(req.url).pathname;
      const person = isPersonRequest(req.method, path);
      // Somebody at the window: the mirror's idle poll starts over (`personSeen`).
      if (person) authed?.mirror.personSeen();
      return person && !path.startsWith("/local/") ? forWindow(() => serial(req)) : serial(req);
    };

    return {
      db,
      world,
      servedMailboxId: () => served,
      sessionToken: session.token,
      handle: queued,
      signedIn: () => authed !== null,
      online: () => authed !== null && authed.mirror.online(),
      mirrorDraining: () => authed !== null && authed.mirror.draining(),
      releaseHeld: () => sessionWatch.release(),
      async start() {
        // A pre-auth launch has nothing to pull. Not an error and not a no-op worth logging: the
        // engine already said so once, at assembly.
        await authed?.mirror.start();
      },
      async stop() {
        holdApproval(null);
        // The wake first, for `signOut`'s reason: no frame may kick a pull into a mirror that
        // is leaving — and the abort inside also frees a reader that would otherwise sit on an
        // idle stream past the shell's grace period.
        // FIRST: a reading taken during teardown would describe a process that has stopped
        // serving as though it were.
        stopVitals();
        sessionWatch.release();
        authed?.auth.stop();
        authed?.wake.stop();
        // THE DRAIN LEAVES FIRST. `opened.close()` (db.ts's close door) waits for the calls it has
        // admitted and refuses new ones, but only for a bounded few seconds: a drain still walking
        // pages would keep it waiting past the shell's grace. So the drain is asked to stop and this
        // waits for it to be out of the store before the close is issued.
        await authed?.mirror.stop();
        // A session-death teardown that raced this shutdown already set `authed` null, so the
        // stop above matched nothing — but ITS mirror may still be draining its last page.
        // Wait for the teardown to be out of the database before the close is issued.
        await sessionTeardown;
        session.end();
        await opened.close();
        /* A REVOKED SESSION'S DATABASE FILES go once the database is closed, the flag after them; a
           removal cut short is found again by the next launch, before it opens anything. */
        if (readMirrorRevoked(config.dataDir)) {
          try {
            removeRevokedCopy(config.dataDir, log);
            log?.("cloud_revoked_copy_removed", {
              reason: "the hosted session was revoked, so the database it left on this computer was removed at the stop",
            });
          } catch (err) {
            log?.("cloud_revoked_copy_remove_failed", {
              err, reason: "the revoked session's database could not be removed at the stop; the next launch removes it first",
            });
          }
        }
      },
    };
  } catch (err) {
    // The lock and the PGlite instance must not survive a failed assembly.
    await closeAfterFailedStart(opened);
    throw err;
  }
}
