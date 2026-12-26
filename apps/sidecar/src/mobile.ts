/**
 * The phone's composition root — the same engine, in the app's own runtime, over SQLite. `main.ts`
 * is the desktop twin; the differences are the file: no process to spawn (so no environment and no
 * frame codec — the engine is called IN-PROCESS and `handle(req)` is the seam), no PGlite or lock
 * file (the store arrives open through `SidecarConfig.store`), no `hostname()` (so `machineName` is
 * required), and no host or same-network door (this build must not contain the code for one). It is
 * NOT a second engine: `createSidecar` is imported and called once, so the drain loop, lease gate,
 * reconnect and `runSyncCycle` are the desktop's — a fork would be two implementations of "may this
 * install move a message". Host-mode knobs are REFUSED by name, not ignored (`phone-engine-boot.test.ts`).
 */
/**
 * `net` — THE ALIAS, and under Node the builtin, which is why the call below is optional.
 *
 * On a phone this specifier resolves to `apps/mobile/src/engine/shims/net.js`, the same module
 * instance the mail client's socket comes from, so this is the one place inside the artifact that
 * can hand the socket bridge the engine's own diagnostic. Node's `net` has no such export and the
 * optional call is simply not made — the shim's sink stays the no-op it starts as.
 */
import * as socketModule from "net";

import { and, asc, eq, isNotNull, ne, or } from "drizzle-orm";
import { drizzle as drizzleSqliteProxy } from "drizzle-orm/sqlite-proxy";
/* The tables a relaunch reads to find out where this mailbox lives and whether mail is here. The
   barrel, like `engine.ts` — the device twin is substituted at the module the barrel itself reaches. */
import { accounts, drafts, mailboxCredentials, mailboxes, messages, organizerDisplayName } from "@trafficflow/db";
import {
  INGEST_FOLD_WAL_BYTES, brandDialect, deliverLocalNotifyAtCommit,
  dialect, type LogMark,
} from "@trafficflow/db/dialect";
import { migrateSqlite, owesFirstOfLine, SQLITE_JOURNAL, SQLITE_MIGRATIONS_TABLE } from "@trafficflow/db/sqlite-migrate";
import { markStoreStatement, StoreStatementFaultError } from "@trafficflow/core/mail";
import { statementKind, storeWriteGauge } from "./store-writes.js";
import type { LeasePeek, LeasePeekAnswer, OrganizerKind, StandDownReason } from "@trafficflow/core/adapters/organizer-lease";
import { DEFAULT_STALE_AFTER_MS, MAX_FUTURE_SKEW_MS } from "@trafficflow/core/adapters/organizer-lease";
/* THE WORKER'S SOCKET PROFILE, not a third one. See {@link startPhoneEngine}. */
import { DEFAULT_NET_TIMEOUTS, WORKER_NET_TIMEOUTS } from "@trafficflow/core/adapters/imap";
/* The ceiling the consent door's look runs under, from the bound class the lease read itself uses
   — one ceiling per KIND of read, never a second number written here. `adapters/imap` re-exports
   `imap-bounds.ts` whole, so this is the leaf the line above already imports. */
import {
  ImapDeadline, IMAP_META_DEADLINE_MS, isImapBoundExceeded, googleAuthHint,
} from "@trafficflow/core/adapters/imap";
import type { ImapConfig, MailboxAdapter } from "@trafficflow/core/adapters/imap";
import {
  createSidecar,
  credentialsRefused,
  tlsRefused,
  type AdapterDialContext,
  type CredentialState,
  type DialAnswer,
  type OrganizerState,
  type MailboxConnectionState,
  type SidecarConfig,
  type SidecarImapConfig,
} from "./engine.js";
import type { LocalDb, OpenLocalDb } from "./db.js";
/* The live-holder read both consent doors ask, the phone's and the desktop's. */
import { liveForeignHolder, recordConsentWithoutClaim, type RowHolderAnswer } from "./organize-here.js";
import { mirrorRowsRemain } from "./local-mirror.js";
/* A VALUE import now: {@link PhoneEngineDeps.logSink} builds the hardened logger HERE, in the
   artifact, rather than letting the app assemble log lines of its own. `log.ts` is this package's
   own funnel — the allowlist, the redaction and the value grammars come with it. */
import { createSidecarLog, describeMethod, describeRoute, type Diagnostic } from "./log.js";
/* `@trafficflow/core/mail` and NOT the default barrel, for the reason `engine.ts:6` and
   `log.ts:1` both give: the barrel is `export *` over twenty-odd modules and reaches the private
   half. Type-only here, so it erases — but a specifier a later edit turns into a value import
   would carry the whole barrel into a phone's artifact, and the census would be the only witness. */
import type { LogFields, Logger, LogLevel, LogSink } from "@trafficflow/core/mail";
import type { MailboxProbeVerdict } from "@trafficflow/services/mail";

/**
 * One statement at a time, one handle, rows as ARRAYS in the statement's column order — the shape
 * the phone's platform half implements and the node suite doubles. Three members carry a measured
 * rule: `all` returns rows as ARRAYS (`drizzle-orm/sqlite-proxy` maps positionally, and row OBJECTS
 * collapse two same-named columns into one key, filling both positions from one value with nothing
 * erroring); `batch` runs its statements in one transaction in one call (statement-by-statement is
 * ~90 ms/row, turning a 3.6 s drain into 17–22 s); and every call is SERIALIZED (the async driver
 * loses one of two overlapping read-modify-writes). Serializing each call is not enough — a
 * transaction spans separate `begin`/`commit` — so {@link oneTransactionAtATime} holds the mutex.
 */
export interface PhoneSqlRows {
  /**
   * The STATEMENT's column names, in its own order — not the keys of whatever the driver returned.
   *
   * Returned beside the rows rather than left implicit because two consumers need opposite shapes
   * from one call: `drizzle-orm/sqlite-proxy` maps POSITIONALLY and wants arrays, and the SQLite
   * migrator reads `select sqlite_version() as version` and `pragma compile_options` as OBJECTS.
   * An executor that answered only one of them would leave the other guessing, and the guess that
   * was written first — take element zero and hope — makes the capability check read version
   * "0.0.0" and refuse every store.
   */
  readonly columns: readonly string[];
  readonly rows: readonly unknown[][];
}

export interface PhoneSqlExecutor {
  /** Rows as arrays, in the statement's own column order, with those names. See the banner. */
  all(sql: string, params: readonly unknown[]): Promise<PhoneSqlRows>;
  /** A statement with no rows to return. */
  run(sql: string, params: readonly unknown[]): Promise<void>;
  /** All of these, in one transaction, in one call. Rolls back as a unit. */
  batch(statements: readonly { sql: string; params?: readonly unknown[] }[]): Promise<void>;
  /** Release the handle. Idempotent — shutdown paths call it more than once. */
  close(): Promise<void>;
}

/** What a phone hands the engine. Everything the desktop reads from its environment, as values. */
export interface PhoneEngineDeps {
  /** The ENGINE's store — a second SQLite file, never the UI mirror's. */
  exec: PhoneSqlExecutor;
  /** The user's own IMAP (and optionally SMTP) server. */
  imap: SidecarImapConfig;
  /** The mailbox address. Defaults to the IMAP username, as it does on every other door. */
  address?: string;
  /** The name this mailbox's letters carry, asked at the door, null for none: a decision, written on the mailbox's row. */
  displayName?: string | null;
  /**
   * HOW THIS PHONE NAMES ITSELF in the claim it writes — required, and required for a reason a
   * default would hide. The holder line on somebody's desktop reads this string. A composition with
   * no name of its own has nothing true to put there, and the engine refuses rather than inventing
   * one (there is no `hostname()` here to fall back to).
   */
  machineName: string;
  /**
   * WHO THIS INSTALL IS TO THE LEASE — from the app's install marker, which rotates on a restore.
   * Never the store's own account id: a restored backup carries that id back and two installs
   * sharing one are coalesced by the lease into a single organizer nobody can see.
   */
  installId: string;
  /**
   * THIS BUILD'S COMMIT, as the engine's build identity — the desktop's `OHMAIL_BUILD_COMMIT` as a
   * value. The sync loop labels a write-off with it, so the next build reads a message this one
   * could not store. Absent: `dev`, the same on every build.
   */
  buildCommit?: string;
  /**
   * THE PER-INSTALL KEY RING, `version → 64 hex characters`. The desktop's `OHMAIL_KEK` contract as
   * a value rather than an environment variable; `apps/mobile/src/engine/kek.ts` produces it.
   *
   * ABSENT ⇒ nothing is sealed to disk at all and credential storage is REFUSED rather than
   * performed under a key that dies with the process. That is the engine's own rule and it is not
   * softened here.
   */
  keks?: Record<number, string>;
  /** What the phone calls itself in the claim's kind. `mobile`, and the default is not `local`. */
  organizerKind?: OrganizerKind;
  /** Test lease window for observing real renewals on the device store. */
  leaseStaleAfterMs?: SidecarConfig["leaseStaleAfterMs"];
  now?: () => Date;
  log?: Diagnostic;
  /**
   * Where a diagnostic line goes on this phone — the bytes' destination, and nothing else. A
   * phone's engine wrote NOTHING anywhere, because the app had no way to give it a channel: {@link
   * log} is a `Diagnostic` (composing `detail` objects), and the app composing them would be a
   * second logger outside every control `log.ts` exists for. So the app supplies a SINK — one
   * finished line in, nowhere out — and this builds {@link createSidecarLog} over it, with the field
   * allowlist, name-keyed redaction, value grammars, string bounds and `err` collapsing all carried,
   * byte-identical to the desktop's stderr line. {@link log} still WINS where a caller passes one.
   */
  logSink?: LogSink;
  /**
   * A nominal directory, for the few paths that name one in a log line. Nothing is created here and
   * nothing is read from here: the store arrives open and this build has no filesystem module.
   */
  dataDir?: string;
  /**
   * TEST SEAM — how a mailbox connection is opened. Production passes nothing and the engine dials
   * for real.
   *
   * It is here because {@link startPhoneEngine} now DIALS on its own, and a composition suite that
   * did not intercept the dial would open a socket to whatever host its fixture named. The suite
   * had been passing this all along and it was being dropped on the floor: the config assembled
   * below never carried it, so the file's own statement that "no socket is opened: the adapter is
   * a double" was false, and harmless only for as long as nothing started the engine.
   */
  adapterFactory?: (cfg: ImapConfig, ctx: AdapterDialContext) => MailboxAdapter;
  /**
   * TEST SEAM — the settings write's debounce, `SidecarConfig.profileFlushIntervalMs` passed
   * through. Production passes nothing and keeps the engine's five minutes.
   */
  profileFlushIntervalMs?: number;
  /**
   * TEST SEAM — how the outgoing server is dialled at Connect. Production passes nothing and dials
   * for real; with {@link adapterFactory} alone the composition's own double always admits, which
   * cannot hold the line that a refusing submission server refuses the launch.
   */
  smtpDial?: SidecarConfig["smtpDial"];
  /**
   * THE STORE'S UPGRADE, AS IT GOES — before each owed journal entry, how many of this open's owed
   * entries are done of how many, and whether the store is fresh (a first launch). Narration for a
   * screen that is waiting; a throw here is the caller's and aborts nothing it did not start.
   */
  onMigrating?: (progress: { applied: number; pending: number; fresh: boolean }) => void;
  /**
   * TEST SEAM — the device journal this open applies. Production passes nothing and gets the
   * shipped one; a guard plants a failing entry here to watch the refusal name it.
   */
  journal?: Parameters<typeof migrateSqlite>[1];
  /**
   * THE COPY BEFORE A STORE CROSSES INTO 2.0: called once, before anything is written, when this
   * open owes the device journal's first entry of the 2.0 line on a store that is not fresh. A throw
   * refuses the open with the store untouched. Absent, nothing is copied.
   */
  beforeMajorUpgrade?: () => Promise<void>;
}

/**
 * WHAT ASKING FOR THIS PHONE ANSWERED — three states, each with its own sentence and no `null`.
 *
 * `held` and `refused` are kept apart on purpose. A live foreign holder is the ORDINARY answer for
 * a phone whose mailbox a laptop is organizing: nothing is wrong, nobody needs telling, and the
 * watcher that asked will ask again. A `refused` is anything else the door said — a mailbox the
 * person removed, an unreadable row, a store fault — and it IS worth a sentence. Collapsing them
 * would put "we could not start organizing" under a chip that already says which machine has the
 * mailbox, once a minute, for as long as that machine keeps it.
 */
export type ClaimHereOutcome =
  /** The consent is recorded and the gate has been asked; this install organizes the mailbox. */
  | "claimed"
  /** A live foreign claim. The door refused, nothing was written, and no sentence is owed. */
  | "held"
  /**
   * A live foreign claim, refused — and this PERSON'S consent was recorded without a claim. Its own
   * word because a sentence IS owed: the person's next Start takes the mailbox once the holder lets
   * go. Only a press carries consent, so the watch never answers it.
   */
  | "held_consented"
  /**
   * The same refusal over a mailbox THIS install organized: its claim watch takes it back by itself
   * once the holder lets go (`organizedHere`), so the sentence says that and asks for no press.
   */
  | "held_returns"
  /**
   * THE DOOR COULD NOT SEE WHETHER ANYBODY HOLDS THE MAILBOX, so it wrote nothing.
   *
   * Its own word rather than `refused`, because the two want opposite sentences: `refused` is
   * something being wrong, and this is a look that did not land — the phone says so and the next
   * press asks again. It is also the answer that must never arrive as `claimed`: measured, a
   * folder the engine could not read left the door admitting the press, writing the consent and
   * the authorization, and reporting `claimed` for a mailbox nothing organized.
   */
  | "unreadable"
  /**
   * THE GATE CANNOT USE `ohmail/_meta` OR THE FILING FOLDERS FOR A NAMED REASON.
   * The caller says the desktop row's sentence even if the press already recorded consent.
   */
  | "meta_folder_full"
  | "meta_undeletable"
  | "organizer_folders_unavailable"
  /** The mailbox is at its quota on the mail server, so the gate's claim was refused for room. */
  | "mailbox_full"
  /** The gate refused this phone's clock as too far from the server's (`LeaseClockSkewError`). */
  | "clock_off"
  /** The door said no for any other reason. The caller says so where a person can read it. */
  | "refused";

/** The lease refusals a person can act on, which the door answers under their own codes. */
const NAMED_META_BLOCKS = ["meta_folder_full", "meta_undeletable", "mailbox_full", "clock_off", "organizer_folders_unavailable"] as const;

function namedMetaBlockOf(reason: unknown): typeof NAMED_META_BLOCKS[number] | undefined {
  return NAMED_META_BLOCKS.find((code) => code === reason);
}

/** A consent press's body, read once by the door: see `readOrganizePress`. */
interface OrganizePress {
  readonly raw: string;
  readonly fields: Record<string, unknown> | null;
  /** The body carries `consent: "person"` — a finger pressed, never the claim watch. */
  readonly person: boolean;
}

/**
 * A PERSON'S PRESS REFUSED OVER A LIVE CLAIM, KEPT TO BE CARRIED OUT — in memory, per mailbox. Once
 * the claims it was refused over lapse unrenewed, the claim watch's next press forwards it as a
 * `join`; a renewal, a release, a claim nobody had then, its window's end or a later person's press
 * voids it.
 */
interface WaitingJoin {
  readonly at: Date;
  /** Every holder the refusal's look saw but this install, as `installId \0 heartbeat ms`. */
  readonly seen: ReadonlySet<string>;
  /** Claims that look could not read, counted: one more or one fewer is a change it did not see. */
  readonly unreadable: number;
  /** The person's request body, without the consent marker. */
  readonly fields: Record<string, unknown>;
}

/** Who is asking for this phone: a person's press (Start, Connect) or the claim watch. */
export type ClaimHereBy = "press" | "watch";

/**
 * WHAT THE PERSON'S STOP SETTLED — three answers, because a boolean collapsed two of them.
 *
 * `released` is the only one a caller may act on as "the mailbox has been let go": the claim is
 * out of `ohmail/_meta` and the row records the stop. Everything else leaves the mailbox
 * organized here, and a caller that tears down the notification over it is showing a false state.
 */
