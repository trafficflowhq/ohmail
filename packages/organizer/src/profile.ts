import { and, desc, eq, isNull } from "drizzle-orm";
import {
  PROFILE_FOUND_AUDIT_ACTION, accountSettings, auditLog, latestProfileFoundMarker, profileImportResolutionExists,
  profileImportWriteReleased, askStands, importAskSignature, readImportAsk, resolveImportAsk,
  type ImportAskRefusal,
  mailboxProfileMirror, mailboxes, recordChanges, recordMailboxProfileChange, profileWritesRecorded, recordProfileWrite,
  latestProfileCopy, recordProfileCopy,
  type LedgerTx, type Tx, auditAction, fenceErased, fencedAccountWrite, lockAccountRuleKeys, lockSettingsStamp,} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
/* NAMED AT A LEAF, NEVER AT THE PACKAGE ROOT — this module is bundled into the desktop engine.
   `@trafficflow/core`'s index carries `export *` lines that convey the whole AI runtime
   (classification, the model client, drafting, the three workflow modules) and the hosted
   database half behind them, so a value import spelled at the root puts all of it into a public
   download. The engine census refuses over exactly that, and it did: six private-half inputs,
   `packages/core/dist/ai/*`, from this one line. `/mail` re-exports `./log.js`, which is where
   `describeError` lives, and the sidecar's own logger already imports from there — so this adds
   nothing to the engine's closure. `lease.ts` carries the same warning for the same reason. */