export type StopOrganizingOutcome =
  /** The claim is gone and the release is recorded. The notification may come down. */
  | "released"
  /** There was nothing of ours to give up — not a failure, and not a release either. */
  | "not_organizing"
  /** The route said no, or the cycle could not confirm the claim left the mailbox. */
  | "refused";

  /**
   * THE CONSENT PATH IN BOTH SPELLINGS — the phone's 409 keys on this, and it must key on the door
   * the presses actually use.
   *
   * `/local/` is optional and the id carries no slash, so `/mailboxes/x/organize/anything` is still
   * not this route. It used to match the shared spelling alone: the local door has always been on
   * this handle, and since {@link LOCAL_ORGANIZE_PATH} it is the only door a claim goes through. A
   * regex naming one spelling would leave the other a way past the one-organizer rule.
   */
const ORGANIZE_ROUTE = /^(?:\/local)?\/mailboxes\/([^/]+)\/organize$/;

  /**
   * ══ THE DOOR A CLAIM PRESSES, AND WHY IT IS NOT THE SHARED ONE ═════════════════════════════
   *
   * The shared route is `stepUp: true`, which on a standalone install is a permanent refusal:
   * `mintLaunchSession` stamps `lastTwofaAt` once at boot, so `withStepUp` answers 403 from five
   * minutes after launch for the life of the process. Measured on a device: 202 at +44 s, 403 at
   * +6 m 06 s and +14 m 30 s, and 29 re-claims over 4 m 24 s all 403 while the folder stayed empty.
   *
   * `engine.ts` answered this the same way: the window is right for the door it was written for.
   */
const LOCAL_ORGANIZE_PATH = (id: string): string =>
  `/local/mailboxes/${encodeURIComponent(id)}/organize`;

/**
 * THE VERB THIS PHONE DOES NOT HAVE. `POST /local/organizer/takeover` makes this install the
 * organizer of its own row whoever holds the mailbox — a desktop button, and on this handle it is
 * refused rather than forwarded. The refusal below is what makes "there is no takeover verb on
 * this phone" a fact about the door instead of a sentence about the app.
 */
const TAKEOVER_ROUTE = "/local/organizer/takeover";

/**
 * ADDING A MAILBOX, in both spellings — not on this door either. A phone store holds one mailbox, and
 * a second one added in-process would be attached beside it with no launch to refuse it.
 */
const ADD_MAILBOX_ROUTE = /^(?:\/local)?\/mailboxes$/;

/** `POST /mailboxes/:id/release` — the person's stop, as the row records it. */
const RELEASE_PATH = (id: string): string => `/mailboxes/${encodeURIComponent(id)}/release`;

/** A person's stop, and a mailbox's removal, in both spellings: each voids the mailbox's waiting join. */
const RELEASE_ROUTE = /^(?:\/local)?\/mailboxes\/([^/]+)\/release$/;
const MAILBOX_ROUTE = /^(?:\/local)?\/mailboxes\/([^/]+)$/;
/** The mailbox id a route matched, or `null`: a malformed one names no mailbox, and the route answers for it. */
const mailboxIdIn = (m: RegExpExecArray | null): string | null => {
  if (m === null) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
};

/**
 * THE ORIGIN THE ENGINE COMPOSES ITS OWN REQUESTS AGAINST — a name that resolves nowhere.
 *
 * `handle` routes on the PATHNAME and the API's browser guards key on `Origin`/`Sec-Fetch-*`,
 * which an in-process request carries neither of. So this exists only because `new Request` needs
 * an absolute URL; nothing dials it and nothing may read it as an address.
 */
const SELF_ORIGIN = "http://engine.invalid";

/** What a phone gets back. `handle` is the seam the in-app client talks to. */
export interface PhoneEngine {
  /** `Request → Response` over the local API — the desktop's stdio door, called directly. */
  handle(req: Request): Promise<Response>;
  /** The per-launch bearer the in-app client must send. In memory only. */
  readonly sessionToken: string;
  /**
   * WHOSE MAILBOX THIS IS, in the engine's own words — `ensureLocalWorld`'s account row.
   *
   * The app's mirror is named by `(origin, accountId)`, so the id has to come from the thing that
   * serves the mail rather than from the app: a guessed one would key a second copy of this
   * mailbox on the same phone. Exposed because this door mounts no `/auth/session` for the app to
   * ask on, which is where every other door's client reads it.
   */
  readonly accountId: string;
  /** The mailbox this install serves, as the store holds it. The notification names it. */
  readonly address: string;
  /**
   * RE-DIAL EVERY DEAD CONNECTION NOW — call this when the app returns to the foreground.
   *
   * A phone's socket dies on every background. Without this the phone shows "organizing" and files
   * nothing until the next poll tick comes round, bounded on the desktop's own numbers at up to
   * 120 s. It restores a connection and lets the ordinary gated cycle decide what may happen on
   * it; it never drains, because draining over a connection whose lease has not been read is how
   * two installs organize one mailbox.
   */
  wake(): Promise<void>;
  /**
   * Hand the mailbox back — call this when the app leaves the foreground and cannot keep running.
   * The claim is removed from `ohmail/_meta`; the row is not touched, so a desktop or Cloud asked to
   * take the mailbox gets it honestly and at once, and this phone claims it back on the next gated
   * cycle after it returns (or stands down if somebody took it — neither half needs a press). One
   * entry per mailbox: a count of claims removed, `0` for "none of ours", `null` for "could not
   * look". NOT {@link stop}, which also gives the claim back and then closes the store — the
   * difference is that a hand-back leaves this install running, reading, and able to resume.
   */
  handBack(): Promise<readonly { mailboxId: string; released: number | null }[]>;
  /**
   * The hand-back's latch alone, now: a drain in flight stops at its next cycle edge and nothing is
   * released. For a Back that has to wait behind a {@link resume}; {@link handBack} or `resume` follows.
   */
  leave(): void;
  /**
   * Take it back — call this when the app returns to the foreground after a {@link handBack}. It
   * asks the mailbox who holds it: free, and this install claims it again; held by a computer or
   * Cloud, and this install stands down and reads instead. Neither needs a press, and a resume can
   * never take a mailbox from a machine that has it. NOT {@link wake}, which restores a dead SOCKET
   * and runs no cycle — a hand-back left no socket problem, so a wake would find nothing to do and
   * the mailbox would stay unclaimed until the next poll tick, which `handBack` has cleared. One
   * entry per mailbox; `served: 0` is a forced cycle that could not run, so nothing was taken back.
   */
  resume(): Promise<readonly { mailboxId: string; served: number }[]>;
  /**
   * The person asked for this phone — the consent recorded and the claim taken now. A method
   * rather than a request the app composes, because the phone's privacy census admits a URL and a
   * transport in six named files and the app's organizer session is not one of them: the app
   * presses a verb, the engine's own door presses the route. Three answers, named by
   * {@link ClaimHereOutcome}; `held` is the point — a live foreign claim is refused AT THE DOOR,
   * so no caller can take a mailbox another machine is organizing. `by` is REQUIRED: a person's
   * `press` carries their consent, the claim `watch` carries none and never claims a mailbox
   * nobody consented to on this phone (it answers `refused`).
   */
  claimHere(opts: { by: ClaimHereBy }): Promise<ClaimHereOutcome>;
  /**
   * IS THE MAILBOX HELD BY A LIVE FOREIGN CLAIM, as the row the gate keeps says — `true` held,
   * `false` free, `null` the row cannot say. The door's own read, with no press and no mail server:
   * the claim watch asks it first, so a live holder costs no refused press every minute.
   */
  heldElsewhere(): Promise<boolean | null>;
  /**
   * WHAT STOP AND REMOVE WOULD DROP from this phone's store: decisions waiting for the settings question
   * (`answer`), behind a newer ohmail's copy (`newer`), or `none`. `null` where the store cannot say.
   * `leaving`: the removal's read after its hand-back, the store against the last copy written.
   */
  settingsLeftOnlyHere(opts?: { leaving?: boolean }): Promise<"answer" | "newer" | "none" | null>;
  /**
   * The person stopped — the half a relaunch can still read. {@link handBack} removes the claim but
   * leaves the ROW saying organizer, serving an app that left the foreground: the next resume takes
   * the mailbox back with no press. A person's stop is the opposite and needs the opposite
   * durability, surviving the app being killed, so it goes through the release ceremony the row
   * records: `release_requested_at`, honoured by the gate before the lease, writing the reader role
   * and `organizer_released_at`. The answer is the CYCLE's own reading, not the route's acceptance
   * — see {@link StopOrganizingOutcome}: a boolean left "the claim is gone" and "the server would
   * not let it go" both false, so a refused stop was reported as a success.
   */
  stopOrganizing(): Promise<StopOrganizingOutcome>;
  /**
   * DISCARD THE PASSWORD THIS LAUNCH SEALED — for the refusal the APP decides, not this one.
   *
   * The seal is written at attach, before anything dials, and the refusals this module decides
   * already remove it ({@link removeRefusedSeal}). A launch this module completed and the app then
   * could not record is the same state by a different road: a credential the store will let win
   * over the next press's corrected form. So the act is offered rather than left to a caller that
   * has no way to reach the store.
   */
  forgetStoredLogin(): Promise<boolean>;
  /** Where the mailbox's servers are, as its stored credentials record them. See {@link PhoneServerSettings}. */
  serverSettings(): Promise<PhoneServerSettings | null>;
  /**
   * What each mailbox reports — the row's answer, not the gate's optimism. `joinWaits`: a person's
   * refused press waits to be carried out once its claims lapse ({@link WaitingJoin}).
   */
  runtimes(): {
    organizer: Record<string, OrganizerState & { joinWaits?: boolean }>;
    connection: Record<string, MailboxConnectionState>;
  };
  /**
   * THE ENGINE'S OWN HARDENED LOGGER, HANDED BACK OUT — the sink's return trip.
   *
   * The app supplies a SINK and may never build a logger ({@link PhoneEngineDeps.logSink}); this
   * is the half that was missing. `apps/mobile/src/engine/background.ts` decides what happens to
   * the mailbox at every app-state edge and its `log` seam was never wired, so every decline was
   * invisible in `adb logcat`. The caller names the event and the fields; THIS logger decides what
   * may be in the line. A no-op where the launch was given neither a `log` nor a sink. A PROPERTY
   * and not a method, so this package's log census does not read the declaration as a call site.
   */
  readonly log: Diagnostic;
  /**
   * Flush, give every claim back, and release. A phone whose engine is going down organizes
   * nothing, and a claim left to age out is `DEFAULT_STALE_AFTER_MS` in which the person's other
   * machine is refused a mailbox nothing is renewing. The ROW is untouched — a stop is not
   * {@link stopOrganizing}, which records a release the row remembers.
   */
  stop(): Promise<void>;
}

/**
 * One-click unsubscribe, refused by name — because on this build it cannot work and today fails as
 * a module error. The chain: `UnsubscribeService` posts through `pinnedHttpRequest` → `node:http`/
 * `node:https`, which on a phone are thrower stubs, so without this arm a tap gets a sentence about
 * a Node process. A refusal, NOT a half-wired pass-through: the `List-Unsubscribe` URL is the
 * SENDER's choice, the desktop refuses a LAN address, and its SSRF gate resolves DNS — also a
 * thrower here — so honouring the header safely needs a device resolver and a ruling, both the
 * door's own slice. It THROWS so the service records the attempt `failed`, does NOT retry
 * (at-most-once), and re-throws; NOTHING leaves the device, asserted by a control.
 */
export const phoneOneClickPost = {
  async post(_url: string, _pin: readonly string[]): Promise<{ status: number }> {
    throw new Error(
      "one-click unsubscribe is not available on this phone yet. The link a sender puts in an " +
        "unsubscribe header has to be checked before anything is sent to it — a link pointing " +
        "inside your own network must be refused — and that check is not built for this app yet. " +
        "Nothing was sent.",
    );
  },
};

/** The knobs that only mean something on a machine that serves a door to another device. */
const HOST_ONLY_KEYS = ["hostMode", "hostOrigin", "hostPort", "hostAssetsDir", "lanBind"] as const;

const KEK_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * HOW LONG A TRANSACTION MAY WAIT FOR THE ONE AHEAD OF IT BEFORE IT REFUSES BY NAME.
 *
 * Generous against any honest transaction on a device store — a drain page is milliseconds and the
 * slowest measured single-row write is about 90 ms — and short enough that the failure it exists to
 * name is diagnosable rather than a frozen screen.
 */
export const TRANSACTION_WAIT_MS = 30_000;

/**
 * No two transactions in flight on this store, ever — an install-wide mutex on `transaction`. Two
 * started in the same tick end with the first committed and the second DEAD ("cannot start a
 * transaction within a transaction"), carrying one writer's work, and it is reachable without a
 * second connection because the proxy issues `begin`, statements and `commit` as separate calls — a
 * per-STATEMENT queue does not make a TRANSACTION atomic. Not in the executor (it cannot see which
 * caller a statement belongs to) and not per-mailbox (an API request during a drain is the same
 * overlap), so it goes where every transaction funnels: the handle's `transaction` method. A
 * re-entrant `db.transaction` would deadlock, so the wait is bounded by {@link TRANSACTION_WAIT_MS}.
 */
/** The code on a turn-wait refusal's cause, so its log line names it. */
export const STORE_TURN_WAIT = "store_turn_wait";

/** The code on a statement refused because the store was already closed — the phone's own word for it. */
export const STORE_CLOSED = "engine_store_closed";

/** Which handle a transaction came through. */
export type TransactionKind = "engine" | "ingest" | "route";

/** One transaction chain two handles can share — the drain's and everybody else's, on one file. */
export interface TransactionChain {
  tail: Promise<unknown>;
  /** The transaction running now, and how many waiters it has refused. */
  holder?: { kind: TransactionKind; since: number; refused: number } | null;
  /** Told when a holder first refuses a waiter, and when a holder that refused any settles. */
  heard?: (
    event: "store_turn_held" | "store_turn_released",
    fields: { kind: TransactionKind; elapsedMs: number; refused: number },
  ) => void;
}

export function oneTransactionAtATime<T extends object>(
  db: T, waitMs = TRANSACTION_WAIT_MS, chain: TransactionChain = { tail: Promise.resolve() },
  kind: TransactionKind = "engine",
): T {
  const handle = db as T & {
    transaction?: (fn: unknown, config?: unknown) => Promise<unknown>;
  };
  const inner = handle.transaction;
  if (typeof inner !== "function") return db;
  handle.transaction = function serialized(fn: unknown, config?: unknown): Promise<unknown> {
    let started = false;
    let refused = false;
    /* A REFUSED TRANSACTION NEVER RUNS. Its caller has been told it failed, so a body that ran at its
       turn afterwards would commit a write nobody waits for (a refused ingest write committed late,
       and the replay then read it as a duplicate). */
    const turn = (): Promise<unknown> => {
      if (refused) return Promise.resolve(undefined);
      started = true;
      const holder = { kind, since: Date.now(), refused: 0 };
      chain.holder = holder;
      const settle = (): void => {
        if (chain.holder === holder) chain.holder = null;
        if (holder.refused > 0) {
          chain.heard?.("store_turn_released", { kind, elapsedMs: Date.now() - holder.since, refused: holder.refused });
        }
      };
      return inner.call(handle, fn, config).finally(settle);
    };
    const run = chain.tail.then(turn, turn);
    // The CHAIN keeps the entry whatever the caller is told, and swallows so that one transaction's
    // failure does not reject the next caller's turn.
    chain.tail = run.catch(() => undefined);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (started) return;   // it is running; a slow transaction is not this failure
        refused = true;
        const holder = chain.holder;
        if (holder) {
          holder.refused++;
          if (holder.refused === 1) {
            chain.heard?.("store_turn_held", { kind: holder.kind, elapsedMs: Date.now() - holder.since, refused: 1 });
          }
        }
        // The store's own refusal, marked at source: whatever caused the wait, it is not the message.
        reject(new StoreStatementFaultError("store.transactionWait", Object.assign(new Error(
          "this store allows one transaction at a time, and this one waited " +
            `${waitMs} ms without its turn. Either the transaction ahead of it held the store that ` +
            "long (the store_turn_held line names it), or a transaction was opened on the database " +
            "handle from INSIDE another transaction's body: a nested transaction must be opened on " +
            "the transaction object it is nested in, which the driver renders as a savepoint — the " +
            "handle's turn cannot come round until the outer one returns.",
        ), { code: STORE_TURN_WAIT })));
      }, waitMs);
      run.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (err: unknown) => { clearTimeout(timer); reject(err); },
      );
    });
  };
  return db;
}