import { DEFAULT_DORMANCY_DAYS, describeError, type ImportHold, type SweepClearance } from "@trafficflow/core/mail";
import { epochOf, sameEpoch, type MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { DEFAULT_STALE_AFTER_MS, clockSkewBoundMs } from "@trafficflow/core/adapters/organizer-lease";
/* The one post-pass fact — see `flushBeforeLeaving`. `lease.ts` imports nothing from here. */
import { leaseStoodDown, type OrganizerWriteAuthority } from "./lease.js";
import {
  adoptProfilePreferences, adoptableProfilePreferences, applyOrganizerProfile, importRefusalFor, profileOfferLocator, readStatedPreferences,
  serializeOrganizerProfile, serializeOrganizerProfileCounted,
} from "@trafficflow/core/adapters/organizer-profile-store";
import {
  PROFILE_FOUND_READ_MAX, PROFILE_KEPT_MAX, PROFILE_VERSION, ProfileUnavailableError, isEmptyProfilePayload, isStatedInstant, makeProfileDoc, oversizedProfileList,
  listedProfileSeconds, localSaysWhatAFingerprintSays, namesCopy, namesProfileCopy, ownCopy, payloadFingerprintOf, profileCopyKey, profileFingerprint, profileGateView, readFoundCopies, readOrganizerProfile, signatureReceipt, tidyOrganizerProfile,
  writeOrganizerProfile,
  type FoundRead, type OrganizerProfileDoc, type OrganizerProfilePayload, type ProfileGateView, type ProfileIo, type ProfileOp,
  type ProfileReadResult, type ProfileTidyMode, type ProfileLocator, profileLocatorOf, type ProfileScreening,
  type ProfileGap, type ProfilePreferences, type ProfileRemovedRule, type ProfileUnkeptWhy, statesNothing,
} from "@trafficflow/core/adapters/organizer-profile";

/** (install, mailbox, folder generation) the holder has re-encoded a plain settings message under. */
const REENCODED = new Set<string>();

/** One settings message named by two locators. */
function sameLocator(a: ProfileLocator, b: ProfileLocator): boolean {
  return a.installId === b.installId && a.second === b.second && a.fingerprint === b.fingerprint;
}

/** How long the same document waits before it is sent again to a server that did not keep it as written. */
export const PROFILE_UNKEPT_RETRY_MS = 24 * 60 * 60 * 1000;

/** The refusals of a copy the server listed back and read otherwise: appended, then removed. */
const UNKEPT_BY_THE_SERVER: ReadonlySet<ProfileUnkeptWhy> = new Set<ProfileUnkeptWhy>(
  ["not_a_profile", "served_malformed", "served_different"],
);

/**
 * THE DOCUMENT A SERVER DID NOT KEEP AS WRITTEN, by (install, mailbox), and when: that document is not
 * appended again for {@link PROFILE_UNKEPT_RETRY_MS} (a server may be fixed); another one is, and a kept
 * copy forgets it. In process, so it outlives an attachment; a restart pays one append.
 */
const UNKEPT = new Map<string, { document: string; at: number }>();

/** The refusal a copy that did not stay is, for the latch and the row ({@link OrganizerProfileSync.profileBlock}). */
function appendUnreadable(): ProfileUnavailableError {
  return new ProfileUnavailableError(
    "the new settings copy would not read back as written, so the current one stands",
    { op: "append_profile", code: "profile_append_unreadable" },
  );
}

/**
 * DOES THE LOCAL STORE SAY WHAT THIS DOCUMENT SAYS — asked at ONE canonical version, the
 * document's.
 *
 * The fingerprint is taken over a canonical form and the canonical form is versioned, so hashing
 * each side at its own version answers a different question: a v1 document holding exactly the
 * local configuration would come back DIFFERENT, and every caller here reads "different" as a
 * foreign document to hold, surface and ask the person about. A version difference is a
 * re-canonicalise signal — the next write emits v2 — never a disagreement.
 */
function localSaysWhatTheDocumentSays(local: OrganizerProfilePayload, doc: OrganizerProfileDoc): boolean {
  return localSaysWhatAFingerprintSays(local, profileFingerprint(doc));
}

/**
 * ANOTHER INSTALL'S COPY THAT SAYS ONLY ITS WINDOW — an organizer that has decided nothing yet publishes one.
 * It asks nothing (an Import would change nothing): the next write supersedes it. A copy that records a removal
 * is a person who removed every rule there, and asks.
 */
function onlyAWindow(installId: string | null, doc: OrganizerProfileDoc, self: string): boolean {
  return installId !== self && isEmptyProfilePayload(doc) && (doc.removedRules?.length ?? 0) === 0;
}

/** What a write carries beside the payload: the applied request ids and the rules removed here. */
type Books = { applied?: string[]; removedRules?: ProfileRemovedRule[] };

/** The found-marker's name for the copy's signature (`signatureReceipt`), when it carries one (blank is none). */
function signatureOf(doc: OrganizerProfileDoc): { signatureReceipt?: string } {
  const receipt = signatureReceipt(doc.signature, doc.signatureHtml);
  return receipt === null ? {} : { signatureReceipt: receipt };
}

/**
 * THE WORKER'S HALF OF THE PORTABLE ORGANIZER PROFILE — composition only.
 * `packages/core/src/adapters/organizer-profile.ts` is the engine (format, read/write, IO); this
 * module supplies WHERE the configuration lives (the organizer's store) and WHEN to write (after an
 * admitted cycle, debounced), shared by hosted worker, desktop sidecar and self-hosted server like
 * `lease.ts` — which makes each one's document byte-comparable. Only the active organizer writes:
 * {@link OrganizerProfileSync.onOrganize} is reachable only after `readMailboxLease` answered
 * `organize`, so the lease gate is the single writer. Write-behind is debounced by the cycle: at most
 * once per {@link DEFAULT_PROFILE_FLUSH_INTERVAL_MS}, one write in flight per mailbox (`inFlight`).
 */

/** How often the store is re-serialized and compared, at most. Tests inject smaller values. */
export const DEFAULT_PROFILE_FLUSH_INTERVAL_MS = 5 * 60 * 1000;

/** The least time between two tidy passes of one mailbox's `ohmail/_meta` while one is owed. */
export const PROFILE_TIDY_SPACING_MS = 30 * 1000;

/**
 * How often {@link OrganizerProfileSync.importHoldNow} re-reads the folder BEFORE the
 * seed — the takeover window, where a document can land late in the permitted overlap. Short
 * enough that a late-landing document holds the gate within one ordinary poll; long enough that
 * a hot backlog drain's back-to-back cycles collapse onto one read (round 18's cost bound).
 */
export const EVAL_TAKEOVER_TTL_MS = 30 * 1000;


/**
 * The `audit_log.action` under which a found FOREIGN profile is recorded — the durable marker the
 * confirm-import flow reads. `audit_log` because it is the one generic account-scoped marker table
 * both journals carry (the `ohbox_tidy_move` precedent) and this feature adds no schema. The
 * constant lives in `@trafficflow/db` (`organizer-profile-import.ts`) because the import surface's
 * half runs in the services package and a package cannot import an app; re-exported here so callers
 * keep one name. The package is not written out: the worker's dependency-boundary test refuses its
 * name anywhere under src/, comments included.
 */
export { PROFILE_FOUND_AUDIT_ACTION };

/**
 * An adapter that can hand out the profile's IO — `lease.ts`'s structural probe, for its
 * reasons: `MailboxAdapter` does not carry one feature's IMAP verbs, and the worker must not
 * widen an interface every other call site sees.
 *
 * Unlike the lease, ABSENCE IS NOT A FAULT: an adapter without `profileIo` is a mailbox whose
 * settings simply do not travel (nothing about organizing safety hinges on this document), so
 * the probe's `false` is acted on by doing nothing rather than by throwing.
 */
export interface ProfileCapableAdapter {
  /* The identity this io's memory is keyed by. Required for the reason the lease's is: what an
   * install remembers about a mailbox must not be reachable by another install or another
   * mailbox. Declared here as well as on the adapter because THIS interface is what the
   * compiler checks at the call sites below — the concrete adapter's own signature is
   * invisible to them, which is how these five calls came to pass nothing at all. */
  profileIo(identity: { installId: string; mailboxId: string }): ProfileIo;
}

/** Does this adapter expose the profile's IO? */
export function hasProfileIo(adapter: MailboxAdapter): adapter is MailboxAdapter & ProfileCapableAdapter {
  return typeof (adapter as Partial<ProfileCapableAdapter>).profileIo === "function";
}

/** What {@link OrganizerProfileSync.sweepClearance} read: only `clear` lets the agree's sweep run. */
export type { SweepClearance };

/** The sweep's `held` input for a clearance: anything but a clean read moves nothing. */
export function sweepHeld(c: SweepClearance): boolean | "unread" {
  return c.kind === "clear" ? false : c.kind === "held" ? true : "unread";
}

/**
 * THE SERIALIZER — the organizer's store, read into the document's payload. It moved to
 * `@trafficflow/core/adapters/organizer-profile-store` when the import surface became its
 * second caller (the "is this found document already what the local store says" comparison
 * must be the same serialization as this dirty check, and the service layer may not import an
 * application). Re-exported so this composition's callers and tests keep their one name for it.
 */
export { serializeOrganizerProfile, serializeOrganizerProfileCounted };

/** The first release whose builds record each settings copy before appending it (0.30.20 shipped without it). */
const FIRST_RECORDING_RELEASE: readonly number[] = [0, 30, 21];

/** How old a copy's newest record may grow while the copy is in the mailbox before it is recorded again (the audit log keeps a year). */
export const PROFILE_RECORD_RENEW_MS = 30 * 24 * 60 * 60 * 1000;

/** The most records one write-due tick renews; a larger pile is renewed over the next ticks. */
const PROFILE_RECORD_RENEW_MAX = 64;

/**
 * WRITTEN BY A BUILD THAT RECORDS NOTHING — one from before stores recorded their writes, so a copy of
 * the store's own that it wrote has no record (a rollback to it and forward again, a downgrade). A build
 * that records writes one of three labels: a release with its build label after a `+` (a server,
 * `0.30.21+<commit>`), a release of at least {@link FIRST_RECORDING_RELEASE} (an app, a server built
 * from source), or `0.0.0` (an engine run unbundled). A copy under our id that carries one was recorded
 * by its writer, so when this store has no record of it a later life of this store wrote it (a
 * restore). Every other label (a commit alone, an earlier release, `dev`) is a build that records
 * nothing. A store's settings and the times it changed them never decide whose a copy is.
 */
export function writtenByABuildThatRecordsNothing(version: unknown): boolean {
  if (typeof version !== "string") return true;
  const v = version.trim();
  if (v === "0.0.0") return false;
  const m = /^(\d+)\.(\d+)\.(\d+)(\+)?/.exec(v);
  if (m === null) return true;
  if (m[4] === "+") return false;
  const n = [Number(m[1]), Number(m[2]), Number(m[3])];
  const i = n.findIndex((x, k) => x !== FIRST_RECORDING_RELEASE[k]);
  return i >= 0 && n[i]! < FIRST_RECORDING_RELEASE[i]!;
}

export interface OrganizerProfileSyncDeps {
  db: Tx;
  accountId: string;
  mailboxId: string;
  adapter: MailboxAdapter;
  /** The organizer's lease identity — the same values `LeaseSelf` carries. */
  self: { installId: string; kind: string };
  /** The running build's label, recorded as `producer.version` and beside each write the store records. */
  producerVersion: string;
  flushIntervalMs?: number;
  /**
   * `remove` (the default) tidies superseded settings copies; `count` only logs what a tidy would
   * remove, and the write then removes only the copy it replaces. `TF_PROFILE_TIDY` on the worker.
   */
  tidyMode?: ProfileTidyMode;
  now?: () => Date;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

/**
 * WHAT A HAND-BACK LEFT IN THE MAILBOX — see {@link OrganizerProfileSync.flushBeforeLeaving}.
 * `saved`: the mailbox's document says what this install's settings say (or there were none).
 * `kept_other`: a newer-format document stands and this install cannot overwrite it.
 * `not_saved`: the write was attempted and failed; the settings are on this install only.
 */
export type SettingsLeft = "saved" | "kept_other" | "not_saved";

/**
 * ONE MAILBOX'S PROFILE STATE for one attachment, dropped with it, so a mailbox that changes hands
 * starts cold. READ-ON-TAKEOVER: the first admitted cycle reads the folder before writing.
 * `none`/`unreadable` ⇒ write-behind runs. `found` and OURS ⇒ seeds the dirty check. `found`,
 * FOREIGN, content-identical ⇒ in sync. `found`, FOREIGN, DIFFERENT ⇒ the import case: the document
 * is HELD for the confirm flow (a log line and a durable `audit_log` marker) and this install
 * publishes its own settings BESIDE it; the held record stays until the hold releases on
 * CONVERGENCE or an `imported`/`replaced` answer (a decline settles routing only). `newer` ⇒ never
 * overwritten.
 */
export class OrganizerProfileSync {
  private seeded = false;
  private blockedByNewer = false;
  /** The found FOREIGN document's fingerprint — the hold. Null when no import decision is open. */
  private holdFingerprint: string | null = null;
  /**
   * WHERE EACH HELD DOCUMENT SITS — its writer's install id and Date second, by fingerprint — so the
   * write, the tidy and the hold's own reads keep and find the held record beside this install's
   * own document. Recorded wherever a hold is armed from a read.
   */
  private readonly locators = new Map<string, ProfileLocator>();
  /**
   * The OTHER hold subject: a document written by a NEWER format. Its open
   * question is "update ohmail, or dismiss and organize with what you have" — and while that is
   * unanswered the same routing hold applies, because a v(n+1) document carries decisions this
   * build cannot read but knows exist: routing a takeover from a cold store past them is the
   * TAKEOVER-RESCREEN defect with a version bump. Released through the existing `newerV`
   * resolution rows. Mutually exclusive with {@link holdFingerprint}. Distinct from
   * {@link blockedByNewer}, which is the WRITE posture and never releases on an answer — this
   * build can never overwrite fields it cannot represent, dismissed or not.
   */
  private holdNewerV: number | null = null;
  /**
   * When the hold began. Informational only (release is by the EXACT subject
   * only — the since-valve it once fed released a re-armed hold on a stale answer to the
   * document it replaced); kept because "how long has this question been open" is the first
   * thing a debugging session asks.
   */
  private holdSince: Date | null = null;
  private lastWrittenFingerprint: string | null = null;
  /**
   * THE WINDOW THE LAST WRITE PUBLISHED ({@link screeningKeyOf}), `null` while unknown. The envelope
   * is outside the fingerprint, so a dial moved with an unchanged payload is dirty only through this.
   */
  private lastWrittenScreening: string | null = null;
  /**
   * THE GAP THE LAST WRITE PUBLISHED ({@link gapKeyOf}). Only a release flush writes one
   * ({@link leavingGap}), so every other write drops a key this install left earlier.
   */
  private lastWrittenGap: string = GAP_ABSENT;
  /**
   * WHAT THE LAST WRITE STATED FOR EVERY INSTALL ({@link preferencesKeyOf}), `null` while unknown: after
   * another organizer's copy, which may state nothing of ours. Outside the fingerprint like the window,
   * so a person's press with an unchanged payload is dirty only through this, and so is the write that
   * states the store's pairs again after an organizer that does not know them rewrote the copy.
   */
  private lastWrittenPreferences: string | null = null;
  /** Set for the length of one {@link flushBeforeLeaving}: the gap this hand-back leaves. */
  private leavingGap: ProfileGap | null = null;
  /**
   * A TIDY OF `ohmail/_meta` IS OWED: the seed, a read's residue or a write's failed removal said
   * so. Cleared when a pass leaves nothing removable (in `count` mode, after each logged plan).
   * The tidy never appends, so owing one can never grow the folder.
   */
  private tidyOwed = false;
  private lastTidyAt = 0;
  /**
   * Foreign documents discovered and SURFACED (recorded durably) — the next write may supersede them.
   * A SET, not a slot: the folder can hold two distinct foreign documents at once (crash residue), and
   * a single slot would let each refusal evict the other's fingerprint, the write oscillating and never
   * landing. The asymmetry with {@link holdFingerprint} is principled: at SEED we may be a NEW organizer
   * meeting travelling configuration (held, and kept beside our own document); mid-flight we are
   * ESTABLISHED and an appearing document is a transient overlap's loser (last-incumbent-wins), and the
   * engine's `foreign` refusal guarantees we surfaced it before superseding it. A copy under our own id
   * that is not ours lands here only once the person imported or replaced it, or the store says exactly
   * what it says; until then it is held and asked about.
   */
  private seenForeignFingerprints = new Set<string>();
  /**
   * Locators of held questions released since the last tidy that removed what it planned. In
   * memory only (a ruled bound): a restart before that tidy forgets them, and the released record
   * then stays until the ordinary ten-minute rule removes it at this install's next settings change.
   */
  private released: ProfileLocator[] = [];
  /**
   * Copies an Import or a Save let go, each with the {@link tick} it was let go in: kept in the mailbox until a
   * write of a later tick's store lands, or the mailbox's newest copy says that store. In memory, like `released`.
   */
  private unpublished: Array<{ at: ProfileLocator; tick: number }> = [];
  /** Counts the store's serializations: a payload of a later tick than a stamp carries the answer behind it. */
  private tick = 0;
  /**
   * FOUND COPIES KEPT FOR THE PERSON'S ANSWER, newest first, at most {@link PROFILE_KEPT_MAX}: every copy not
   * this store's own that the seed found, and every copy it held since. One leaves only on an Import or a
   * Save of it here, once the store says what it says, or with its message; never on Not now, a newer copy
   * or its age. Read again from the folder at each seed, so a restart forgets nothing.
   */
  private kept: ProfileLocator[] = [];
  /** Seconds of copies under our id, after our row, a build that records nothing wrote: ours ({@link isOwn}); in memory. */
  private adopted = new Set<number>();
  /** The found copies read by body since the seed, by (install id, Date second). */
  private judged = new Set<string>();
  /** How much of the found copies the seed's reading has read; `null` while it has read none. */
  private foundSoFar: FoundRead["read"] | null = null;
  /** A pass after the seed kept a copy: asked about once no question is open, again after a fault. */
  private askKept = false;
  /** The held copy whose Not now already moved the question on, so it is read once, not every tick. */
  private declinedSeen: string | null = null;
  /** A detection marker that could not be written durably yet — owed, and retried next tick. */
  private markerPending: MarkerFact | null = null;
  private lastAttemptAt = 0;
  /** The list bound's figure last logged (`profile_list_bounded`), so it is said once per change. */
  private boundedSaid: Record<string, number> = {};
  /** The entries last said published as read (`profile_entries_normalized`), so they are said once per change. */
  private normalizedSaid: Record<string, number> = {};
  /** When the preflight last completed a read — the seeded never-owned re-probe's clock. */
  private lastPreflightAt = 0;
  private inFlight = false;
  /**
   * THE FAILURE THIS ATTACHMENT HAS ALREADY REPORTED, or null while nothing is wrong.
   * Both arms run on the DRAIN's cadence (~15 s on desktop) and once logged
   * `organizer_profile_write_failed` per tick, so a lasting condition logged for as long as it lasted
   * (measured 2026-09-07: `op: "list_profiles"` every 15 s). The line now says a STATE keyed by
   * `(op, errorClass)` — a different operation or class is a different fault worth saying, which keeps
   * the latch from becoming a mute button. Both are read as the logger reads them (`ProfileOp` off the
   * error, the class through {@link describeError}), so this cannot disagree with the line it suppresses.
   */
  private lastFailure: { op: ProfileOp | null; errorClass: string } | null = null;
  /**
   * HOW MANY TICKS IN A ROW HAVE FAILED, and the refusal's own name — the two halves of
   * {@link profileBlock}, which is what puts a sentence on the mailbox row.
   *
   * Kept beside {@link lastFailure} and not folded into it, because they answer different
   * questions: that one is "have I already said this", keyed by `(op, errorClass)` so a
   * DIFFERENT fault is worth a new line; this one is "how long has something been wrong",
   * which a change of fault does not reset — a folder that refuses one way and then another
   * is not a folder that recovered.
   */
  private consecutiveFailures = 0;
  private lastFailureCode: string | null = null;
  /**
   * HAS ANY TICK OF THIS ORGANIZING LIFE EVER COMPLETED. The `confirmed` rule's exception: a
   * first refusal is ordinarily a provider that was not ready, but on an attachment with no
   * working tick behind it there is no good reading for it to be a blip against, so it is
   * already the whole of what this install knows about the folder. Measured: a restart
   * reproduced the refusal at boot and the row still read Up to date.
   */
  private everSucceeded = false;
  /**
   * HOW MANY FAILURES THIS OBJECT HAS NOTED, ever. Not a metric — a NESTING GUARD.
   *
   * {@link onOrganize} calls {@link armHoldFromFolder} inside its own try, and that arm has its
   * own catch. Without this counter the outer tick would return normally after the inner arm had
   * just recorded a failure, and its `finally` would announce a recovery in the same drain that
   * reported the fault. A tick claims success only when the count it entered with is the count
   * it leaves with.
   */
  private failuresNoted = 0;
  /**
   * A WRITE-DUE TICK FAILED, or a hand-back's flush did not save, since the last write that landed: the store
   * may say more than the mailbox. Kept apart from {@link consecutiveFailures}, which any completed tick clears
   * (one that only tidies, or releases an answer, writes nothing); only a landed write clears this.
   */
  private refusedSinceLanded = false;
  /** {@link ownSince}, read once per attachment. */
  private ownSinceSecond: number | null = null;
  /** {@link recorded}: the seconds this store recorded writing, each with its newest record's time; unread. */
  private recordedSeconds: Map<number, number> | undefined = undefined;
  /** Whether this tick already re-read the record for a copy under our id it did not find there. */
  private recordReread = false;
  /** The write second of this store's current copy in the mailbox: the record {@link keepRecordAlive} renews. */
  private currentOwnSecond: number | null = null;
  /** Recorded seconds whose copy the folder no longer lists: {@link keepRecordAlive} leaves them to the age-out. */
  private recordGone = new Set<number>();
  /** What {@link recordCopy} last recorded, and when; null until this life recorded or confirmed one. */
  private copySaid: { kept: boolean; at: number } | null = null;
  constructor(private readonly deps: OrganizerProfileSyncDeps) {}

  /**
   * WHEN THIS STORE BEGAN ORGANIZING THE MAILBOX — its mailbox row's creation, in epoch seconds:
   * a copy under this install's id dated earlier is a gone store's ({@link ownCopy}). Throws when
   * the row cannot be read, so a tick writes nothing rather than guess.
   */
  private async ownSince(): Promise<number> {
    if (this.ownSinceSecond !== null) return this.ownSinceSecond;
    const { deps } = this;
    const [row] = await deps.db.select({ createdAt: mailboxes.createdAt }).from(mailboxes)
      .where(and(eq(mailboxes.id, deps.mailboxId), eq(mailboxes.accountId, deps.accountId))).limit(1);
    const ms = row === undefined ? Number.NaN : new Date(row.createdAt).getTime();
    if (!Number.isFinite(ms)) throw new Error("the organized mailbox's row could not be read");
    this.ownSinceSecond = Math.floor(ms / 1000);
    return this.ownSinceSecond;
  }

  /**
   * THE SECONDS THIS STORE RECORDED WRITING under this install's id, each with its newest record's
   * time: read once per attachment, again before each write, and once per tick before a copy under our
   * id is called a later life's ({@link isOwn}), since another attachment of this store may have recorded.
   */
  private async recorded(): Promise<Map<number, number>> {
    if (this.recordedSeconds === undefined) {
      const { deps } = this;
      this.recordedSeconds = await profileWritesRecorded(deps.db, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, installId: deps.self.installId,
      });
    }
    return this.recordedSeconds;
  }

  /** {@link ownCopy}'s record test, over what {@link recorded} last read and the copies {@link adopted}. */
  private async owns(): Promise<(second: number) => boolean> {
    const seconds = await this.recorded();
    return (second) => seconds.has(second) || this.adopted.has(second);
  }

  /**
   * VOUCH FOR A SECOND — recorded before the append it covers, or for a copy a build that records
   * nothing wrote under our id once judged ours. THROWS when the database refuses: the tick appends
   * nothing and the write is tried again on the next, so no copy of this store's is ever unrecorded.
   */
  private async vouch(...seconds: number[]): Promise<void> {
    const { deps } = this;
    const at = (deps.now ?? ((): Date => new Date()))();
    await fencedAccountWrite(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId }, async (tx) => {
      for (const second of seconds) {
        await recordProfileWrite(tx as Tx, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, installId: deps.self.installId, second, version: deps.producerVersion, at,
        });
      }
    });
    const recorded = await this.recorded();
    for (const second of seconds) recorded.set(second, at.getTime());
  }

  /**
   * THE RECORDS OF THE STORE'S COPIES OUTLIVE THE AUDIT LOG'S AGE-OUT: a copy's record is written again once its
   * newest is {@link PROFILE_RECORD_RENEW_MS} old while the copy is in the mailbox — the current copy, and any other
   * the folder still lists (a server that kept what a write replaced) — so a store whose settings do not change for a
   * year still knows its own copies, and a backup of it still tells a later life's copies apart. Only a second the
   * store recorded is renewed. Never throws: a refused renewal is tried again at the next write-due tick.
   */
  private async keepRecordAlive(io: ProfileIo, now: Date): Promise<void> {
    try {
      const seconds = await this.recorded();
      const current = this.currentOwnSecond;
      const due = (s: number): boolean => { const at = seconds.get(s); return at === undefined || now.getTime() - at >= PROFILE_RECORD_RENEW_MS; };
      // The current copy first, without a listing: a folder that will not list never costs it its record.
      if (current !== null && due(current)) await this.vouch(current);
      const others = [...seconds.keys()].filter((s) => s !== current && due(s) && !this.recordGone.has(s));
      if (others.length === 0) return;
      const listed = await listedProfileSeconds(io, this.deps.self.installId);
      for (const s of others) if (!listed.has(s)) this.recordGone.add(s);
      const renew = others.filter((s) => listed.has(s)).slice(0, PROFILE_RECORD_RENEW_MAX);
      if (renew.length > 0) await this.vouch(...renew);
    } catch {
      // The records stand until their age-out; the next write-due tick renews them.
    }
  }

  /**
   * A DOCUMENT THIS STORE WROTE: under this install's id, not before its mailbox row, and at a second
   * this store recorded writing, or written by a build that records nothing (a rollback's, recorded
   * now so the folder's other readings agree). A copy a recording build wrote under our id that this
   * store has no record of is a later life's after a restore: found settings, whatever the store holds
   * or decides since.
   */
  private async isOwn(read: { installId: string | null; doc: OrganizerProfileDoc }): Promise<boolean> {
    const second = Math.floor(Date.parse(read.doc.updatedAt) / 1000);
    if (!ownCopy(read.installId, second, this.deps.self.installId, await this.ownSince())) return false;
    if ((await this.recorded()).has(second)) return true;
    if (!this.recordReread) {
      this.recordReread = true;
      this.recordedSeconds = undefined;
      if ((await this.recorded()).has(second)) return true;
    }
    if (!writtenByABuildThatRecordsNothing(read.doc.producer?.version)) return false;
    await this.vouch(second);
    return true;
  }

  private noteLocator(installId: string | null, doc: OrganizerProfileDoc): void {
    const at = profileLocatorOf(installId, doc);
    if (at !== null) this.locators.set(at.fingerprint, at);
  }

  /** The held record's locator while a found question stands; `undefined` otherwise. */
  private retained(): ProfileLocator | undefined {
    return this.holdFingerprint === null ? undefined : this.locators.get(this.holdFingerprint);
  }

  /** Keep a found copy for the person's answer, newest first, at most {@link PROFILE_KEPT_MAX}. */
  private keep(at: ProfileLocator | undefined): void {
    if (at === undefined) return;
    this.kept = [at, ...this.kept.filter((k) => !sameLocator(k, at))].sort((a, b) => b.second - a.second).slice(0, PROFILE_KEPT_MAX);
  }

  /** A kept copy an Import or a Save answered here, or the store now says: it goes beside ours, whatever its age. */
  private letGo(at: ProfileLocator): void {
    this.kept = this.kept.filter((k) => !sameLocator(k, at));
    this.released = [...this.released.filter((k) => !sameLocator(k, at)).slice(-(PROFILE_KEPT_MAX - 1)), at];
    // The first stamp stands: the answer was on record then.
    if (!this.unpublished.some((u) => sameLocator(u.at, at))) this.unpublished = [...this.unpublished, { at, tick: this.tick }];
    this.tidyOwed = true;
    this.lastTidyAt = 0;
  }

  /** The let-go copies the write and the tidy keep until the answer is in the mailbox. */
  private stillUnpublished(): ProfileLocator[] {
    return this.unpublished.map((u) => u.at);
  }

  /**
   * THIS TICK'S STORE IS IN THE MAILBOX: a copy let go before it may go now, under `released`, on the next pass.
   */
  private answersPublished(): void {
    const due = this.unpublished.filter((u) => u.tick < this.tick);
    if (due.length === 0) return;
    this.unpublished = this.unpublished.filter((u) => u.tick >= this.tick);
    for (const { at } of due) this.released = [...this.released.filter((k) => !sameLocator(k, at)), at];
    this.tidyOwed = true;
    this.lastTidyAt = 0;
  }

  /**
   * The kept copies a write publishes beside: another install's, and one under our id answered Not now here. An
   * unanswered one under our id keeps the write's own rule.
   */
  private async keptElsewhere(): Promise<ProfileLocator[]> {
    const { deps } = this;
    const out: ProfileLocator[] = [];
    for (const k of this.kept) {
      if (k.installId !== deps.self.installId || (k.fingerprint !== this.holdFingerprint && await profileImportResolutionExists(deps.db, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: k.fingerprint,
      }))) out.push(k);
    }
    return out;
  }

  /**
   * A WRITE WAITS FOR THE PERSON'S ANSWER: the held copy is under our id, unanswered (Not now is an answer), and
   * at least as new as our current copy and every other kept one, so readers read it.
   */
  private async writeWaitsForAnswer(keep: ProfileLocator | undefined): Promise<boolean> {
    const { deps } = this;
    if (keep === undefined || keep.installId !== deps.self.installId) return false;
    if (await profileImportResolutionExists(deps.db, {
      accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: keep.fingerprint,
    })) return false;
    return keep.second >= Math.max(this.currentOwnSecond ?? Number.NEGATIVE_INFINITY,
      ...this.kept.filter((k) => !sameLocator(k, keep)).map((k) => k.second));
  }

  /**
   * WHAT A STOP AND REMOVE WOULD LOSE: `answer` while the store's decisions wait for the settings question,
   * `newer` while a newer ohmail's copy stands, `none` when the store has nothing the mailbox does not say or
   * nothing stands in the next write's way, `null` when this attachment cannot tell: it has armed nothing yet (a
   * restart, a reader) and no question is on record, or a write failed (or a hand-back's flush did not save)
   * since the last write that landed. Before a write is tried the mailbox's refusal is unknown, so the removal
   * reads this again after its hand-back, `leaving`: then nothing stands in for the comparison, since a write
   * that was never tried (no connection, a mailbox already handed back) refused nothing, and `none` means the
   * store says no more than the last copy written, its Screener window included. A window no write of ours
   * published (a copy adopted at the seed states none of ours; an empty store says its window alone) is known
   * only while its dial and scope are the defaults: the baseline is the organizer's own consent instant, which
   * every organizer stamps anew and none takes from the mailbox. Never reads the mailbox. Throws when the store
   * cannot be read.
   */
  async settingsLeftOnlyHere(opts: { leaving?: boolean } = {}): Promise<"answer" | "newer" | "none" | null> {
    const { deps } = this;
    let risk: "answer" | "newer" | null = await this.writeWaitsForAnswer(this.retained()) ? "answer"
      : this.holdNewerV !== null || this.blockedByNewer ? "newer" : null;
    const cold = risk === null && !this.seeded && this.retained() === undefined;
    if (cold) risk = await this.questionOnRecord();
    const refused = this.refusedSinceLanded || this.consecutiveFailures > 0 || this.lastFailure !== null
      || UNKEPT.has(JSON.stringify([deps.self.installId, deps.mailboxId]));
    if (risk === null && !cold && !refused && opts.leaving !== true) return "none";
    const { payload, screening } = await serializeOrganizerProfileCounted(deps.db, deps.accountId, deps.mailboxId);
    // The window travels outside the fingerprint; a write that published one says which.
    const unset = screening.dormancyDays === DEFAULT_DORMANCY_DAYS && screening.scope === "window";
    const written = this.lastWrittenFingerprint === null ? isEmptyProfilePayload(payload) && unset
      : profileFingerprint(payload) === this.lastWrittenFingerprint
        && (this.lastWrittenScreening === null ? unset : screeningKeyOf(screening) === this.lastWrittenScreening);
    return written ? "none" : risk;
  }

  /**
   * A HAND-BACK OWED THIS INSTALL'S LAST WRITE AND NO CONNECTION COULD RUN IT: not saved, and that stands for
   * {@link settingsLeftOnlyHere} until a write lands, as a flush's own `not_saved` does.
   */
  flushNotRun(): SettingsLeft {
    this.refusedSinceLanded = true;
    return "not_saved";
  }

  /** The durable marker's open question for an attachment that armed none: same-id `answer`, or `newer`. */
  private async questionOnRecord(): Promise<"answer" | "newer" | null> {
    const { deps } = this;
    const at = { accountId: deps.accountId, mailboxId: deps.mailboxId };
    const m = await latestProfileFoundMarker(deps.db, deps.accountId, deps.mailboxId);
    if (m?.state === "found" && m.heldForImport && m.installId === deps.self.installId && m.fingerprint !== null) {
      return await profileImportResolutionExists(deps.db, { ...at, fingerprint: m.fingerprint }) ? null : "answer";
    }
    if (m?.state === "newer" && m.v !== undefined) {
      return await profileImportResolutionExists(deps.db, { ...at, newerV: m.v }) ? null : "newer";
    }
    return null;
  }

  /**
   * Does the last write state what the store states ({@link preferencesKeyOf})? A store that states
   * nothing owes no write on this account, whatever the last copy said.
   */
  private preferencesWritten(key: string): boolean {
    return key === PREFERENCES_ABSENT || key === this.lastWrittenPreferences;
  }

  /** The mailbox's newest copy says what the store says: a kept copy the store also says carries nothing more. */
  private published(local: OrganizerProfilePayload): boolean {
    return this.lastWrittenFingerprint !== null && this.lastWrittenFingerprint === profileFingerprint(local);
  }

  /** {@link FoundRead} for the tidy and the write: the kept copies and the held one. Absent while none was read. */
  private found(): FoundRead | undefined {
    if (this.foundSoFar === null) return undefined;
    const held = this.retained();
    return { read: this.foundSoFar, kept: held === undefined ? [...this.kept] : [...this.kept, held] };
  }

  /**
   * THE FOUND COPIES, {@link PROFILE_FOUND_READ_MAX} a pass, newest first: from the top at the seed (`reset`), then a
   * pass before each tidy until all are read. Ours are {@link adopted}, an answered one goes, one the store says asks
   * nothing, the rest are kept (at most {@link PROFILE_KEPT_MAX}); one a later pass keeps owes a question
   * ({@link askKept}). A batch counts as read only once every copy in it was handled, so a pass that faults is read again.
   */
  private async discoverKept(io: ProfileIo, local: OrganizerProfilePayload, reset: boolean): Promise<void> {
    const { deps } = this;
    const ownSince = await this.ownSince();
    // The record as it stands now: another attachment of this store may have written since this one read it.
    this.recordedSeconds = undefined;
    const recorded = await this.recorded();
    const found = await readFoundCopies(io, {
      installId: deps.self.installId, ownSince, max: PROFILE_FOUND_READ_MAX,
      // The seed reads every copy again, whatever this life judged before.
      owns: reset ? (second) => recorded.has(second) : await this.owns(),
      ...(reset ? {} : { skip: (installId: string, second: number | null) => this.judged.has(JSON.stringify([installId, second])) }),
    });
    if (found.state !== "read") return;
    if (reset) {
      this.kept = [];
      this.judged = new Set();
      this.adopted = new Set();
      this.foundSoFar = null;
    }
    for (const c of found.copies) {
      // A copy under our id a build that records nothing wrote is ours (`isOwn`), judged here without recording it.
      if (c.installId === deps.self.installId && c.locator.second >= ownSince && writtenByABuildThatRecordsNothing(c.doc.producer?.version)) {
        this.adopted.add(c.locator.second);
        continue;
      }
      if (await profileImportWriteReleased(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: c.locator.fingerprint })) {
        this.letGo(c.locator);
        continue;
      }
      // One the store already says asks nothing: the store's next write says it too.
      if (localSaysWhatTheDocumentSays(local, c.doc) || onlyAWindow(c.installId, c.doc, deps.self.installId)) continue;
      this.noteLocator(c.installId, c.doc);
      const fresh = !reset && !this.kept.some((k) => sameLocator(k, c.locator));
      this.keep(c.locator);
      if (fresh && this.kept.some((k) => sameLocator(k, c.locator))) this.askKept = true;
    }
    // Only now: after a fault above the batch stays unread, so nothing goes by age and the next pass reads it again.
    for (const [installId, second] of found.examined) this.judged.add(JSON.stringify([installId, second]));
    this.foundSoFar = found.more ? "partly" : "all";
    if (found.more) this.tidyOwed = true;
  }

  /**
   * Kept copies an Import or a Save answered here since go beside ours; so does one the store says, once the
   * mailbox's newest copy says it too. The held one keeps its own release.
   */
  private async refreshKept(local: OrganizerProfilePayload): Promise<void> {
    const { deps } = this;
    const published = this.published(local);
    for (const at of [...this.kept]) {
      if (at.fingerprint === this.holdFingerprint) continue;
      if ((published && localSaysWhatAFingerprintSays(local, at.fingerprint)) || await profileImportWriteReleased(deps.db, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: at.fingerprint,
      })) this.letGo(at);
    }
  }

  /**
   * THE NEXT QUESTION AMONG THE KEPT COPIES: the newest still in the folder with no answer here, else the newest
   * answered Not now, held so it stays importable. `null` when none is left.
   */
  private async nextKept(
    io: ProfileIo, local: OrganizerProfilePayload,
  ): Promise<{ kind: "found"; fingerprint: string; doc: OrganizerProfileDoc; installId: string | null } | null> {
    const { deps } = this;
    // The answers first (indexed reads), the folder only for the copy that is returned.
    const open: ProfileLocator[] = [];
    const declined: ProfileLocator[] = [];
    for (const at of [...this.kept]) {
      const subject = { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: at.fingerprint };
      if (await profileImportWriteReleased(deps.db, subject)) this.letGo(at);
      else (await profileImportResolutionExists(deps.db, subject) ? declined : open).push(at);
    }
    for (const at of [...open, ...declined]) {
      const read = await readOrganizerProfile(io, { retain: at });
      if (read.state !== "found" || read.installId !== at.installId || profileCopyKey(read.doc, read.installId) !== at.fingerprint) {
        this.kept = this.kept.filter((k) => !sameLocator(k, at));
        continue;
      }
      // What the store already says is no question; it goes once the mailbox's newest copy says it too.
      if (localSaysWhatTheDocumentSays(local, read.doc) || onlyAWindow(read.installId, read.doc, deps.self.installId)) {
        if (this.published(local)) this.letGo(at);
        continue;
      }
      return { kind: "found", fingerprint: at.fingerprint, doc: read.doc, installId: read.installId };
    }
    return null;
  }

  /**
   * THE FOLDER'S QUESTION: the newest document another install wrote, where there is one. This
   * install's own document is published beside a held one and is newer, so a plain newest read
   * took it for the question — a release re-derived onto nothing, a rehold lapsed a live question.
   */
  private async readQuestion(io: ProfileIo): Promise<ProfileReadResult> {
    const opts = { foreignTo: this.deps.self.installId, ownSince: await this.ownSince(), owns: await this.owns() };
    const read = await readOrganizerProfile(io, opts);
    /* A copy under this install's own id never displaces the held question (a clock set back dates
       this store's own copies before its row); another install's newer document still does, unless it is
       a kept copy the person answered here (Not now): the question has moved on from it. */
    const retain = this.retained();
    if (retain === undefined || read.state !== "found" || profileCopyKey(read.doc, read.installId) === retain.fingerprint) return read;
    const fp = profileCopyKey(read.doc, read.installId);
    if (read.installId !== this.deps.self.installId && !(this.kept.some((k) => k.fingerprint === fp)
      && await profileImportResolutionExists(this.deps.db, { accountId: this.deps.accountId, mailboxId: this.deps.mailboxId, fingerprint: fp }))) return read;
    return readOrganizerProfile(io, { ...opts, retain });
  }

  /** The held record while it stands (its locator), the newest document otherwise. */
  private async readRetained(io: ProfileIo): Promise<ProfileReadResult> {
    const retain = this.retained();
    return readOrganizerProfile(io, { ownSince: await this.ownSince(), owns: await this.owns(), ...(retain === undefined ? {} : { retain }) });
  }

  /**
   * A QUESTION THIS INSTALL WAS ALREADY ASKING, from the durable marker: after a restart this
   * install's own document is the folder's newest and the held one sits beside it. The marker
   * names it (writer and write stamp); it still asks while it is there, differs from local and its
   * write is not released. Read by locator; `null` otherwise.
   */
  private async markerQuestion(
    io: ProfileIo, local: OrganizerProfilePayload,
  ): Promise<{ doc: OrganizerProfileDoc; installId: string; fingerprint: string } | null> {
    const { deps } = this;
    const m = await latestProfileFoundMarker(deps.db, deps.accountId, deps.mailboxId);
    if (m?.state !== "found" || !m.heldForImport || m.fingerprint === null) return null;
    if (typeof m.installId !== "string" || typeof m.updatedAt !== "string") return null;
    const at = Date.parse(m.updatedAt);
    if (!Number.isFinite(at)) return null;
    // A question about a copy under this install's id asks only when a gone store or a later life wrote it.
    if (ownCopy(m.installId, Math.floor(at / 1000), deps.self.installId, await this.ownSince(), await this.owns())) return null;
    if (await profileImportWriteReleased(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: m.fingerprint })) return null;
    const read = await readOrganizerProfile(io, { retain: { installId: m.installId, second: Math.floor(at / 1000), fingerprint: m.fingerprint } });
    if (read.state !== "found" || read.installId !== m.installId || !namesProfileCopy(m.fingerprint, read.doc, read.installId)) return null;
    if (localSaysWhatTheDocumentSays(local, read.doc) || onlyAWindow(read.installId, read.doc, deps.self.installId)) return null;
    return { doc: read.doc, installId: m.installId, fingerprint: profileCopyKey(read.doc, read.installId) };
  }

  /**
   * REPORT A FAILURE, ONCE PER STATE — the one place either arm records one.
   *
   * THE THROWN VALUE IS PASSED WHOLE. It used to be wrapped in an `Error` when it was a
   * primitive, under the claim that this made a thrown string's text survive; measured on the
   * emitted line, it did the opposite — the logger discards an `Error`'s message, so the wrap
   * cost the text AND the `String` class that at least said what shape had been thrown. The
   * logger derives a thrown primitive's text itself (`errorText`), and it can only do that if it
   * is handed the primitive.
   */
  /** {@link listBoundLines}, logged; the figure is kept so the next tick says only a change. */
  private sayBounded(
    leftOut: Record<string, number>, payload: object, mailboxId: string,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): void {
    for (const line of listBoundLines(this.boundedSaid, leftOut, payload)) {
      log("profile_list_bounded", { mailboxId, ...line });
    }
    this.boundedSaid = { ...leftOut };
  }

  /** {@link normalizedLine}, logged; the figures are kept so the next tick says only a change. */
  private sayNormalized(
    normalized: Record<string, number>, mailboxId: string,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): void {
    const line = normalizedLine(this.normalizedSaid, normalized);
    if (line !== null) log("profile_entries_normalized", { mailboxId, ...line });
    this.normalizedSaid = { ...normalized };
  }

  private noteFailure(
    err: unknown,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): void {
    const { deps } = this;
    const op = err instanceof ProfileUnavailableError ? err.op : null;
    const errorClass = describeError(err).errorClass;
    const previous = this.lastFailure;
    this.lastFailure = { op, errorClass };
    /* The row's half. Counted here rather than at the catch so a failure recorded by the NESTED
       preflight arm counts exactly like one from the tick — both are ticks that did not maintain
       the document, which is the only thing the sentence claims. */
    this.consecutiveFailures += 1;
    this.lastFailureCode = describeError(err).errorCode;
    this.failuresNoted += 1;
    if (previous !== null && previous.op === op && previous.errorClass === errorClass) return;
    log("organizer_profile_write_failed", {
      mailboxId: deps.mailboxId, accountId: deps.accountId,
      ...(op === null ? {} : { op }),
      err,
    });
  }

  /**
   * A TICK COMPLETED WITHOUT FAILING, so a standing failure is over — said exactly once. A latch with
   * no recovery line would leave a reader unable to tell a standing fault from an ended one.
   * CALLED FROM THE TICK, NEVER THE PREFLIGHT: {@link armHoldFromFolder} is a narrow READ beside the
   * tick — its success proves the folder can be listed, not that the profile is being maintained (a
   * mailbox whose `ohmail/_meta` reads fine but whose CREATE is refused fails only in the write path).
   * If the preflight announced recovery, every drain would print recovery then failure for ever; so
   * the preflight only NOTES failures into the shared latch and the tick alone says the condition ended.
   */
  private noteTickSucceeded(
    log: (event: string, detail: Record<string, unknown>) => void,
  ): void {
    const { deps } = this;
    const previous = this.lastFailure;
    /* THE ROW'S HALF IS CLEARED FIRST AND UNCONDITIONALLY, above the `previous === null` return.
       A tick completed, so this attachment HAS a working reading of the folder — true whether or
       not a failure was standing, and it is what licenses holding the next single refusal silent.
       Under the return it would never be set on a healthy first tick. */
    this.consecutiveFailures = 0;
    this.lastFailureCode = null;
    this.everSucceeded = true;
    if (previous === null) return;
    this.lastFailure = null;
    log("organizer_profile_recovered", {
      mailboxId: deps.mailboxId, accountId: deps.accountId,
      ...(previous.op === null ? {} : { op: previous.op }),
      reason: "the portable settings document was read and maintained again after a failure " +
        "that had been reported once and then held silent; the line exists so a reader can tell " +
        "a standing fault from one that is over",
    });
  }

  /**
   * WHAT THE MAILBOX ROW SHOULD SAY ABOUT THIS MAILBOX'S SETTINGS — `null` while they are being
   * maintained, the refusal's own name when they are not. The latch above ends a repeating log
   * line; this ends the SILENCE, which is the half a person feels: measured at the 0.18.0 rc as
   * `profile_gap_too_deep` on every drain, reproduced at boot, with the row reading Up to date
   * and eight messages in INBOX. Nobody reads a desktop log.
   * TWO CONSECUTIVE, or ONE where nothing has ever worked — the `confirmed` rule the credential
   * block states, with {@link everSucceeded}'s exception. Derived, never stored: the counter IS
   * the state, and a second record would be a second clock.
   */
  profileBlock(): { code: string | null; confirmed: boolean } | null {
    if (this.consecutiveFailures === 0) return null;
    if (this.consecutiveFailures < 2 && this.everSucceeded) return null;
    return { code: this.lastFailureCode, confirmed: true };
  }

  /**
   * FORGET EVERYTHING THIS PROCESS BELIEVED ABOUT OWNING THIS MAILBOX'S DOCUMENT.
   * Called when the lease demotes this install to a reader; it exists because mail 0083 made the
   * runtime OUTLIVE the role (kept and re-promoted in place), so without this the second organizing
   * life holds the first's beliefs. Two are actively wrong after a handover: `seeded` +
   * `lastWrittenFingerprint` make {@link armHoldFromFolder} return at its second guard (the promotion
   * probes nothing), and `lastWrittenFingerprint` makes the evaluator treat the OTHER organizer's
   * document as mid-flight residue and supersede it instead of offering it for import.
   * `seenForeignFingerprints` goes too; the durable marker rows are untouched. Nothing here writes.
   */
  forgetOrganizerLife(): void {
    this.seeded = false;
    this.lastWrittenFingerprint = null;
    this.tidyOwed = false;
    this.lastTidyAt = 0;
    this.seenForeignFingerprints = new Set<string>();
    this.released = [];
    this.unpublished = [];
    this.kept = [];
    this.adopted = new Set();
    this.judged = new Set();
    this.foundSoFar = null;
    this.askKept = false;
    this.recordGone = new Set();
    this.declinedSeen = null;
    this.holdFingerprint = null;
    this.holdNewerV = null;
    this.holdSince = null;
    this.blockedByNewer = false;
    this.evalCache = null;
    this.lastPreflightAt = 0;
    this.lastHoldAnswer = undefined;
    this.everEvaluated = false;
    this.lastEvalFaulted = false;
    this.lastEvalGarbled = false;
    /* THE LATCH GOES WITH THE LIFE. A demotion ends the role this failure was reported under,
       and a re-promotion is a new organizing life that has said nothing yet — carrying the latch
       across would let a standing fault go unannounced for the whole of it. */
    this.lastFailure = null;
    /* AND SO DOES THE ROW'S SENTENCE, for the same reason read from the other end: a reader is
       not maintaining this document at all, so a fault carried over from the organizing life
       that just ended would be a sentence about work nobody is doing. `everSucceeded` goes with
       them — the new life has no working tick behind it either. */
    this.consecutiveFailures = 0;
    this.lastFailureCode = null;
    this.everSucceeded = false;
    this.copySaid = null;
    this.lastWrittenGap = GAP_ABSENT;
    this.lastWrittenPreferences = null;
    this.leavingGap = null;
  }

  /**
   * Whether this process holds a found document open for the person's answer — the
   * `holdFingerprint` machinery in {@link onOrganize}. Routing reads {@link importHoldNow} instead,
   * which evaluates the question and carries the document's gate view.
   */
  importDecisionOpen(): boolean {
    return this.holdFingerprint !== null || this.holdNewerV !== null;
  }

  /**
   * The previous {@link importHoldNow} answer — served when an evaluation faults, so one bad read
   * costs one stale-answer cycle instead of a flip.
   */
  private lastHoldAnswer: ImportHold | undefined = undefined;
  /** Whether {@link importHoldNow} has ever completed an evaluation — see its catch. */
  private everEvaluated = false;
  /** Whether the last evaluation threw, and whether the last one that did not read a garbled document. */
  private lastEvalFaulted = false;
  private lastEvalGarbled = false;
  /**
   * The folder verdict the evaluator last read, and when — see the cost note on the evaluator. A
   * found document keeps its gate view beside the fingerprint (`null`: too large to import, so no
   * hold); the durable marker stays counts-only.
   */
  private evalCache: {
    at: number;
    verdict:
      | { kind: "closed"; garbled?: true }
      | { kind: "found"; fingerprint: string; view: ProfileGateView | null }
      | { kind: "newer"; v: number };
  } | null = null;

  /**
   * "WHAT DOES ROUTING HOLD FOR AN OPEN IMPORT QUESTION?" — EVALUATED, never choreographed: the truth
   * lives in the folder, the account store and the resolutions table, which move independently.
   * Found, foreign, never owned by us, ≠ local store, unanswered, importable → `document` with the
   * document's gate view; newer format, undismissed → `unreadable`; else closed (`undefined`). The
   * folder verdict is cached ({@link EVAL_TAKEOVER_TTL_MS} unseeded, the flush interval seeded); the
   * DB side is read every call. NEVER THROWS: the previous answer, or `unreadable` for an armed hold
   * before the first evaluation (round 17).
   */
  async importHoldNow(): Promise<ImportHold | undefined> {
    const { adapter } = this.deps;
    if (!hasProfileIo(adapter) || adapter.organizerFoldersNeedCheck?.()) return undefined;
    try {
      return (await this.evaluateHold(false)).hold;
    } catch {
      this.lastEvalFaulted = true;
      // Before the FIRST successful evaluation, a KNOWN armed hold outranks the (never
      // computed) answer (round 17): the preflight may have armed the write-side hold before
      // this evaluation's own reads ever succeeded, and answering "closed" from a blank
      // fallback while a question is provably open is the takeover re-screen again. Once an
      // evaluation HAS succeeded, its answer is fresher than the write-side hold — which
      // releases on its own debounced cadence and may lag a dismissal by a flush interval.
      if (!this.everEvaluated) {
        return this.holdFingerprint !== null || this.holdNewerV !== null ? { kind: "unreadable" } : this.lastHoldAnswer;
      }
      return this.lastHoldAnswer;
    }
  }

  /**
   * THE AGREE SWEEP'S CLEARANCE: a one-time bulk move fails CLOSED. One FRESH evaluation, the one
   * {@link importHoldNow} runs, and `clear` only when the folder read cleanly with no question
   * open; a read fault, a garbled settings document or an adapter that cannot reach the folder is
   * `unread`, and the letters stay for the Screener's offer. Never throws.
   */
  async sweepClearance(): Promise<SweepClearance> {
    if (!hasProfileIo(this.deps.adapter)) return { kind: "unread", why: "no_folder" };
    try {
      const r = await this.evaluateHold(true);
      if (r.garbled) return { kind: "unread", why: "garbled" };
      return r.hold === undefined ? { kind: "clear" } : { kind: "held" };
    } catch {
      this.lastEvalFaulted = true;
      return { kind: "unread", why: "read_fault" };
    }
  }

  /**
   * THE GAP PASS'S CLEARANCE: what the last evaluation found, with no IO, so a pass that may not
   * open IMAP can be handed it as data. `clear` only after an evaluation that read cleanly with no
   * question open; before any evaluation, after a fault or over a garbled document it is not.
   * Never throws.
   */
  gapClearance(): SweepClearance {
    if (!hasProfileIo(this.deps.adapter)) return { kind: "unread", why: "no_folder" };
    const armed = this.holdFingerprint !== null || this.holdNewerV !== null;
    if (!this.everEvaluated) return armed ? { kind: "held" } : { kind: "unread", why: "read_fault" };
    if (this.lastEvalFaulted) return { kind: "unread", why: "read_fault" };
    // evaluateHold's own staleness rule: a closed verdict cached before a hold was armed is stale.
    if (armed && this.evalCache?.verdict.kind === "closed") return { kind: "held" };
    if (this.lastEvalGarbled) return { kind: "unread", why: "garbled" };
    return this.lastHoldAnswer === undefined ? { kind: "clear" } : { kind: "held" };
  }

  /**
   * One evaluation of the folder's question, shared by {@link importHoldNow} and
   * {@link sweepClearance}; it THROWS on a fault. `fresh` re-reads the folder whatever the cache
   * holds; `garbled` says the verdict read only corrupt settings messages.
   */
  private async evaluateHold(fresh: boolean): Promise<{ hold: ImportHold | undefined; garbled: boolean }> {
    const { deps } = this;
    if (!hasProfileIo(deps.adapter)) return { hold: undefined, garbled: false };
    {
      const now = (deps.now ?? ((): Date => new Date()))().getTime();
      // A CLOSED verdict cached before a hold was armed is stale by construction (round 19):
      // the seed or the preflight read the folder more recently than this cache did. One
      // comparison, no site enumeration — whoever arms, the next evaluation re-reads.
      if (this.evalCache?.verdict.kind === "closed"
        && (this.holdFingerprint !== null || this.holdNewerV !== null)) {
        this.evalCache = null;
      }
      const ttl = this.seeded
        ? (deps.flushIntervalMs ?? DEFAULT_PROFILE_FLUSH_INTERVAL_MS)
        : Math.min(EVAL_TAKEOVER_TTL_MS, deps.flushIntervalMs ?? EVAL_TAKEOVER_TTL_MS);
      if (fresh || this.evalCache === null || now - this.evalCache.at >= ttl) {
        const read: ProfileReadResult = await this.readQuestion(deps.adapter.profileIo({ installId: deps.self.installId, mailboxId: deps.mailboxId }));
        // A fresh read that shows the newer-format document GONE drops the write wall its
        // presence raised (round 18): the wall's referent vanished, and holding it would keep
        // the write-behind — and the held-marker surfacing a replacement document needs — off
        // for the life of the attachment.
        if (read.state !== "newer" && this.blockedByNewer) this.blockedByNewer = false;
        let verdict: NonNullable<OrganizerProfileSync["evalCache"]>["verdict"] = read.state === "unreadable"
          ? { kind: "closed", garbled: true } : { kind: "closed" };
        if (read.state === "newer") {
          verdict = { kind: "newer", v: read.v };
        } else if (read.state === "found" && !(await this.isOwn(read))) {
          // An ESTABLISHED incumbent does not hold on mid-flight residue (round 16): once this
          // organizer OWNS a document (`lastWrittenFingerprint` — its own write, an own/in-sync
          // seed, or a convergence release), a differing foreign document is the overlap's
          // loser writing late — surfaced and superseded, never held.
          const fp = profileCopyKey(read.doc, read.installId);
          // …and neither does one this organizer has already SURFACED for supersede
          // (`seenForeignFingerprints` — the verify pass reopens the dirty check by clearing
          // `lastWrittenFingerprint`, so ownership alone cannot tell "never owned" from
          // "mid-supersede"): holding it would freeze the heal it is queued for.
          /* …EXCEPT THE QUESTION THIS ORGANIZER HOLDS, which its own document published beside it
             does not answer: the held record stays a question until the person answers it. */
          const asked = fp === this.holdFingerprint;
          if (!onlyAWindow(read.installId, read.doc, deps.self.installId) && (asked
            || (!(this.lastWrittenFingerprint !== null && payloadFingerprintOf(fp) !== this.lastWrittenFingerprint) && !this.seenForeignFingerprints.has(fp)))) {
            // An oversized document is no hold: Import refuses it, so it is not an answer to one.
            const view = oversizedProfileList(read.doc) === null ? profileGateView(read.doc) : null;
            verdict = { kind: "found", fingerprint: fp, view };
          }
        }
        this.evalCache = { at: now, verdict };
      }
      const v = this.evalCache.verdict;
      let hold: ImportHold | undefined;
      if (v.kind === "newer") {
        if (!(await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: v.v,
        }))) hold = { kind: "unreadable" };
      } else if (v.kind === "found" && v.view !== null
        && (this.lastWrittenFingerprint === null || v.fingerprint === this.holdFingerprint)
        && !this.seenForeignFingerprints.has(v.fingerprint)) {
        /* OWNERSHIP IS ASKED AT EVERY EVALUATION: the verdict can predate the seed that made the
           document this install's (`found_in_sync`), and a document this organizer owns — its own
           write, an in-sync seed, a convergence — is never an import question, whatever local says. */
        const local = await serializeOrganizerProfile(deps.db, deps.accountId, deps.mailboxId);
        if (!localSaysWhatAFingerprintSays(local, v.fingerprint) && !(await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: v.fingerprint,
        }))) hold = { kind: "document", knownSenders: v.view.knownSenders, rules: v.view.rules };
      }
      this.lastHoldAnswer = hold;
      this.everEvaluated = true;
      const garbled = v.kind === "closed" && v.garbled === true;
      this.lastEvalFaulted = false;
      this.lastEvalGarbled = garbled;
      return { hold, garbled };
    }
  }

  /**
   * ARM THE HOLD BEFORE THE FIRST ORGANIZE — called from `attach()`, before any routing cycle.
   * The seed inside {@link onOrganize} discovers a travelling document too, but runs at the END of a
   * completed cycle, so the first takeover cycles moved screened-in history into the Screener while the
   * answering document was one FETCH away. This is the narrow read-only slice the ROUTING needs early:
   * read the folder, and on a foreign/different/unanswered document arm the hold and write the durable
   * marker the confirm surface reads. Nothing is written to the mailbox, `seeded` stays false (the full
   * seed still runs on the first tick), and none/unreadable/newer/ours/in-sync are left for the seed.
   * Never throws: a failure leaves the hold UNARMED and logged (ordinary routing for at most one cycle).
   */
  async armHoldFromFolder(): Promise<void> {
    const { deps } = this;
    const log = deps.log ?? ((): void => undefined);
    if (!hasProfileIo(deps.adapter)) return;
    // NO completed-read memo here, deliberately (an earlier one was removed): the organizer
    // lease permits a ONE-CYCLE overlap, so the outgoing organizer's last admitted cycle can
    // append the travelling document AFTER an early preflight honestly read `none` — and a
    // memoized "nothing there" would hide it for the sidecar's whole first drain. Until the
    // seed runs, every call re-probes: one folder read per pre-seed cycle, dying at the seed —
    // EXCEPT for a seeded organizer that has never OWNED this mailbox's document (round 18):
    // for that one, the write path is unreachable while its store is empty and the seed is
    // spent, so this preflight is the only writer of the held marker an open question needs to
    // be ANSWERABLE. Its caller there runs at the flush cadence (`onOrganize`'s empty-store
    // return), never per cycle.
    if (this.holdFingerprint !== null || this.holdNewerV !== null) return;
    if (this.seeded && this.lastWrittenFingerprint !== null) return;
    // The seeded never-owned re-probe runs at the FLUSH cadence (round 19): the sidecar enters
    // a drain every poll (seconds), and an empty-store install would otherwise re-download an
    // answered document four times a minute for ever. Pre-seed stays per-call — that window is
    // the first drain, and the probe dies at the seed.
    if (this.seeded) {
      const nowMs = (deps.now ?? ((): Date => new Date()))().getTime();
      if (nowMs - this.lastPreflightAt < (deps.flushIntervalMs ?? DEFAULT_PROFILE_FLUSH_INTERVAL_MS)) return;
      this.lastPreflightAt = nowMs;
    }
    try {
      const io = deps.adapter.profileIo({ installId: deps.self.installId, mailboxId: deps.mailboxId });
      const read: ProfileReadResult = await readOrganizerProfile(io, { ownSince: await this.ownSince(), owns: await this.owns() });
      // A NEWER format's document is an open question too — "update ohmail, or organize with
      // what you have" — and until it is answered (the `newerV` resolution the dismiss writes),
      // routing a takeover past decisions this build cannot read is the same defect (round 2).
      if (read.state === "newer") {
        if (await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: read.v,
        })) return;
        this.holdNewerV = read.v;
        this.holdSince = (deps.now ?? ((): Date => new Date()))();
        log("organizer_profile_detected", {
          mailboxId: deps.mailboxId, accountId: deps.accountId, state: "newer",
        });
        await this.writeMarker({ state: "newer", v: read.v }, log);
        return;
      }
      if (read.state !== "found") { await this.lapseStaleMarker(read, null, log); return; }
      const fp = profileCopyKey(read.doc, read.installId);
      const ours = await this.isOwn(read);
      if (read.installId === deps.self.installId) {
        // Our own document is the newest; a question this install was asking may sit beside it.
        // A copy the marker does not name is ours even when a clock set back dated it before our row.
        const asked = await this.markerQuestion(io, await serializeOrganizerProfile(deps.db, deps.accountId, deps.mailboxId));
        if (asked !== null && asked.fingerprint !== fp) {
          this.noteLocator(asked.installId, asked.doc);
          this.holdFingerprint = asked.fingerprint;
          this.holdSince = (deps.now ?? ((): Date => new Date()))();
          log("organizer_profile_detected", { mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found" });
          return;
        }
        if (ours) {
          await this.lapseStaleMarker(read, null, log);
          return;
        }
      }
      // A document already SURFACED for supersede is the incumbent's to replace, not a question
      // — the verify pass reopens the dirty check by clearing `lastWrittenFingerprint`, so
      // ownership alone cannot tell "never owned" from "mid-supersede".
      if (this.seenForeignFingerprints.has(fp)) return;
      const payload = await serializeOrganizerProfile(deps.db, deps.accountId, deps.mailboxId);
      if (localSaysWhatTheDocumentSays(payload, read.doc) || onlyAWindow(read.installId, read.doc, deps.self.installId)) {
        await this.lapseStaleMarker(read, payload, log);
        return;
      }
      // Already answered (an earlier hold on this same document, resolved by import or decline):
      // a re-attach must not re-open a question the person closed.
      if (await profileImportResolutionExists(deps.db, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: fp,
      })) return;
      this.noteLocator(read.installId, read.doc);
      this.holdFingerprint = fp;
      this.holdSince = (deps.now ?? ((): Date => new Date()))();
      log("organizer_profile_detected", {
        mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found",
      });
      await this.writeMarker({ state: "found", doc: read.doc, installId: read.installId, fingerprint: fp, heldForImport: true }, log);
    } catch (err) {
      /* NOTED, NEVER CLEARED. See {@link noteTickSucceeded} for why this arm may report a
         failure and may not announce that one is over. */
      this.noteFailure(err, log);
    }
  }

  /**
   * A HELD QUESTION THE FOLDER NO LONGER ASKS — re-derive the hold from what stands there NOW.
   * Called from the hold blocks when the durable answer has not arrived: the folder can change while
   * the question is open, and the confirm surface reads the FOLDER, so the hold must track it or the
   * two disagree about whether a question is open. Three outcomes: the folder still asks the HELD
   * question ⇒ untouched; a DIFFERENT one (another foreign-different unanswered document, or newer
   * format) ⇒ RE-ARMED and the marker written; NOTHING (gone, ours, in-sync, corrupt, answered) ⇒ the
   * hold lapses (`hold_lapsed`). One folder read per flush interval, only while a decision is open; a
   * read FAULT throws into the caller's catch and the hold stands (the reversible direction).
   */
  private async reholdFromFolder(
    io: ProfileIo,
    local: OrganizerProfilePayload,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<"standing" | "lapsed"> {
    // BY LOCATOR: this install's own document is the folder's newest once it is published beside
    // the held record, and a newest-only read would lapse the question a tick after that write.
    const still: ProfileReadResult = await this.readQuestion(io);
    if (still.state === "found" && this.holdFingerprint !== null
      && profileCopyKey(still.doc, still.installId) === this.holdFingerprint) return "standing";
    if (still.state === "newer" && this.holdNewerV !== null && still.v === this.holdNewerV) return "standing";
    // Decide the NEXT posture while the OLD hold is still armed: every read in the derivation
    // can throw, and a throw must leave the standing hold standing (a swap that
    // cleared first left the gate open for a debounce interval when the replacement's resolution
    // read faulted). The caller's catch retries next tick either way.
    const next = await this.deriveNextHold(io, still, local);
    await this.commitNextHold(next, log);
    await this.noteAnswered(still);
    return next.kind === "lapse" ? "lapsed" : "standing";
  }

  /** A copy the folder now shows that an Import or a Save answered here goes too, once the store's copy says what it says. */
  private async noteAnswered(still: ProfileReadResult): Promise<void> {
    const { deps } = this;
    if (still.state !== "found" || still.installId === null || profileCopyKey(still.doc, still.installId) === this.holdFingerprint) return;
    const at = profileLocatorOf(still.installId, still.doc);
    if (at !== null && !(await this.isOwn(still)) && await profileImportWriteReleased(deps.db, {
      accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: at.fingerprint,
    })) this.letGo(at);
  }

  /**
   * The DECISION half of a hold swap — PURE READS, no state change, so a caller can run it while
   * a hold it is about to release still stands (every release site must
   * decide the folder's next posture BEFORE clearing, or a fault mid-derivation strands the
   * mailbox with no hold and no retry).
   */
  private async deriveNextHold(
    io: ProfileIo,
    still: ProfileReadResult,
    local: OrganizerProfilePayload,
  ): Promise<
    | { kind: "found"; fingerprint: string; doc: OrganizerProfileDoc; installId: string | null }
    | { kind: "newer"; v: number }
    | { kind: "lapse" }
  > {
    const { deps } = this;
    if (still.state === "found" && !(await this.isOwn(still))) {
      const newFp = profileCopyKey(still.doc, still.installId);
      const subject = { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: newFp };
      // The WRITE question: a declined replacement is still held, or the next write prunes it.
      if (!localSaysWhatTheDocumentSays(local, still.doc) && !onlyAWindow(still.installId, still.doc, deps.self.installId)
        && !(await profileImportWriteReleased(deps.db, subject))
        // A kept copy answered Not now yields to a kept copy with no answer yet.
        && (!this.kept.some((k) => k.fingerprint === newFp) || !(await profileImportResolutionExists(deps.db, subject)))) {
        return { kind: "found", fingerprint: newFp, doc: still.doc, installId: still.installId };
      }
    } else if (still.state === "newer") {
      if (!(await profileImportResolutionExists(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: still.v }))) {
        return { kind: "newer", v: still.v };
      }
    }
    // THE QUEUE: the newest kept copy with no answer here, else the newest answered Not now.
    return (await this.nextKept(io, local)) ?? { kind: "lapse" };
  }

  /**
   * The COMMIT half — swaps the hold onto `next` and writes the durable marker. Nothing here
   * throws (`writeMarker` self-catches into the owed-marker retry), so a caller that has already
   * released its old subject cannot be stranded half-swapped.
   */
  private async commitNextHold(
    next: Awaited<ReturnType<OrganizerProfileSync["deriveNextHold"]>>,
    log: (event: string, detail: Record<string, unknown>) => void,
    /** `leaves`: an Import or a Save answered the held subject, or the store now says it. */
    opts: { leaves?: true } = {},
  ): Promise<void> {
    const { deps } = this;
    // The released found subject moves to `seenForeignFingerprints` so a later write may
    // supersede its residue — and the lapse below NAMES it, so a stale lapse can never close a
    // question it did not hold (round 12).
    const releasedFingerprint = this.holdFingerprint;
    const releasedNewerV = this.holdNewerV;
    const releasedAt = releasedFingerprint === null ? undefined : this.locators.get(releasedFingerprint);
    /* A found copy leaves the mailbox only on an Import or a Save of it: moved off otherwise (Not now,
       another install's newer settings asked first), it stays, kept. */
    if (releasedFingerprint !== null && opts.leaves !== true && next.kind !== "lapse") this.keep(releasedAt);
    if (releasedFingerprint !== null && opts.leaves === true) {
      this.seenForeignFingerprints.add(releasedFingerprint);
      /* A RELEASED held record is surfaced residue now, beside this install's own document: the
         next tick's tidy removes it at once rather than after its usual spacing. */
      if (releasedAt !== undefined) this.letGo(releasedAt);
      this.tidyOwed = true;
      this.lastTidyAt = 0;
    }
    if (next.kind !== "found" || next.fingerprint !== releasedFingerprint) this.evalCache = null;
    // Released onto no question, or answered and leaving: the store as the answer left it is published on the next tick.
    if (releasedFingerprint !== null && (next.kind === "lapse" || opts.leaves === true)) this.lastAttemptAt = 0;
    this.holdFingerprint = null;
    this.holdNewerV = null;
    this.holdSince = null;
    if (next.kind === "found") {
      this.noteLocator(next.installId, next.doc);
      this.keep(this.locators.get(next.fingerprint));
      this.holdFingerprint = next.fingerprint;
      this.holdSince = (deps.now ?? ((): Date => new Date()))();
      log("organizer_profile_detected", {
        mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found",
      });
      await this.writeMarker({ state: "found", doc: next.doc, installId: next.installId, fingerprint: next.fingerprint, heldForImport: true }, log);
      return;
    }
    if (next.kind === "newer") {
      this.holdNewerV = next.v;
      this.holdSince = (deps.now ?? ((): Date => new Date()))();
      log("organizer_profile_detected", {
        mailboxId: deps.mailboxId, accountId: deps.accountId, state: "newer",
      });
      await this.writeMarker({ state: "newer", v: next.v }, log);
      return;
    }
    log("organizer_profile_detected", {
      mailboxId: deps.mailboxId, accountId: deps.accountId, state: "hold_lapsed",
    });
    // THE DURABLE HALF OF THE LAPSE: the reconcile backstop reads the hold from
    // the latest marker + the resolution rows, and a lapse that lived only in this process would
    // leave the backstop adopting for ever on a question nothing asks — the import surface has
    // no candidate to answer. A `lapsed` marker reads as "no open question" to both — for the
    // subject it names and no other.
    await this.writeMarker({ state: "lapsed", fingerprint: releasedFingerprint, v: releasedNewerV }, log);
  }

  /**
   * A DURABLE HELD MARKER WHOSE QUESTION THE FOLDER NO LONGER ASKS — written `lapsed`, so the
   * confirm surface's durable read (`latestProfileFoundMarker`) agrees with
   * reality ACROSS PROCESS DEATHS: a worker that armed and marked a hold, then died before any
   * rehold tick, must not leave the backstop adopting for ever on a question nothing asks.
   * Called from the preflight and the seed's non-arming arms — the arms that
   * looked at the folder and found no question to hold; an ANSWERED marker needs no lapse (its
   * resolution row already closes the predicate). One indexed read per call, at attach cadence.
   */
  private async lapseStaleMarker(
    read: ProfileReadResult,
    local: OrganizerProfilePayload | null,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    const marker = await latestProfileFoundMarker(deps.db, deps.accountId, deps.mailboxId);
    if (!marker) return;
    if (marker.state === "found" && !marker.heldForImport) return; // midflight markers hold nothing
    // A found marker still asks only while the folder holds THAT document AND it is a question:
    // foreign, and different from local state — a document ours or converged-onto has nothing
    // left to import, whatever the marker says.
    const foreignRead = read.state === "found" && !(await this.isOwn(read));
    const stillAsks =
      (marker.state === "found" && read.state === "found" && marker.fingerprint !== null
        && namesProfileCopy(marker.fingerprint, read.doc, read.installId)
        && foreignRead && !onlyAWindow(read.installId, read.doc, deps.self.installId)
        && (local === null || !localSaysWhatTheDocumentSays(local, read.doc)))
      || (marker.state === "newer" && read.state === "newer" && read.v === marker.v);
    if (!stillAsks) {
      await this.writeMarker({
        state: "lapsed",
        fingerprint: marker.state === "found" ? marker.fingerprint : null,
        v: marker.state === "newer" ? (marker.v ?? null) : null,
      }, log);
    }
  }

  /**
   * The write-behind tick. Called ONLY from a cycle the lease gate admitted; never throws —
   * a profile fault must not count against a mailbox whose provider did nothing wrong.
   */
  /**
   * @param pinned the connection the CALLER read its organizer lease on, when it has one.
   * The desktop supplies it and the hosted worker does not, and the difference is not stylistic: on
   * the desktop a re-dial can replace the connection under a running pass, and `deps.adapter` is a live
   * getter, so publishing through it means publishing through whatever connection is current when the
   * line runs — possibly one this pass never gated. Handing the connection in makes the pin EXPLICIT
   * rather than an accident of statement order (the capture happened to sit above every `await`, which
   * one added `await` above it would have silently undone, every test still green).
   */
  async onOrganize(pinned?: MailboxAdapter, noImportAsk = false): Promise<void> {
    const { deps } = this;
    const log = deps.log ?? ((): void => undefined);
    if (this.inFlight) return;
    const adapter = pinned ?? deps.adapter;
    if (!hasProfileIo(adapter)) return;
    const now = (deps.now ?? ((): Date => new Date()))();
    const interval = deps.flushIntervalMs ?? DEFAULT_PROFILE_FLUSH_INTERVAL_MS;
    /* A PRESS HANDED TO THIS ORGANIZER does not wait out the flush interval: one primary-key
       read of the mailbox row, BEFORE the debounce, every tick. An ask past its TTL is answered
       `timed_out` here; a standing one is tried on this tick. */
    // The worker can rule out an ask on this visit's mailbox read. A
    // positive hint still needs the current fingerprint before acting.
    const row = noImportAsk ? null : await readImportAsk(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId })
      .catch(() => null);
    const ask = askStands(row, now) ? row : null;
    const expired = ask === null && row !== null && row.fingerprint !== null && row.outcome === null
      ? row.fingerprint : null;
    const tidyMode = deps.tidyMode ?? "remove";
    /* A TIDY OWED runs on its own clock, not the write's debounce: 30 s apart while it removes, and while it
       counts until every found copy is read; once per flush interval while it counts a whole reading. The seed
       owes one, so an attach's first tick counts the folder. Read at each call: the seed moves `foundSoFar`. */
    const tidyDue = (): boolean => this.tidyOwed && now.getTime() - this.lastTidyAt >= (tidyMode === "remove" ? PROFILE_TIDY_SPACING_MS
      : this.foundSoFar === "partly" ? Math.min(interval, PROFILE_TIDY_SPACING_MS) : interval);
    let writeDue = !this.seeded || ask !== null || expired !== null || now.getTime() - this.lastAttemptAt >= interval;
    /* AN ANSWER TO THE HELD QUESTION does not wait out the interval either: one indexed read per tick,
       only while a found hold stands; a Not now too while another kept copy waits to be asked. */
    if (!writeDue && this.holdFingerprint !== null) {
      const subject = { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: this.holdFingerprint };
      writeDue = await profileImportWriteReleased(deps.db, subject).catch(() => false)
        || (this.kept.length > 1 && this.holdFingerprint !== this.declinedSeen
          && await profileImportResolutionExists(deps.db, subject).catch(() => false));
    }
    if (!writeDue && !tidyDue()) return;
    this.recordReread = false;
    this.inFlight = true;
    const failuresAtEntry = this.failuresNoted;
    try {
      if (writeDue) this.lastAttemptAt = now.getTime();
      /* THE PINNED CONNECTION, not the live getter — see the parameter. Correct wherever this
         line moves to, and no longer dependent on nothing awaiting above it. */
      const io = adapter.profileIo({ installId: deps.self.installId, mailboxId: deps.mailboxId });
      this.tick += 1;
      const serialized = await serializeOrganizerProfileCounted(
        deps.db, deps.accountId, deps.mailboxId, { applied: true, removed: { by: deps.self.installId }, now },
      );
      const { payload, leftOut, normalized, screening, applied, removedRules } = serialized;
      /* What the person stated for every install, from the store's own row and never from the copy being
         replaced. Read again below when the seed took a newer statement in. */
      let preferences = serialized.preferences;
      // The organizer's bookkeeping beside the payload: it rides every write and never causes one.
      const books: Books = { ...(applied === undefined ? {} : { applied }), ...(removedRules === undefined ? {} : { removedRules }) };
      const screeningKey = screeningKeyOf(screening);
      const leavingGap = this.leavingGap;
      const gapKey = gapKeyOf(leavingGap ?? undefined);
      this.sayBounded(leftOut, payload, deps.mailboxId, log);
      this.sayNormalized(normalized, deps.mailboxId, log);
      const fp = profileFingerprint(payload);

      // A detection marker that failed durably is owed, not forgotten: the hold or the newer
      // block it belongs to stays in force, so the fact it records must eventually be readable
      // by the confirm flow — a transient database blip must not orphan a detection.
      // BEFORE the seed, so a marker that failed inside this very tick's seed waits for the
      // NEXT tick rather than being re-attempted milliseconds after the database refused it.
      if (this.markerPending !== null) {
        const pending = this.markerPending;
        this.markerPending = null;
        await this.writeMarker(pending, log);
        // STILL OWED AFTER THE RETRY ⇒ THIS TICK WRITES NOTHING. The pending fact may be a
        // foreign document whose fingerprint is already on `seenForeignFingerprint`, and the
        // write path below would supersede — expunge — that document with its durable record
        // still unwritten. "Content only ever leaves the folder after the incumbent has
        // recorded that it saw it" is the engine's guarantee, and a marker the database keeps
        // refusing must not be the loophole; the read-only work below is equally deferrable.
        if (this.markerPending !== null) return;
      }

      if (!this.seeded) {
        // A statement the seed took in moved the row after this tick read it: this tick writes the row as it is now.
        if (await this.seed(io, payload, log)) preferences = await readStatedPreferences(deps.db, deps.accountId);
        this.seeded = true;
      }
      const preferencesKey = preferencesKeyOf(preferences);
      if (writeDue) await this.keepRecordAlive(io, now);
      if (this.kept.length > 0) await this.refreshKept(payload);
      if (this.published(payload)) this.answersPublished();

      if (tidyDue()) {
        this.lastTidyAt = now.getTime();
        // The found copies not read yet: one batch before each tidy, and a copy it keeps is asked about when nothing is.
        if (this.foundSoFar === "partly") await this.discoverKept(io, payload, false);
        if (this.askKept && this.holdFingerprint === null && this.holdNewerV === null) {
          const queued = await this.nextKept(io, payload);
          if (queued !== null) await this.commitNextHold(queued, log);
        }
        // A question already open moves on to the kept copies once it is answered.
        this.askKept = false;
        const keep = this.retained();
        const found = this.found();
        /* A RELEASED question's record — answered by an import or a replace, or asked no more — goes
           on this pass beside this install's own document, whatever its age. */
        const released = this.released;
        const tidied = await tidyOrganizerProfile({
          io, installId: deps.self.installId, mode: tidyMode, now, ownSince: await this.ownSince(), owns: await this.owns(),
          ...(keep === undefined ? {} : { retain: keep }),
          ...(released.length === 0 ? {} : { released }),
          ...(this.kept.length + this.unpublished.length === 0 ? {} : { kept: [...this.kept, ...this.stillUnpublished()] }),
          ...(found === undefined ? {} : { found }),
          // What this organizer has seen, as the write's `replaceable`: its own copies stay beside an unseen one.
          replaceable: [
            ...(this.lastWrittenFingerprint === null ? [] : [this.lastWrittenFingerprint]),
            ...this.seenForeignFingerprints,
          ],
          log: (event, detail) => { log(event, { ...detail, mailboxId: deps.mailboxId, accountId: deps.accountId }); },
        });
        if (tidyMode === "count" || tidied.remaining === 0) this.tidyOwed = false;
        if (this.foundSoFar === "partly") this.tidyOwed = true;
        if (tidyMode === "remove" && tidied.remaining === 0) this.released = [];
        // A copy let go this tick is looked at again on the next pass, not only at the next write.
        if (this.unpublished.some((u) => u.tick >= this.tick)) this.tidyOwed = true;
      }
      if (!writeDue) return;

      // The press first, so the hold blocks below read its answer on this same tick.
      if (expired !== null) await this.closeImportAsk(expired, "timed_out", log);
      if (ask !== null) await this.answerImportAsk(io, ask, now, log);

      // ── THE NEWER-FORMAT HOLD'S RELEASE VALVES — before the `blockedByNewer` wall ─────────
      //
      // `blockedByNewer` returns for the life of the process (this build can never write over
      // fields it cannot represent), so a routing hold keyed to a newer document must run its
      // release checks BEFORE that return or they never run at all: the user's dismiss releases
      // it, and `reholdFromFolder` tracks a folder whose question changed or vanished. The
      // answer settles the ROUTING question only — the write posture deliberately stands.
      if (this.holdNewerV !== null) {
        // The exact subject only (round 6): an answer to a version the folder moved on from releases nothing.
        const resolvedNewer = await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: this.holdNewerV,
        });
        if (resolvedNewer) {
          // RE-DERIVE even on the answered release (rounds 7 and 8) — with extra force here,
          // because the `blockedByNewer` wall below makes this block the LAST code that ever
          // reads the folder: a readable document that replaced the dismissed newer one between
          // two ticks would otherwise never be seen at all. Derivation reads run BEFORE the
          // release commits, so a fault leaves the answered hold standing for the next tick.
          const stillNewer = await this.readQuestion(io);
          const nextNewer = await this.deriveNextHold(io, stillNewer, payload);
          log("organizer_profile_detected", {
            mailboxId: deps.mailboxId, accountId: deps.accountId, state: "resolved",
          });
          await this.commitNextHold(nextNewer, log);
        } else {
          await this.reholdFromFolder(io, payload, log);
        }
        return;
      }
      if (this.holdFingerprint !== null) {
        if (localSaysWhatAFingerprintSays(payload, this.holdFingerprint)) {
          // Local state converged onto the found document (the import was applied, exactly):
          // the hold is over, and there is nothing to write — the document already says this.
          // The folder is re-read BEFORE the release commits (the rule of every
          // release here): the held document may have been REPLACED since —
          // local converged onto A, the folder moved on to unanswered B — and a release that
          // never looked would leave B to surface later as an unheld mid-flight document.
          const stillConverged = await (async (): Promise<boolean> => {
            const still = await this.readQuestion(io);
            if (still.state === "found" && profileCopyKey(still.doc, still.installId) === this.holdFingerprint) return true;
            const next = await this.deriveNextHold(io, still, payload);
            await this.commitNextHold(next, log, { leaves: true });
            return false;
          })();
          if (!stillConverged) return;
          const converged = this.holdFingerprint;
          const convergedAt = this.locators.get(converged);
          /* The copy readers read beside it, read before the release commits. A copy of ours is newer: the next
             tick replaces it and the released record goes, rather than adopting what readers do not see. A copy
             under our id that is not ours (a later life's) is the next question, never replaced by what the
             store now says. */
          const newest = await readOrganizerProfile(io, { ownSince: await this.ownSince(), owns: await this.owns() });
          const beside = newest.state === "found" && profileCopyKey(newest.doc, newest.installId) !== converged ? newest : null;
          const ours = beside !== null && (await this.isOwn(beside));
          const next = beside === null || ours || beside.installId !== deps.self.installId ? null : await this.deriveNextHold(io, beside, payload);
          // The kept copies' turn: the newest with no answer here, else the newest answered Not now.
          const queued = next?.kind === "found" ? null : await this.nextKept(io, payload);
          this.holdFingerprint = null;
          this.holdNewerV = null;
          this.holdSince = null;
          /* Our baseline now, unless a copy beside it is newer and not ours (the later copy that is the question,
             another install's kept one): readers read that one, so the store's settings are written. */
          this.lastWrittenFingerprint = next?.kind === "found" || (beside !== null && !ours) ? null : fp;
          // The released copy goes on the next tick: what the store imported is published in that one too.
          if (this.lastWrittenFingerprint === null) this.lastAttemptAt = 0;
          // The durable half (round 14): the held marker must not outlive the question. The lapse names
          // the held subject: the store's own fingerprint can differ from it (a version, a screener source).
          await this.writeMarker({ state: "lapsed", fingerprint: converged, v: null }, log);
          if (beside !== null && ours) {
            this.lastWrittenFingerprint = profileFingerprint(beside.doc);
            this.seenForeignFingerprints.add(converged);
            if (convergedAt !== undefined) this.letGo(convergedAt);
            this.tidyOwed = true;
            this.lastTidyAt = 0;
            this.lastAttemptAt = 0;
          }
          if (next?.kind === "found") await this.commitNextHold(next, log);
          else if (queued !== null) await this.commitNextHold(queued, log);
          return;
        }
        // THE OTHER RELEASE: an import MERGED into local config (fingerprints never meet) or an
        // explicit replace, recorded against the EXACT held fingerprint. The hold releases and the
        // held fingerprint moves to `seenForeignFingerprints`, so the next write supersedes it
        // through the engine's foreign gate. A DECLINE is not a release: it settles routing only,
        // and the declined document stays in the folder until the person imports or replaces it.
        const resolved = await profileImportWriteReleased(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: this.holdFingerprint,
        });
        if (!resolved) {
          /* NOT NOW MOVES THE QUESTION ON: the next kept copy with no answer here is asked, and the declined
             one stays kept and in the mailbox. */
          const held = this.holdFingerprint;
          if (this.kept.length > 1 && held !== this.declinedSeen && await profileImportResolutionExists(deps.db, {
            accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: held,
          })) {
            const next = await this.nextKept(io, payload);
            this.declinedSeen = held;
            if (next !== null && next.fingerprint !== held) await this.commitNextHold(next, log);
          }
          // Still unanswered — but only a question the folder still ASKS may keep holding. The
          // hold now also defers the consent gate (`PlanDeps.importHold`), so a hold
          // whose document was expunged or replaced would otherwise track a question the
          // confirm surface is not offering — in either direction (see `reholdFromFolder`).
          await this.reholdFromFolder(io, payload, log);
          /* A STANDING FOUND HOLD NO LONGER FORBIDS THE WRITE: this install publishes its own
             settings beside the held record, which the write and the tidy keep (`retain`). After a
             lapse, or with no locator for the held record, the next tick reads the folder fresh. */
          if (this.holdFingerprint === null || this.retained() === undefined) return;
        } else {
          // RE-DERIVE before the gate resumes (rounds 7 and 8): an answer to the held document
          // is not an answer to one that replaced it mid-window — and the derivation's reads run
          // BEFORE the release commits, so a fault leaves the answered hold standing for the next
          // tick instead of stranding the mailbox released with the replacement unheld.
          const still = await this.readQuestion(io);
          const next = await this.deriveNextHold(io, still, payload);
          log("organizer_profile_detected", {
            mailboxId: deps.mailboxId, accountId: deps.accountId, state: "resolved",
          });
          await this.commitNextHold(next, log, { leaves: true });
          await this.noteAnswered(still);
          // …and RETURN, writing nothing on this tick. The payload above was serialized BEFORE
          // the answer was read, so a write here could ship a snapshot from before an import that
          // committed in between — superseding the confirmed document with pre-import state. The
          // NEXT tick serializes the store as the answer left it and resumes write-behind on that.
          return;
        }
      }
      // AFTER both hold blocks, deliberately: `reholdFromFolder` can swap a
      // newer-format hold for a found one when the folder's document changes shape, and a
      // fingerprint hold walled off behind this return would never run its own release or
      // re-derivation again — held for ever once its document vanished, with nothing for the
      // confirm surface to answer. Every arm of the hold blocks above returns without writing,
      // except a standing found hold, which writes beside its held record below.
      if (this.blockedByNewer) return;
      // THE SECOND TRIGGER: the window travels in the envelope, outside `fp`. THE THIRD: so does what the
      // person stated for every install.
      if (fp === this.lastWrittenFingerprint && screeningKey === this.lastWrittenScreening && gapKey === this.lastWrittenGap
        && this.preferencesWritten(preferencesKey)) {
        // Nothing to write — but LOOK once per interval anyway. This is what owes a tidy for the
        // residue of a transient organizer overlap (two documents from two writers, neither of
        // which will ever change its store again) and what notices a document appearing
        // under an established organizer without any local change.
        await this.verifyFolder(io, payload, screening, books, preferences, log);
        return;
      }
      // A mailbox that has said nothing gets no document: writing an empty payload into a fresh
      // mailbox would be litter, and its absence already means defaults. An empty payload IS
      // written when a document exists (lastWrittenFingerprint non-null) — clearing your last
      // rule is configuration too. BUT LOOK before returning (round 18): this return is the one
      // path that reaches neither the verify pass nor the write path, so for a never-owned
      // organizer it must carry the held-marker surfacing a late-landing travelling document
      // needs — or the routing hold the evaluator computes would be a question no surface could
      // ever offer for answering. Flush cadence, self-guarded.
      // A CONSENTED organizer (a baseline) always publishes: its window is what a reader applies,
      // beside another install's held document too. Beside one under our id it waits for the answer.
      // A stated preference alone starts no document either: it rides the first one this store writes.
      const heldHere = this.retained();
      if (this.lastWrittenFingerprint === null && isEmptyProfilePayload(payload)
        && (screening.baselineAt === null
          || (this.holdFingerprint !== null && (heldHere === undefined || heldHere.installId === deps.self.installId)))) {
        await this.armHoldFromFolder();
        return;
      }
      /* THE DOCUMENT THE SERVER DID NOT KEEP is not appended again until it changes or a day has passed: the
         refusal stands (the row keeps its sentence, the line was said) and the folder is looked at once per
         interval, as a store with nothing to write looks. A document is what the dirty check tells apart. */
      const document = JSON.stringify([fp, screeningKey, gapKey, preferencesKey]);
      const unkeptKey = JSON.stringify([deps.self.installId, deps.mailboxId]);
      const unkept = UNKEPT.get(unkeptKey);
      if (unkept?.document === document && now.getTime() - unkept.at < PROFILE_UNKEPT_RETRY_MS) {
        this.noteFailure(appendUnreadable(), log);
        await this.verifyFolder(io, payload, screening, books, preferences, log);
        return;
      }

      const doc = makeProfileDoc(payload, {
        updatedAt: now,
        producer: { kind: deps.self.kind, version: deps.producerVersion },
        screening,
        // Only the release flush's tick carries the gap; every other write leaves it out.
        ...(leavingGap === null ? {} : { gap: leavingGap }),
        // Rides every write, never causes one: a new id or removal alone leaves the dirty check closed.
        ...books,
        // What the store's row states, on every write: the copy this one replaces is never its source.
        preferences,
      });
      /* ONE WRITE, and a second one only from the never-owned `foreign` arm, which holds the
         document it met and then publishes this install's own settings beside it. */
      const publish = async (): Promise<"again" | "done"> => {
        const keep = this.retained();
        /* Nothing beside a copy under our id that is not ours until the person answers: ours would be the
           newest, and the next store or another install would ask about ours and tidy that copy away. Not
           now is an answer: from then on this store's decisions are published beside it, as beside another
           install's, and the held copy stays in the mailbox to import. A copy of ours already newer than it
           (published beside another install's question first) is what readers read: it is kept current, and
           the write, not holding it, refuses if that copy is the newest after all. */
        if (await this.writeWaitsForAnswer(keep)) return "done";
        const sameIdOpen = keep?.installId === deps.self.installId && !(await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: keep.fingerprint,
        }));
        // The record as it stands now: another attachment of this store may have written since this one read it.
        this.recordedSeconds = undefined;
        // Every kept copy and the held one, an unanswered one under our id too: `kept` leaves that one out on purpose.
        const found = this.found();
        const result = await writeOrganizerProfile({
          io, doc, installId: deps.self.installId, tidyMode, now, ownSince: await this.ownSince(), owns: await this.owns(),
          beforeAppend: (second) => this.vouch(second),
          ...(keep === undefined || sameIdOpen ? {} : { retain: keep }),
          ...(found === undefined ? {} : { found }),
          kept: [...await this.keptElsewhere(), ...this.stillUnpublished()],
          // What this writer may replace: its own last write, and any foreign document it has
          // already SURFACED. Anything else refuses as `foreign` below — the engine's guarantee
          // that no foreign configuration is ever expunged before it was recorded. The HELD record
          // is neither: the write keeps it (`retain`).
          replaceable: [
            ...(this.lastWrittenFingerprint === null ? [] : [this.lastWrittenFingerprint]),
            ...this.seenForeignFingerprints,
          ],
          log: (event, detail) => { log(event, { ...detail, mailboxId: deps.mailboxId, accountId: deps.accountId }); },
        });
        if (result.written) {
          this.lastWrittenFingerprint = fp;
          this.lastWrittenScreening = screeningKey;
          this.lastWrittenGap = gapKey;
          this.lastWrittenPreferences = preferencesKey;
          this.currentOwnSecond = Math.floor(now.getTime() / 1000);
          this.seenForeignFingerprints.clear();
          UNKEPT.delete(unkeptKey);
          this.refusedSinceLanded = false;
          this.answersPublished();
          if (result.owed === true) this.tidyOwed = true;
          log("organizer_profile_written", {
            mailboxId: deps.mailboxId, accountId: deps.accountId, pruned: result.removed,
            ...(result.owed === true ? { owed: true } : {}),
          });
        } else if (result.reason === "cleanup_owed") {
          /* Superseded copies held the write; the write ran one tidy pass instead. The dirty check
             stays open, so the next write-due tick writes once the folder is clean. */
          this.tidyOwed = true;
        } else if (result.reason === "append_unreadable") {
          /* The new copy did not read back and the current one stands: a refusal like any other, so it is
             said once and the row says the settings cannot be saved. A copy the server read back otherwise is
             not sent again for this document ({@link UNKEPT}); any other is retried next interval. */
          if (UNKEPT_BY_THE_SERVER.has(result.why)) UNKEPT.set(unkeptKey, { document, at: now.getTime() });
          this.noteFailure(appendUnreadable(), log);
        } else if (result.reason === "newer") {
          // A newer document arrived between the seed and this write. Same posture as at seed —
          // including the durable marker, which the log line alone is not: the confirm flow
          // reads the database, never the process's stderr.
          this.blockedByNewer = true;
          // …and the ROUTING hold too: the wall below makes this the last look
          // this attachment ever takes at the folder, so a newer document that landed mid-write
          // and armed nothing would have mail re-screened under an unanswered update-or-dismiss
          // prompt for the attachment's whole life. ARM-THEN-VERIFY (round 11): a fault in the
          // dismissal read must leave the hold armed, never the wall up with routing unheld.
          this.holdNewerV = result.v;
          this.holdSince = now;
          log("organizer_profile_detected", {
            mailboxId: deps.mailboxId, accountId: deps.accountId, state: "newer",
          });
          // Marker before the fallible verify — see the seed's newer arm (round 19).
          await this.writeMarker({ state: "newer", v: result.v }, log);
          if (await profileImportResolutionExists(deps.db, {
            accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: result.v,
          })) {
            this.holdNewerV = null;
            this.holdSince = null;
          }
        } else if (result.reason === "foreign") {
          const foreignFp = profileCopyKey(result.doc, result.installId);
          const underOurId = result.installId === deps.self.installId;
          // A copy a build that records nothing wrote under our id is ours, recorded now: replaced at once.
          if (underOurId && (await this.isOwn(result))) return "again";
          /* A copy under our id never displaces the held question (`readQuestion`); it is asked after it, so
             once that one is answered (Not now included) it is the question, and nothing is written beside it
             until the person answers it too. */
          if (underOurId && this.holdFingerprint !== null && this.holdFingerprint !== foreignFp
            && !(await profileImportResolutionExists(deps.db, {
              accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: this.holdFingerprint,
            }))) return "done";
          // A NEVER-OWNED organizer meeting a document that landed after its seed, and any organizer meeting
          // a copy under its id that is not its own (a later life's, a gone store's), takes the takeover
          // posture: hold it and write the held marker the surface answers, unless an import or a replace
          // already released it. Superseding here would prune it with nobody asked.
          if ((this.lastWrittenFingerprint === null || underOurId) && !onlyAWindow(result.installId, result.doc, deps.self.installId)
            && !(await profileImportWriteReleased(deps.db, {
            accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: foreignFp,
          }))) {
            // The question it held stays kept beside the new one.
            this.keep(this.retained());
            this.noteLocator(result.installId, result.doc);
            this.keep(this.locators.get(foreignFp));
            this.evalCache = null;
            this.holdFingerprint = foreignFp;
            this.holdSince = now;
            // Readers read the later copy, and our copies beside it are the tidy's: nothing of ours is said to stand.
            if (underOurId) this.lastWrittenFingerprint = null;
            log("organizer_profile_detected", {
              mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found",
            });
            await this.writeMarker({ state: "found", doc: result.doc, installId: result.installId, fingerprint: foreignFp, heldForImport: true }, log);
            // …AND PUBLISHES BESIDE IT, keeping the held record: asked, never pruned unasked. An empty
            // store says its window, except beside a copy under our id (readers would take it as the newest).
            return this.retained() === undefined
              || (isEmptyProfilePayload(payload) && (screening.baselineAt === null || underOurId)) ? "done" : "again";
          }
          // An ESTABLISHED organizer meeting another install's (the transient overlap's loser, or a
          // hand-back mid-race), or a copy an import or a replace answered, surfaces it unheld —
          // last-incumbent-wins — and records its fingerprint so the NEXT write may supersede it. If
          // the lease changes hands first, the document stands.
          this.seenForeignFingerprints.add(foreignFp);
          log("organizer_profile_detected", {
            mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found_midflight",
          });
          await this.writeMarker({
            state: "found", doc: result.doc, installId: result.installId, fingerprint: foreignFp, heldForImport: false,
          }, log);
        }
        return "done";
      };
      if (await publish() === "again") await publish();
    } catch (err) {
      // One failure arm for the whole tick; the event names the feature, `err` reduces to class +
      // code in `log.ts` and `ProfileUnavailableError.op` names the step. THE THROWN VALUE itself,
      // never `err.message` (0.14.1): this slot once carried the MESSAGE STRING, so the logger was
      // handed a string and truthfully reported `errorClass:"String" errorCode:null`, discarding a
      // real `ProfileUnavailableError` and the provider's refusal in its `cause` — a live provider's
      // every profile failure logged as a bare "String" (measured at RC3). The line moved into
      // {@link noteFailure} (0.14.2) with the arm beside it, so latch and wrapping are decided once;
      // what the value slot carries is unchanged.
      this.noteFailure(err, log);
      // A seed that threw is retried by the next tick; nothing was marked seeded.
    } finally {
      /* THE TICK'S OWN VERDICT, and it counts failures rather than watching for a throw: the
         `armHoldFromFolder` call inside this try has its own catch, so a tick can complete
         normally with a failure recorded a few frames down. Comparing the count is what stops a
         recovery being announced in the same drain that reported the fault. */
      if (this.failuresNoted === failuresAtEntry) this.noteTickSucceeded(log);
      else if (writeDue) this.refusedSinceLanded = true;
      await this.recordCopy(log);
      this.inFlight = false;
    }
  }

  /**
   * THE ROW'S SENTENCE, DURABLY, for a surface without this process (Cloud Settings reads it off
   * `GET /mailboxes/:id/profile-import`): the copy not kept while {@link profileBlock} names
   * `profile_append_unreadable`, kept once a tick succeeds again. Looked up at most daily while
   * nothing changes; never throws (a refused write is tried at the next tick).
   */
  private async recordCopy(log: (event: string, detail: Record<string, unknown>) => void): Promise<void> {
    const { deps } = this;
    const block = this.profileBlock();
    const kept = this.consecutiveFailures === 0;
    if (!kept && block?.code !== "profile_append_unreadable") return;
    const now = (deps.now ?? ((): Date => new Date()))();
    const said = this.copySaid;
    if (said !== null && said.kept === kept && (kept || now.getTime() - said.at < PROFILE_UNKEPT_RETRY_MS)) return;
    try {
      // A mailbox with no standing refusal on record has nothing to clear: a plain read, no write.
      if (kept && said === null && (await latestProfileCopy(deps.db, deps.accountId, deps.mailboxId))?.kept !== false) {
        this.copySaid = { kept, at: now.getTime() };
        return;
      }
      await fencedAccountWrite(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId }, async (tx) => {
        await recordProfileCopy(tx as Tx, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, kept, code: kept ? null : block!.code, at: now,
        });
      });
      this.copySaid = { kept, at: now.getTime() };
    } catch (err) {
      log("organizer_profile_marker_failed", { mailboxId: deps.mailboxId, accountId: deps.accountId, err });
    }
  }

  /**
   * THE IMPORT A PRESS HANDED OVER — the organizer's own read on the PINNED connection, under its
   * adapter's own deadlines, never a second dial; then the one merge (`applyOrganizerProfile`,
   * which answers the ask and rings the settings doorbell) or a refusal by name. A read that
   * throws is not an answer: the ask stands and the next tick tries again, until its TTL.
   */
  private async answerImportAsk(
    io: ProfileIo, ask: { fingerprint: string; askedAt: Date }, now: Date, log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    const { fingerprint } = ask;
    let read: ProfileReadResult;
    try {
      // THE DOCUMENT THE PERSON WAS SHOWN, by locator: this install's own may be newer beside it.
      const at = this.locators.get(fingerprint)
        ?? [...this.locators.values()].find((l) => namesCopy(fingerprint, l.fingerprint))
        ?? profileOfferLocator(await latestProfileFoundMarker(deps.db, deps.accountId, deps.mailboxId), fingerprint);
      read = await readOrganizerProfile(io, at === undefined ? undefined : { retain: at });
    } catch (err) {
      log("organizer_profile_import_retry", { mailboxId: deps.mailboxId, accountId: deps.accountId, err });
      return;
    }
    const refusal = importRefusalFor(read, fingerprint);
    if (refusal !== null || read.state !== "found") {
      await this.closeImportAsk(fingerprint, refusal ?? "changed", log);
      return;
    }
    const doc = read.doc;
    // The signature the person's card said the copy's replaces, if it said so (`importAskSignature`).
    const signatureReplaces = await importAskSignature(deps.db, {
      accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint, since: ask.askedAt,
    });
    // Account row shared (exclusive deadlocks writers that read it after the counter); the mailbox row is the merge's.
    let retiredRules = 0;
    await fencedAccountWrite(deps.db, { accountId: deps.accountId }, async (tx) => {
      ({ retiredRules } = await applyOrganizerProfile(tx as LedgerTx, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, doc, fingerprint, now, signatureReplaces,
      }));
      // THE SETTINGS DOORBELL: the card waiting on this press re-asks at the drain that carries it.
      await recordChanges(tx as LedgerTx, [
        { accountId: deps.accountId, entityType: "settings", entityId: deps.accountId, op: "update" },
      ]);
    });
    log("organizer_profile_import_answered", { mailboxId: deps.mailboxId, accountId: deps.accountId, outcome: "imported", retiredRules });
  }

  /** Answer an ask with a refusal (compare-and-set on its ticket) and ring the settings doorbell. */
  private async closeImportAsk(
    fingerprint: string, reason: ImportAskRefusal, log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    // Rule keys before the mailbox row, as every rules writer: a Screener decision takes the counter, then that row.
    await fencedAccountWrite(deps.db, { accountId: deps.accountId }, async (tx) => {
      await lockAccountRuleKeys(tx as Tx, deps.accountId);
      await fenceErased(tx as Tx, dialect(tx), { accountId: deps.accountId, mailboxId: deps.mailboxId, mailboxLock: "update" });
      if (!(await resolveImportAsk(tx, {
        accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint, outcome: "refused", reason,
      }))) return;
      await recordChanges(tx as LedgerTx, [
        { accountId: deps.accountId, entityType: "settings", entityId: deps.accountId, op: "update" },
      ]);
    });
    log("organizer_profile_import_answered", { mailboxId: deps.mailboxId, accountId: deps.accountId, outcome: reason });
  }

  /**
   * THE LAST WRITE BEFORE THIS INSTALL LETS THE MAILBOX GO — the tick with its debounce spent,
   * so a decision made since the last write reaches the mailbox before the claim leaves. At most
   * two ticks (an answer's release, then the write), and no I/O when the store already says what
   * the last write said. `kept_other`: a newer-format document stands, which this install may
   * not overwrite; a found or declined one no longer does, because the write publishes beside it
   * (beside a copy under this install's id that is not its own it writes nothing until the person
   * answers, Not now included: `not_saved` before that).
   * Each tick first asks whether the pass's permit stood down, the drain's own publish rule: a
   * mailbox that changed hands is not written. Never throws.
   *
   * `leaving.gap`: the release's own flush leaves where the gap began (RULING-026 lane A), so the
   * install that organizes next opens its window there. Carried only by this call's ticks; a store
   * that never published writes nothing to carry it.
   */
  async flushBeforeLeaving(
    authority: OrganizerWriteAuthority, pinned?: MailboxAdapter, leaving?: { gap: ProfileGap },
  ): Promise<SettingsLeft> {
    const { deps } = this;
    const adapter = pinned ?? deps.adapter;
    if (!hasProfileIo(adapter)) return "saved";
    const newerHeld = (): boolean => this.holdNewerV !== null || this.blockedByNewer;
    const settled = async (): Promise<boolean> => {
      const { payload, preferences } = await serializeOrganizerProfileCounted(deps.db, deps.accountId, deps.mailboxId);
      if (this.lastWrittenFingerprint === null && isEmptyProfilePayload(payload)) return true;
      // A press since the last write is a decision too: it reaches the mailbox before the claim leaves.
      return !newerHeld() && profileFingerprint(payload) === this.lastWrittenFingerprint
        && gapKeyOf(this.leavingGap ?? undefined) === this.lastWrittenGap
        && this.preferencesWritten(preferencesKeyOf(preferences));
    };
    this.leavingGap = leaving?.gap ?? null;
    // Not saved stands, for `settingsLeftOnlyHere`, until a write lands.
    const unsaved = (): SettingsLeft => {
      this.refusedSinceLanded = true;
      return "not_saved";
    };
    try {
      for (let tick = 0; tick < 2; tick += 1) {
        if (this.seeded && await settled()) return "saved";
        const wasHeld = this.seeded && newerHeld();
        const failures = this.failuresNoted;
        if (leaseStoodDown(authority)) return unsaved();
        this.lastAttemptAt = 0;
        await this.onOrganize(adapter);
        if (this.failuresNoted !== failures) return unsaved();
        /* A hold that one tick did not release has no answer on record: nothing more to write. */
        if (wasHeld && newerHeld()) break;
      }
      if (await settled()) return "saved";
      return newerHeld() ? "kept_other" : unsaved();
    } catch {
      return unsaved();
    } finally {
      this.leavingGap = null;
    }
  }

  /**
   * The read-on-takeover. Throws only through `onOrganize`'s catch, which retries next tick.
   * Answers whether it took a statement of the found copy into the store ({@link takeInStated}).
   */
  private async seed(
    io: ProfileIo,
    local: OrganizerProfilePayload,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<boolean> {
    const read: ProfileReadResult = await readOrganizerProfile(io, { ownSince: await this.ownSince(), owns: await this.owns() });
    /* WHAT THE FOUND COPY STATES FOR EVERY INSTALL is taken in before any arm below, whoever wrote the copy
       and whatever is asked about its payload: the key is outside the payload, so it is no part of the
       question, and no answer to it is waited for. */
    const took = read.state === "found" && await this.takeInStated(read.doc, log);
    await this.seedArms(io, local, read, log);
    return took;
  }

  /**
   * A found copy's statements, taken into the store's row in a transaction of their own: only a statement
   * newer than the held one moves it, and a copy that states nothing costs nothing and clears nothing.
   * A value the store refuses (a data or an integrity error) takes nothing in and never throws: the copy is
   * anyone's to write, and what the store refuses must not stop the seed or a tick. Any other failure (the
   * pool, a lock, the connection) is thrown, so the seed or the look runs again on the next tick before a
   * copy of this store's own is written over the one that states it.
   */
  private async takeInStated(
    doc: OrganizerProfileDoc, log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<boolean> {
    const { deps } = this;
    const now = (deps.now ?? ((): Date => new Date()))();
    const stated = adoptableProfilePreferences(doc, now);
    if (statesNothing(stated)) return false;
    let moved: Array<keyof ProfilePreferences>;
    try {
      moved = await fencedAccountWrite(deps.db, { accountId: deps.accountId }, (tx) =>
        adoptProfilePreferences(tx as LedgerTx, { accountId: deps.accountId, doc, now }));
    } catch (err) {
      // Taken as refused only where the store says so: SQLSTATE class 22 (data) or 23 (integrity).
      const code = (err as { code?: unknown } | null)?.code ?? (err as { cause?: { code?: unknown } } | null)?.cause?.code;
      if (typeof code !== "string" || !(code.startsWith("22") || code.startsWith("23"))) throw err;
      // The members by name, never a value.
      log("profile_preferences_not_taken", { mailboxId: deps.mailboxId, accountId: deps.accountId, members: Object.keys(stated) });
      return false;
    }
    if (moved.length === 0) return false;
    // The members by name, never a value.
    log("profile_preferences_adopted", { mailboxId: deps.mailboxId, accountId: deps.accountId, members: moved, by: "organizer" });
    return true;
  }

  /** The seed's arms over the folder's reading: what stands there decides the hold, the baseline and the question. */
  private async seedArms(
    io: ProfileIo,
    local: OrganizerProfilePayload,
    read: ProfileReadResult,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    // The preflight (`armHoldFromFolder`) may have armed a hold on a document this read no
    // longer sees — expunged, replaced, or converged-onto in the window between attach and the
    // first tick. The seed is the authoritative reading, so each arm below SUPERSEDES the
    // provisional hold with what the folder actually asks (a hold with no
    // document behind it would suppress screening and write-behind for ever, with nothing for
    // the confirm surface to answer) — and each arm clears it only AFTER its own fallible reads
    // have answered (a clear ahead of a read that then throws strands the
    // mailbox unheld until the retry, with `armed` already remembering a preflight that DID
    // complete).
    const clearProvisionalHold = (): void => {
      this.holdFingerprint = null;
      this.holdNewerV = null;
      this.holdSince = null;
    };
    const detected = (state: string): void => {
      log("organizer_profile_detected", { mailboxId: deps.mailboxId, accountId: deps.accountId, state });
    };
    /* The first pass after an attach counts the folder, whatever it holds — except beside a newer
       format, where nothing is removed at all. */
    if (read.state !== "newer") this.tidyOwed = true;
    switch (read.state) {
      case "none":
        clearProvisionalHold();
        detected("none");
        await this.lapseStaleMarker(read, null, log);
        return;
      case "unreadable":
        // Nothing recoverable in a corrupt copy of our own bookkeeping; the next flush replaces it.
        clearProvisionalHold();
        detected("unreadable");
        await this.lapseStaleMarker(read, null, log);
        return;
      case "newer": {
        this.blockedByNewer = true;
        // The routing hold too (round 2): the mailbox travels with decisions this build cannot
        // read; until the user answers the update-or-dismiss question, the gate adopts placement
        // rather than re-screening past them. ARM-THEN-VERIFY (round 11): the wall this arm
        // raises is permanent, so the hold must exist before any fallible read — a fault after
        // `blockedByNewer` with the hold unarmed would leave this attachment screening past an
        // unanswered question with nothing ever retrying. An already-dismissed version is
        // released by the verify; a fault leaves the hold armed, the reversible direction
        // (routing reads the dismissal every cycle, and the next write-due tick releases the hold).
        clearProvisionalHold();
        this.holdNewerV = read.v;
        this.holdSince = (this.deps.now ?? ((): Date => new Date()))();
        detected("newer");
        // The marker BEFORE the verify (round 19): it states the found fact, true whatever the
        // answer says, and `writeMarker` never throws (a refused write is owed and retried) —
        // while a verify that faults would exit the tick with the marker never attempted and
        // the standing-question ticks never retrying it.
        await this.writeMarker({ state: "newer", v: read.v }, log);
        if (await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: read.v,
        })) {
          this.holdNewerV = null;
          this.holdSince = null;
        }
        return;
      }
      case "found": {
        // The copy's name (hold, markers, answers, seen) and its payload (the dirty check's baseline).
        const docFingerprint = profileCopyKey(read.doc, read.installId);
        const docPayload = profileFingerprint(read.doc);
        // Every copy that is not this store's own is kept for the person's answer, whatever its age.
        await this.discoverKept(io, local, true);
        // Our id on a copy older than this store's row is a gone store's: asked about, never ours to replace.
        const ours = await this.isOwn(read);
        const second = Math.floor(Date.parse(read.doc.updatedAt) / 1000);
        if (ours) this.currentOwnSecond = second;
        /* OURS NEWEST, AND A QUESTION STILL STANDING BESIDE IT: the restart shape of a hold, since
           this install publishes beside the document it asks about. The marker names it; a copy under
           our id that it does not name is ours when this store recorded writing it, even when a clock set
           back dated it before our row; any other (a later life's, a gone store's) is kept beside it. */
        const marked = read.installId === deps.self.installId ? await this.markerQuestion(io, local) : null;
        const asked = marked !== null && marked.fingerprint !== docFingerprint ? marked : null;
        if (asked !== null) {
          clearProvisionalHold();
          if (ours || (second < await this.ownSince() && (await this.recorded()).has(second))) this.lastWrittenFingerprint = docPayload;
          this.noteLocator(asked.installId, asked.doc);
          this.holdFingerprint = asked.fingerprint;
          this.holdSince = (this.deps.now ?? ((): Date => new Date()))();
          detected("found");
          return;
        }
        // Our own copy says which window it published; a foreign one's never stands for ours.
        if (ours) this.lastWrittenScreening = screeningKeyOf(read.doc.screening);
        // And which gap: a key our last release left is dropped by the next write.
        if (ours) this.lastWrittenGap = gapKeyOf(read.doc.gap);
        // And what it stated for every install; another organizer's copy never stands for ours here either.
        if (ours) this.lastWrittenPreferences = preferencesKeyOf(read.doc.preferences);
        if (ours || localSaysWhatTheDocumentSays(local, read.doc) || onlyAWindow(read.installId, read.doc, deps.self.installId)) {
          // Our own previous write (stale or not), or a foreign one that says exactly what we
          // would say or only its window: seed the dirty check from it and let write-behind do its ordinary work.
          // A foreign-but-identical document is ours to replace on the next change — record it,
          // or the engine's foreign refusal would deadlock the first post-convergence write.
          clearProvisionalHold();
          this.lastWrittenFingerprint = docPayload;
          if (!ours) this.seenForeignFingerprints.add(docFingerprint);
          detected(ours ? "found_own" : "found_in_sync");
          await this.lapseStaleMarker(read, local, log);
          // Kept copies beside it are asked about, the newest with no answer here first.
          const queued = this.kept.length === 0 ? null : await this.nextKept(io, local);
          if (queued !== null) await this.commitNextHold(queued, log);
          return;
        }
        // Imported or saved before a restart: answered, and its copy goes once the store's is in the mailbox.
        if (await profileImportWriteReleased(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: docFingerprint })) {
          clearProvisionalHold();
          this.seenForeignFingerprints.add(docFingerprint);
          detected("resolved");
          const queued = this.kept.length === 0 ? null : await this.nextKept(io, local);
          if (queued !== null) await this.commitNextHold(queued, log);
          return;
        }
        clearProvisionalHold();
        this.noteLocator(read.installId, read.doc);
        this.holdFingerprint = docFingerprint;
        this.holdNewerV = null;
        this.holdSince = (this.deps.now ?? ((): Date => new Date()))();
        detected("found");
        await this.writeMarker({ state: "found", doc: read.doc, installId: read.installId, fingerprint: docFingerprint, heldForImport: true }, log);
        return;
      }
    }
  }

  /**
   * The durable half of the surfacing — one `audit_log` row per DISTINCT found document, which
   * is what the confirm-import flow reads. Deduplicated on the document's fingerprint so a
   * worker that re-attaches every deploy does not accumulate one marker per restart.
   */
  /**
   * ONCE PER INTERVAL, WHEN THERE IS NOTHING TO WRITE: read what the folder actually holds.
   * The fingerprint comparison cannot see two failure shapes from a transient overlap the lease
   * permits for one cycle: (a) TWO documents from two writers, neither store ever changing again, so
   * nothing expunges the loser; (b) a foreign document that OVERWROTE ours with no local change to
   * trigger a write. (a) owes a tidy, which removes superseded copies and never appends. (b) forces
   * the dirty check open after recording what was seen, and the next tick's write supersedes
   * through the engine's foreign gate, so nothing is expunged unsurfaced.
   */
  private async verifyFolder(
    io: ProfileIo,
    local: OrganizerProfilePayload,
    screening: ProfileScreening,
    books: Books,
    preferences: ProfilePreferences,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    const read: ProfileReadResult = await this.readRetained(io);
    switch (read.state) {
      case "none":
        // Deleted by hand. The message's own preamble promises a fresh copy when settings next
        // CHANGE — so the dirty check stays closed and nothing is rewritten now.
        return;
      case "unreadable":
        // A corrupt copy of bookkeeping carries nothing recoverable; replace it on the next tick.
        this.lastWrittenFingerprint = null;
        return;
      case "newer":
        this.blockedByNewer = true;
        // The routing hold rides along, exactly as on the write path's `newer` arm one function
        // up (round 8): the wall this flag raises would otherwise outlive the only look that
        // saw the newer document. ARM-THEN-VERIFY (round 11), as at the other two newer sites.
        this.holdNewerV = read.v;
        this.holdSince = (deps.now ?? ((): Date => new Date()))();
        log("organizer_profile_detected", { mailboxId: deps.mailboxId, accountId: deps.accountId, state: "newer" });
        // Marker before the fallible verify — see the seed's newer arm (round 19).
        await this.writeMarker({ state: "newer", v: read.v }, log);
        if (await profileImportResolutionExists(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, newerV: read.v,
        })) {
          this.holdNewerV = null;
          this.holdSince = null;
        }
        return;
      case "found": {
        const docFingerprint = profileCopyKey(read.doc, read.installId);
        const ours = await this.isOwn(read);
        /* Copies beside the current document are the tidy's to remove. Reopening the dirty check
           to heal them wrote a NEW copy each time, which is how a folder whose removals never
           stuck grew by one per interval. */
        if (read.residue > 0) this.tidyOwed = true;
        // The held record is the question this organizer asks, never mid-flight residue.
        if (this.holdFingerprint !== null && docFingerprint === this.holdFingerprint) return;
        if (localSaysWhatTheDocumentSays(local, read.doc)) {
          /* ANOTHER INSTALL'S COPY THAT SAYS WHAT THE STORE SAYS, met by an organizer that kept its life across
             it (no hand-over seen, so nothing reset what its last write stated): its statement is taken in as
             at every takeover, and where the copy then states other than the row, the dirty check opens, so
             the next write states the row's pairs. The one rule decides, so two such organizers end on the
             later statement and stop. */
          let stated = preferences;
          if (!ours) {
            if (await this.takeInStated(read.doc, log)) stated = await readStatedPreferences(deps.db, deps.accountId);
            if (preferencesKeyOf(stated) !== preferencesKeyOf(read.doc.preferences)) this.lastWrittenPreferences = null;
          }
          if (read.encoded === false) await this.reencodeOnce(io, local, screening, books, stated, read, log);
          return;
        }
        if (ours) {
          this.currentOwnSecond = Math.floor(Date.parse(read.doc.updatedAt) / 1000);
          // Our own write that our memory does not match (another process sharing our install
          // id, or memory lost to a code path we did not foresee): trust the store, rewrite.
          this.lastWrittenFingerprint = profileFingerprint(read.doc);
          return;
        }
        /* A copy under our id that is not ours (a later life's, a gone store's) is found settings: the
           question, never surfaced for a supersede unless an import or a replace answered it. */
        if (read.installId === deps.self.installId && !(await profileImportWriteReleased(deps.db, {
          accountId: deps.accountId, mailboxId: deps.mailboxId, fingerprint: docFingerprint,
        }))) {
          if (this.holdFingerprint === null) {
            this.lastWrittenFingerprint = null;
            await this.commitNextHold({ kind: "found", fingerprint: docFingerprint, doc: read.doc, installId: read.installId }, log);
          }
          return;
        }
        // A differing foreign document under an established organizer — surface, record, and
        // let the next write supersede it. The same posture as the write path's `foreign` arm.
        this.seenForeignFingerprints.add(docFingerprint);
        this.lastWrittenFingerprint = null;
        log("organizer_profile_detected", { mailboxId: deps.mailboxId, accountId: deps.accountId, state: "found_midflight" });
        await this.writeMarker({ state: "found", doc: read.doc, installId: read.installId, fingerprint: docFingerprint, heldForImport: false }, log);
        return;
      }
    }
  }

  /**
   * A SETTINGS MESSAGE IN THE PLAIN FORM IS REWRITTEN ONCE, by the holder, in the escaped form this
   * build writes: same configuration, so no fingerprint moves. At most once per (mailbox, folder
   * generation) per process, whatever the write answered: a server that rewrites stored bytes would
   * otherwise read `encoded: false` after every write. Never from a reader (`onOrganize` runs only
   * on the organizing arm), and the memo is never persisted.
   */
  private async reencodeOnce(
    io: ProfileIo,
    local: OrganizerProfilePayload,
    screening: ProfileScreening,
    books: Books,
    preferences: ProfilePreferences,
    read: Extract<ProfileReadResult, { state: "found" }>,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    const key = JSON.stringify([deps.self.installId, deps.mailboxId, String(read.generation)]);
    if (REENCODED.has(key)) return;
    REENCODED.add(key);
    const now = (deps.now ?? ((): Date => new Date()))();
    const doc = makeProfileDoc(local, {
      updatedAt: now, producer: { kind: deps.self.kind, version: deps.producerVersion }, screening, ...books,
      // The rewrite replaces the copy whole, so it states what the store's row states, as every write does.
      preferences,
    });
    const keep = this.retained();
    const found = this.found();
    // The record as it stands now, as before every write.
    this.recordedSeconds = undefined;
    const result = await writeOrganizerProfile({
      io, doc, installId: deps.self.installId, tidyMode: deps.tidyMode ?? "remove", now, ownSince: await this.ownSince(),
      owns: await this.owns(), beforeAppend: (second) => this.vouch(second),
      ...(keep === undefined ? {} : { retain: keep }),
      ...(found === undefined ? {} : { found }),
      kept: [...await this.keptElsewhere(), ...this.stillUnpublished()],
      replaceable: [
        profileCopyKey(read.doc, read.installId),
        ...(this.lastWrittenFingerprint === null ? [] : [this.lastWrittenFingerprint]),
        ...this.seenForeignFingerprints,
      ],
      log: (event, detail) => { log(event, { ...detail, mailboxId: deps.mailboxId, accountId: deps.accountId }); },
    });
    if (result.written) {
      this.lastWrittenFingerprint = profileFingerprint(doc);
      this.lastWrittenScreening = screeningKeyOf(screening);
      this.lastWrittenGap = GAP_ABSENT;
      this.lastWrittenPreferences = preferencesKeyOf(preferences);
      this.currentOwnSecond = Math.floor(now.getTime() / 1000);
      this.refusedSinceLanded = false;
      if (result.owed === true) this.tidyOwed = true;
      this.answersPublished();
    } else if (result.reason === "cleanup_owed") {
      this.tidyOwed = true;
    }
    log("profile_reencoded", {
      mailboxId: deps.mailboxId, accountId: deps.accountId, written: result.written,
      ...(result.written ? {} : { reason: result.reason }),
    });
  }

  private async writeMarker(
    fact: MarkerFact,
    log: (event: string, detail: Record<string, unknown>) => void,
  ): Promise<void> {
    const { deps } = this;
    try {
      const fingerprint = fact.state === "found" ? fact.fingerprint
        : fact.state === "lapsed" ? (fact.fingerprint ?? null) : null;
      const heldForImport = fact.state === "found" ? fact.heldForImport : false;
      const [latest] = await deps.db.select({ payload: auditLog.payload })
        .from(auditLog)
        .where(and(eq(auditLog.accountId, deps.accountId), eq(auditLog.action, PROFILE_FOUND_AUDIT_ACTION)))
        .orderBy(desc(auditLog.createdAt))
        .limit(1);
      const prior = latest?.payload as {
        mailboxId?: string; fingerprint?: string | null; state?: string; heldForImport?: boolean;
        v?: number;
      } | null | undefined;
      // The version is part of a `newer` fact's identity: a dismissed v2 marker must not
      // swallow the detection of a v3 — each later format is a NEW fact the confirm surface
      // has not answered.
      const v = fact.state === "newer" ? fact.v : fact.state === "lapsed" ? (fact.v ?? null) : null;
      if (prior && prior.mailboxId === deps.mailboxId && prior.state === fact.state
        && (prior.fingerprint ?? null) === fingerprint && (prior.heldForImport ?? false) === heldForImport
        && (prior.v ?? null) === v) {
        // The current fact is ALREADY durable — deduplicated, not skipped — so any older fact
        // still owed from a failed write is stale here too: retried later it
        // would file AFTER this one and become the "latest" marker over the question the folder
        // actually asks. EXCEPT when the landing fact is a LAPSE (round 14): a lapse closes the
        // subject it names only through a held marker that EXISTS, so an owed `found`/`newer`
        // fact must survive the lapse landing and file above it — dropping it would leave the
        // reader walking past the lapse onto an older unmatched question and reporting it open.
        if (fact.state !== "lapsed") this.markerPending = null;
        return;
      }
      /* A HELD COPY THAT TURNED OFF FILING IMPERSONATIONS TO SPAM (mail 0184) turns it off here at once,
         before its marker, so a marker on record means the switch moved: the key can only turn filing
         off, so it waits for no Import, and Not now keeps it. Its own transaction takes the settings
         row after the account fence, as every settings writer does. */
      if (fact.state === "found" && heldForImport && fact.doc.impersonationFiling === false) {
        const at = (deps.now ?? ((): Date => new Date()))();
        await fencedAccountWrite(deps.db, { accountId: deps.accountId }, async (tx) => {
          await tx.insert(accountSettings).values({ accountId: deps.accountId, impersonationFilingOffAt: at, updatedAt: at })
            .onConflictDoUpdate({
              target: accountSettings.accountId, set: { impersonationFilingOffAt: at, updatedAt: at },
              setWhere: isNull(accountSettings.impersonationFilingOffAt),
            });
          await recordChanges(tx as LedgerTx, [
            { accountId: deps.accountId, entityType: "settings", entityId: deps.accountId, op: "update" },
          ]);
        });
      }
      /* THE MARKER RINGS THE SETTINGS DOORBELL, in its own transaction: the card is asked for at
         the find, not at a client's next poll. The row re-materializes the account's unchanged
         settings, so no consent stamp moves; what moves is the mirror record's seq, which every
         card keys its re-ask on. Fenced like every account write the sweep must outrun. */
      await fencedAccountWrite(deps.db, { accountId: deps.accountId, mailboxId: deps.mailboxId }, async (tx) => {
        await tx.insert(auditLog).values({
          accountId: deps.accountId,
          action: auditAction(PROFILE_FOUND_AUDIT_ACTION),
          payload: fact.state === "found"
            ? {
              mailboxId: deps.mailboxId, state: fact.state, fingerprint, heldForImport,
              /* The writer's install id beside `updatedAt`: the import's re-read finds the held
                 record by both (`ProfileLocator`), whatever this install has written since. */
              installId: fact.installId,
              updatedAt: fact.doc.updatedAt, producer: fact.doc.producer,
              counts: {
                screener: fact.doc.screener.length,
                rules: fact.doc.rules.length,
                notifyRules: fact.doc.notifyRules.length,
                tagNames: fact.doc.tagNames.length,
                awayResponder: fact.doc.awayResponder === null ? 0 : 1,
                signature: signatureOf(fact.doc).signatureReceipt === undefined ? 0 : 1,
                ...((fact.doc.removedRules?.length ?? 0) > 0 ? { removedRules: fact.doc.removedRules!.length } : {}),
              },
              // The copy's signature by its receipt: the offer compares it with this mailbox's own.
              ...signatureOf(fact.doc),
            }
            : { mailboxId: deps.mailboxId, state: fact.state, fingerprint, heldForImport, v },
          inverse: null,
        });
        await recordChanges(tx as LedgerTx, [
          { accountId: deps.accountId, entityType: "settings", entityId: deps.accountId, op: "update" },
        ]);
      });
      // A marker that LANDED supersedes any older fact still owed from a failed write (review
      // round 9): retrying the stale one later would file it AFTER this row and make it the
      // "latest" marker — an answered or replaced question resurrected over the current one,
      // which the confirm surface and the backstop predicate both read newest-first. A LAPSE
      // landing is the one exception (round 14) — see the dedup arm above.
      if (fact.state !== "lapsed") this.markerPending = null;
    } catch (err) {
      // The log line beside the detection already carries the fact for an operator; the DURABLE
      // record is owed to the confirm flow, so it is kept pending and retried next tick rather
      // than forgotten — and it must never abort a sync to get itself written.
      this.markerPending = fact;
      log("organizer_profile_marker_failed", {
        mailboxId: deps.mailboxId, accountId: deps.accountId,
        err,
      });
    }
  }
}

/** A detection the confirm flow must be able to read durably. See {@link OrganizerProfileSync.writeMarker}. */
type MarkerFact =
  | { state: "found"; doc: OrganizerProfileDoc; installId: string | null; fingerprint: string; heldForImport: boolean }
  | { state: "newer"; v: number }
  /**
   * A held question the folder no longer asks — see `commitNextHold` and `lapseStaleMarker`.
   * NAMES THE SUBJECT IT LAPSES: a reader honours a lapse only against the
   * held marker it names, so a stale process's lapse — derived from a folder snapshot that
   * predates a successor's newly-armed question — cannot hide that question. `fingerprint` for
   * a found subject, `v` for a newer one; `latestProfileFoundMarker` implements the reading.
   */
  | { state: "lapsed"; fingerprint?: string | null; v?: number | null };

/**
 * THE READER'S SIDE — caching the organizer's document in `mailbox_profile_mirror` (mail 0094).
 * An install that only READS has responder/rule/window/signature rows nothing acts on (the ones in
 * force are in the organizer's published document), and ruling 6's Critical is that the panes rendered
 * the local rows; so the reader caches the document it sees and `GET /mailboxes/:id/profile` serves
 * that. Here, not beside the reader arms, so `apps/worker`'s hosted reader and `apps/sidecar`'s local
 * one share one implementation (the sidecar already imports `@ohmail/organizer/profile`). THE PAIR
 * (`uidvalidity`, `uid`) is written together or not at all, the generation taken from {@link
 * ProfileReadResult}'s `found` arm inside the fetch lock; a `null` generation ⇒ no usable locator, no write.
 */