/** The savepoint each drain transaction is inside the open page. */
const PAGE_LETTER = "ohmail_page_letter";
const BEGIN_SQL = /^\s*begin(\s+(deferred|immediate|exclusive))?\s*;?\s*$/i;
const COMMIT_SQL = /^\s*(commit|end)(\s+transaction)?\s*;?\s*$/i;
const ROLLBACK_SQL = /^\s*rollback(\s+transaction)?\s*;?\s*$/i;
/** A statement that changes the store — what a replay has to repeat. A plain read changes nothing. */
const WRITE_SQL = /^\s*(insert|update|delete|replace|with|create|drop|alter|savepoint|release|rollback\s+to)\b/i;
/** The page's replay log is kept up to this many bytes of parameters; past it a refused commit is the drain's. */
export const PAGE_REPLAY_BYTES = 16 * 1024 * 1024;

/** {@link pagedExecutor}'s three views of one handle, and the page's commit. */
export interface PagedExecutor {
  /** The app's door: a statement waits for the letter in flight to end, then commits the page first. */
  readonly main: PhoneSqlExecutor;
  /**
   * The engine's own statements, which a drain letter makes too: inside a letter they are part of it
   * (logged with it); outside one they commit the page first.
   */
  readonly engine: PhoneSqlExecutor;
  /** The drain's: a transaction is a savepoint of the page, released, not committed. */
  readonly ingest: PhoneSqlExecutor;
  /** Commit the page now. A page that could not be committed is the drain's failure, thrown here. */
  endPage(): Promise<void>;
  /** Settles once a page has been committed. */
  readonly firstPage: Promise<void>;
}

type Logged = { kind: "run" | "all"; sql: string; params: readonly unknown[]; rows?: string };

/** A RETURNING answer, comparable across a replay. */
const answerOf = (rows: unknown): string => JSON.stringify(rows, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));

const paramBytes = (params: readonly unknown[]): number => params.reduce<number>((n, p) =>
  n + (typeof p === "string" ? p.length : p instanceof Uint8Array ? p.byteLength : 8), 0);

/**
 * ONE DURABLE COMMIT PER CYCLE PAGE, NOT PER LETTER (PERF-026). The drain's mail is re-read from the
 * server, so its transactions are savepoints of one page and a kill loses at most that page. The app's
 * statements — reads too — wait for the letter in flight to end and commit the page first, so the app
 * never reads or joins a row a kill could take back. The engine's own statements belong to the letter
 * they land in. A refused commit is replayed once from the page's log; a replay the store answers
 * differently (its own ids and clocks) or a second refusal is the DRAIN's failure, heard at its next step.
 */
export function pagedExecutor(exec: PhoneSqlExecutor): PagedExecutor {
  let pageOpen = false;
  let letterOpen = false;
  let mainTx = false;
  let letterStart = 0;
  let log: Logged[] = [];
  let logBytes = 0;
  let pageLost: unknown = null;
  let pageCommitted: () => void = () => undefined;
  const firstPage = new Promise<void>((r) => { pageCommitted = r; });
  /** Settles when the letter in flight ends — what the app's statement waits on, outside the chain. */
  let letterEnded: Promise<void> = Promise.resolve();
  let endLetter: () => void = () => undefined;
  const openLetter = (): void => {
    letterOpen = true;
    letterEnded = new Promise<void>((r) => { endLetter = r; });
  };
  const closeLetter = (): void => {
    letterOpen = false;
    endLetter();
  };
  let tail: Promise<unknown> = Promise.resolve();
  const queue = <T>(job: () => Promise<T>): Promise<T> => {
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  };
  /* AFTER THE CLOSE, NOTHING REACHES THE HANDLE — an app statement that waited out a letter
     included: on a phone a statement on a closed store ends the app. */
  let closed = false;
  let closing: Promise<void> | null = null;
  const serial = <T>(job: () => Promise<T>): Promise<T> => queue(async () => {
    if (closed) throw Object.assign(new Error("this store is closed, so the statement was not run"), { code: STORE_CLOSED });
    return job();
  });
  /* A COPY of the parameters: the caller's array is reused after the statement returns (measured:
     a replayed insert read another statement's values). */
  const note = (entry: Logged): void => {
    if (!pageOpen) return;
    entry = { ...entry, params: [...entry.params] };
    log.push(entry);
    logBytes += paramBytes(entry.params);
  };
  const begin = async (): Promise<void> => {
    await exec.run("BEGIN IMMEDIATE", []);
    pageOpen = true;
    log = [];
    logBytes = 0;
  };
  /** Repeat logged writes; `false` where a RETURNING answer differs (the store's own ids and clocks). */
  const replay = async (entries: readonly Logged[]): Promise<boolean> => {
    let same = true;
    for (const e of entries) {
      if (e.kind === "run") { await exec.run(e.sql, e.params); note(e); continue; }
      const { rows } = await exec.all(e.sql, e.params);
      const now = answerOf(rows);
      if (now !== e.rows) same = false;
      note({ ...e, rows: now });
    }
    return same;
  };
  /** Commit the released letters. Refused: replay once; refused again: the page is the drain's loss. */
  const commitPage = async (): Promise<void> => {
    if (!pageOpen) return;
    const entries = log;
    const replayable = logBytes <= PAGE_REPLAY_BYTES;
    pageOpen = false;
    log = [];
    logBytes = 0;
    try {
      await exec.run("COMMIT", []);
      pageCommitted();
      return;
    } catch (first) {
      await exec.run("ROLLBACK", []).catch(() => undefined);
      if (!replayable) { pageLost = first; return; }
      try {
        await begin();
        if (!(await replay(entries))) throw first;
        pageOpen = false;
        log = [];
        await exec.run("COMMIT", []);
        pageCommitted();
      } catch {
        pageOpen = false;
        log = [];
        await exec.run("ROLLBACK", []).catch(() => undefined);
        pageLost = first;
      }
    }
  };
  /** The drain's next step hears a page it was told was taken and that is gone. */
  const drainHears = (): void => {
    const e = pageLost;
    if (e === null) return;
    pageLost = null;
    throw e;
  };
  /**
   * The app's statement: after the letter in flight ends, with the released letters committed first.
   * It waits OUTSIDE the chain — the letter's own next statements are queued behind it otherwise.
   */
  const asMain = async <T>(work: () => Promise<T>, opensTransaction = false): Promise<T> => {
    for (;;) {
      const turn = await serial(async (): Promise<{ wait: Promise<void> } | { done: T }> => {
        if (letterOpen && !mainTx) return { wait: letterEnded };
        if (!mainTx) await commitPage();
        const done = await work();
        if (opensTransaction) mainTx = true;
        return { done };
      });
      if ("done" in turn) return turn.done;
      await turn.wait;
    }
  };
  const main: PhoneSqlExecutor = {
    all: (sql, params) => asMain(() => exec.all(sql, params)),
    run: (sql, params) => {
      if (BEGIN_SQL.test(sql)) return asMain(() => exec.run(sql, params), true);
      if (mainTx && (COMMIT_SQL.test(sql) || ROLLBACK_SQL.test(sql))) {
        return serial(async () => { mainTx = false; await exec.run(sql, params); });
      }
      return asMain(() => exec.run(sql, params));
    },
    batch: (statements) => asMain(() => exec.batch(statements)),
    close: () => {
      closing ??= queue(async () => {
        if (!letterOpen) await commitPage().catch(() => undefined);
        closed = true;
        // The app's statements waiting out a letter come back to be refused.
        endLetter();
        await exec.close();
      });
      return closing;
    },
  };
  /** The engine's statement: part of the letter in flight, or after the page's commit. */
  const asEngine = <T>(sql: string, params: readonly unknown[], work: () => Promise<T>, rowsOf?: (t: T) => unknown): Promise<T> =>
    serial(async () => {
      if (!letterOpen && !mainTx) await commitPage();
      const out = await work();
      if (letterOpen && WRITE_SQL.test(sql)) {
        note(rowsOf ? { kind: "all", sql, params, rows: answerOf(rowsOf(out)) } : { kind: "run", sql, params });
      }
      return out;
    });
  const engine: PhoneSqlExecutor = {
    all: (sql, params) => asEngine(sql, params, () => exec.all(sql, params), (out) => out.rows),
    run: (sql, params) => {
      if (BEGIN_SQL.test(sql) || (mainTx && (COMMIT_SQL.test(sql) || ROLLBACK_SQL.test(sql)))) return main.run(sql, params);
      return asEngine(sql, params, () => exec.run(sql, params));
    },
    batch: (statements) => serial(async () => {
      if (letterOpen) throw new Error("a batch was asked for inside a drain letter; it would open a second transaction");
      await commitPage();
      await exec.batch(statements);
    }),
    close: () => main.close(),
  };
  const ingest: PhoneSqlExecutor = {
    all: (sql, params) => serial(async () => {
      if (!ROLLBACK_SQL.test(sql)) drainHears();
      const out = await exec.all(sql, params);
      if (WRITE_SQL.test(sql)) note({ kind: "all", sql, params, rows: answerOf(out.rows) });
      return out;
    }),
    run: (sql, params) => serial(async () => {
      if (letterOpen && ROLLBACK_SQL.test(sql)) {
        try {
          await exec.run(`ROLLBACK TO SAVEPOINT ${PAGE_LETTER}`, []);
          await exec.run(`RELEASE SAVEPOINT ${PAGE_LETTER}`, []);
        } finally {
          log.length = letterStart;
          closeLetter();
        }
        return;
      }
      drainHears();
      if (BEGIN_SQL.test(sql) && !mainTx && !letterOpen) {
        if (!pageOpen) await begin();
        await exec.run(`SAVEPOINT ${PAGE_LETTER}`, []);
        openLetter();
        letterStart = log.length;
        return;
      }
      if (letterOpen && COMMIT_SQL.test(sql)) {
        try { await exec.run(`RELEASE SAVEPOINT ${PAGE_LETTER}`, []); } finally { closeLetter(); }
        return;
      }
      if (pageOpen && ROLLBACK_SQL.test(sql)) { pageOpen = false; log = []; }
      await exec.run(sql, params);
      if (WRITE_SQL.test(sql)) note({ kind: "run", sql, params });
    }),
    batch: (statements) => serial(async () => {
      drainHears();
      if (!letterOpen) { await commitPage(); drainHears(); }
      await exec.batch(statements);
    }),
    close: () => main.close(),
  };
  return {
    main, engine, ingest, firstPage,
    endPage: () => serial(async () => {
      drainHears();
      if (letterOpen) return;
      await commitPage();
      drainHears();
    }),
  };
}

/**
 * THE DEVICE STORE, BEHIND THE SERVER'S HANDLE TYPE — the one cast, and the migrator that runs
 * first.
 *
 * `migrateSqlite` before `drizzle`, in that order and through the same executor: the capability
 * check and `PRAGMA foreign_keys` are the migrator's, so a factory that did them itself would be a
 * factory the next factory does not copy. The journal is the DEVICE's, never the server's — the
 * server's is adopted by `db.ts`, which this bundle does not contain.
 */
export async function openPhoneStore(
  exec: PhoneSqlExecutor,
  /** TEST SEAM. Production takes {@link TRANSACTION_WAIT_MS}; a guard cannot wait thirty seconds. */
  transactionWaitMs = TRANSACTION_WAIT_MS,
  /** Told before each owed entry — see {@link PhoneEngineDeps.onMigrating}. */
  onMigrating?: PhoneEngineDeps["onMigrating"],
  /** TEST SEAM — see {@link PhoneEngineDeps.journal}. */
  journal?: PhoneEngineDeps["journal"],
  /** Hears a transaction that held the store past a waiter's wait. */
  log?: Diagnostic,
  /** See {@link PhoneEngineDeps.beforeMajorUpgrade}. */
  beforeMajorUpgrade?: PhoneEngineDeps["beforeMajorUpgrade"],
): Promise<OpenLocalDb> {
  /* THE UPGRADE COUNTS ITSELF: how many this open owed, how many ran and which one paid, the
     desktop's `MigrationCensus` read off the migrator's own hooks, never off the journal's length. */
  let pending = 0;
  let slowest: { migration: string; ms: number } | null = null;
  const migrateStarted = Date.now();
  const applied = await migrateSqlite({
    run: async (statement: string): Promise<void> => { await exec.run(statement, []); },
    /* The migrator reads BY NAME (`version`, `compile_options`), so the positional rows are zipped
       back into objects with the statement's own column names. Zipped here rather than in the
       executor, because the executor must not know what any caller's columns mean — and read by
       name rather than by position because a `pragma` that grew a column would otherwise silently
       shift the one being read. */
    all: async <T,>(statement: string): Promise<T[]> => {
      const { columns, rows } = await exec.all(statement, []);
      return rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])) as T);
    },
  }, journal, {
    beforeApply: async ({ owed, fresh }) => {
      if (!fresh && beforeMajorUpgrade && owesFirstOfLine(owed, (journal ?? SQLITE_JOURNAL).map((e) => e.name))) {
        await beforeMajorUpgrade();
      }
    },
    onEntry: (done, owed, _name, fresh) => {
      pending = owed;
      onMigrating?.({ applied: done, pending: owed, fresh });
    },
    onApplied: (migration, ms) => {
      if (slowest === null || ms > slowest.ms) slowest = { migration, ms };
    },
  });
  const migrateMs = Date.now() - migrateStarted;

  /* THE STORE'S STATEMENT DOOR, marked: these two callbacks carry every statement, `begin`, `commit`
     and `rollback` included, and no caller's code runs inside them — so a throw here is the store's,
     whatever its text (see `StoreStatementFaultError`). */
  const writes = storeWriteGauge();
  /* THE DRAIN'S PAGE (PERF-026): the cycle's transactions commit as one page on `ingest`, and any
     statement on `main` commits that page first — see {@link pagedExecutor}. */
  const paged = pagedExecutor(exec);
  const proxyOver = (exec: PhoneSqlExecutor) => drizzleSqliteProxy(
    async (sql, params, method) => {
      try {
        if (method === "run") {
          await exec.run(sql, params as readonly unknown[]);
          writes.statementOk(sql);
          return { rows: [] };
        }
        const { rows } = await exec.all(sql, params as readonly unknown[]);
        writes.statementOk(sql);
        return { rows: method === "get" ? [...(rows[0] ?? [])] : rows.map((r) => [...r]) };
      } catch (err) {
        throw markStoreStatement(`store.${method}`, err);
      }
    },
    /* THE BATCH CALLBACK IS WHAT MAKES A TRANSACTION ONE CALL, and it is the SECOND argument —
       `drizzle(callback, batchCallback?, config?)`. Passed third (beside an `undefined` config) it
       is read as the config, which has no member in common with a function, and the store then
       issues `BEGIN`, the statements and `COMMIT` separately: any other work interleaving between
       them is the "cannot start a transaction within a transaction" refusal with one writer's rows
       lost. Measured against the driver's own overloads rather than assumed from the order the
       parameters are documented in. */
    async (queries): Promise<{ rows: unknown[] }[]> => {
      try {
        await exec.batch(queries.map((q) => ({ sql: q.sql, params: q.params as readonly unknown[] })));
      } catch (err) {
        throw markStoreStatement("store.batch", err);
      }
      writes.committed(queries.some((q) => statementKind(q.sql) === "write"));
      return queries.map(() => ({ rows: [] }));
    },
  );

  const db = proxyOver(paged.engine);
  const route = proxyOver(paged.main);
  const ingest = proxyOver(paged.ingest);
  /* ONE transaction chain for both handles: a drain letter and another caller's transaction never
     overlap on the one connection. */
  const chain: TransactionChain = {
    tail: Promise.resolve(),
    holder: null,
    heard: (event, f) => {
      if (event === "store_turn_held") log?.("store_turn_held", { kind: f.kind, elapsedMs: f.elapsedMs, refused: f.refused });
      else log?.("store_turn_released", { kind: f.kind, elapsedMs: f.elapsedMs, refused: f.refused });
    },
  };
  /* OUTSIDE the transaction gate, so an announcement is delivered after the write is durable
     and without holding the next writer's turn — the contract's "delivered when the
     transaction commits", which this store has to keep for itself. */
  /* The arming mark for the fold below — `null` until the store has been told the bound, and
     this store's own from then on. See `Dialect.foldLog`. */
  let foldMark: LogMark = { folded: null };
  const branded = brandDialect(
    deliverLocalNotifyAtCommit(oneTransactionAtATime(db, transactionWaitMs, chain, "engine")), "sqlite",
  ) as unknown as LocalDb;
  const ingestDb = brandDialect(
    deliverLocalNotifyAtCommit(oneTransactionAtATime(ingest, transactionWaitMs, chain, "ingest")), "sqlite",
  ) as unknown as LocalDb;
  const routeDb = brandDialect(
    deliverLocalNotifyAtCommit(oneTransactionAtATime(route, transactionWaitMs, chain, "route")), "sqlite",
  ) as unknown as LocalDb;
  return {
    db: branded,
    dataDir: "",
    pgDataDir: "",
    timings: { pgliteOpenMs: 0, adoptBaselineMs: 0, migrateMs, treeSyncMs: 0, compactMs: 0, searchSetupMs: 0 },
    storeWrites: writes.count,
    /* THE DEVICE JOURNAL'S OWN CENSUS — `boot_phases` carries it on the phone as on a computer. */
    migrations: { pending, applied: applied.length, slowest },
    // A write-ahead checkpoint is a PGlite concept the engine calls where a drain ends.
    // On this store the journal is the platform's and there is nothing for a caller to reclaim, so
    // this answers zero rather than pretending to have flushed something.
    checkpoint: async () => 0,
    /* AND THE GATED FORM THE DRAIN'S END CALLS — the SAME bound in bytes as the desktop's,
       through the same seam. This store's SQLite has its own checkpointer and counts pages, so
       `foldLog` arms it once at `INGEST_FOLD_WAL_BYTES / page_size` and the store folds itself
       from then on; `dropped` is `0` because nothing here reclaims a segment a caller could
       count. Answering a flat `false` instead would have left the phone's log bounded by nothing
       while the desktop's was bounded in bytes. */
    foldIfLogGrew: async () => {
      const out = await dialect(branded)
        .foldLog(branded, { foldBytes: INGEST_FOLD_WAL_BYTES }, foldMark)
        .catch(() => ({ folded: false as const, grewBytes: null, mark: foldMark }));
      foldMark = out.mark;
      return { folded: out.folded, grewBytes: out.grewBytes, dropped: 0 };
    },
    /* NO GENERATION TO STATE, which is not the same as a first one: this store's writes go
       through the platform's SQLite and cannot be rolled back by a kill, so no cursor of its can
       be left naming rows that came back at the same seqs. See `OpenLocalDb.storeGeneration`. */
    storeGeneration: null,
    // THE CONTRACT'S DEFINED ANSWER FOR A RUNTIME WITH NO STORE HEAP, not a made-up figure:
    // `OpenLocalDb.storeBytes` documents `0` as exactly that. The desktop's number is the WASM
    // heap Postgres runs inside, and this store has none — SQLite is the platform's, on disk and
    // outside this process, so it contributes nothing to `rss` and there is no half to attribute.
    storeBytes: () => 0,
    // The platform's SQLite syncs its own files, outside this process's count.
    storeSyncs: () => null,
    /**
     * NOT SCHEDULED, said rather than implied. The desktop's two lanes sit in front of ONE PGlite
     * connection (`store-lanes.ts`); this store is the platform's SQLite behind `exec`, with its
     * own transaction gate above it (`oneTransactionAtATime`), and putting a second queue under
     * that gate without a rig that can measure the phone would be a change nobody has watched.
     */
    laneCensus: () => null,
    // The planner statistics are a PGlite concern; the platform's SQLite plans for itself here.
    analyzeSearchIfStale: async () => false,
    analyzeKnownSetIfNever: async () => "already" as const,
    ingestDb,
    routeDb,
    endIngestPage: () => paged.endPage(),
    firstIngestPage: paged.firstPage,
    close: async () => { await paged.main.close(); },
  };
}