/** What one mirror pass did, for the log and for the tests. */
export type MirrorOutcome =
  | { state: "written"; generation: number | bigint; uid: number }
  /** The folder holds no document — a stale cached copy is DISCARDED rather than left standing. */
  | { state: "discarded"; reason: "no_document" }
  /** Nothing was touched, and the reason distinguishes "could not look" from "nothing there". */
  | {
    state: "kept";
    reason: "unreadable" | "newer" | "no_read_io" | "read_failed" | "within_cadence";
  }
  | { state: "skipped"; reason: "no_generation" | "no_uid" };

export interface MirrorDeps {
  db: Tx;
  accountId: string;
  mailboxId: string;
  /** The APPEND-less read. Built by the caller from its live adapter; see the reader arms. */
  io: ProfileIo;
  now: Date;
  log: (event: string, detail: Record<string, unknown>) => void;
}

/**
 * READ THE ORGANIZER'S DOCUMENT ONCE AND CACHE IT — once per CADENCE. Never throws: a profile IO
 * failure is a mailbox fault for the logs, and a one-poll-stale cache beats an invented absence. A
 * reader's view is at most ONE CADENCE + ONE POLL behind: {@link DEFAULT_PROFILE_FLUSH_INTERVAL_MS}
 * (5 min) plus the reader arm's 60 s `pollIntervalMs` — the public note says "every few minutes". The
 * row's `read_at` turns per-poll calls into one read per cadence (2026-09-02 removed a per-30 s fetch;
 * `FakeMetaFolder.profileReads` counts it), used instead of the `(uidvalidity, uid)` pair because the
 * pair needs a current listing whose search lives in the fetch and `LeasePeek` carries neither. The
 * four answers differ: `found` ⇒ REPLACE the row WHOLE; `none` ⇒ DELETE (renumber case too);
 * `unreadable` ⇒ LEAVE ALONE; `newer` ⇒ left alone, not parsed. */
/* THE CADENCE'S SECOND SOURCE, without which the bound is vacuous where it matters most.
 * The row's `read_at` bounds a mailbox whose organizer HAS published; the commoner state is a reader
 * on a mailbox whose organizer published NOTHING, where the read answers `none`, `none` DELETES rather
 * than writing, so no `read_at` is stamped and a row-only cadence reads every poll for ever (measured:
 * nine cycles, nine reads). So the last ATTEMPT is remembered in process, keyed by account and mailbox
 * — in process because the fact is about OUR POLLING, and a restart paying one extra read beats a
 * lying row shape. The key is joined with `JSON.stringify`, not a separator, because a control byte in
 * a key is a defect this repository has already paid for.
 */
const lastMirrorAttemptAt = new Map<string, number>();

/** Tests only: forget the in-process cadence, so a case can drive the same mailbox twice. */
export function forgetMirrorCadence(): void { lastMirrorAttemptAt.clear(); }

export async function syncProfileMirror(deps: MirrorDeps): Promise<MirrorOutcome> {
  /* ── THE CADENCE GATE. One SELECT of the row this function itself wrote, and no IO at all. ──
   *
   * `read_at` is stamped by the upsert below, so the row carries the age of the copy it holds. A
   * copy younger than the cadence is served as it stands and the document is NOT read.
   *
   * A stamp in the FUTURE is not "very fresh". Clock skew, or a pass that stamped ahead, would
   * otherwise pin the row for as long as the skew lasted — the shape that stranded rows on a
   * shared table before. A negative age therefore falls through and reads. */
  const memoKey = JSON.stringify([deps.accountId, deps.mailboxId]);
  const [cached] = await deps.db.select({ readAt: mailboxProfileMirror.readAt })
    .from(mailboxProfileMirror)
    .where(and(
      eq(mailboxProfileMirror.mailboxId, deps.mailboxId),
      eq(mailboxProfileMirror.accountId, deps.accountId),
    ))
    .limit(1);
  /* The most recent EVIDENCE of a read, from either source. The durable stamp wins when it is the
   * newer of the two, so a restart cannot make a fresh cached copy look unread. */
  const stamps: number[] = [];
  const attempted = lastMirrorAttemptAt.get(memoKey);
  if (attempted !== undefined) stamps.push(attempted);
  if (cached !== undefined && cached.readAt !== null) stamps.push(new Date(cached.readAt).getTime());
  if (stamps.length > 0) {
    const ageMs = deps.now.getTime() - Math.max(...stamps);
    if (ageMs >= 0 && ageMs < DEFAULT_PROFILE_FLUSH_INTERVAL_MS) {
      return { state: "kept", reason: "within_cadence" };
    }
  }
  /* Stamped BEFORE the read, so a read that throws still costs one cadence rather than being
   * retried every poll — the `read_failed` arm keeps the cached copy for the same reason. */
  lastMirrorAttemptAt.set(memoKey, deps.now.getTime());

  let read: ProfileReadResult;
  try {
    read = await readOrganizerProfile(deps.io);
  } catch (err) {
    /* THE THROWN VALUE IS PASSED WHOLE — {@link OrganizerProfileSync.noteFailure}'s rule, and
     * this site was the one that did not follow it. Pre-stringifying it gave the logger a string
     * to classify, so every line read `errorClass: "String"` with no code and no cause, and the
     * `Error`'s driver-written message was published as `errorText` — the one thing the `err`
     * slot exists to discard. Measured on a reader: 47 lines over nine hours, none of which named
     * the refusal. Handed the value, the logger derives class, `code` and one wrapper of cause. */
    deps.log("profile_mirror_read_failed", {
      mailboxId: deps.mailboxId, accountId: deps.accountId,
      ...(err instanceof ProfileUnavailableError ? { op: err.op } : {}),
      err,
      reason: "could not read the organizer's settings document; the cached copy is left as it is",
    });
    return { state: "kept", reason: "read_failed" };
  }
  return applyProfileRead(deps, read);
}