/**
 * A `Logger` over the phone's one Diagnostic — the inverse of `log.ts#diagnosticFor`.
 * `SidecarConfig` carries two faces of one channel: {@link Diagnostic} `(event, detail) => void`
 * with the level derived from the event, and `Logger` stating its level per line. The desktop
 * passes both faces of one logger; this composition passed only the `Diagnostic`, so `config.logger`
 * was absent and every `log?.warn`/`log?.error` in the shared sync loop optional-chained into
 * nothing — losing the lines that describe a write the mail server did NOT accept. With no second
 * sink this DERIVES the `Logger` face from the supplied `Diagnostic`; `child` MERGES (a returning
 * stub drops bindings), `level` is `info`, and `warn`/`error` carry the level in the FIELDS.
 */
export function loggerOver(log: Diagnostic, bound: LogFields = {}): Logger {
  const emit = (level: LogLevel, event: string, fields?: LogFields): void => {
    log(event, { ...bound, ...fields, level });
  };
  return {
    level: "info",
    child: (fields: LogFields): Logger => loggerOver(log, { ...bound, ...fields }),
    /* Below `level`. See the note above: the alternative is a line the logger's own filter says
       it did not emit. */
    debug: (): void => undefined,
    info: (event, fields) => { emit("info", event, fields); },
    warn: (event, fields) => { emit("warn", event, fields); },
    error: (event, fields) => { emit("error", event, fields); },
  };
}

/**
 * WHY THE OUTGOING SERVER REFUSED A CONNECT — a named property, never imapflow's flags: an SMTP
 * refusal carrying `authenticationFailed` would be read by the app as the INCOMING sign-in and
 * worded about the wrong server.
 */
type SubmissionRefusal = "auth" | "tls" | "unreachable";

/** The outgoing server's certificate, where its `tls` refusal was one: the kind the probe read, or `refused`. */
type SubmissionCertificate = "untrusted" | "hostname_mismatch" | "expired" | "not_yet_valid" | "refused";

class SubmissionRefusedError extends Error {
  readonly submissionRefused: SubmissionRefusal;
  readonly submissionCertificate?: SubmissionCertificate;
  constructor(why: SubmissionRefusal, certificate: SubmissionCertificate | null = null) {
    super(`the outgoing server refused this launch (${why})`);
    this.name = "SubmissionRefusedError";
    this.submissionRefused = why;
    if (certificate !== null) this.submissionCertificate = certificate;
  }
}

/**
 * THE INCOMING SERVER DID NOT LET CONNECT SIGN IN — its sibling, with an `incomingUnreachable`
 * property the app reads: `unreachable` is a dial that failed for any reason but a refused
 * password or encryption, `timeout` a login with no answer inside the bounded wait. No `cause`:
 * the sentence is decided here, and the original error is in the log line, not in the refusal.
 */
type IncomingUnreachable = "unreachable" | "timeout";

class IncomingUnreachableError extends Error {
  readonly incomingUnreachable: IncomingUnreachable;
  constructor(why: IncomingUnreachable) {
    super(`the incoming server could not be signed in to at Connect (${why})`);
    this.name = "IncomingUnreachableError";
    this.incomingUnreachable = why;
  }
}

/**
 * THE STORE HOLDS ANOTHER MAILBOX — a Connect refused before anything was written, sealed or dialled,
 * with an `anotherMailboxHeld` property the app reads. `heldAccountId` is the store's own account, so
 * the app can list the store its Stop and remove takes; never an address.
 */
class AnotherMailboxHeldError extends Error {
  readonly anotherMailboxHeld = true;
  readonly heldAccountId: string;
  constructor(heldAccountId: string) {
    super("this phone's store holds another mailbox, so nothing was opened");
    this.name = "AnotherMailboxHeldError";
    this.heldAccountId = heldAccountId;
  }
}

/**
 * WHICH SUBMISSION ANSWERS REFUSE A CONNECT. A server that answered and said no (sign-in,
 * encryption) always does. Not reaching it refuses only where the INCOMING server answered this
 * launch: the network was up, so the address or port is wrong. Where the incoming server could not
 * be reached either, the outgoing server is not the news — Connect refuses on the incoming one.
 */
export function submissionRefusalOf(
  verdict: MailboxProbeVerdict, incomingAnswered: boolean,
): SubmissionRefusal | null {
  if (verdict.verdict !== "refuse") return null;
  if (verdict.code === "auth") return "auth";
  if (verdict.code === "tls") return "tls";
  return incomingAnswered ? "unreachable" : null;
}

/**
 * WAS THE OUTGOING SERVER'S `tls` REFUSAL ITS CERTIFICATE — read off the probe's TLS detail. A
 * server with no TLS on the port (`tls_unavailable`), or no detail, showed no certificate.
 */
export function submissionCertificateOf(verdict: MailboxProbeVerdict): SubmissionCertificate | null {
  if (verdict.verdict !== "refuse" || verdict.code !== "tls" || verdict.tls === undefined) return null;
  switch (verdict.tls.kind) {
    case "tls_unavailable": return null;
    case "self_signed": case "untrusted": return "untrusted";
    case "hostname_mismatch": case "expired": case "not_yet_valid": return verdict.tls.kind;
    default: return "refused";
  }
}

/**
 * START THE ENGINE IN THIS RUNTIME. The phone's `main()`.
 *
 * @throws when a host-only knob is present, when `machineName` or `installId` is empty, or when a
 * key ring entry is not 64 hex characters. All three refuse BEFORE the store is touched: a
 * composition that is wrong about who it is should not have written anything.
 */
/**
 * UIDs per date-lookup command on the phone. Its pass runs on a phone's link, where one packed
 * command over a burst of new mail outran the pass clock; commands this size leave the pass a
 * stop between them, which the adapter's share of the pass clock relies on.
 */
export const PHONE_DATE_READ_COMMAND_SIZE = 500;

export async function startPhoneEngine(deps: PhoneEngineDeps): Promise<PhoneEngine> {
  const started = await composePhoneEngine(deps, deps.imap);
  /* Unreachable on this arm: only the sealed read answers a state, and a configured start refuses
     another mailbox by throwing. Stated rather than cast away. */
  if (started.kind !== "started") {
    throw new Error(`a configured start cannot answer ${started.kind}; the sealed read was not asked`);
  }
  return started.engine;
}

/** What a sealed start answers. `no-credential` is a STATE, not a failure — see below. */
export type SealedStart =
  | { kind: "started"; engine: PhoneEngine }
  /** Nothing on this store says where this mailbox lives, so there is nothing to open. */
  | { kind: "no-credential" }
  /** The store holds more than one mailbox (an earlier build seeded a second): none is opened, none removed. */
  | { kind: "several-mailboxes" };

/** A sealed start's deps: every one of {@link PhoneEngineDeps} except the mailbox's own config. */
export type SealedPhoneDeps = Omit<PhoneEngineDeps, "imap" | "address">;

  /**
   * Start from what the last launch sealed — the phone's relaunch, and the desktop's shape. The form
   * that took the password exists once; every later launch has only the store, which holds both
   * halves: the sealed password (`resolveLogin` reads and decrypts it) and the coordinates it was
   * proved against. So this reads the COORDINATES — host, port, secure, user — and supplies no
   * password; nothing here decrypts anything. A store with no credential row answers `no-credential`
   * rather than starting, since an engine given an empty dial would come up, report a mailbox, and
   * authenticate to nothing.
   */
export async function startPhoneEngineFromSealed(deps: SealedPhoneDeps): Promise<SealedStart> {
  return composePhoneEngine(deps, null);
}

/**
 * THE ONE COMPOSITION, WITH OR WITHOUT A CONFIG — so the two entries cannot drift.
 *
 * `imap === null` means "read it off the sealed row", which is the only difference between a first
 * launch and a relaunch. Everything below this line is the same code either way, including the
 * refusals, which run BEFORE the store is touched.
 */
/**
 * WHEN THIS STORE BEGAN KEEPING ARRIVAL TIMES: mail 0119's own entry in the migration ledger, else
 * the baseline's (a store made after it). Rows taken in before it keep their header-keyed place.
 */
async function arrivalBackfillFloor(exec: PhoneSqlExecutor): Promise<Date | null> {
  try {
    const { rows } = await exec.all(
      `select name, applied_at from ${SQLITE_MIGRATIONS_TABLE} where name in ('0119_messages_arrived_at.sql', '0001_baseline.sql')`, [],
    );
    const at = (name: string): number | null => {
      const v = Number(rows.find((r) => r[0] === name)?.[1]);
      return Number.isFinite(v) && v > 0 ? v : null;
    };
    const floor = at("0119_messages_arrived_at.sql") ?? at("0001_baseline.sql");
    return floor === null ? null : new Date(floor);
  } catch {
    return null;
  }
}