/**
 * WHAT TO DO WITH EACH OF THE FOUR ANSWERS — split from the read above, and the split is a testable
 * seam. The decision logic must be driven through every union member, and an ES module namespace
 * cannot be monkey-patched, so a test would otherwise have to replace the whole document engine.
 * Taking the already-read result as an argument makes each answer a plain call, and leaves
 * {@link syncProfileMirror} with one behaviour of its own worth a case (a read that THROWS keeps the
 * cached copy), drivable through a real `ProfileIo` that fails the way one fails.
 */
export async function applyProfileRead(
  deps: Omit<MirrorDeps, "io">, read: ProfileReadResult,
): Promise<MirrorOutcome> {
  if (read.state === "unreadable" || read.state === "newer") {
    deps.log("profile_mirror_kept", {
      mailboxId: deps.mailboxId, accountId: deps.accountId, state: read.state,
      reason: read.state === "newer"
        ? "the document was written by a newer ohmail; it is not parsed and the cached copy stands"
        : "the document could not be read; a transient fault must not read as cleared settings",
    });
    return { state: "kept", reason: read.state };
  }

  if (read.state === "none") {
    /* THE DISCARD, AND IT IS A DELETE RATHER THAN A NULLED ROW. A missing row is how this table
       spells "we have no document"; a row of nulls would be indistinguishable from a document that
       says nothing, and `readMailboxProfile` distinguishes exactly those two. */
    /* The discard and its change row commit together: a reading surface still holding the
       arrangement this row carried learns from the delta that it is gone. */
    const gone = await fencedAccountWrite(
      deps.db as unknown as Tx,
      { accountId: deps.accountId, mailboxId: deps.mailboxId },
      async (tx) => {
        const rows = await tx.delete(mailboxProfileMirror)
          .where(and(
            eq(mailboxProfileMirror.mailboxId, deps.mailboxId),
            eq(mailboxProfileMirror.accountId, deps.accountId),
          ))
          .returning({ mailboxId: mailboxProfileMirror.mailboxId });
        if (rows.length > 0) {
          await recordMailboxProfileChange(tx as unknown as LedgerTx, deps.accountId, deps.mailboxId);
        }
        return rows;
      },
    );
    if (gone.length > 0) {
      deps.log("profile_mirror_discarded", {
        mailboxId: deps.mailboxId, accountId: deps.accountId,
        reason: "the mailbox holds no settings document, so the cached copy addressed nothing",
      });
    }
    return { state: "discarded", reason: "no_document" };
  }

  // `found`. The generation and the uid came from one lock — see the header.
  const generation = read.generation;
  if (generation === null) {
    deps.log("profile_mirror_skipped", {
      mailboxId: deps.mailboxId, accountId: deps.accountId,
      reason: "the server reported no folder generation, so the document's uid is not a usable "
        + "locator — nothing is cached rather than caching a uid that means nothing",
    });
    return { state: "skipped", reason: "no_generation" };
  }
  const uid = typeof read.ref === "number" && Number.isInteger(read.ref) && read.ref > 0
    ? read.ref : null;
  if (uid === null) {
    deps.log("profile_mirror_skipped", {
      mailboxId: deps.mailboxId, accountId: deps.accountId,
      reason: "the document carried no usable uid, so there is no locator to remember it by",
    });
    return { state: "skipped", reason: "no_uid" };
  }

  /* REPLACED WHOLE. Every column in the SET, deliberately: a partial update is how a row ends up
     carrying one generation's uid beside another generation's number, and that row would be served
     as a current document by a locator that addresses something else. */
  /* THROUGH THE SEAM, WITH THE MAILBOX. This cache holds correspondent addresses, rule text and
     away-reply content — the rows `mailbox-erasure.ts` sweeps by name — and the fetch above began
     before the erasure did. An UPSERT, so it creates: without the fence the swept cache comes
     straight back, and `mailbox_profile_mirror` has no key to anything the sweep deletes. */
  const epoch = typeof generation === "bigint" ? generation : BigInt(generation);
  /* WHAT THE COPY STATES FOR EVERY INSTALL is taken into this store's own row in the same transaction as
     the copy it came in: a reader shows what the person stated on the install that organizes. A copy
     that states nothing, as an organizer that does not know the key writes it, takes no lock here,
     changes nothing and clears nothing. */
  const takes = !statesNothing(adoptableProfilePreferences(read.doc, deps.now));
  let adopted: Array<keyof ProfilePreferences> = [];
  await fencedAccountWrite(
    deps.db as unknown as Tx,
    // The mailbox is fenced below, after the settings row, where a statement is taken in.
    takes ? { accountId: deps.accountId } : { accountId: deps.accountId, mailboxId: deps.mailboxId },
    async (tx) => {
      if (takes) {
        /* THE SETTINGS ROW BEFORE THE MAILBOX'S, the order every settings writer keeps (a save that holds
           the settings row and then writes this mailbox's row would otherwise wait on this pass while
           this pass waits on it). */
        await lockSettingsStamp(tx as unknown as LedgerTx, deps.accountId, deps.now);
        await fenceErased(tx, dialect(tx), { accountId: deps.accountId, mailboxId: deps.mailboxId });
      }
      /* THE CHANGE ROW RIDES A NEW DOCUMENT, not every cadence's re-stamp. A document is one
         immutable message, so the same (uidvalidity, uid) is the same bytes; locked FOR UPDATE so
         a concurrent pass writing a different document waits and then compares against it. */
      const [held] = await dialect(tx).forUpdate(tx.select({
        uidvalidity: mailboxProfileMirror.uidvalidity, uid: mailboxProfileMirror.uid,
      }).from(mailboxProfileMirror).where(and(
        eq(mailboxProfileMirror.mailboxId, deps.mailboxId),
        eq(mailboxProfileMirror.accountId, deps.accountId),
      )));
      await tx.insert(mailboxProfileMirror)
        .values({
          mailboxId: deps.mailboxId, accountId: deps.accountId,
          uidvalidity: epoch, uid, doc: read.doc, readAt: deps.now,
        })
        .onConflictDoUpdate({
          target: mailboxProfileMirror.mailboxId,
          set: { accountId: deps.accountId, uidvalidity: epoch, uid, doc: read.doc, readAt: deps.now },
        });
      const same = held !== undefined && held.uid === uid
        && sameEpoch(epochOf(held.uidvalidity), epochOf(epoch));
      // Before the account's counter, which the change row below takes.
      if (takes) adopted = await adoptProfilePreferences(tx as unknown as LedgerTx, { accountId: deps.accountId, doc: read.doc, now: deps.now });
      if (!same) await recordMailboxProfileChange(tx as unknown as LedgerTx, deps.accountId, deps.mailboxId);
    },
  );
  if (adopted.length > 0) {
    // The members by name, never a value.
    deps.log("profile_preferences_adopted", { mailboxId: deps.mailboxId, accountId: deps.accountId, members: adopted, by: "reader" });
  }
  deps.log("profile_mirror_written", {
    mailboxId: deps.mailboxId, accountId: deps.accountId,
    generation: String(generation), uid, residue: read.residue,
  });
  /* A window the organizer wrote and this build cannot read: stored without it, so the reader
     says it is unstated. The reason is the parser's own sentence, never a document value. */
  if (read.screeningRefused !== undefined) {
    deps.log("profile_mirror_screening_refused", {
      mailboxId: deps.mailboxId, accountId: deps.accountId, reason: read.screeningRefused,
    });
  }
  return { state: "written", generation, uid };
}