async function composePhoneEngine(
  deps: SealedPhoneDeps & { readonly address?: string },
  imap: SidecarImapConfig | null,
): Promise<SealedStart> {
  const bag = deps as unknown as Record<string, unknown>;
  const present = HOST_ONLY_KEYS.filter((k) => bag[k] !== undefined);
  if (present.length > 0) {
    throw new Error(
      `this build has no host door, so it cannot accept ${present.join(", ")}. A phone organizes ` +
        "its own mailbox and never serves one to another device; the modules that would answer " +
        "these knobs are not in this artifact at all. Refused rather than disarmed silently, so a " +
        "caller cannot believe it has a door it has not got.",
    );
  }
  if (deps.machineName.trim() === "") {
    throw new Error(
      "machineName is required: it is the name every other install shows for the holder of this " +
        "mailbox, and this build has no machine name of its own to fall back to",
    );
  }
  if (deps.installId.trim() === "") {
    throw new Error(
      "installId is required: the lease tells two installs apart by it, and an empty one would " +
        "make this phone and any restored copy of it read as a single organizer",
    );
  }
  const keks = deps.keks ?? {};
  for (const [version, hex] of Object.entries(keks)) {
    if (!KEK_HEX_RE.test(hex)) {
      // The VERSION, never the value.
      throw new Error(`the key ring's version ${version} is not a 32-byte key in hex`);
    }
  }

  /* ONE DIAGNOSTIC, handed to the engine AND to the launch catch below. Two would be two places a
     caller has to wire up, and the one that gets forgotten is the one that swallows the only
     record of a mailbox that never came up.
     A supplied `log` wins; a supplied SINK is wrapped in this package's own hardened logger (see
     {@link PhoneEngineDeps.logSink}); neither, and every call below is a no-op, which is the
     pre-existing shape for the compositions that pass nothing. */
  const wired = deps.log !== undefined || deps.logSink !== undefined;
  const log: Diagnostic = deps.log
    ?? (deps.logSink !== undefined ? createSidecarLog({ sink: deps.logSink }) : (): void => undefined);

  /* THE SOCKET BRIDGE GETS THE SAME DIAGNOSTIC, so a write refused at a closed connection is a
     line rather than a silence. See the `net` import: present only on a phone, where that
     specifier is the shim the mail client's socket is built by. */
  (socketModule as { setSocketLog?: (l: Diagnostic) => void }).setSocketLog?.(log);

  const store = await openPhoneStore(deps.exec, TRANSACTION_WAIT_MS, deps.onMigrating, deps.journal, log, deps.beforeMajorUpgrade);
  /**
   * ══ ONE MAILBOX PER PHONE STORE, AND THE STORE'S ROWS DECIDE ════════════════════════════════
   *
   * Before anything is written, sealed or dialled, on both entries. The app's launch slot reads only
   * its own process, so a pairing, a switch or a removal that kept the store left it open over a
   * kept mailbox, and a second mailbox's Connect attached beside it: one account, both runtimes, and
   * the first one's letters listed and counted under the second. The same mailbox (any case or
   * spacing) and an empty store open as before; nothing here deletes anything.
   */
  const held = await heldMailboxes(store.db).catch(async (err: unknown) => {
    await store.close().catch(() => undefined);
    throw err;
  });
  if (imap !== null) {
    const wanted = (deps.address ?? imap.auth.user).trim().toLowerCase();
    if (held.addresses.some((a) => a !== wanted)) {
      await store.close().catch(() => undefined);
      log("mailbox_open_another_held", {
        count: held.addresses.length,
        reason: "this phone's store holds another mailbox, so this Connect opened, wrote and dialled "
          + "nothing; the store's own Stop and remove is the way to open a different one",
      });
      throw new AnotherMailboxHeldError(held.accountId);
    }
  } else if (held.addresses.length > 1) {
    await store.close().catch(() => undefined);
    log("mailbox_reopen_several_held", {
      count: held.addresses.length,
      reason: "this phone's store holds more than one mailbox, so none was opened as its one mailbox "
        + "and none was removed",
    });
    return { kind: "several-mailboxes" };
  }
  const arrivalFloor = await arrivalBackfillFloor(deps.exec);
  /**
   * THE DIAL, AND WHO SUPPLIES IT. A configured start uses what it was given; a sealed start reads
   * the row. A store with nothing to read ends here, with the store CLOSED — an engine left open
   * behind a refusal holds this phone's only SQLite handle for a mailbox nobody can dial.
   */
  const dial = imap ?? await sealedDial(store.db);
  if (dial === null) {
    await store.close().catch(() => undefined);
    return { kind: "no-credential" };
  }
  /* A RELAUNCH OVER MAIL THIS STORE ALREADY HOLDS OPENS AT ONCE, read before the launch can write.
     The app paints what the store holds while the launch dials behind it — the offline start's state.
     An empty store still waits (nothing to paint), and so does every configured start. */
  const opensAtOnce = imap === null && await storeHoldsMail(store.db);
  /* The mailboxes a configured start found; one it did not find is the one this launch added. */
  const rowsBefore = imap === null ? null
    : new Set((await store.db.select({ id: mailboxes.id }).from(mailboxes)).map((r) => r.id));
  const sidecar = await createSidecar({
    dataDir: deps.dataDir ?? "",
    /**
     * The phone's socket deadline is the composition's, and it is the WORKER's number. The engine's
     * default profile is chosen against a 60 s serverless ceiling — a 25 s deadline for a connection
     * opened, used and thrown away in one request. This connection is held for as long as the app is
     * foregrounded, and one fetch pass over a couple of hundred messages was measured at 42 s, so
     * under the serverless profile that pass is a dead socket and a mailbox that never finishes
     * opening. `WORKER_NET_TIMEOUTS` already exists for exactly this shape, passed INSIDE the config
     * object with no engine change. A caller that supplies its own timeouts WINS — a default, not an override.
     */
    imap: {
      ...dial, timeouts: dial.timeouts ?? WORKER_NET_TIMEOUTS,
      dateReadCommandSize: dial.dateReadCommandSize ?? PHONE_DATE_READ_COMMAND_SIZE,
    },
    ...(deps.address !== undefined ? { address: deps.address } : {}),
    ...(deps.displayName !== undefined ? { senderName: deps.displayName } : {}),
    machineName: deps.machineName,
    installId: deps.installId,
    organizerKind: deps.organizerKind ?? "mobile",
    ...(deps.buildCommit !== undefined ? { buildCommit: deps.buildCommit } : {}),
    leaseStaleAfterMs: deps.leaseStaleAfterMs,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.profileFlushIntervalMs !== undefined ? { profileFlushIntervalMs: deps.profileFlushIntervalMs } : {}),
    ...(wired ? { log } : {}),
    /* BOTH FACES OF THE ONE CHANNEL, spread on the same condition — see {@link loggerOver}. A
       caller that supplies NEITHER a `log` nor a `logSink` gets neither, which keeps the
       pre-existing shape for the many compositions that pass nothing (`exactOptionalPropertyTypes`
       wants absence, not `undefined`); a caller that supplies either gets the sync loop's
       diagnostics too. `wired` rather than a second `deps.log` test, because the sink arm has to
       reach both faces or the phone would get the launch's lines and none of the drain's. */
    ...(wired ? { logger: loggerOver(log) } : {}),
    ...(deps.adapterFactory ? { adapterFactory: deps.adapterFactory } : {}),
    ...(deps.smtpDial ? { smtpDial: deps.smtpDial } : {}),
    // Hex to bytes happens HERE and nowhere else: `Buffer` is bound in this bundle by the builder's
    // `inject`, and the app-side code that reads the keystore has no such global.
    ...(Object.keys(keks).length > 0
      ? { keks: Object.fromEntries(Object.entries(keks).map(([v, hex]) => [Number(v), Buffer.from(hex, "hex")])) }
      : {}),
    // The store, already open. This is the line the whole file exists for.
    store: async () => store,
    /* See {@link phoneOneClickPost}: refused by name, so the failure is about the person's mail
       rather than about a missing Node module. */
    oneClickPost: phoneOneClickPost,
    /* NO SENDER-SIGNATURE CHECK: its key lookup is a TXT query, which this build's DNS shim refuses.
       A mailbox here whose provider names no authserv-id confirms no sender, and its row says so. */
    dkimKeys: null,
    /* THE BLANK REPAIR IS OFF ON THE PHONE, and its code is not in this build: the alias table
       substitutes a twin that refuses (`phone/blank-repair.ts`), so the artifact stays under its
       size ceiling. The phone has the fix that stops new blanks; the desktop app, Cloud and the
       self-host organizer repair the old ones. See `SidecarConfig.blankRepair`. */
    blankRepair: "off",
    /* THE ARRIVAL TIMES THIS PHONE LOST, for rows taken in since mail 0119 (`arrival-backfill.ts`). */
    ...(arrivalFloor === null ? {} : { arrivalBackfill: { floor: arrivalFloor } }),
  });

  /**
   * The engine starts itself — nobody outside has to remember to. `main.ts` does exactly this on the
   * line after the engine is built; this file did not and exposed no way to, so a phone booted,
   * reported `organizing: true`, and synchronised nothing for ever with no diagnostic. NOT a
   * `start()` member (a door that must remember to call something is the built-tested-unreachable
   * shape this closes). And a launch the server answered NO is not handed back as an engine: this
   * was `void sidecar.start().catch(...)` whose catch was UNREACHABLE (`start()` settles with
   * `allSettled`). So the launch is awaited and bounded (unless {@link opensAtOnce}), and two outcomes
   * refuse — the sign-in and the encrypted way in (the engine STOPS). An OUTAGE refuses only a
   * configured start, which must prove a login (below); a relaunch opens over one.
   */
  /* MERGED THE WAY `imapFlowOptions` MERGES IT — `timeouts` on a config is PARTIAL, and a caller
     that overrode only `socketMs` would otherwise leave the two halves of this bound undefined. */
  const timeouts = { ...DEFAULT_NET_TIMEOUTS, ...(dial.timeouts ?? WORKER_NET_TIMEOUTS) };
  /* EVERY MAILBOX STARTED ONCE, ANSWERING TWICE: the report `start()` builds, and the seed's dial. */
  const answering = sidecar.startAnswering();
  const launched = answering.report.then(
    (report) => report.failures,
    // `start()` does not reject per mailbox; an assembly-level throw is still a launch failure and
    // is classified by the same two predicates rather than swallowed here.
    (err: unknown) => [{ mailboxId: "", err }],
  );
  const seedDial = answering.seedDial.catch((err: unknown): DialAnswer => ({ outcome: "failed", err }));
  /* The seed's dial as it stands, for the moment the bounded wait ends; `undefined` is no answer yet. */
  let seedDialNow: DialAnswer | null | undefined;
  void seedDial.then((a) => { seedDialNow = a; });
  /* SIGNED IN AND THE FIRST PAGE DURABLE ends the wait too: a first sync of a large mailbox runs on
     behind the open, and the next screen says so. A refusal arrives at the dial, so it never wins here. */
  const firstPage = seedDial.then((a) => (a?.outcome === "dialled" && store.firstIngestPage
    ? store.firstIngestPage.then(() => [] as Awaited<typeof launched>)
    : new Promise<never>(() => undefined)));
  const bounded = opensAtOnce ? null : await Promise.race([
    launched,
    firstPage,
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), timeouts.connectionMs + timeouts.greetingMs);
      (t as unknown as { unref?: () => void }).unref?.();
    }),
  ]);
  /* A report in hand (or the first page) means the seed's dial has answered too. */
  const seedAnswer = bounded === null ? seedDialNow : await seedDial;
  /**
   * A refused launch does not leave the credential it sealed on the way in. `attachLocal` seals the
   * supplied password at ATTACH, before anything dials, so a first press with the wrong password —
   * or the wrong host — writes the row and is refused, and the next press is ignored: `resolveLogin`
   * lets the STORE win, and a corrected HOST leaves the row FOREIGN so `start()` returns without
   * dialling and this used to hand back an engine over a door that never authenticated (measured: an
   * Ohbox in under six seconds, zero bytes on the wire). Only where THIS start SUPPLIED a password —
   * a sealed start or coordinates-only relaunch carries no second copy, and an `unreadable` row is
   * the dial-with-nothing state the form recovers from, not a row to delete.
   */
  const typed = imap === null ? undefined : (imap.auth as { pass?: string } | undefined)?.pass;
  const suppliedPassword = typeof typed === "string" && typed !== "";

  const removeRefusedSeal = async (why: string): Promise<void> => {
    if (!suppliedPassword) return;
    await sidecar.forgetStoredLogin({ keepCoordinates: false }).catch((err: unknown) => {
      log("stored_login_clear_failed", {
        err,
        reason: "a refused launch could not remove the password it had just sealed, so the next " +
          "attempt would dial the refused one again; entering it again replaces the row",
      });
    });
    /* A mailbox this launch added and never signed in to goes too, or it stays beside the next
       press's mailbox asking for a password (the desktop's undo of an unsaved first door). Before
       `stop()`, which closes the store. */
    const added = sidecar.world.mailboxId;
    let verdict: "row_removed" | "row_kept" | "seal_only" = "seal_only";
    if (rowsBefore !== null && added !== "" && !rowsBefore.has(added) && seedDialNow?.outcome !== "dialled") {
      verdict = await store.db.transaction(async (tx) => {
        if (await mirrorRowsRemain(tx as unknown as LocalDb, added)) return "row_kept" as const;
        await tx.delete(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, added));
        await tx.delete(mailboxes).where(eq(mailboxes.id, added));
        return "row_removed" as const;
      }).catch((err: unknown) => {
        log("mailbox_open_undo_failed", {
          err,
          reason: "a refused launch could not remove the mailbox it had added, so it stays signed "
            + "out beside the next one until it is removed",
        });
        return "row_kept" as const;
      });
    }
    log("mailbox_open_seal_discarded", {
      reason: why,
      verdict,
    });
  };

  const refuseAnswered = async (answered: { mailboxId: string; err: unknown }): Promise<never> => {
    log("mailbox_open_refused", {
      err: answered.err,
      mailboxId: answered.mailboxId,
      reason: "the mail server answered this launch and refused it, so no engine is handed back " +
        "and the caller can say why rather than reporting an opened mailbox",
    });
    await removeRefusedSeal(
      "the mail server refused this launch, so the password it had just sealed is not a "
        + "credential for this mailbox and the next press composes from the form again",
    );
    await sidecar.stop().catch(() => { /* nothing to keep: the launch is being refused */ });
    // THE ORIGINAL ERROR, rethrown. It carries imapflow's own `authenticationFailed`/`tlsFailed`
    // and its cause chain, so the caller classifies it with the same predicates this file used
    // rather than being handed a verdict it cannot check. No password is in it. A Google host's
    // refused sign-in is stamped with why (`authHint`, a closed word), never with its text.
    const authHint = credentialsRefused(answered.err) ? googleAuthHint(answered.err, imap?.host) : null;
    if (authHint !== null && typeof answered.err === "object" && answered.err !== null) {
      try { (answered.err as { authHint?: string }).authHint = authHint; } catch { /* a frozen error keeps its flags */ }
    }
    throw answered.err;
  };
  const answered = (bounded ?? []).find((f) => credentialsRefused(f.err) || tlsRefused(f.err));
  if (answered !== undefined) await refuseAnswered(answered);

  /**
   * AND A TYPED PASSWORD OPENS A MAILBOX ONLY OVER A LOGIN. The seed's dial is read
   * where the bounded wait ended, so a launch that succeeds is answered exactly when it was before.
   * A refused sign-in or encryption is the refusal above, from the dial; any other failed dial, or
   * a login with no answer yet, is a server Connect could not sign in to — the desktop's Connect
   * refuses the same. Measured before: a certificate the phone refused came back as an outage,
   * the door opened the mailbox, and the Ohbox said "Reconnecting…" over a server that saw no login.
   */
  const seedFailed = seedAnswer !== undefined && seedAnswer !== null && seedAnswer.outcome === "failed"
    ? seedAnswer : null;
  if (suppliedPassword && seedFailed !== null && (credentialsRefused(seedFailed.err) || tlsRefused(seedFailed.err))) {
    await refuseAnswered({ mailboxId: sidecar.world.mailboxId, err: seedFailed.err });
  }
  if (suppliedPassword && (seedAnswer === undefined || seedFailed !== null)) {
    const why: IncomingUnreachable = seedFailed === null ? "timeout" : "unreachable";
    log("mailbox_open_unreachable", {
      /* `undefined` for no answer, which the logger leaves out. */
      err: seedFailed?.err,
      verdict: why,
      reason: "the incoming server was not signed in to at Connect, so no engine is handed back and "
        + "the form names the incoming server rather than opening a mailbox that never opened",
    });
    await removeRefusedSeal(
      "the incoming server could not be signed in to, so the password it had just sealed is "
        + "removed and the next press composes from the form again",
    );
    await sidecar.stop().catch(() => { /* nothing to keep: the launch is being refused */ });
    throw new IncomingUnreachableError(why);
  }

  /**
   * And an engine that dialled nothing is not an opened mailbox. The runtime's `start()` returns
   * without dialling whenever the login does not resolve to a usable password — `foreign-host`,
   * `unreadable` (this install's key does not open its own row), `absent` — reporting no failure,
   * correct on the desktop where the shell shows a password field. A CONFIGURED start has no such
   * field: the person just typed a password, and an engine handed back here is an Ohbox over a door
   * that never authenticated. So the unusable row is removed and the launch refuses; pressing Connect
   * again seals the form. Reachable independently: a keystore that minted a new ring leaves a row
   * this install cannot open. A start with NO password of its own is untouched (that is the relaunch).
   * The seed's `not-dialled` (or no seed at all) is the same state, whatever the store answers.
   */
  if (suppliedPassword) {
    const credential = await sidecar.credentialState().then(
      (state) => state,
      /* An unreadable store is not an opened mailbox either. Named rather than defaulted to
         `ready`, which would make this guard decorative. */
      (): CredentialState => "unreadable",
    );
    if (credential !== "ready" || seedAnswer === null || seedAnswer?.outcome === "not-dialled") {
      log("mailbox_open_no_login", {
        state: credential,
        reason: "this launch supplied a password and the store answered with a credential it "
          + "could not dial, so nothing was dialled and no engine is handed back",
      });
      await removeRefusedSeal(
        "the stored password for this mailbox could not be used by this launch, so it is removed "
          + "and the next press seals what is on the form",
      );
      await sidecar.stop().catch(() => { /* nothing to keep: the launch is being refused */ });
      throw new Error(
        "this phone had a stored password for this mailbox that it could not use, so nothing was "
          + "signed in. It has been removed — press Connect again.",
      );
    }
  }
  /**
   * AND THE OUTGOING SERVER, DIALLED AT CONNECT — greeting and AUTH, as the incoming one was. The
   * seed's submission row is written from this config at boot without a dial, so a port nobody
   * could reach left the form as connected and the first send was where it failed. Only where
   * THIS start supplied a password and names an outgoing server; a refusal discards the seal and
   * stops the engine exactly as an incoming refusal does. See {@link submissionRefusalOf}: by here
   * the incoming server has signed in, so an outgoing one nothing answers on is a wrong setting.
   */
  const outgoing = imap?.smtp;
  if (suppliedPassword && outgoing !== undefined && outgoing.host.trim() !== "") {
    const verdict = await sidecar.probeSubmission({
      address: deps.address ?? dial.auth.user,
      smtp: {
        host: outgoing.host.trim(), port: outgoing.port, secure: outgoing.secure,
        user: dial.auth.user, pass: typed as string,
      },
    }).catch((err: unknown): MailboxProbeVerdict => {
      log("mailbox_open_submission_probe_failed", { err, reason: "the outgoing server could not be asked" });
      return { verdict: "refuse", code: "unknown" };
    });
    const refused = submissionRefusalOf(verdict, seedAnswer?.outcome === "dialled");
    if (refused !== null) {
      log("mailbox_open_submission_refused", {
        verdict: refused,
        reason: "the outgoing server could not take mail with these settings, so no engine is "
          + "handed back and the form names the outgoing server",
      });
      await removeRefusedSeal(
        "the outgoing server refused this launch, so the password it had just sealed is removed "
          + "and the next press composes from the form again",
      );
      await sidecar.stop().catch(() => { /* nothing to keep: the launch is being refused */ });
      throw new SubmissionRefusedError(refused, refused === "tls" ? submissionCertificateOf(verdict) : null);
    }
  }
  /* The launch that is still running, or one that failed for a reason a poll may heal. Its own
     failures are logged by `start()`; this attaches nothing so a later rejection cannot become an
     unhandled one. */
  void launched.catch(() => undefined);

  /**
   * ══ THE CONSENT DOOR, AND IT ANSWERS IN THREE WORDS ═══════════════════════════════════════
   *
   * Not the enforcement — that is the fence. What this must never do is admit a press over a
   * mailbox it could not see. `held` on the row is the FAST PATH: one indexed read, no round trip.
   * `stopped` is a look that ANSWERED and found nobody renewing. NULL is neither — the schema says
   * *"we have not looked"*, and this door used to read it as "nobody holds it" — so on NULL the
   * door asks the ENGINE to look, and only `free` admits the press. An UNREADABLE row or folder is
   * 503 and never 409: nobody is told a machine has their mailbox on a look that did not land.
   */
  /** 503 with the code the app renders as its own sentence. Never 409: the two are different
   *  facts and a person told "another computer has it" about a look that did not land would go
   *  looking for a machine that may not exist. */
  const unreadableResponse = (op?: string | null): Response => new Response(
    JSON.stringify({
      error: namedMetaBlockOf(op) !== undefined
        ? {
          code: op,
          message: op === "organizer_folders_unavailable"
            ? "the mail server refused an organizer folder; mail still syncs"
            : op === "clock_off"
            ? "this phone's clock is too far from the mail server's to organize this mailbox"
            : op === "mailbox_full" ? "the mailbox on this mail server is full"
              : "the claim folder on this mail server cannot be read until it is fixed there",
        }
        : { code: "organizer_unreadable", message: "whether another install organizes this mailbox could not be read" },
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );

  /**
   * ══ WHO THE DOOR LAST REFUSED A PRESS TO, PER MAILBOX ═════════════════════════════════════
   *
   * The refusal already names the holder in its body, and that was the only place it existed: the
   * app got back one word, `held`, so over a mailbox another install was organizing the panel went
   * on saying "Nothing organizes this mailbox" beside a live Start verb — measured, five reads over
   * 35 s, and again after leaving and returning.
   *
   * So the fact is kept where every OTHER holder lives, the organizer state {@link
   * PhoneEngine.runtimes} reports, rather than added as a second channel the app would have to
   * merge: one answer to "who holds this mailbox", and the claim watch — which arms on a stand-down
   * reason — comes back on its own cadence and refreshes or clears this through the presses it
   * already makes.
   *
   * `logged` is the other half: the refusal is logged at the TRANSITION and not per press. A
   * stood-down phone presses once a tick for as long as the holder keeps the mailbox (61 lines in
   * one device run, 37 of them 10.016 s apart for one standing cause), and one line per standing
   * cause is what an operator can read.
   */
  const refusedHolders = new Map<string, {
    readonly heldBy: string | null;
    readonly reason: StandDownReason;
    readonly logged: string;
    /** The engine's own look when this was written; a look that moved since is the newer fact. */
    readonly lookWas: OrganizerState["holderState"];
  }>();

  /** See {@link WaitingJoin}. Its window is the stale window and the skew bound: a claim live at the press has lapsed or been renewed by then. */
  const waitingJoins = new Map<string, WaitingJoin>();
  const joinExpired = (join: WaitingJoin, now: Date): boolean =>
    now.getTime() >= join.at.getTime() + DEFAULT_STALE_AFTER_MS + MAX_FUTURE_SKEW_MS;
  /** The claim records a look saw, by install and heartbeat, this install's own left out. */
  const foreignRecords = (peek: LeasePeek): string[] => peek.holders
    .filter((h) => h.installId !== deps.installId)
    .map((h) => `${h.installId}\0${h.heartbeat.getTime()}`);
  /** The engine's own look, under the peek read's ceiling; a look that did not land is `unreadable`. */
  const boundedLook = async (mailboxId: string): Promise<LeasePeekAnswer> => {
    try {
      return await ImapDeadline.in(IMAP_META_DEADLINE_MS, "read_deadline").race(sidecar.peekOrganizer(mailboxId));
    } catch (err) {
      return { answer: "unreadable", op: "list_claims", cause: err };
    }
  };

  /**
   * The holder's KIND as the stand-down spells it — the closed set, and every member on its own
   * arm. `unknown` is the honest answer for a claim written by a build this one cannot rank, which
   * is a state and not a fallback; the type is what refuses a fifth spelling.
   */
  const standDownReasonForKind = (kind: string): StandDownReason =>
    (kind === "cloud" ? "organized_elsewhere:cloud"
      : kind === "local" ? "organized_elsewhere:local"
        : kind === "mobile" ? "organized_elsewhere:mobile"
          : "organized_elsewhere:unknown");

  /**
   * The organizer state, with the door's own refusal answering for a mailbox the gate has nothing
   * to say about — the ONE place the app asks who holds a mailbox.
   *
   * A STAND-DOWN THE GATE WROTE WINS: it has READ the claim folder, and this memo is one press old.
   * Where the gate has no reason of its own the refusal answers, which is exactly the state it
   * exists for — a mailbox this phone handed back and another install then took, where nothing
   * runs the gate at all and the row goes on saying what it said before the press.
   *
   * AND IT ANSWERS `organizing: false` WITH IT. The refusal happened because
   * {@link liveForeignHolder} read this mailbox's row as a READER with another install renewing a
   * claim; a runtime still saying this install organizes it is that read's own poll behind, and
   * leaving it standing would put "Organizing" and a hand-back on screen over a mailbox the door
   * had just refused this install a claim on. The door's read is the newer of the two.
   */
  const organizerStatesWithRefusals = (): Record<string, OrganizerState & { joinWaits?: boolean }> => {
    const states: Record<string, OrganizerState & { joinWaits?: boolean }> = sidecar.organizerStates();
    const now = deps.now?.() ?? new Date();
    for (const [mailboxId, join] of waitingJoins) {
      const state = states[mailboxId];
      if (state !== undefined && !joinExpired(join, now)) states[mailboxId] = { ...state, joinWaits: true };
    }
    for (const [mailboxId, refused] of refusedHolders) {
      const state = states[mailboxId];
      if (state === undefined) continue;
      /* AND ITS OCCUPANCY: the door read a live claim, so `held`, over a gate's reason too. The look's
         word from before the press (`none`) kept the card free, with Start, until the next look —
         measured on a device. A look that MOVED since the refusal is newer and ENDS the memo: kept,
         it re-applied when the look came back to that word, over a holder that had let go. */
      if ((state.holderState ?? null) !== (refused.lookWas ?? null)) {
        refusedHolders.delete(mailboxId);
        continue;
      }
      states[mailboxId] = state.reason !== null
        ? { ...state, heldBy: state.heldBy ?? refused.heldBy, holderState: "held" }
        : { ...state, organizing: false, heldBy: state.heldBy ?? refused.heldBy, reason: refused.reason, holderState: "held" };
    }
    return states;
  };

  const refuseIfOrganizedElsewhere = async (
    req: Request, press: OrganizePress | null,
  ): Promise<Response | null> => {
    if (req.method !== "POST") return null;
    const matched = ORGANIZE_ROUTE.exec(new URL(req.url).pathname);
    if (matched === null) return null;
    const mailboxId = decodeURIComponent(matched[1]!);
    /* A PERSON'S PRESS REPLACES THE JOIN AN EARLIER ONE LEFT: refused below, it waits on its own look. */
    if (press?.person === true) dropWaitingJoin(mailboxId, "pressed");
    /* A GATE THIS ENGINE SAW REFUSED FOR A NAMED REASON refuses the press under that reason: a
       consent written now would organize nothing, and the press would be a silent no-op. */
    const gated = sidecar.organizerStates()[mailboxId];
    const blocked = gated?.organizing === false ? namedMetaBlockOf(gated.unreadableReason) : undefined;
    if (blocked !== undefined) {
      log("organizer_consent_lease_read_failed", {
        mailboxId, op: blocked,
        reason: "this engine's own gate refused the claim folder for a reason the person must fix "
          + "on the mail server or the clock, so no consent was recorded; the press is answered with that reason",
      });
      return unreadableResponse(blocked);
    }
    let fromRow: RowHolderAnswer;
    try {
      fromRow = await liveForeignHolder(store.db, mailboxId, deps.installId);
    } catch (err) {
      log("organizer_consent_row_read_failed", {
        err,
        reason: "the row that says who holds this mailbox could not be read, so no consent was "
          + "recorded; an unreadable row is not permission and the next press asks again",
      });
      return unreadableResponse();
    }
    /* A LOOK THAT ANSWERED "NOBODY" ENDS THE MEMO, here and at the lease's own arm below. The
       holder this door last named is a statement about now, and leaving it standing would keep
       "Organized by …" on screen over a mailbox this very press is about to be admitted to. */
    if (fromRow.answer === "free") {
      refusedHolders.delete(mailboxId);
      return null;
    }
    let holder: { readonly name: string; readonly kind: string };
    /* The look this press already paid for, when the row could not say: a foreign `held`. */
    let lookedHere: LeasePeekAnswer | null = null;
    if (fromRow.answer === "held") {
      holder = fromRow.holder;
    } else {
      /* ══ THE ROW CANNOT SAY, SO THE ENGINE LOOKS ═══════════════════════════════════════════
       *
       * `organizer_state` NULL is "we have not looked", and this door used to read it as "nobody
       * holds it". Measured on the phone's own composition with the adapter unable to read
       * `ohmail/_meta`: the columns were byte-identical to an unorganized mailbox's, the press was
       * admitted 202, consent and authorization were written, and `claimHere` answered `claimed`.
       * So the door peeks through its OWN engine — the same APPEND-less bounded read the poll
       * makes — answering free / held / unreadable. Only on this path; a `held` row costs nothing.
       */
      /* ══ AND THE LOOK RUNS UNDER A CLOCK ══════════════════════════════════════════════════
       *
       * Nothing beneath this bounded a WHOLE look: the fetch out of `ohmail/_meta` is raced
       * against `IMAP_META_DEADLINE_MS`, while the folder resolution, the mailbox lock and the
       * STATUS probe ahead of it carry no clock at all — measured here against a look that never
       * answers, the press was still outstanding at 120 s. A look that is merely SLOW is a look
       * that did not land: the 503 a failed one takes, and the next press asks again. The ceiling
       * is the peek read's own, never a second number minted at this door.
       */
      const lookedAt = Date.now();
      let looked: LeasePeekAnswer;
      let lookOutcome: "landed" | "timeout" | "failed";
      try {
        looked = await ImapDeadline.in(IMAP_META_DEADLINE_MS, "read_deadline")
          .race(sidecar.peekOrganizer(mailboxId));
        lookOutcome = looked.answer === "unreadable" ? "failed" : "landed";
      } catch (err) {
        /* A REJECTION IS A LOOK THAT DID NOT LAND, never a 500. The clock throws
           `ImapBoundExceeded`; anything else arriving here came out of `listClaims`, the only read
           a peek performs. Both become the answer the arms below already handle. */
        lookOutcome = isImapBoundExceeded(err) ? "timeout" : "failed";
        looked = { answer: "unreadable", op: "list_claims", cause: err };
      }
      /* ONE LINE PER LOOK THIS PRESS PAID FOR, and none for the fast path — what an operator
         cannot otherwise tell apart is a door that answered slowly from a door that never asked.
         `latencyMs` and not a new name: an unregistered field has its value dropped silently. */
      log("organizer_consent_look", {
        mailboxId,
        outcome: lookOutcome,
        latencyMs: Date.now() - lookedAt,
        reason: "the row did not say who organizes this mailbox, so this press paid for a live "
          + "read of the claim folder; past the ceiling the look did not land, and the door "
          + "refuses instead of holding the press open",
      });
      if (looked.answer === "free") {
        refusedHolders.delete(mailboxId);
        return null;
      }
      if (looked.answer === "unreadable") {
        log("organizer_consent_lease_read_failed", {
          mailboxId,
          op: looked.op,
          reason: "the row does not say who organizes this mailbox and the claim folder could not "
            + "be read either, so no consent was recorded; a look that did not land is not "
            + "permission, and the next press looks again",
        });
        return unreadableResponse(looked.op);
      }
      /* OUR OWN CLAIM IS NOT A FOREIGN ONE, on the path that has to LOOK for it. The row read
         above takes this exemption off `organized_by_install_id`; this path did not, and a row
         whose holder columns are empty while this install's claim is still being renewed is
         ordinary — a restore, a fresh row, a stand-down that cleared them. Refusing there answers
         a person "another install is organizing this mailbox" about the phone in their hand.
         `LeaseHolder.installId` exists for exactly this question. */
      if (looked.holder.installId === deps.installId) {
        refusedHolders.delete(mailboxId);
        return null;
      }
      lookedHere = looked;
      /* A HOLDER THE ROW HAD NOT CAUGHT UP WITH. The claim's own display name, through the same
         normaliser the row's column is written with, so the app is handed one spelling. */
      holder = {
        name: organizerDisplayName(looked.holder.displayName) ?? "",
        kind: looked.holder.kind,
      };
    }
    /* TWO EVENTS FOR TWO FACTS, each spelled out. The row's answer is the fast path and the
       lease's is a look this press paid for, and an operator reading a refusal nobody expected
       wants to know which one saw the claim. Not one event with a `source` field — that would be a
       new name on the logger's own census, which is a decision about every line in the product —
       and not a ternary, which is an event name no grep can find. */
    /* A PERSON'S PRESS IS STILL A PERSON'S CONSENT, refused or not: recorded WITHOUT a claim. Once
       the holder lets go the list offers the mailbox and the person's next press takes it; the claim
       watch returns only a mailbox this install organized. The watch's own press carries no
       `consent` and writes nothing. The local spelling only: the shared one is not served here. */
    let consentRecorded = false;
    if (press?.person === true && new URL(req.url).pathname.startsWith("/local/")) {
      try {
        consentRecorded = (await recordConsentWithoutClaim(
          store.db, { mailboxId, now: deps.now?.() ?? new Date(), log },
        )) === "recorded";
      } catch (err) {
        log("organizer_consent_record_failed", {
          err, mailboxId,
          reason: "a person agreed while another install organizes this mailbox and the consent could "
            + "not be written; nothing was recorded, the press is refused as before and the next asks again",
        });
      }
    }
    /* AND THE PRESS WAITS, against the claims a look that landed saw live — none of them this install's. */
    let joinWaits = false;
    if (consentRecorded && press !== null && press.fields !== null) {
      const look = lookedHere ?? await boundedLook(mailboxId);
      if (look.answer === "held" && look.holder.installId !== deps.installId) {
        const fields: Record<string, unknown> = { ...press.fields };
        delete fields.consent;
        waitingJoins.set(mailboxId, {
          at: deps.now?.() ?? new Date(), seen: new Set(foreignRecords(look.peek)), unreadable: look.peek.unreadable, fields,
        });
        joinWaits = true;
        log("organizer_join_armed", {
          mailboxId,
          reason: "a person's press was refused over another install's live claim; if that claim lapses "
            + "unrenewed, the claim watch carries the press out as a join, and a renewal or a new claim voids it",
        });
      }
    }
    const refusedBecause = consentRecorded
      ? "another install is renewing its claim on this mailbox, so this phone reads it; the person's "
        + "consent is recorded here without a claim, and once that install lets go this phone offers the mailbox "
        + "and takes it on the person's next press"
      : "another install is renewing its claim on this mailbox, so no consent "
        + "was recorded here; this phone has no takeover verb and reads the mailbox instead";
    /* ══ ONE LINE PER STANDING CAUSE ═══════════════════════════════════════════════════════════
       The claim watch presses once a tick for as long as another install keeps the mailbox, and
       this logged every press: 37 identical lines 10.016 s apart in one device run, for one cause
       that had not changed. The signature is the whole of what an operator would read — which door
       saw the claim, and who holds it — so a holder going away, a DIFFERENT holder arriving, or the
       other door answering all write a fresh line, and a repetition writes none. The backoff that
       paces the presses is the claim watch's; this decides only what is worth saying.

       BOTH EVENT NAMES STAY LITERAL, on the rule the paragraph above them states: a ternary is an
       event name no grep can find, and the log census reads these call sites as text. */
    const signature = JSON.stringify([fromRow.answer, holder.name, holder.kind, consentRecorded]);
    const worthSaying = refusedHolders.get(mailboxId)?.logged !== signature;
    if (worthSaying && fromRow.answer === "held") {
      log("organizer_consent_refused_elsewhere", { mailboxId, verdict: "held", reason: refusedBecause });
    } else if (worthSaying) {
      log("organizer_consent_refused_by_lease", { mailboxId, verdict: "held", reason: refusedBecause });
    }
    refusedHolders.set(mailboxId, {
      heldBy: holder.name === "" ? null : holder.name,
      reason: standDownReasonForKind(holder.kind),
      logged: signature,
      lookWas: sidecar.organizerStates()[mailboxId]?.holderState ?? null,
    });
    return heldResponse(holder, consentRecorded, joinWaits);
  };

  /** The 409 a live foreign claim answers, whoever pressed. */
  const heldResponse = (
    holder: { readonly name: string; readonly kind: string }, consentRecorded: boolean, joinWaits: boolean,
  ): Response => new Response(
    JSON.stringify({
      error: {
        code: "organized_elsewhere",
        message: "another install is organizing this mailbox",
      },
      /* THE HOLDER RIDES THE REFUSAL, because the sentence a person needs names the machine and
         the app holds no other source for it on this door. Empty strings rather than absent
         members: the app's reader distinguishes "named nothing" from "no holder" by the STATUS,
         and an optional member here would collapse them. */
      holder: { name: holder.name, kind: holder.kind },
      /* AND WHETHER THIS PRESS'S CONSENT WAS KEPT, so the app's refusal can say both facts:
         who holds it, and that the person's next Start takes it once they let go. */
      consentRecorded,
      /* …and whether the press waits to be carried out once the claims it was refused over lapse. */
      joinWaits,
    }),
    { status: 409, headers: { "content-type": "application/json" } },
  );

  /** Void a mailbox's waiting join, saying why; nothing when none waits. */
  const dropWaitingJoin = (mailboxId: string, verdict: "pressed" | "stopped" | "removed" | "expired" | "changed"): void => {
    if (!waitingJoins.delete(mailboxId)) return;
    log("organizer_join_void", {
      mailboxId, verdict,
      reason: "a person's refused press was waiting to be carried out as a join and no longer is: a "
        + "later press, a stop or a removal replaced it, its window passed, or the claims it was "
        + "refused over changed (renewed, released, or joined by another); the person's next press decides",
    });
  };

  /**
   * THE WATCH'S PRESS CARRIES A WAITING JOIN OUT — or answers for it. `null`: there is none now, and
   * the press is answered as before. A look that did not land keeps it (503); a claim folder that no
   * longer holds exactly the records the refusal saw (one renewed, released or new, or a change in
   * the ones it could not read) voids it; a live claim keeps it (409); only those same claims, lapsed
   * unrenewed, spend it, as the person's own press stamped `join` — so the gate removes nothing live.
   */
  const spendWaitingJoin = async (req: Request, mailboxId: string): Promise<Response | null> => {
    const join = waitingJoins.get(mailboxId);
    if (join === undefined) return null;
    if (joinExpired(join, deps.now?.() ?? new Date())) {
      dropWaitingJoin(mailboxId, "expired");
      return null;
    }
    const look = await boundedLook(mailboxId);
    if (look.answer === "unreadable") return unreadableResponse(look.op);
    /* A release takes the records away, so a record gone counts as much as one new: one key per install. */
    const records = foreignRecords(look.peek);
    if (records.length !== join.seen.size || records.some((r) => !join.seen.has(r))
      || look.peek.unreadable !== join.unreadable) {
      dropWaitingJoin(mailboxId, "changed");
      return null;
    }
    if (look.answer === "held" && look.holder.installId !== deps.installId) {
      return heldResponse(
        { name: organizerDisplayName(look.holder.displayName) ?? "", kind: look.holder.kind }, false, true,
      );
    }
    waitingJoins.delete(mailboxId);
    log("organizer_join_carried_out", {
      mailboxId,
      reason: "the claims a person's press was refused over lapsed with no renewal and no new claim, so "
        + "the press is carried out now as a join, which the gate refuses over any live claim",
    });
    return sidecar.handle(forwardWithJoinIntent(req, { raw: JSON.stringify(join.fields), fields: join.fields, person: true }));
  };

  /**
   * THE ONE MAILBOX THIS PHONE SERVES, or `null` where the engine cannot name exactly one.
   *
   * One mailbox per phone is the fourth door's own ruled line, and `standaloneHere` in the app
   * takes the same reading for the same reason: picking the first of several would act on
   * whichever came back first.
   */
  const soleMailbox = (): string | null => {
    const ids = Object.keys(sidecar.organizerStates());
    return ids.length === 1 ? ids[0]! : null;
  };

  /**
   * THE CONSENT PRESS'S BODY, READ ONCE: the refusal and the forward both need it, and a request
   * body can be read only once. `person` is the one key only a finger's press carries (Connect and
   * the Start verb); the claim watch presses with none, so no machine press can mint a consent.
   * `fields` is `null` for a body that is not a JSON object, which is forwarded untouched.
   */
  const readOrganizePress = async (req: Request): Promise<OrganizePress> => {
    const raw = await req.text();
    try {
      const v: unknown = raw === "" ? {} : JSON.parse(raw);
      if (v === null || typeof v !== "object" || Array.isArray(v)) return { raw, fields: null, person: false };
      const fields = v as Record<string, unknown>;
      return { raw, fields, person: fields.consent === "person" };
    } catch {
      return { raw, fields: null, person: false };
    }
  };

  /**
   * THE VERB THIS DOOR WRITES, onto every consent request that passes it — here and not in the
   * app, because a check the caller supplies is one the next caller can be added past.
   *
   * Three things the rebuild must get right: `req.body` is never touched (React Native's bodies
   * are not the streams `new Request(req.body, …)` expects); `content-length` is dropped, the body
   * having changed; and the door's key is spread LAST, so a body asking for `takeover` gets `join`.
   * The person's marker stops here: the route behind reads only `intent` and `screening`.
   */
  const forwardWithJoinIntent = (req: Request, press: OrganizePress): Request => {
    if (press.fields === null) return new Request(req, { body: press.raw });
    const forwarded: Record<string, unknown> = { ...press.fields };
    delete forwarded.consent;
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    return new Request(req.url, {
      method: req.method,
      headers,
      body: JSON.stringify({ ...forwarded, intent: "join" }),
    });
  };

  /**
   * HAS ANYBODY CONSENTED ON THIS PHONE — the row's own column, read for a press that carries no
   * person's consent. `null` is a row this door cannot find, which the route behind answers for.
   */
  const consentOnRow = async (mailboxId: string): Promise<boolean | null> => {
    const [row] = await store.db.select({ consentedAt: mailboxes.organizeConsentedAt })
      .from(mailboxes).where(eq(mailboxes.id, mailboxId)).limit(1);
    return row === undefined ? null : row.consentedAt !== null;
  };

    /**
     * ══ THE STEP-UP'D SPELLING IS NOT ON THIS DOOR AT ALL ══════════════════════════════════════
     *
     * A 404, not a forward and not a rewrite. See {@link LOCAL_ORGANIZE_PATH}: on a standalone
     * install the shared consent route is a permanent 403, so every caller reaching it is a press
     * that cannot work — and the way to stop a caller being added back is for the path to be
     * absent rather than discouraged. `/local/` is the door this build serves.
     *
     * Scoped to the PHONE; the shared route stays on the hosted and self-hosted tables.
     */
  const SHARED_ORGANIZE_ROUTE = /^\/mailboxes\/([^/]+)\/organize$/;

  /**
   * ══ THE PHONE'S ONE DOOR — and `claimHere` goes through it, which is the whole point ════════
   *
   * Composed once and used by BOTH the app-facing `handle` and the engine's own two verbs: with
   * `claimHere` pressing `sidecar.handle` directly, the claim watch reached the service over a
   * live foreign claim and the 409 never ran. THREE ACTS, in order: the takeover verb is refused
   * outright, a live foreign holder is refused off the row, and whatever is left through a consent
   * path is forwarded carrying `join`. The ANSWER; the door that logs it is `phoneHandle` below.
   */
  const answer = async (req: Request): Promise<Response> => {
      /* THE ONE-ORGANIZER RULE FIRST, on every organize and takeover spelling. A live foreign
         claim is the answer a person's screen needs — the holder NAMED — and it outranks "this
         door is not served": answering 404 there would lose the holder the panel renders. The
         one write it makes is a PERSON's consent on a refused press: no stamp, no intent. */
      const isConsent = req.method === "POST" && ORGANIZE_ROUTE.test(new URL(req.url).pathname);
      /* A STOP OR A REMOVAL ENDS A WAITING JOIN, whatever the route behind answers. */
      const stopped = mailboxIdIn(req.method === "POST" ? RELEASE_ROUTE.exec(new URL(req.url).pathname) : null);
      const removed = mailboxIdIn(req.method === "DELETE" ? MAILBOX_ROUTE.exec(new URL(req.url).pathname) : null);
      if (stopped !== null) dropWaitingJoin(stopped, "stopped");
      if (removed !== null) dropWaitingJoin(removed, "removed");
      const press = isConsent ? await readOrganizePress(req) : null;
      const held = await refuseIfOrganizedElsewhere(req, press);
      if (held !== null) return held;
      /* A TAKEOVER PRESS IS NEVER REINTERPRETED AS A JOIN — it is refused at the door. */
      if (req.method === "POST" && new URL(req.url).pathname === TAKEOVER_ROUTE) {
        log("organizer_takeover_verb_absent", {
          reason: "this install has no takeover verb, so the route that makes it the organizer "
            + "whoever holds the mailbox is not served here and nothing was written",
        });
        return new Response(
          JSON.stringify({ error: { code: "not_found", message: "this phone has no takeover verb" } }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      if (req.method === "POST" && ADD_MAILBOX_ROUTE.test(new URL(req.url).pathname)) {
        log("mailbox_add_route_absent", {
          reason: "a phone store holds one mailbox, so the route that adds another is not served here "
            + "and nothing was written",
        });
        return new Response(
          JSON.stringify({ error: { code: "not_found", message: "this phone adds no second mailbox" } }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      /* THE SHARED CONSENT SPELLING IS ABSENT HERE, not discouraged: on a standalone install it
         carries a second factor this build can never produce. The local door records consent. */
      if (req.method === "POST" && SHARED_ORGANIZE_ROUTE.test(new URL(req.url).pathname)) {
        log("organizer_consent_route_absent", {
          reason: "the shared consent route carries a second factor a standalone install can never "
            + "produce, so it is not served here; the local door records the consent",
        });
        return new Response(
          JSON.stringify({ error: { code: "not_found", message: "not found" } }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      if (press === null) return sidecar.handle(req);
      /* A PRESS WITHOUT A PERSON'S CONSENT is the claim watch's: answered `no_consent` with nothing
         written over a row nobody consented on, and `not_organized_here` over a mailbox this run
         never organized, whose consent came from a press the holder refused or an earlier run: the
         watch only RETURNS a mailbox; a freed one waits for the person's press. */
      if (!press.person) {
        const mailboxId = decodeURIComponent(ORGANIZE_ROUTE.exec(new URL(req.url).pathname)![1]!);
        /* …UNLESS A PERSON'S REFUSED PRESS WAITS: the watch carries it out once its claims lapsed. */
        const spent = await spendWaitingJoin(req, mailboxId);
        if (spent !== null) return spent;
        let consented: boolean | null;
        try {
          consented = await consentOnRow(mailboxId);
        } catch (err) {
          log("organizer_consent_row_read_failed", {
            err,
            reason: "whether anybody consented on this phone could not be read, so a press that "
              + "carries no person's consent was refused and nothing was written; the next press asks again",
          });
          return unreadableResponse();
        }
        if (consented === false || !sidecar.organizedHere(mailboxId)) {
          /* TWO REFUSALS, EACH NAMED: nobody consented here, or the consent stands and this run has
             not organized the mailbox (after a restart, say). Neither writes anything. */
          return new Response(
            JSON.stringify({ outcome: consented === false ? "no_consent" : "not_organized_here", previousReason: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      /* AND THE VERB IS STAMPED AT THE DOOR, never taken from the caller. */
      return sidecar.handle(forwardWithJoinIntent(req, press));
  };

  /**
   * ══ AND EVERY REFUSAL THIS DOOR ANSWERS NAMES ITSELF ═══════════════════════════════════
   *
   * `GET /mailboxes` over this door answers a row under Node and was refused on a device, twice,
   * unreadable both times: the app's roster read folds a non-200 and a throw into one `null`, so
   * the status that decided it existed nowhere. Written HERE, through the engine's own hardened
   * logger — an app composing it would be a second logger outside the field allowlist. A refusal
   * is `info`; a throw is the failure. `route` and `method` drop the query first.
   */
  const phoneHandle = async (req: Request): Promise<Response> => {
    /* LITERAL FIELDS AT BOTH CALL SITES, never a spread of a shared object: the census that
       reads this package can only see a field set written out, and an opaque one is refused. */
    const route = describeRoute(req.url);
    const method = describeMethod(req.method);
    let res: Response;
    try {
      res = await answer(req);
    } catch (err) {
      log("phone_door_failed", { route, method, err });
      throw err;
    }
    if (res.status >= 400) log("phone_door_refused", { route, method, status: res.status });
    return res;
  };

  /** The engine pressing its OWN door, with this launch's bearer. See {@link SELF_ORIGIN}. */
  const pressOwnRoute = async (path: string, body: Record<string, unknown>): Promise<Response> =>
    phoneHandle(new Request(
      `${SELF_ORIGIN}${path}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${sidecar.sessionToken}`,
          "content-type": "application/json",
        },
        /* NO SCREENING ANSWER: that belongs to the door that asks the question. A person's press
           carries `consent: "person"` and nothing else; the watch's and the stop's carry nothing. */
        body: JSON.stringify(body),
      },
    ));

  /* ══ A REFUSED PRESS SAYS WHY, AND THIS DOOR IS THE ONLY PLACE THAT KNOWS ═════════════════
   *
   * Both verbs had `return "refused"` exits with no line at all, and the app's own catch turns a
   * throw into the same word — so a press a person made and watched fail left NOTHING anywhere,
   * on the device or in the log. Measured on a device: a Start refused for over a minute after a
   * Stop, with not one line from this door saying what the route had answered.
   *
   * Written out at each exit rather than through a helper taking the event as an argument: the
   * package's log census parses these call sites for LITERAL event names, so a name reaching the
   * logger through a variable is a line the roster cannot see. */
  const heldElsewhere = async (): Promise<boolean | null> => {
    const mailboxId = soleMailbox();
    if (mailboxId === null) return null;
    try {
      const fromRow = await liveForeignHolder(store.db, mailboxId, deps.installId);
      return fromRow.answer === "held" ? true : fromRow.answer === "free" ? false : null;
    } catch {
      return null;
    }
  };

  const settingsLeftOnlyHere = async (opts?: { leaving?: boolean }): Promise<"answer" | "newer" | "none" | null> => {
    const mailboxId = soleMailbox();
    if (mailboxId === null) return null;
    try {
      return await sidecar.settingsLeftOnlyHere(mailboxId, opts);
    } catch {
      return null;
    }
  };

  const claimHere = async (opts: { by: ClaimHereBy }): Promise<ClaimHereOutcome> => {
    const mailboxId = soleMailbox();
    if (mailboxId === null) {
      log("organizer_claim_here_refused", {
        reason: "this install does not serve exactly one mailbox, so there is none to ask for",
      });
      return "refused";
    }
    let res: Response;
    try {
      /* ONLY A PERSON'S PRESS CARRIES CONSENT. The watch asks with nothing, so over a row nobody
         consented on the door answers `no_consent` and writes nothing. */
      res = await pressOwnRoute(
        LOCAL_ORGANIZE_PATH(mailboxId), opts.by === "press" ? { consent: "person" } : {},
      );
    } catch (err) {
      log("organizer_claim_here_failed", { err, mailboxId });
      return "refused";
    }
    if (res.status === 409) {
      const kept = await res.json().then(
        (b) => (b as { consentRecorded?: unknown }).consentRecorded === true,
        () => false,
      );
      if (opts.by !== "press") return "held";
      if (sidecar.organizedHere(mailboxId)) return "held_returns";
      return kept ? "held_consented" : "held";
    }
    /* THE THIRD ANSWER, AND IT IS NOT `refused`. The door says 503 exactly where it could not see
       whether anybody holds the mailbox; folding it into `refused` would put "we could not start
       organizing" in front of a person whose real answer is "try again". */
    if (res.status === 503) {
      const body = await res.json().then(
        (b) => b as { error?: { code?: unknown } },
        () => ({ error: undefined }),
      );
      if (body.error?.code === "organizer_unreadable") return "unreadable";
      return namedMetaBlockOf(body.error?.code) ?? "refused";
    }
    /* ── THE LOCAL DOOR ANSWERS 200 FOR EVERY OUTCOME, so the OUTCOME is what is read ────────
     *
     * The shared route split its answer across the status (202 authorized, 200 otherwise); this
     * one says so in the body, because on this door every one of the four is an answer about the
     * row rather than a refusal of the request. `authorized` is the becoming and
     * `already_organizing` is the row already saying so — the same end state, not a second
     * becoming. `no_mailbox` and `removed` are not claims: the person took the mailbox off this
     * phone while the press was in flight. */
    if (res.status !== 200) {
      log("organizer_claim_here_refused", {
        mailboxId,
        status: res.status,
        reason: "the door refused this install the mailbox and the press is recorded nowhere",
      });
      return "refused";
    }
    const body = await res.json().then(
      (b) => b as { outcome?: unknown },
      () => ({ outcome: undefined }),
    );
    if (body.outcome === "no_consent") {
      log("organizer_claim_here_refused", {
        mailboxId,
        status: res.status,
        reason: "no consent is recorded on this phone, so the watch takes nothing; the consent "
          + "sheet and the Start verb are the door",
      });
      return "refused";
    }
    if (body.outcome === "not_organized_here") {
      log("organizer_claim_here_refused", {
        mailboxId,
        status: res.status,
        reason: "consent is recorded on this phone, but this install has not organized the mailbox "
          + "since it started, so the watch takes nothing; the gate takes back a lapsed claim of "
          + "this install's own by itself, and the Start verb takes the mailbox now",
      });
      return "refused";
    }
    if (body.outcome !== "authorized" && body.outcome !== "already_organizing") {
      log("organizer_claim_here_refused", {
        mailboxId,
        status: res.status,
        reason: "the door answered about this mailbox without making this install its organizer",
      });
      return "refused";
    }
    /* ══ THE DECISION IS WRITTEN WHERE IT IS MADE, NOT WHERE THE CYCLE ENDS ═══════════════════
     *
     * This line stood AFTER the forced cycle below, and that cycle queues behind whatever drain is
     * already running — so a press measured on a device left the door silent for over a minute
     * while the person watched `Starting`, with nothing to say the press had even been taken. The
     * door decides here; the gate's own lines close the sequence when it runs. */
    log("organizer_reclaimed", {
      mailboxId,
      status: res.status,
      /* WHICH OF THE TWO, because the status no longer says: the local door answers 200 for both
         the becoming and the row already saying so, and a log that cannot tell them apart cannot
         tell a re-claim that worked from a press over a mailbox this install already held. */
      verdict: String(body.outcome),
      reason: "this install was asked to organize this mailbox and no other install is renewing a "
        + "claim on it, so the consent is recorded and the gate is asked now",
    });
    /* AND THE GATE IS ASKED NOW. The stamp alone is inert — it is spent by the next gated cycle,
       which on a phone is a poll interval away, and the person is looking at the screen. `resume`
       is the same forced cycle the foreground path uses and it can displace nobody. It is AWAITED:
       `claimed` raises the background session and ends the transition, so answering before the
       engine organizes would paint an idle mailbox over a start the person was just told worked. */
    await sidecar.resume().catch((err: unknown) => {
      log("organizer_claim_here_cycle_failed", {
        err,
        reason: "the consent is recorded and the forced cycle did not run, so the claim is taken "
          + "on the next poll instead",
      });
    });
    /* ══ AND THE ANSWER IS THE CYCLE'S OWN READING, NOT THE CONSENT IT RECORDED ═══════════════
     *
     * This said `claimed` for every recorded consent. The cycle above settles through
     * `Promise.allSettled`, so the catch beside it cannot fire — measured: zero lines on the arm
     * that reproduces this — and a connection gone before the gate took its permit left the app
     * raising an organizer session over a mailbox with no claim in `ohmail/_meta` and a row still
     * saying reader. `organizing` is the field and not {@link OrganizerState.claimed}: that one is
     * the INSTRUCTION, set before the lease append and carried through an outage, so it reads
     * `true` on this very arm. The consent stands and the next poll asks again, which is what the
     * door's `unreadable` already means — and an outage is not a refusal. */
    const settled = sidecar.organizerStates()[mailboxId];
    if (settled === undefined || !settled.organizing) {
      const blocked = namedMetaBlockOf(settled?.unreadableReason);
      if (blocked !== undefined) return blocked;
      log("organizer_claim_here_unconfirmed", {
        mailboxId,
        reason: "the consent is recorded and the forced cycle did not take the claim, so this "
          + "install is not organizing this mailbox yet and the next poll asks again",
      });
      return "unreadable";
    }
    return "claimed";
  };

  const stopOrganizing = async (): Promise<StopOrganizingOutcome> => {
    const mailboxId = soleMailbox();
    if (mailboxId === null) {
      log("organizer_stop_here_refused", {
        reason: "this install does not serve exactly one mailbox, so there is none to give up",
      });
      return "refused";
    }
    let res: Response;
    try {
      res = await pressOwnRoute(RELEASE_PATH(mailboxId), {});
    } catch (err) {
      log("organizer_stop_here_failed", { err, mailboxId });
      return "refused";
    }
    /* 202 IS THE ONLY ONE THAT RECORDED ANYTHING — the route's own contract: *"the ceasing has not
       happened yet"*, so 200 is `not_organizing`/`disconnected`, both of which mean there was
       nothing of ours to give up. Neither is a failure and neither is a release. */
    if (res.status === 200) return "not_organizing";
    if (res.status !== 202) {
      log("organizer_stop_here_refused", {
        mailboxId,
        status: res.status,
        reason: "the door refused the stop and recorded nothing, so this install organizes the "
          + "mailbox still",
      });
      return "refused";
    }
    /* THE DOOR'S OWN DECISION, before the cycle — the claim's reason one verb over. */
    log("organizer_stop_here_recorded", {
      mailboxId,
      reason: "this install asked to stop organizing this mailbox, the request is on the row where "
        + "a relaunch reads it, and the gate is asked now",
    });
    /* THE GATE HONOURS THE REQUEST BEFORE IT READS THE LEASE, so this forced cycle is what takes
       the claim out of the folder and writes the reader role — the person pressed a button and the
       mailbox is free for their other machine within a cycle rather than a poll interval. */
    let cycled = true;
    await sidecar.resume().catch((err: unknown) => {
      cycled = false;
      log("organizer_stop_here_cycle_failed", {
        err,
        reason: "the stop is recorded on the row and the forced cycle did not run, so the claim "
          + "leaves the mailbox on the next poll instead",
      });
    });
    /* AND THE ANSWER IS THE CYCLE'S OWN READING, NOT THE ROUTE'S ACCEPTANCE. This returned `true`
     * for every 202, but the cycle above has three endings and only one is a release: it can fail
     * to confirm the claim is out of `ohmail/_meta` (the search refused, the folder over its
     * ceiling), and it can lose the write to a press that landed while the server was being asked.
     * In both the mailbox is still organized here, and both leave `organizing: false`, so the
     * caller read `false` as "let go", took the notification and the background work down, and the
     * phone went on organizing with nothing saying so. `released` therefore requires the gate to
     * have SPENT the request — the same write that records the release. A cycle that did not run
     * is not a reading. */
    const settled = cycled ? sidecar.organizerStates()[mailboxId] : undefined;
    if (settled === undefined || settled.organizing || settled.releaseRequestedAt !== null) {
      log("organizer_stop_here_unconfirmed", {
        mailboxId,
        reason: "this install asked to stop organizing this mailbox and its claim is not confirmed "
          + "out of the mailbox, so the mailbox is still organized here and the next poll asks the "
          + "server again",
      });
      return "refused";
    }
    return "released";
  };

  return { kind: "started", engine: {
    handle: phoneHandle,
    sessionToken: sidecar.sessionToken,
    /* THE ENGINE'S OWN ACCOUNT, off the world it just established rather than composed from what a
       caller passed: the app keys its mirror by it, and an id the app invented would key a second
       copy of this mailbox. The address is `createSidecar`'s own derivation, spelled once. */
    accountId: sidecar.world.accountId,
    address: deps.address ?? dial.auth.user,
    wake: () => sidecar.wake(),
    handBack: () => sidecar.handBack(),
    leave: () => sidecar.leave(),
    resume: () => sidecar.resume(),
    claimHere,
    heldElsewhere,
    settingsLeftOnlyHere,
    stopOrganizing,
    forgetStoredLogin: () => sidecar.forgetStoredLogin(),
    serverSettings: () => storedServers(store.db, sidecar.world.mailboxId),
    runtimes: () => ({ organizer: organizerStatesWithRefusals(), connection: sidecar.connectionStates() }),
    /* THE SAME `log` EVERY LINE ABOVE GOES THROUGH — not a second one built for the app. */
    log,
    stop: () => {
      waitingJoins.clear();
      return sidecar.stop();
    },
  } };
}

/**
 * THE MAILBOXES THIS STORE HOLDS, by trimmed lower-cased address, under `ensureLocalWorld`'s own
 * predicate (a paused row counts, a removed one does not), and the account its next launch reuses. A row
 * counts only where it holds something of a mailbox: the empty row an earlier version's refused first
 * Connect left beside the mailbox holds nothing, and counting it locked the phone out of its own.
 */
async function heldMailboxes(db: LocalDb): Promise<{ accountId: string; addresses: string[] }> {
  const [account] = await db.select({ id: accounts.id }).from(accounts).limit(1);
  const rows = await db.select({ id: mailboxes.id, address: mailboxes.address }).from(mailboxes)
    .where(or(ne(mailboxes.status, "disabled"), isNotNull(mailboxes.disabledReason)));
  const held = new Set<string>();
  for (const row of rows) if (await holdsMailbox(db, row.id)) held.add(row.address.trim().toLowerCase());
  return { accountId: account?.id ?? "", addresses: [...held] };
}

/** Its sealed password, a draft (an unsent one is this phone's only copy), or its mail (`mirrorRowsRemain`). */
async function holdsMailbox(db: LocalDb, mailboxId: string): Promise<boolean> {
  const sealed = await db.select({ id: mailboxCredentials.mailboxId }).from(mailboxCredentials)
    .where(eq(mailboxCredentials.mailboxId, mailboxId)).limit(1);
  if (sealed.length > 0) return true;
  const draft = await db.select({ id: drafts.id }).from(drafts).where(eq(drafts.mailboxId, mailboxId)).limit(1);
  return draft.length > 0 || mirrorRowsRemain(db, mailboxId);
}

/** Has this store taken this mailbox's mail in before — a message row, or a pass that finished. */
async function storeHoldsMail(db: LocalDb): Promise<boolean> {
  if ((await db.select({ id: messages.id }).from(messages).limit(1)).length > 0) return true;
  return (await db.select({ id: mailboxes.id }).from(mailboxes).where(isNotNull(mailboxes.lastSyncAt)).limit(1))
    .length > 0;
}

/**
 * The mailbox this store serves and the server it was proved against — or `null`. `engine.ts` seals
 * `host/port/secure/user` beside the ciphertext, which is what makes a relaunch possible without the
 * app holding a secret. Read here in the SAME order `ensureLocalWorld` picks the seed — the oldest
 * live row — so the engine that follows serves the mailbox whose credential this dial came from.
 * `null` for every shape that is not a dial: no mailbox, no credential row, or a row whose meta
 * names no host (the shape sealed before the probe recorded coordinates) — treating that as a dial
 * would start with an empty host, and the honest answer is that this store cannot say where it is.
 */
async function sealedDial(db: LocalDb): Promise<SidecarImapConfig | null> {
  const rows = await db
    .select({ address: mailboxes.address, meta: mailboxCredentials.meta })
    .from(mailboxes)
    .innerJoin(mailboxCredentials, eq(mailboxCredentials.mailboxId, mailboxes.id))
    .where(and(eq(mailboxCredentials.transport, "imap"), eq(mailboxes.provider, "imap")))
    .orderBy(asc(mailboxes.createdAt))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return null;
  /* The device store keeps `meta` as JSON text in one dialect and as a parsed object in the other.
     Both are read, because a relaunch that worked on one store and not the other would be a
     failure only a device could show. */
  const meta = (typeof row.meta === "string" ? JSON.parse(row.meta) : row.meta) as
    { host?: unknown; port?: unknown; secure?: unknown; user?: unknown; insecureConsent?: unknown } | null;
  const host = typeof meta?.host === "string" ? meta.host.trim() : "";
  if (host === "") return null;
  return {
    host,
    port: typeof meta?.port === "number" ? meta.port : 993,
    secure: meta?.secure !== false,
    ...(meta?.insecureConsent === true ? { allowInsecure: true } : {}),
    /* NO PASSWORD, and no `smtp` block. The password is the engine's to decrypt, and submission
       coordinates are the send path's to resolve from this mailbox's own `smtp` row — a copy here
       would be a second source for them. */
    auth: { user: typeof meta?.user === "string" && meta.user !== "" ? meta.user : row.address },
  };
}

/**
 * WHERE THIS MAILBOX'S SERVERS ARE — the coordinates its stored credentials were proved against,
 * for the phone's Settings to show and edit. Host, port and TLS mode only: never the password and
 * never the login, which is the address the app already shows. `smtp: null` is a mailbox with no
 * outgoing server stored; `null` is a store that records no incoming one.
 */
interface PhoneServerSettings {
  readonly imap: { readonly host: string; readonly port: number; readonly secure: boolean };
  readonly smtp: { readonly host: string; readonly port: number; readonly secure: boolean } | null;
}

async function storedServers(db: LocalDb, mailboxId: string | null): Promise<PhoneServerSettings | null> {
  if (mailboxId === null || mailboxId === "") return null;
  const rows = await db
    .select({ transport: mailboxCredentials.transport, meta: mailboxCredentials.meta })
    .from(mailboxCredentials)
    .where(eq(mailboxCredentials.mailboxId, mailboxId));
  /* The device store keeps `meta` as JSON text; the server store as an object. Both are read. */
  const at = (transport: string): { host: string; port: number; secure: boolean } | null => {
    const raw = rows.find((r) => r.transport === transport)?.meta as unknown;
    const m = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
    return m && typeof m.host === "string" && m.host !== "" && typeof m.port === "number"
      && typeof m.secure === "boolean" ? { host: m.host, port: m.port, secure: m.secure } : null;
  };
  const imap = at("imap");
  return imap === null ? null : { imap, smtp: at("smtp") };
}