export { PROFILE_VERSION };

/** {@link gapKeyOf} for a document that carries no gap. */
const GAP_ABSENT = "absent";

/** One string per gap, `absent` for none — the release flush's dirty check. */
export function gapKeyOf(g: ProfileGap | undefined): string {
  return g === undefined ? GAP_ABSENT : JSON.stringify([g.since, g.by, g.at]);
}

/** What a reader's look takes from the newest settings document: its gap key, its writer, its write. */
export interface NewestSettings {
  gap: ProfileGap | null;
  /** The writer's `X-Ohmail-Install-Id`, or null when it named none. */
  by: string | null;
  at: Date;
}

/**
 * THE NEWEST SETTINGS DOCUMENT, for a reader's look (RULING-026 lane A): one read, no write, never
 * throws. `null` for no document, an unreadable or newer one, or a read that failed: the look then
 * opens its window as it always did. A refused key is no key; the writer still counts.
 * The look's write binds what it takes, from a copy anyone can write: the copy's own instant and its
 * key's are taken only as stated instants by `now` ({@link isStatedInstant}); a copy dated otherwise is
 * no document, and a key dated otherwise no key.
 */
export async function readNewestSettings(
  io: ProfileIo, log: (event: string, detail: Record<string, unknown>) => void, now: Date = new Date(),
): Promise<NewestSettings | null> {
  try {
    const read = await readOrganizerProfile(io);
    if (read.state !== "found") return null;
    const notAfterMs = now.getTime() + clockSkewBoundMs(DEFAULT_STALE_AFTER_MS);
    if (!isStatedInstant(read.doc.updatedAt, notAfterMs)) return null;
    const at = new Date(read.doc.updatedAt);
    if (read.gapRefused !== undefined) log("profile_gap_refused", { reason: read.gapRefused });
    const gap = read.gapRefused === undefined ? read.doc.gap ?? null : null;
    if (gap !== null && !(isStatedInstant(gap.since, notAfterMs) && isStatedInstant(gap.at, notAfterMs))) {
      log("profile_gap_refused", { reason: "the gap is dated further ahead than two clocks may differ" });
      return { gap: null, by: read.installId, at };
    }
    return { gap, by: read.installId, at };
  } catch (err) {
    log("profile_gap_read_failed", {
      err, reason: "the settings document could not be read, so this look opens the window as before",
    });
    return null;
  }
}

/** The gap the newest settings document carries ({@link readNewestSettings}). */
export async function readTravellingGap(
  io: ProfileIo, log: (event: string, detail: Record<string, unknown>) => void,
): Promise<ProfileGap | null> {
  return (await readNewestSettings(io, log))?.gap ?? null;
}

/** {@link preferencesKeyOf} for a document that states nothing for every install. */
const PREFERENCES_ABSENT = "absent";

/** One string per set of statements, `absent` for none: the dirty check's key, each member's word and instant. */
export function preferencesKeyOf(p: ProfilePreferences | undefined): string {
  if (statesNothing(p)) return PREFERENCES_ABSENT;
  return JSON.stringify([p!.subject === undefined ? null : [p!.subject.value, p!.subject.at]]);
}

/** One string per window, `absent` for a document that states none — the dirty check's key. */
export function screeningKeyOf(s: ProfileScreening | undefined): string {
  return s === undefined ? "absent" : JSON.stringify([s.baselineAt, s.dormancyDays, s.scope]);
}
export type { OrganizerProfileDoc, OrganizerProfilePayload };

/**
 * PAST A LIST'S BOUND THE DOCUMENT CARRIES THE NEWEST ONLY, and that is said: one line per list
 * whose left-out figure CHANGED since the last tick (0 to start), never per tick, so the other
 * computer receiving fewer rules than this one holds is in the log the day it starts.
 */
export function listBoundLines(
  before: Readonly<Record<string, number>>, leftOut: Readonly<Record<string, number>>, payload: object,
): Array<{ list: string; kept: number; leftOut: number }> {
  const out: Array<{ list: string; kept: number; leftOut: number }> = [];
  for (const [list, n] of Object.entries(leftOut)) {
    if (n === (before[list] ?? 0)) continue;
    const value = (payload as Record<string, unknown>)[list];
    out.push({ list, kept: Array.isArray(value) ? value.length : 0, leftOut: n });
  }
  return out;
}

/**
 * THE STORE'S ENTRIES A READER READS OTHERWISE are published as read (an address with spaces, a
 * priority past the bound, an empty name), and that is said once per change of the figures (0 to
 * start): the lists by name and the entries counted, never a value.
 */
export function normalizedLine(
  before: Readonly<Record<string, number>>, normalized: Readonly<Record<string, number>>,
): { sections: string[]; count: number } | null {
  const lists = Object.keys(normalized);
  if (lists.every((list) => normalized[list] === (before[list] ?? 0))) return null;
  const sections = lists.filter((list) => normalized[list]! > 0);
  return { sections, count: sections.reduce((n, list) => n + normalized[list]!, 0) };
}
