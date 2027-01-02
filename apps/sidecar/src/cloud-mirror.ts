import type {
  ApprovalDTO,
  ChangeOp,
  DraftDTO,
  MailboxDTO,
  MailboxProfileDTO,
  MessageBodyBatchItem,
  MessageDTO,
  MessageStateDTO,
  Page,
  RoutingDecisionDTO,
  RuleDTO,
  ScreenerSuggestionDTO,
  SnapshotResponse,
  SyncChange,
  SyncResponse,
  TagDTO,
  ThreadDTO,
  WithheldMarker,
} from "@ohmail/wire";
import { closeSync, fsyncSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, asc, desc, eq, gt, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { dialect, type Dialect } from "@trafficflow/db/dialect";
import { encodeScreenerAdvice, recordChange, recordChanges, recordRuleDelta, accountSettings, CAPABILITY_REQUESTS,
  SCREENER_REVIEW_STATUS, SCREENER_SUGGESTION_FAILED, SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS, SCREENER_LEARNED_SUGGESTION_STATUS,
  // The erasure fence's own reads — the replay writes rows the ACCOUNT owns and rows one
  // MAILBOX owns, and SKIPS rather than throws on either stamp; see the folder arm for why a
  // throw is the wrong verb here.
  readAccountErasedAt, readMailboxErasedAt, fenceErased, AccountErasedError, MailboxErasedError,
  isCalendarRecordKind,
  // The one door to `message_invitations` (mail 0204): the copy writes what the record carries.
  putInvitationCopy,
  // …and the Needs action lift (mail 0249), by the same rule.
  putNeedsActionCopy, endDraftFiles,
} from "@trafficflow/db";
import {
  calCalendars, calConnections, calEvents, calSettings, calSuggestions,
  accountSyncState, approvals, attachments, awayReplies, draftFiles, drafts, flagState, folderOps, folderState,
  junkRescues, listAddresses, mailboxCredentials, mailboxFolders, mailboxProfileMirror,
  mailboxes, messageBodies, messageFailures, messageInstances, messageSearch, messageStates, messages,
  messageTags,
  organizerRequests, outboundSends, routingDecisions, rules, screenerLearning, tags, threadNotes, threads,
  trackerEvents, unsubscribeExamined, unsubscribeRecords,
} from "@trafficflow/db/mail";
import { BODIES_IDS_MAX, draftSavedAs, syncService } from "@trafficflow/services/mail";
import { createLiveArrivalPeek } from "./cloud-live-arrivals.js";
import { DAMAGED, StoreStatementFaultError, needsActionSenderKey, searchInputsFromStore, upsertMessageSearchRows } from "@trafficflow/core/mail";
// THE SHARED DRAIN POLICY — the ONE definition of "is this mirror behind", of the three
// freshness states, and of the dense-page limit, held with `packages/client-engine`
// (INSTANT-ARCH §6.7, stage 7's first adopted responsibility). Dependency-free core source —
// no store, no clock, no network, no DOM — on its own subpath for the reason `./ics` has one:
// this process must NOT link `@ohmail/client-engine` itself, and it does not.
// `test/one-pipeline.test.ts` holds this import to that subpath, and the Cloud census resolves
// it like every other workspace edge.
import {
  createResurfaceWatch, drainPageLimit, mirrorFreshness, mirrorStale, RESURFACE_WATCH_MS, STALE_RESUME_MS,
  type MirrorFreshness,
} from "@trafficflow/core/drain-policy";
import type {
  EntityType,
} from "@trafficflow/services/mail";
import type { LocalDb } from "./db.js";
import type { LocalWorld } from "./identity.js";
import { CALENDAR_RETRY_MS, removeCalendarChange, storeCalendarSwitch, upsertCalendarChange } from "./cloud-mirror-calendar.js";
import { forgetHostedDevices, keepHostedDevices, keepHostedDevicesAtStart } from "./cloud-mirror-devices.js";
import { answeredByCloud, retryAfterMs, type CloudAuth } from "./cloud-auth.js";
import { writeAtomicIfNew } from "./fs-atomic.js";
import { stampSynced } from "./sync-stamp.js";
import { createFirstSyncReporter } from "./first-sync.js";
import { announceExclusiveThreads, deleteMailboxRows, mirroredMessageCount } from "./local-mirror.js";
import type { Diagnostic } from "./log.js";
import { loopHold, loopTurn, STORE_TURN_MS } from "./loop-hold.js";

/**
 * The cloud mirror: pull the hosted account's `/sync` feed into the local mail schema so the
 * desktop reads a complete mirror WITHOUT organizing. A Cloud install has no IMAP adapter, lease
 * or sync loop (`cloud-engine-census.test.ts` makes that structural), so the hosted worker stays
 * the single organizer. The five convergence rules (`apply.ts`) hold as idempotent (type,id)
 * upserts. `accountId` is remapped to `world.accountId`; `mailboxId` is copied VERBATIM (remapping
 * it to the synthetic row broke drafts, From and replies), so mailbox rows are mirrored first
 * ({@link makeMailboxRefresh}) before the drain for the FK, and each entity appends one local
 * change-log row. A bootstrap runs NEWEST FIRST — the snapshot window before the seq replay.
 */

/**
 * The nine `/sync` entity types the hosted feed carries (`packages/api/src/routes/sync.ts`).
 *
 * `"tag"` IS ONE OF THEM, and its absence here is why a hosted account's tags did not reach the
 * desktop. This list is sent as `?types=`, so it is a request as well as a description: leaving a
 * type out asks the server not to send it. Tag ASSIGNMENTS are not a type of their own — they ride
 * `message`, as `MessageDTO.labels`, which is why {@link applyUpsert} writes both from one change.
 */
export const CLOUD_SYNC_TYPES = [
  "message", "thread", "routing_decision", "approval",
  "draft", "rule", "message_state", "folder", "tag",
  /**
   * The account's settings row — the doorbell that lets a consent knob flipped on ANY surface
   * reach an open desktop window without a restart. The hosted writers append one `settings`
   * change per knob write (`consent-seed.ts`); pulling it here re-emits it into the LOCAL change
   * log (see `applyUpsert`), so the webview's own drain bumps its mirror version and the shell
   * re-asks `GET /consent` — which this door FORWARDS to the hosted account, so the re-ask is
   * live truth. Unlike `"tag"` above, there is no stale-mirror repair to run for this type: a
   * settings row is re-askable state, not history — a mirror that missed old settings rows loses
   * nothing, because its next `GET /consent` answers from the account itself.
   */
  "settings",
  /**
   * A MAILBOX THE HOSTED ACCOUNT ERASED. One row, `op: "delete"` only, and it stands for every
   * message, body, draft and folder that mailbox had (`change-log.ts`, the `"mailbox"` member of
   * `EntityType`). Asked for here because the failure without it is this door's own version of
   * the standalone one: the hosted store erases the mail, this mirror never hears, and the window
   * goes on rendering a mailbox that is gone. `applyDelete` runs the same table walk the
   * standalone removal runs (`local-mirror.ts#deleteMailboxRows`) and the loop re-emits the
   * receipt on the LOCAL log, so the window's own mirror drops it by the same rule.
   */
  "mailbox",
  /**
   * A BOUGHT SCREENER SUGGESTION — the narrow verdict entity (`change-log.ts`). Applied into the
   * local `routing_decisions` under its own provenance (skipped when the message is not mirrored,
   * the FK rule every child row follows) and re-emitted on the LOCAL log, so the window's own
   * drain carries the chip the second the hosted worker buys it. The local row stores NO
   * rationale — the wire never carried one — so the local page read's rationale gate has nothing
   * to say for these rows; the wire's `decision` is what the window renders.
   */
  "screener_suggestion",
  /**
   * THE ORGANIZER'S ARRANGEMENT for a mailbox the hosted account only READS — the document's rules
   * as the hosted store caches them. Written into this store's `mailbox_profile_mirror`, so the
   * local door judges that mailbox by the organizer's rules as the web and the phone do.
   */
  "mailbox_profile",
  /**
   * THE CALENDAR'S FOUR KINDS. Named, because the hosted reader serves them only to a request
   * that names one; stored by `cloud-mirror-calendar.ts` into this store's own `cal_*` tables.
   */
  "calendar_connection", "calendar", "calendar_event", "calendar_suggestion",
] as const satisfies readonly EntityType[];

/**
 * And every `EntityType` is in that list — a COMPILE-TIME assertion, in `src` where it compiles.
 * `CLOUD_SYNC_TYPES` is sent as `?types=`, so it is a REQUEST: a type left out asks the feed not
 * to send it and the mirror converges — by its own rules — missing a whole kind of state (it
 * shipped without `"tag"`, so tags never reached any desktop until `repairStaleTags`, and nothing
 * was red because an under-asking client looks like an account with no tags). Adding an
 * `EntityType` without listing it makes `Exclude<…>` stop being `never` and this fails to compile;
 * `satisfies` above catches the reverse. The `as const` is load-bearing — a widened annotation
 * makes the assertion vacuous.
 */
type CloudSyncTypeMissing = Exclude<EntityType, (typeof CLOUD_SYNC_TYPES)[number]>;
type CloudSyncTypesAreComplete = [CloudSyncTypeMissing] extends [never] ? true
  : { "EntityType missing from CLOUD_SYNC_TYPES — the desktop would never be sent it": CloudSyncTypeMissing };
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const cloudSyncTypesAreComplete: CloudSyncTypesAreComplete = true;
void cloudSyncTypesAreComplete;

/**
 * FK-safe application order for a page's non-deletes. A message references its thread, a triage
 * state / routing decision references its message, so parents land first and a message upserts a
 * thread stub for a thread that has not arrived yet. Deletes run in the reverse of this order.
 *
 * `tag` is FIRST, ahead of `message`, and that ordering is what makes the label writes work: a
 * message's `labels` are foreign keys into `tags`, and the tag they name is always created before
 * it can be assigned — so within a page ordered by seq the tag's own change is already in hand by
 * the time the message carrying the assignment is applied.
 */
export const APPLY_ORDER = [
  /* `mailbox` is FIRST so that in the REVERSED delete pass it is LAST: the mailbox receipt takes
     everything keyed by that mailbox, and running it after the page's own per-row deletes leaves
     them nothing to find rather than the other way round. It never appears as a non-delete — the
     feed emits this type only as a delete — so its place in the upsert order is inert. */
  "mailbox",
  // Its key is into `mailboxes`, which the refresh writes before the drain.
  "mailbox_profile",
  "settings", "folder", "tag", "thread", "message", "message_state", "rule", "draft", "routing_decision",
  // After `message`: the suggestion's upsert FK-skips when its message is not mirrored, so it
  // must be given the page's own message first — the same reason every child follows its parent.
  "screener_suggestion",
  /* LAST, because an approval references BOTH tables above it: mail 0118 gave
     `approvals.routing_decision_id` and `approvals.message_id` composite foreign keys, and this
     entry sat BEFORE `routing_decision` — so a page carrying a decision and its approval applied
     the approval first and 23503-aborted the whole page. That was the released 0.20.0's
     first-pull wedge (`approvals_routing_decision_id_account_fk`, measured 2026-09-19). In the
     REVERSED delete pass, last means the approval's tombstone clears before its holders'. */
  "approval",
  /* The calendar's kinds, each after the one it hangs on: in the REVERSED delete pass an event's
     tombstone clears before its calendar's and a calendar's before its connection's. */
  "calendar_connection", "calendar", "calendar_event", "calendar_suggestion",
] as const satisfies readonly EntityType[];

/**
 * AND EVERY KIND THE MIRROR ASKS FOR HAS A PLACE IN THAT ORDER. A kind asked for and missing here
 * is fetched and then never applied: the page commits its cursor past rows nobody wrote. The same
 * compile-time proof as the request list's above.
 */
type ApplyOrderMissing = Exclude<(typeof CLOUD_SYNC_TYPES)[number], (typeof APPLY_ORDER)[number]>;
type ApplyOrderIsComplete = [ApplyOrderMissing] extends [never] ? true
  : { "a kind CLOUD_SYNC_TYPES asks for has no place in APPLY_ORDER": ApplyOrderMissing };
const applyOrderIsComplete: ApplyOrderIsComplete = true;
void applyOrderIsComplete;

const DEFAULT_PAGE_LIMIT = 500;

const DEFAULT_BODIES_LIMIT = 100;

/**
 * The away-reply repair's reach: the NEWEST own-address rows it re-reads, and how many at once. An
 * away reply is recent by nature and older own mail presents in History, where the flag decides
 * nothing; a bound keeps a large Sent folder from turning one pull into thousands of requests.
 */
const AUTO_REPLY_REPAIR_MAX = 200;
const AUTO_REPLY_REPAIR_WIDTH = 8;

/**
 * How many body-less messages one pull may repair. Ten `?ids=` requests at the server's cap — enough
 * to absorb a burst of new mail in a single poll, small enough that a mirror which has been offline
 * for a week catches up over several polls instead of firing hundreds of requests at once.
 */
const BODIES_CATCHUP_MAX = 10 * BODIES_IDS_MAX;

/**
 * How many of the NEWEST body-less messages each pull asks for ahead of the first body walk's
 * turn — five `?ids=` requests at the server's cap, roughly the first screenful of a list. See
 * `backfillBodies` for why this runs beside the walk rather than reordering it.
 */
export const NEWEST_BODIES_FIRST = 5 * BODIES_IDS_MAX;

/**
 * The withheld markers the HOSTED side refills on its own: a `junk_filed` husk once its message is
 * alive in watched space again (`worker/junk-restore.ts`), an `expunged` one from a later arrival's
 * bytes, a `storage_cap` one once the account has room again (`worker/storage-refill.ts`). A body
 * is not a `/sync` entity, so nothing announces the refill but the message's own change. See
 * {@link applyPage}, which re-owes them when it arrives.
 */
const REFILLABLE_WITHHELD = ["junk_filed", "expunged", "storage_cap"] as const;

/**
 * Every marker this mirror stores, whitelisted: a value the wire invents must not become one.
 * `too_large` stands: nothing ever fetches that body.
 */
const MIRRORED_WITHHELD: readonly WithheldMarker[] = ["too_large", ...REFILLABLE_WITHHELD];
const mirroredWithheld = (w: WithheldMarker | undefined): WithheldMarker | null =>
  w !== undefined && MIRRORED_WITHHELD.includes(w) ? w : null;

/**
 * THE ON-DISK MARKER FOR A FINISHED BODY WALK. Written into the cursor file's `bodies` field, where
 * every other value is a `messages.id` — a UUID — so the two can never be confused, and an old
 * build reading it would send `after=complete` and get a `400 invalid cursor` rather than silently
 * mirroring the wrong rows.
 */
export const BODIES_WALK_COMPLETE = "complete";

/**
 * Where the body walk has got to — three states, in the field that once held two. `GET
 * /messages/bodies` answers `nextCursor: null` on the LAST page, and storing that verbatim meant
 * both "the walk finished" and "no `after=`, start again" — so a completed walk restarted on every
 * poll, re-fetching every body for as long as the app was open (converging on identical rows, so
 * it went unnoticed). Splitting the states is the fix, and it must survive cursor files written
 * before it existed — see {@link resolveBodiesWalk} for how a `null` read off disk is decided.
 */
type BodiesWalk =
  /** An on-disk `null`: complete or never-started, and only the mailbox row can say which. */
  | { phase: "unresolved" }
  /** Mid-walk. `after` is the last id a page returned, or null to begin at the first message. */
  | { phase: "walking"; after: string | null }
  /** Every message in the account has been offered a body. Later pulls fetch only what is missing. */
  | { phase: "complete" };

/** The on-disk `bodies` field for a walk state. The inverse of {@link readBodiesWalk}. */
function writeBodiesWalk(walk: BodiesWalk): string | null {
  switch (walk.phase) {
    case "complete":
      return BODIES_WALK_COMPLETE;
    case "walking":
      return walk.after;
    default:
      return null;
  }
}

/** A cursor file's `bodies` field as a walk state. The inverse of {@link writeBodiesWalk}. */
function readBodiesWalk(raw: unknown): BodiesWalk {
  if (raw === BODIES_WALK_COMPLETE) return { phase: "complete" };
  if (typeof raw === "string" && raw !== "") return { phase: "walking", after: raw };
  return { phase: "unresolved" };
}

/**
 * THE ON-DISK MARKER FOR A FINISHED OPENING WINDOW — {@link BODIES_WALK_COMPLETE}'s trick, for its
 * reason: every other value in the cursor file's `window` field is a hosted snapshot cursor
 * (base64url JSON, which cannot spell this word), so the two can never be confused, and a build
 * from before the field existed ignores it altogether.
 */
export const WINDOW_PASS_COMPLETE = "complete";

/**
 * WHERE THE BOOTSTRAP'S OPENING WINDOW HAS GOT TO — the header's NEWEST FIRST section. Persisted
 * after every landed page so a kill inside the window resumes at the page after the last committed
 * one, against the same generation's marks, instead of re-reading the window from page 1.
 */
type WindowPass =
  /** Not started: a fresh generation, or a cursor file written before the pass existed. */
  | { phase: "pending" }
  /** Mid-window. `next` is the hosted snapshot cursor of the page to fetch next. */
  | { phase: "paging"; next: string }
  /** Every page of this generation's window has landed; the replay owns the rest. */
  | { phase: "complete" };

/** The on-disk `window` field for a pass state. The inverse of {@link readWindowPass}. */
function writeWindowPass(w: WindowPass): string | null {
  switch (w.phase) {
    case "complete":
      return WINDOW_PASS_COMPLETE;
    case "paging":
      return w.next;
    default:
      return null;
  }
}

/** A cursor file's `window` field as a pass state. The inverse of {@link writeWindowPass}. */
function readWindowPass(raw: unknown): WindowPass {
  if (raw === WINDOW_PASS_COMPLETE) return { phase: "complete" };
  if (typeof raw === "string" && raw !== "") return { phase: "paging", next: raw };
  return { phase: "pending" };
}

/**
 * How many CONSECUTIVE pulls may be refused at the opening window before the bootstrap proceeds
 * without it. Three, on the reconnect ladder's 1 s / 2 s steps: a cold query or a blip clears well
 * inside that, and a route that is still refusing after three asks is not going to answer this
 * launch — holding the whole first sync on it would be the failure the window exists to shorten.
 * A 404 is definitive and skips at once. See {@link drainWindowFirst}.
 */
export const WINDOW_REFUSALS_MAX = 3;

/**
 * The cursor file's format version — an ABSENT version means 0, which means RE-KEY. The mirror's
 * rows changed meaning when mailbox attribution stopped being the synthetic local id (see the
 * header), and no delta can repair a row that has not changed on Cloud, so the version IS the
 * migration and the default is the dangerous direction on purpose: a file with no `version` reads
 * as 0 and forces a `since=0` re-bootstrap through the corrected upsert (the inverse default would
 * leave every upgraded install silently wrong). The re-pull is the ordinary resumable bootstrap,
 * not a discard (`message_bodies` is keyed on `message_id`). VERSION 2 is the same shape for
 * `message_states`, whose local random id served every triage state as a delete tombstone.
 */
export const CURSOR_VERSION = 2;

interface CursorState {
  /**
   * The format this cursor file was written by. See {@link CURSOR_VERSION}: below it, the next
   * drain is forced to `since=0` so every row is re-applied with the attribution it should have.
   */
  version: number;
  /** The hosted `/sync` cursor. `"0"` bootstraps a full replay. */
  sync: string;
  /** How far the body walk has got. See {@link BodiesWalk} for why this is not just an id. */
  bodies: BodiesWalk;
  /**
   * Set while a `since=0` bootstrap is in flight and its trailing sweep has NOT run; cleared once
   * it has. It makes mark-and-sweep crash-safe: a bootstrap that commits a page then dies leaves a
   * non-zero cursor, and resuming is safe ONLY against the same generation's marks (a resume
   * against a partial rebuild would sweep real rows). So a launch that finds this set RESUMES from
   * the committed cursor when the generation file is there to mark into, and restarts from zero
   * when it is not. Restart-from-zero on every interruption never finishes a large mailbox — a
   * long replay that starts over on any sleep or quit serves week-old mail while looking alive.
   */
  bootstrapping: boolean;
  /**
   * The opening window's progress inside the CURRENT bootstrap generation — see {@link WindowPass}
   * and the header's NEWEST FIRST section. Meaningful only while `bootstrapping` is set: reset to
   * pending whenever a generation starts (fresh, 410, re-key) and when the bootstrap completes.
   * Absent from every cursor file written before the pass existed, which reads as pending — so an
   * install upgraded mid-replay runs the window once before continuing its replay, which costs the
   * window's pages and brings forward the newest mail the replay was otherwise hours from reaching.
   */
  window: WindowPass;
  /**
   * Set once the one-time stale-mirror tag repair has been CONSIDERED — see {@link CloudMirrorConfig}
   * and the repair in {@link createCloudMirror}. Absent from every cursor file written before that
   * repair existed, which reads as `false` — and that population is exactly the one it is for: the
   * mirrors bootstrapped while the drain still asked for eight of the feed's nine types.
   */
  tagBackfill: boolean;
  /**
   * Set once that repair has APPLIED A PAGE. Its detection gate is "this mirror holds no tags at
   * all", which its own first page falsifies — so a repair that failed on page 2 was permanently
   * retired by the tags page 1 had written. The marker has to be earned, and this is what makes
   * the gate ask a question the repair's own output cannot answer.
   */
  tagBackfillBegun: boolean;
  /** The one-time folder backfill's consumed flag — `tagBackfill`'s shape, for the folder
   *  entities the pre-folders apply loop dropped while the cursor advanced past them. */
  folderBackfill: boolean;
  /**
   * Set once the one-time rule-instant repair has been CONSIDERED — see `repairRuleInstants`.
   * The `rule` arm used to write every hosted rule without its `createdAt`, so the local row
   * took the insert instant. Absent from every cursor file written before the repair existed,
   * which reads `false` — exactly the population whose rules all share one instant.
   */
  ruleInstantRepair: boolean;
  /**
   * Set once the one-time arrangement repair has run — see `repairProfiles`. This mirror did not
   * ask for `mailbox_profile` before, and no delta re-delivers a document nobody changes. Absent
   * from every older cursor file, which reads `false`.
   */
  profileRepair: boolean;
  /** Older mirrors dropped blind recipients and file names even on drafts nobody edits again. */
  draftDetailsRepair: boolean;
  /** Refresh sources, alternate replies and scheduled file counts even after the earlier repair. */
  draftSourcesRepair: boolean;
  /**
   * Set once the one-time away-reply repair has been CONSIDERED — see `repairAutoReplies`. The
   * `message` arm used to drop the hosted `autoReplyByUs`; absent from every older cursor file,
   * which reads `false` — exactly the mirrors holding the responder's replies unflagged.
   */
  autoReplyRepair: boolean;
  /** Set once the suggestions an older build stored without the AI's own answer were read again: `repairSuggestions`. */
  suggestionRepair: boolean;
  /**
   * Set once the one-time cap-marker repair has been CONSIDERED — see {@link repairCapMarkers}.
   * Absent from every cursor file written before that repair existed, which reads as `false`, and
   * that population is exactly the one it is for: mirrors an old sidecar filled with ordinary
   * empty body rows for bodies the hosted store was withholding.
   */
  capMarkerRepair: boolean;
  /**
   * Set once every local `storage_cap` husk has been asked about once — see {@link repairCapRefills}.
   * Absent from every cursor file written by a sidecar that kept those husks through the storage
   * refill's change, which reads as `false`: the population it is for.
   */
  capRefillRepair: boolean;
  /**
   * The mirror's own "when was I last caught up" — the instant the last pull drained `/sync` to the
   * horizon, this process's clock, written only at pull completion (a cut pull leaves the old stamp
   * so the next pull freshens again; idempotent). The sidecar's copy of the engine's
   * `LAST_DRAIN_AT_META` (INSTANT-ARCH §6.6), read by two things: {@link createCloudMirror}'s
   * stale-resume freshen (a warm mirror past `STALE_RESUME_MS` fetches snapshot page 1 first) and
   * {@link CloudMirror.freshness} (the window's "as of <time> · catching up" label). `null` is
   * every pre-freshen cursor and every mirror that never completed a pull — the honest default.
   */
  lastDrainAt: string | null;
  /**
   * Rows a page apply could not store (see {@link QuarantinedRow}): the cursor is PAST them, so
   * this list is the only copy the install still has. Re-applied after every completed pull;
   * empty is the healthy steady state, and non-empty is what the engine surfaces as "this copy
   * could not store some of the account's rows".
   */
  quarantine: QuarantinedRow[];
  /**
   * Refusals past {@link QUARANTINE_MAX}, by key alone — see {@link QuarantineOverflow}. Empty is
   * the steady state and the file then carries no key for it.
   */
  overflow: QuarantineOverflow;
  /**
   * The switch's instant this copy last read the hosted calendar whole for, `null` when it holds
   * none. The feed sends no calendar change while the switch is off, so a copy whose switch went on
   * again owes a read of the calendar as it stands (`reconcileCalendarCopy`). Absent from older
   * files, which reads `null`: such a copy reads it once.
   */
  calendarSnapshotFor: string | null;
  calendarSnapshotProgress: { enabledAt: string; next: string | null } | null;
  /** The mail bootstrap finished. Its marks still belong to the pending calendar cleanup. */
  calendarSweepPending: boolean;
}

/** A hosted mailbox's gap offer: the rules' letters and, from a server that counts them, the strangers'. */
export interface HostedGap { letters: number; strangers?: number }

/** One hosted mailbox's filing figures as Cloud answered them — see {@link CloudMirror.hostedFilings}. */
export interface HostedFiling { pendingMoves: number; filing: MailboxDTO["filing"] }

/** The server's word on fetching for one hosted mailbox, or `null` where it does not say — see {@link CloudMirror.hostedFetching}. */
export type HostedFetching = { behind: boolean; since: string | null } | null;

/** The hosted `fetching` narrowed at the wire: `null`, a word with a boolean `behind`, or nothing (`undefined`). */
function hostedFetchingOf(m: MailboxDTO): HostedFetching | undefined {
  const f = (m as { fetching?: unknown }).fetching;
  if (f === null) return null;
  if (typeof f !== "object") return undefined;
  const { behind, since } = f as { behind?: unknown; since?: unknown };
  if (typeof behind !== "boolean") return undefined;
  return { behind, since: typeof since === "string" ? since : null };
}

/** The hosted `filing` object narrowed at the wire: every member of the shape, or nothing. */
function hostedFilingOf(m: MailboxDTO): HostedFiling | null {
  const f = (m as { filing?: unknown }).filing as Record<string, unknown> | null | undefined;
  if (f === null || typeof f !== "object") return null;
  const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
  const stamp = (v: unknown): v is string | null => v === null || typeof v === "string";
  if (!count(f.due) || !count(f.deferred) || !count(f.attempts) || !count(f.stuck) || typeof f.asOf !== "string") return null;
  if (![f.oldestPendingAt, f.nextAttemptAt, f.lastRefusalClass, f.stuckSince, f.stuckRefusalClass, f.lastCycleAt].every(stamp)) return null;
  const filing = {
    due: f.due, deferred: f.deferred, oldestPendingAt: f.oldestPendingAt, nextAttemptAt: f.nextAttemptAt, attempts: f.attempts,
    lastRefusalClass: f.lastRefusalClass, stuck: f.stuck, stuckSince: f.stuckSince, stuckRefusalClass: f.stuckRefusalClass,
    asOf: f.asOf, lastCycleAt: f.lastCycleAt,
  } as MailboxDTO["filing"];
  return { pendingMoves: count(m.pendingMoves) ? m.pendingMoves : f.due + f.deferred, filing };
}

export interface CloudMirrorConfig {
  db: LocalDb;
  world: LocalWorld;
  auth: CloudAuth;
  /** `<dataDir>/cloud-cursor.json` — a file beside `sidecar.lock`, never a table (the journal is shared). */
  cursorPath: string;
  log?: Diagnostic;
  now?: () => Date;
  /** `/sync` page size. Production takes the default; a test shrinks it to force multiple pages. */
  pageLimit?: number;
  /** How long one turn of a page may hold the store. Production takes {@link STORE_TURN_MS}. */
  storeTurnMs?: number;
  /**
   * The overflow ledger's ceiling; production takes {@link OVERFLOW_MAX}, a test shrinks it to reach
   * the floor. Test-only: the cursor file's read still caps at {@link OVERFLOW_MAX}.
   */
  overflowMax?: number;
  /** How long to wait between full pulls when caught up; absent, {@link IDLE_POLL_LADDER_MS} or the wake's 20 s. */
  pollIntervalMs?: number;
  /** Is the wake stream live right now? While it is, the poll is {@link DEFAULT_CLOUD_POLL_MS}. */
  wakeLive?: () => boolean | "waiting";
  /** Test-only: production waits {@link WALLED_POLL_MS} after a refused account's pull. */
  walledPollMs?: number;
  /** Test-only: production takes {@link IDLE_POLL_LADDER_MS}. */
  idlePollLadderMs?: readonly number[];
  /**
   * The drain came back: Cloud answered this account's `/sync` (the wake's re-arm). Fired at the
   * one point a pull knows that, scheduled or kicked; never throws into the pull.
   */
  onServed?: () => void;
  /** The follow-up chain's backoff and cap; production takes {@link FOLLOW_UP_STEPS_MS} and {@link FOLLOW_UP_CAP_MS}. */
  followUpStepsMs?: readonly number[];
  followUpCapMs?: number;
  /**
   * After each mailbox list is applied and before the drain reads a page — the engine names the
   * mailbox a launch serves from it (`cloud-engine.ts`). Never throws into the pull.
   */
  onMailboxes?: () => Promise<void>;
  /**
   * A page carries the receipt of a mailbox ERASED on the account, and is about to be applied.
   * The engine removes what else on this computer still holds that mailbox's mail (an earlier
   * copy of the mirror). A throw leaves the page unapplied, and the pull asks for it again.
   */
  onMailboxErased?: () => void;
  /**
   * The first fill's opening window has landed and its place is written, or the fill completed on
   * a server that serves no window. Never throws into the pull.
   */
  onFirstWindow?: () => void;
  /**
   * A page landed this many changes in the store. Awaited between pages, outside every
   * transaction: the engine keeps the store's planner statistics by it (`store-statistics.ts`).
   * Never throws into the pull.
   */
  onLanded?: (rows: number) => Promise<unknown>;
}

export interface CloudMirror {
  /** Drain `/sync` to the horizon, then backfill bodies. Returns the number of applied entities. */
  pullOnce(): Promise<number>;
  /**
   * HOW MANY TIMES THIS MIRROR HAS ASKED THE STORE WHICH MESSAGES HAVE NO BODY.
   *
   * That question is an anti-join over every message the account holds, and it used to be asked on
   * every poll of a mirror with nothing missing. It is a COUNTER and not a log line because the
   * reading is a difference between two polls, which no single line can carry; a guard reads it,
   * nothing in the product does.
   */
  bodyGapReads(): number;
  /**
   * A WAKE: something committed on the hosted account — pull now, without disturbing the poll.
   *
   * The push channel's entry point (`cloud-wake.ts` calls it per `sync` frame), shaped for
   * bursts: a kick while a pull is IN FLIGHT queues exactly ONE follow-up pull, however many
   * kicks arrive — the in-flight pull may have read `/sync` before the commit that woke us,
   * and the single follow-up reads everything, so N would buy nothing over 1. Failures are
   * not retried here: the poll owns retries and backoff, and a kick is a hint, never a
   * schedule. Fire-and-forget on purpose — a wake has no caller waiting on it.
   */
  kick(): void;
  /**
   * Somebody is using the window: the idle ladder starts over, and with no live wake a pull older
   * than {@link IDLE_POLL_LADDER_MS}' first step is asked for now.
   */
  personSeen(): void;
  /** Pull now, then poll. */
  start(): Promise<void>;
  /**
   * Stop polling, ask any in-flight pull to leave, and resolve once it has. The await is the point
   * (and why this is not `void`): clearing the poll timer stopped the NEXT pull and did nothing
   * about the running one, so quitting closed the database under a drain still enqueuing work,
   * missed the shell's grace period and was killed with a page half-applied. The walk checks
   * between pages and id batches, so a caller waits for one request and one page apply. Nothing is
   * left half-written — the cursor advances only after a page commits, and an interrupted bootstrap
   * stays marked so the next launch restarts it rather than sweeping against a partial mark.
   */
  stop(): Promise<void>;
  /**
   * Is a pull running right now? Read by the shutdown log so the line can say whether the mirror
   * was the thing holding the quit up — the stdio host's own in-flight count says nothing about it.
   */
  draining(): boolean;
  /** The switch instant whose calendar snapshot has finished copying. */
  calendarReadFor(): string | null;
  /**
   * Is the hosted account reachable right now? True optimistically at construction. A pull that
   * fails flips it false (no answer, a server error, a 429, the hosting platform's own error page, an
   * answer this process built), unless Cloud itself refused it (a 4xx with our API's error body, the
   * account's 402 included: the window's requests then meet the refusal); a pull that succeeds flips
   * it back. The write-through proxy reads this to answer `503 offline_read_only` rather than forward
   * into a void, and `/health` surfaces it.
   */
  online(): boolean;
  /** Report connectivity observed elsewhere — the proxy's own forward reaching Cloud, or not. */
  markConnectivity(reachable: boolean): void;
  /**
   * Is this copy still taking in the account (a bootstrap owed or in flight)? A queue the window
   * reads live from the account is then ahead of the mail and rules beside it.
   */
  bootstrapping(): boolean;
  /** The hosted history still has pages to give this copy. */
  catchingUp(): boolean;
  /**
   * Owe the pull a rules pass at its next page boundary, during a bootstrap only, and at most once
   * per {@link RULES_REFRESH_MIN_GAP_MS}. Never waits for it. True when this ask owed one.
   */
  askRulesRefresh(): boolean;
  /**
   * HAS THE HOSTED ACCOUNT BEEN DELETED. Latched by a `410 account_erased` from any hosted read
   * and never cleared in this process: nothing is pulled and nothing is written after it. Distinct
   * from `online()`, which is a network reading a later pull can reverse; this one cannot be.
   */
  accountErased(): boolean;
  /**
   * The hosted `change_log` seq the mirror has drained `/sync` up to, decoded from the cursor.
   * This is the CLOUD sequence — the one an `X-Sync-Seq` echo is expressed in — NOT the local
   * `change_log`, which is a different sequence entirely. `0n` before the first page.
   */
  cloudSeq(): bigint;
  /**
   * The write-through echo: true once `cloudSeq() >= target`, read at every page the pull
   * commits, so a pull that is still walking cannot hold the answer past `deadlineMs`. The pull
   * itself runs on; only the wait is bounded. A hosted `Retry-After` is honoured, never beaten.
   * With `followUp` (the route's key), a wait the deadline cut starts that route's follow-up chain;
   * with `later` as well, the window's drains wait for that chain ({@link awaitLaterEchoes}).
   */
  awaitCloudSeq(target: bigint, deadlineMs: number, followUp?: string, later?: boolean): Promise<boolean>;
  /**
   * The echo for a write whose answer names no seq: a hosted `/sync` page ASKED after this call
   * that reached the horizon, and with `mailboxes` a mailbox refresh asked after it (one is
   * started here). A pull already in flight counts from its next ask; its earlier ones never do.
   */
  awaitFreshPull(deadlineMs: number, need?: { sync?: boolean; mailboxes?: boolean }, followUp?: string, later?: boolean): Promise<boolean>;
  /**
   * True once every write answered before its echo (`later`) is held by this copy or its chain has
   * ended, false at the deadline: a drain after a send carries the send, not the draft row before it.
   */
  awaitLaterEchoes(deadlineMs: number): Promise<boolean>;
  /** How many follow-up chains are live (see {@link FOLLOW_UP_STEPS_MS}). */
  followUps(): number;
  /**
   * While a follow-up chain is live: true at the mirror's next committed page, mailbox list or
   * chain end, false at the deadline. False at once when no chain is live.
   */
  awaitFollowUp(deadlineMs: number): Promise<boolean>;
  /** This install's own change-log head: the sequence the window's `/sync` is written in. */
  localSeq(): Promise<bigint>;
  /**
   * How many messages the hosted account holds, per hosted mailbox id — the numbers this mirror is
   * draining TOWARD, not the ones it holds. Empty until the first counted refresh (see {@link
   * HOSTED_COUNTS_TTL_MS}) and empty for ever on an account that answers no counts. An empty map
   * means "this process cannot tell", and every consumer must render that as an ABSENT number, not
   * zero — `0` would assert somebody's account is empty, the one thing a mirror may never say about
   * the master copy. Each mailbox keeps its last known count until an answer carries a newer one
   * or the account stops naming it. In memory on purpose: it is not a mirrored row (the
   * `mailboxes` table is the shared schema).
   */
  hostedCounts(): ReadonlyMap<string, number>;
  /**
   * When the hosted account finished each hosted mailbox's FIRST IMPORT (`null` while it runs), per
   * hosted mailbox id — the stamp the server's Screener dates a held claim against. Rebuilt at every
   * mailbox refresh; absent for a mailbox whose answer carried none (an older server). Never copied
   * onto the mirror's own row ({@link mailboxRow}), whose stamp is this mirror's first pull.
   */
  hostedImports(): ReadonlyMap<string, string | null>;
  /**
   * THE GAP OFFER EACH HOSTED MAILBOX CARRIES (mail 0151, 0158), per hosted mailbox id: its two
   * counts while it waits for the person's answer (`strangers` absent from an older server), `null`
   * when none does. Rebuilt at every mailbox refresh; absent for an answer that carried no field (an
   * older server). Never copied onto the mirror's row ({@link mailboxRow}): a window the account
   * opened must not become this store's own when the door later switches to standalone.
   */
  hostedGaps(): ReadonlyMap<string, HostedGap | null>;
  /** The name each hosted mailbox's one question offers, for those that still have it, as the last refresh said. */
  hostedNameOffers(): ReadonlyMap<string, string>;
  /**
   * WHEN THE HOSTED ACCOUNT LAST SCANNED EACH MAILBOX (`lastSyncAt` of the hosted answer), per hosted
   * mailbox id, `null` where it has not. Rebuilt at every mailbox refresh, empty until one lands.
   * Never copied onto the mirror's row ({@link mailboxRow}): there `lastSyncAt` is this mirror's
   * pull. The Ohbox's "Checked" line reads it (`hostedLastSyncAt`).
   */
  hostedSyncs(): ReadonlyMap<string, string | null>;
  /**
   * THE FILINGS EACH HOSTED MAILBOX HAS NOT APPLIED (`pendingMoves` and `filing` of the hosted
   * answer), per hosted mailbox id. The mirror writes every filing it copies as settled, so its own
   * read always says none wait; the Cloud door's list carries these instead, or the strip and the
   * Settings block never show what Cloud holds stuck. Rebuilt at every mailbox refresh; absent for an
   * answer without a well-formed `filing` (an older server).
   */
  hostedFilings(): ReadonlyMap<string, HostedFiling>;
  /**
   * WHETHER THE SERVER IS FETCHING NEW MAIL (`fetching` of the hosted answer), per hosted mailbox
   * id: its word, or `null` where it does not say. This store's own read has no such word, so the
   * hosted door's list carries this one, or the window looks healthy while its server fetches
   * nothing. Rebuilt at every mailbox refresh; absent for an answer without a well-formed one (an
   * older server). EMPTY once nobody can renew it: after a refresh that failed, and when the last
   * one is older than `STALE_RESUME_MS`. A word that old says nothing about now.
   */
  hostedFetching(): ReadonlyMap<string, HostedFetching>;
  /**
   * The freshness contract's verdict for this mirror (INSTANT-ARCH §6.6) — the same three states
   * the client engine's `freshness()` derives, from this mirror's completion stamp ({@link
   * CursorState.lastDrainAt}) against the shared `STALE_RESUME_MS`, the same `mirrorFreshness`
   * call: `unknown` (no pull ever completed), `stale` (last pull older than the threshold; the
   * store is renderable truth as of `asOf`), `current` (recent; the steady state). Served to the
   * window over `GET /mirror/freshness` — the desktop's WINDOW engine is always "current" relative
   * to this process, so the honest "as of" is THIS process's stamp against the account, not the window's.
   */
  freshness(): MirrorFreshness;
  /**
   * How many rows this mirror could not store — the quarantine's size, with the first held row's
   * constraint name for a diagnostic reader. `count: 0` is the healthy steady state; anything
   * else means this copy is missing rows the account holds, and the engine surfaces it as a
   * mailbox error so the shell renders a sentence instead of a settled-looking app.
   */
  quarantined(): QuarantineReading;
  /**
   * Since when this computer's store has refused {@link STORE_FAULT_STREAK} pulls with none completed
   * between, or null: a copy that cannot catch up. Cleared by the next completed pull; in memory only.
   */
  storeFault(): string | null;
}

/** How many booked times a copy keeps in view for its poll ({@link createResurfaceWatch}); the earliest first. */
const BOOKED_TIMES_MAX = 16;

/** The most pages the stale resume's states-first ask reads before leaving the rest to the replay. */
const STATES_FIRST_PAGES_MAX = 2;

/** The poll beside a live wake stream, which carries each commit within about a second. */
export const DEFAULT_CLOUD_POLL_MS = 20_000;

/**
 * The poll with no live wake stream (Cloud holds none): 8 s after a pull that applied something or a
 * person's request, then 16, 32 and 60 s while each pull finds nothing new. Every pull is two short
 * requests; a held stream cost a whole server instance around the clock.
 */
export const IDLE_POLL_LADDER_MS: readonly number[] = [8_000, 16_000, 32_000, 60_000];

/** Refused pulls before the copy is said to be stuck: the window's own failure streak. */
export const STORE_FAULT_STREAK = 3;

/** Did this computer's store refuse a statement of this pull? Walked through `cause`. */
function storeRefused(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 6 && cur !== null && typeof cur === "object"; depth++) {
    if (cur instanceof StoreStatementFaultError) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/** The shortest gap between two mid-bootstrap rules passes a queue answer can owe. */
export const RULES_REFRESH_MIN_GAP_MS = 10_000;

/**
 * THE FOLLOW-UP CHAIN. An echo the bound cut keeps asking off the request path: after 250 ms,
 * 500 ms, 1 s and 2 s (each counted from the previous ask settling), never past 10 s from the cut,
 * then the poll. One chain per route; every ask is the single-flight pull, so it joins one running.
 */
const FOLLOW_UP_STEPS_MS: readonly number[] = [250, 500, 1_000, 2_000];
export const FOLLOW_UP_CAP_MS = 10_000;

/**
 * How old the hosted message counts may get before the next refresh asks again.
 * `GET /mailboxes?counts=1` is one grouped aggregate over the account's whole `messages` table,
 * made opt-in (`routes/mailboxes.ts`) precisely so a POLLED route cannot put that scan behind a
 * heartbeat — and this mirror polls three times a minute. Fifteen minutes, with {@link
 * HOSTED_COUNTS_MIN_GAP_MS} as a hard floor, puts a steady install at four counted reads an hour;
 * the count feeds a sentence about a shortfall of dozens of messages and needs no more. The cases
 * that DO need it fresh (a just-started process, a bootstrap, a backlog) are asked for by name.
 */
export const HOSTED_COUNTS_TTL_MS = 15 * 60_000;

/**
 * The floor under every reason to ask for counts, including the by-name ones.
 *
 * `refreshMailboxes` runs at the top of every pull AND once more mid-drain when a page names a
 * mailbox the list did not (a real sequence on a fresh install). Without a floor, "the map is
 * empty" and "the drain saw a backlog" would both re-trigger inside one pull and a bootstrap
 * would ask for the aggregate repeatedly while it was doing the most work. One a minute at the
 * very most, whatever the reason.
 */
export const HOSTED_COUNTS_MIN_GAP_MS = 60_000;

/**
 * Reconnect backoff. A pull that fails (dropped network, spent token) retries soon and then backs
 * off exponentially to a ceiling, rather than waiting a full poll interval or hammering every tick.
 * A success resets it and returns to the steady poll cadence. A refused ACCOUNT is not on this
 * ladder: see {@link WALLED_POLL_MS}.
 */
export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 300_000;

/**
 * After a pull the hosted account refused (`402`): a flat minute, never the ladder, so a payment
 * is pulled within one, the web wall's own read cadence. One refused ask a minute while it stands.
 */
export const WALLED_POLL_MS = 60_000;

const asDate = (iso: string | null | undefined): Date | null => (iso ? new Date(iso) : null);

/** The cursor file's shape. `bodies` is the serialized {@link BodiesWalk}. */
interface CursorFile {
  version?: unknown;
  sync?: unknown;
  bodies?: unknown;
  bootstrapping?: unknown;
  /** The serialized {@link WindowPass}; absent on every file from before the opening window. */
  window?: unknown;
  tagBackfill?: unknown;
  tagBackfillBegun?: unknown;
  folderBackfill?: unknown;
  ruleInstantRepair?: unknown;
  profileRepair?: unknown;
  draftDetailsRepair?: unknown;
  draftSourcesRepair?: unknown;
  autoReplyRepair?: unknown;
  suggestionRepair?: unknown;
  capMarkerRepair?: unknown;
  capRefillRepair?: unknown;
  /** ISO instant of the last completed pull; absent on every file from before the freshen. */
  lastDrainAt?: unknown;
  /** The held rows a page apply could not store; absent on every file from before the quarantine. */
  quarantine?: unknown;
  /** `[key, seq, fresh]` per refusal past the cap; absent when there is none. */
  quarantineOverflow?: unknown;
  /** `"stale"`/`"fresh"` once the overflow reached {@link OVERFLOW_MAX}; absent while exact. */
  quarantineFloor?: unknown;
  /** What the saved calendar pages keep of their records ({@link CALENDAR_COPIED}). */
  calendarSeriesCopied?: unknown;
  /** The switch's instant the calendar was last read whole for; absent when none was. */
  calendarSnapshotFor?: unknown;
  calendarSnapshotProgress?: unknown;
  calendarSweepPending?: unknown;
}

/** What a saved calendar keeps of its records. A copy under another word is read whole once more. */
const CALENDAR_COPIED = "zones";

function readCalendarProgress(raw: unknown): CursorState["calendarSnapshotProgress"] {
  if (raw === null || typeof raw !== "object") return null;
  const { enabledAt, next } = raw as Record<string, unknown>;
  return typeof enabledAt === "string" && (next === null || (typeof next === "string" && next.length > 0 && next.length <= 2048))
    ? { enabledAt, next } : null;
}

/**
 * The cursor file's `quarantine` field, validated row by row. A malformed entry is DROPPED, not
 * a parse failure: failing the whole cursor read over one bad row would re-bootstrap the mirror,
 * a far larger loss than the row. Every kept entry has the four fields a re-apply needs.
 */
function readQuarantine(raw: unknown): QuarantinedRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: QuarantinedRow[] = [];
  for (const item of raw.slice(0, QUARANTINE_MAX)) {
    const r = item as { ch?: { type?: unknown; id?: unknown; op?: unknown; seq?: unknown }; constraint?: unknown; tableName?: unknown } | null;
    const ch = r?.ch;
    if (!ch || typeof ch.type !== "string" || typeof ch.id !== "string"
      || typeof ch.op !== "string" || typeof ch.seq !== "number") continue;
    rows.push({
      ch: ch as unknown as SyncChange,
      constraint: asIdent(r.constraint),
      tableName: asIdent(r.tableName),
    });
  }
  return rows;
}

/**
 * The cursor file's overflow ledger, validated entry by entry on {@link readQuarantine}'s rule: a
 * malformed entry is dropped, never a failed read. Capped at {@link OVERFLOW_MAX} on the way in.
 */
function readOverflow(raw: unknown, floor: unknown): QuarantineOverflow {
  const keys = new Map<string, OverflowEntry>();
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, OVERFLOW_MAX)) {
      if (!Array.isArray(item)) continue;
      const [key, seq, fresh] = item as unknown[];
      if (typeof key !== "string" || !/^[a-z_]+:\S+$/.test(key)) continue;
      if (typeof seq !== "number" || !Number.isFinite(seq)) continue;
      keys.set(key, { seq, fresh: fresh === 1 });
    }
  }
  return { keys, floor: floor === "stale" || floor === "fresh" ? floor : null };
}

function readCursor(path: string): CursorState {
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as CursorFile;
    return {
      // ABSENT ⇒ 0 ⇒ re-key. Read {@link CURSOR_VERSION} before changing this expression: the
      // whole migration hangs off an unrecognised value defaulting to the OLD format, and a
      // `?? CURSOR_VERSION` here would silently exempt every install that has the defect.
      version: typeof j.version === "number" && Number.isFinite(j.version) ? j.version : 0,
      sync: typeof j.sync === "string" && j.sync !== "" ? j.sync : "0",
      bodies: readBodiesWalk(j.bodies),
      bootstrapping: j.bootstrapping === true,
      window: readWindowPass(j.window),
      tagBackfill: j.tagBackfill === true,
      // Absent on every file written before this marker existed, which reads FALSE — "never
      // started" — so those mirrors keep the cheap presence gate they have always had.
      tagBackfillBegun: j.tagBackfillBegun === true,
      folderBackfill: j.folderBackfill === true,
      // `=== true`: an absent key (every pre-repair file) reads FALSE, so those mirrors repair once.
      ruleInstantRepair: j.ruleInstantRepair === true,
      profileRepair: j.profileRepair === true,
      draftDetailsRepair: j.draftDetailsRepair === true,
      draftSourcesRepair: j.draftSourcesRepair === true,
      autoReplyRepair: j.autoReplyRepair === true,
      suggestionRepair: j.suggestionRepair === true,
      // `=== true`, never `?? true`: an absent key must read FALSE. The inverse would silently
      // exempt every install that HAS the defect and leave only fresh ones correct.
      capMarkerRepair: j.capMarkerRepair === true,
      capRefillRepair: j.capRefillRepair === true,
      // Absent (every pre-freshen file) reads NULL — "not known to be current" — so an upgraded
      // stale install freshens on its first resume, which is the population the port is for.
      lastDrainAt: typeof j.lastDrainAt === "string" && j.lastDrainAt !== "" ? j.lastDrainAt : null,
      quarantine: readQuarantine(j.quarantine),
      overflow: readOverflow(j.quarantineOverflow, j.quarantineFloor),
      // Older copies discarded shared series choices, or which calendars had their zones read. Re-read even a completed
      // calendar once, including the first pages of an interrupted snapshot. Keep the mail cursor.
      calendarSnapshotFor: j.calendarSeriesCopied === CALENDAR_COPIED && typeof j.calendarSnapshotFor === "string" && j.calendarSnapshotFor !== "" ? j.calendarSnapshotFor : null,
      calendarSnapshotProgress: j.calendarSeriesCopied === CALENDAR_COPIED ? readCalendarProgress(j.calendarSnapshotProgress) : null,
      calendarSweepPending: j.calendarSweepPending === true,
    };
  } catch {
    // No file at all is a FRESH install, not an upgraded one: there are no rows to re-key, and the
    // `sync: "0"` below already bootstraps. Stamping the current version keeps the re-key a
    // statement about mirrors that exist.
    return {
      version: CURSOR_VERSION, sync: "0", bodies: { phase: "unresolved" },
      bootstrapping: false, window: { phase: "pending" }, tagBackfill: false,
      tagBackfillBegun: false, folderBackfill: false,
      // A fresh install's rule arm carries the creation instant from its first row: nothing to repair.
      ruleInstantRepair: true,
      // And its bootstrap asks for the arrangement from its first page.
      profileRepair: true,
      draftDetailsRepair: true,
      draftSourcesRepair: true,
      // And its message arm carries the away-reply flag from its first row.
      autoReplyRepair: true,
      suggestionRepair: true,
      // A fresh install has no pre-marker rows and its walk writes markers from the start.
      capMarkerRepair: true,
      // And its message arm re-owes a cap husk on its message's change from the start.
      capRefillRepair: true,
      // And it has never completed a pull: the bootstrap's own window owns "newest first" here.
      lastDrainAt: null,
      quarantine: [],
      overflow: { keys: new Map(), floor: null },
      // A fresh copy holds no calendar; its bootstrap reads the calendar with the rest.
      calendarSnapshotFor: null,
      calendarSnapshotProgress: null,
      calendarSweepPending: false,
    };
  }
}

function writeCursor(path: string, state: CursorState): void {
  const onDisk: CursorFile = {
    version: state.version,
    sync: state.sync,
    bodies: writeBodiesWalk(state.bodies),
    bootstrapping: state.bootstrapping,
    window: writeWindowPass(state.window),
    tagBackfill: state.tagBackfill,
    tagBackfillBegun: state.tagBackfillBegun,
    folderBackfill: state.folderBackfill,
    ruleInstantRepair: state.ruleInstantRepair,
    profileRepair: state.profileRepair,
    draftDetailsRepair: state.draftDetailsRepair,
    draftSourcesRepair: state.draftSourcesRepair,
    autoReplyRepair: state.autoReplyRepair,
    suggestionRepair: state.suggestionRepair,
    capMarkerRepair: state.capMarkerRepair,
    capRefillRepair: state.capRefillRepair,
    ...(state.lastDrainAt !== null ? { lastDrainAt: state.lastDrainAt } : {}),
    // Absent when empty, so a healthy install's cursor file is byte-identical to one written
    // before the field existed — and an old build ignores the key entirely.
    ...(state.quarantine.length > 0 ? { quarantine: state.quarantine } : {}),
    // The same rule for the overflow: a healthy file carries neither key.
    ...(state.overflow.keys.size > 0
      ? { quarantineOverflow: [...state.overflow.keys].map(([k, e]) => [k, e.seq, e.fresh ? 1 : 0]) }
      : {}),
    ...(state.overflow.floor !== null ? { quarantineFloor: state.overflow.floor } : {}),
    // Absent while the copy holds no calendar, so such a file is byte-identical to an older one.
    ...(state.calendarSnapshotFor !== null || state.calendarSnapshotProgress !== null ? { calendarSeriesCopied: CALENDAR_COPIED } : {}),
    ...(state.calendarSnapshotFor !== null ? { calendarSnapshotFor: state.calendarSnapshotFor } : {}),
    ...(state.calendarSnapshotProgress !== null ? { calendarSnapshotProgress: state.calendarSnapshotProgress } : {}),
    ...(state.calendarSweepPending ? { calendarSweepPending: true } : {}),
  };
  // Torn by a full disk or a power cut, it would read as a fresh install and the whole copy start over.
  const text = JSON.stringify(onDisk);
  // A quiet pull comes here twice and changes the file once; each write waits for the disk.
  writeAtomicIfNew(path, text, 0o600);
}

/** Drop the cursor file. The 410 path deletes it before re-bootstrapping from zero. */
function deleteCursor(path: string): void {
  rmSync(path, { force: true });
}

/** A drain begins as a bootstrap iff it starts at `since=0` — a `""`/`"0"` cursor. */
const isBootstrapCursor = (s: string): boolean => !s || s === "0";

/** A pull the session's stop ended: the abort `CloudAuth.stop()` raises, however it was wrapped. */
function abortedByStop(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur !== null && typeof cur === "object"; depth++) {
    if ((cur as { name?: unknown }).name === "AbortError") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

/** A page left between two of its turns because the mirror was asked to stop: its cursor has not moved. */
class PageCut extends Error {
  constructor() {
    super("the mirror was asked to stop between two turns of a page; the page is asked for again");
    this.name = "AbortError";
  }
}

/**
 * A bootstrap generation: the ids a `since=0` re-pull touched, tagged per entity type. A `since=0`
 * replay carries the account's CURRENT entities, so a message deleted on Cloud while the mirror
 * was offline — its tombstone since fallen below the retention horizon — is simply absent, and a
 * plain re-pull would leave the local row a PHANTOM for ever. The fix is mark-and-sweep: tag every
 * managed row this generation writes, then delete the managed rows it never touched. Membership is
 * keyed by each table's own id — `message_state` included, whose DTO carries no `id`, which once
 * made this set key on the messageId while {@link applyPage} recorded the row id.
 */
interface MarkSet {
  add(id: string): void;
  has(id: string): boolean;
}

interface BootstrapGen {
  folder: MarkSet;
  thread: MarkSet;
  message: MarkSet;
  message_state: MarkSet;
  rule: MarkSet;
  draft: MarkSet;
  approval: MarkSet;
  routing_decision: MarkSet;
  tag: MarkSet;
  mailbox_profile: MarkSet;
  /** The calendar's records, swept after the mail by `sweepPhantoms`, children first. */
  calendar_connection: MarkSet;
  calendar: MarkSet;
  calendar_event: MarkSet;
  calendar_suggestion: MarkSet;
  /**
   * Append every id marked since the last flush to the generation file, fsynced. Called after
   * a page's transaction commits and BEFORE the cursor advances past it — the cursor is the
   * barrier: a crash between the commit and this flush leaves the cursor on the previous page,
   * so the next launch re-applies the page (idempotent upserts) and re-marks it. The dangerous
   * direction — a cursor past rows the file never recorded — is unreachable, and a duplicate
   * line from a re-applied page is absorbed by the set on load.
   */
  flush(): void;
  /**
   * This generation's marks were written under a DIFFERENT `CURSOR_VERSION`, so the ids they name
   * are not this build's ids for every type. See {@link BOOTSTRAP_GEN_FILE}: the resume still
   * happens (it has to — a restart on every interruption never finishes on a large mailbox), and
   * {@link sweepPhantoms} skips the ONE type whose keying moved instead of sweeping it against
   * marks it cannot read.
   */
  keyingStale: boolean;
}

/**
 * The generation file, beside the cursor: one `<type> <id>` line per marked row under a
 * `#keying <CURSOR_VERSION>` header. THE HEADER makes the marks comparable — a mark is an entity's
 * id, so a re-key that changes WHICH id marks an entity makes earlier marks unreadable, and the
 * sweep reads an unreadable mark as "the feed never sent this row" and deletes it (version 2 moved
 * `message_state` from the messageId to the row id, so a v1 bootstrap resumed under v2 would sweep
 * every applied triage state). It refuses a MISMATCHED file rather than every re-key: the
 * same-version resume is load-bearing (a restart on every interruption never finishes), so only
 * the cross-version one starts over, once. A headerless file is a version-1 file and is refused.
 */
const BOOTSTRAP_GEN_FILE = "cloud-bootstrap-gen.marks";
const GEN_KEYING_PREFIX = "#keying ";

function genPathFor(cursorPath: string): string {
  return join(dirname(cursorPath), BOOTSTRAP_GEN_FILE);
}

const GEN_TYPES = [
  "folder", "thread", "message", "message_state", "rule", "draft", "approval", "routing_decision", "tag",
  "mailbox_profile", "calendar_connection", "calendar", "calendar_event", "calendar_suggestion",
] as const;
type GenType = (typeof GEN_TYPES)[number];

function genOver(path: string, sets: Record<GenType, Set<string>>, keyingStale = false): BootstrapGen {
  const pending: string[] = [];
  const mark = (t: GenType): MarkSet => ({
    add(id: string): void {
      const s = sets[t];
      if (!s.has(id)) {
        s.add(id);
        pending.push(`${t} ${id}`);
      }
    },
    has: (id: string): boolean => sets[t].has(id),
  });
  return {
    keyingStale,
    folder: mark("folder"),
    thread: mark("thread"), message: mark("message"), message_state: mark("message_state"),
    rule: mark("rule"), draft: mark("draft"), approval: mark("approval"),
    routing_decision: mark("routing_decision"), tag: mark("tag"),
    mailbox_profile: mark("mailbox_profile"),
    calendar_connection: mark("calendar_connection"), calendar: mark("calendar"),
    calendar_event: mark("calendar_event"), calendar_suggestion: mark("calendar_suggestion"),
    flush(): void {
      if (pending.length === 0) return;
      const fd = openSync(path, "a");
      try {
        // The WHOLE buffer, looped: `writeSync` may return a short count, and an append that
        // stopped short would fsync a truncated record, clear the pending marks, and let the
        // cursor advance past rows the file never named — which the next resume's sweep would
        // then remove as phantoms. Loop or throw; the cursor must never outrun the marks.
        const buf = Buffer.from(pending.join("\n") + "\n", "utf8");
        let written = 0;
        while (written < buf.length) {
          written += writeSync(fd, buf, written, buf.length - written);
        }
        // Fsynced so an OS-level loss cannot leave the cursor ahead of the marks it rode with.
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      pending.length = 0;
    },
  };
}

const emptyGenSets = (): Record<GenType, Set<string>> => ({
  folder: new Set(),
  thread: new Set(), message: new Set(), message_state: new Set(), rule: new Set(),
  draft: new Set(), approval: new Set(), routing_decision: new Set(), tag: new Set(),
  mailbox_profile: new Set(),
  calendar_connection: new Set(), calendar: new Set(), calendar_event: new Set(), calendar_suggestion: new Set(),
});

/** A FRESH generation: truncate the file, stamp the keying, start marking from nothing. */
function newBootstrapGen(path: string): BootstrapGen {
  writeFileSync(path, `${GEN_KEYING_PREFIX}${CURSOR_VERSION}\n`);
  return genOver(path, emptyGenSets());
}

/**
 * The generation an interrupted bootstrap left behind, or null when there is none (a fresh
 * install, a pre-generation-file build's leftover, an unreadable file). Null means the caller
 * restarts the bootstrap from zero — the always-safe answer, and the only one available when
 * the marks cannot be trusted.
 */
function loadBootstrapGen(path: string): BootstrapGen | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  // The keying stamp. A file written under another keying is LOADED, not refused: the resume is
  // load-bearing, and only `message_state`'s keying moved, so the sweep skips that one type
  // rather than the whole generation. Absent ⇒ a version-1 file ⇒ stale.
  const keyingStale = !raw.startsWith(`${GEN_KEYING_PREFIX}${CURSOR_VERSION}\n`);
  const sets = emptyGenSets();
  for (const line of raw.split("\n")) {
    if (!line) continue;
    const sp = line.indexOf(" ");
    if (sp <= 0) continue;
    const t = line.slice(0, sp) as GenType;
    if (!(GEN_TYPES as readonly string[]).includes(t)) continue;
    sets[t].add(line.slice(sp + 1));
  }
  return genOver(path, sets, keyingStale);
}

/** Drop the generation file — the bootstrap completed and swept, or is starting over. */
function deleteBootstrapGen(path: string): void {
  rmSync(path, { force: true });
}

/** The tx handle `db.transaction` hands its callback. */
type Tx = Parameters<Parameters<LocalDb["transaction"]>[0]>[0];
type LiveArrivalPeek = ReturnType<typeof createLiveArrivalPeek<BootstrapGen | null>>;

/** For the one apply path that carries no mailbox-bearing entity — see `applyTagBackfill`. */
const EMPTY_MAILBOXES: ReadonlySet<string> = new Set<string>();

async function messagePresent(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.select({ id: messages.id }).from(messages).where(eq(messages.id, id)).limit(1);
  return rows.length > 0;
}

async function draftPresent(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, id)).limit(1);
  return rows.length > 0;
}

async function threadPresent(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.select({ id: threads.id }).from(threads).where(eq(threads.id, id)).limit(1);
  return rows.length > 0;
}

// The two holders mail 0118 put foreign keys on that this file never had to ask about before:
// `approvals.routing_decision_id` and `routing_decisions.matched_rule_id` (composite, with the
// account). Same shape as `messagePresent`, asked inside the page's own transaction.
async function routingDecisionPresent(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.select({ id: routingDecisions.id }).from(routingDecisions)
    .where(eq(routingDecisions.id, id)).limit(1);
  return rows.length > 0;
}

async function rulePresent(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.select({ id: rules.id }).from(rules).where(eq(rules.id, id)).limit(1);
  return rows.length > 0;
}

/**
 * WHAT A ROW-LEVEL REFUSAL LOOKS LIKE, named. Postgres class 23 (integrity: 23503 FK, 23505
 * unique, 23502 not-null) is deterministic per row — replaying the page cannot change the answer,
 * which is exactly what separates it from the network and token failures the poll's backoff
 * exists for. The names travel only through an identifier grammar: `constraint` and `table` are
 * this schema's own identifiers, never anybody's mail.
 */
interface IntegrityFacts { code: string; constraint: string | null; tableName: string | null }

const PG_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,127}$/;
const asIdent = (v: unknown): string | null =>
  typeof v === "string" && PG_IDENT_RE.test(v) ? v : null;

/** The first integrity-class Postgres error in a thrown value's cause chain, or null. */
function integrityFacts(err: unknown): IntegrityFacts | null {
  let e = err as Record<string, unknown> | null | undefined;
  const seen = new Set<unknown>();
  for (let depth = 0; e && typeof e === "object" && depth < 6 && !seen.has(e); depth++) {
    seen.add(e);
    const code = e.code;
    if (typeof code === "string" && /^23[0-9A-Z]{3}$/.test(code)) {
      return { code, constraint: asIdent(e.constraint), tableName: asIdent(e.table) };
    }
    e = e.cause as Record<string, unknown> | null | undefined;
  }
  return null;
}

/**
 * The two identifier fields for a log line — ALWAYS both keys, null when the thrown value names
 * none, so every call site writes them as literals the log census can read (a spread is an
 * unreadable field set there, by design).
 */
export function integrityLogFields(err: unknown): { constraint: string | null; table: string | null } {
  const fk = integrityFacts(err);
  return { constraint: fk?.constraint ?? null, table: fk?.tableName ?? null };
}

/**
 * A row held aside because its page could not store it — the raw wire change, kept verbatim so a
 * later pull can re-apply it once its holder has arrived. Persisted in the cursor file: the
 * cursor has advanced PAST this row's page, so losing the copy across a relaunch would lose the
 * row for as long as the entity does not change upstream.
 */
interface QuarantinedRow { ch: SyncChange; constraint: string | null; tableName: string | null }

/** Sink for rows a quarantined page apply could not store. See {@link applyPage}. */
interface QuarantineSink { take(ch: SyncChange, facts: IntegrityFacts): void }

/**
 * How many rows the quarantine may hold WITH their payload — the ones the post-pull retry can
 * re-apply. A healthy install quarantines none, so the cap is defence against a pathological feed.
 * Past it a refusal keeps its KEY in {@link QuarantineOverflow}, so the count on the surface is
 * the true count up to {@link OVERFLOW_MAX} and a stated floor beyond it.
 */
const QUARANTINE_MAX = 500;

/** How long since, never when: the mirror's waits and deadlines read this, not the wall clock. */
const monotonicNow = (): number => performance.now();

/**
 * How many refusals past {@link QUARANTINE_MAX} are counted by key. Measured at the cap: +560 KB
 * of cursor JSON and +0.6 ms median per (synchronous) cursor write, only while it lasts. Beyond it
 * the count becomes a floor (`exact: false`) until a completed since=0 bootstrap re-measures.
 */
export const OVERFLOW_MAX = 10_000;

/** One overflow key: the seq it was refused at, and whether the RUNNING bootstrap refused it. */
interface OverflowEntry { seq: number; fresh: boolean }

/**
 * THE REFUSALS THE QUARANTINE COULD NOT HOLD, counted rather than forgotten. A key leaves by the
 * held row's own door (a strictly newer change to the entity lands) or is promoted into the held
 * set when a later refusal of it finds a free slot. A completed since=0 bootstrap re-delivers every
 * entity, so it drops every key it did not refuse again (`fresh`) and ends a floor it did not
 * reach again: `floor` is `"fresh"` when the cap was reached during the running bootstrap,
 * `"stale"` when before it, `null` while the count is exact.
 */
interface QuarantineOverflow { keys: Map<string, OverflowEntry>; floor: "stale" | "fresh" | null }

/** What {@link CloudMirror.quarantined} answers: every refusal, the retryable part, and exactness. */
export interface QuarantineReading {
  count: number;
  retrying: number;
  exact: boolean;
  constraint: string | null;
}

/** A new since=0 generation: nothing in the ledger has been re-measured by it yet. */
function beginOverflowGeneration(o: QuarantineOverflow): void {
  for (const e of o.keys.values()) e.fresh = false;
  if (o.floor === "fresh") o.floor = "stale";
}

/**
 * A since=0 bootstrap COMPLETED: it re-delivered every entity, so a key it did not refuse again
 * is no longer missing, and a floor it did not reach again is over.
 */
function settleOverflowAfterBootstrap(o: QuarantineOverflow): void {
  for (const [k, e] of o.keys) {
    if (!e.fresh) o.keys.delete(k);
    else e.fresh = false;
  }
  o.floor = o.floor === "fresh" ? "stale" : null;
}

/**
 * A hosted `MailboxDTO` as the local row that mirrors it — minus the two progress stamps.
 * `lastSyncAt` and `initialImportCompletedAt` are DELIBERATELY ABSENT: copying them breaks the
 * body walk as blank mail. `initial_import_completed_at` is what `resolveBodiesWalk` reads to tell
 * a finished body walk from one that never started, and a hosted account finished ITS import long
 * ago, so copying the stamp onto a mirror that has fetched no body resolves the walk `complete` and
 * hands it to `fetchMissingBodies` — which asks only about messages already held, none on a first
 * pull. They are stamps about THIS mirror's own progress, written by `stampSynced`.
 */
function mailboxRow(world: LocalWorld, m: MailboxDTO, now: Date) {
  return {
    // THE ACCOUNT IS REMAPPED, THE ID IS NOT — the asymmetry this file's header is about. The row
    // keeps the HOSTED id, because that id is what every mirrored message names and what a send
    // has to carry back to Cloud.
    accountId: world.accountId,
    provider: m.provider,
    address: m.address,
    displayName: m.displayName ?? null,
    // The account's decision about that name, none included: the question it may still have is the account's to ask.
    senderNameDecidedAt: asDate(m.senderNameDecidedAt),
    status: m.status,
    authKind: m.authKind,
    // `?? null` on every one of these rather than omission, for the reason the rule upsert states:
    // this object IS the `onConflictDoUpdate` set, so a key left out would make a value that was
    // CLEARED on Cloud persist locally — a mailbox that recovered would keep rendering its old
    // failure.
    errorCode: m.errorCode ?? null,
    errorDetail: m.errorDetail ?? null,
    failedAt: asDate(m.failedAt),
    inboxCheckedAt: asDate(m.inboxCheckedAt),
    retryCount: m.retryCount ?? 0,
    syncBlockedReason: m.syncBlockedReason ?? null,
    syncBlockedSince: asDate(m.syncBlockedSince),
    disabledReason: m.disabledReason ?? null,
    /* Mail 0083's six facts, which this projection used to drop. `MailboxDTO` carries all of them
     * and this copied `disabledReason` and stopped, so the row asserted the default
     * `organizer_role = 'organizer'` about a mailbox the DTO may say Cloud only READS. `?? null` on
     * each: this object IS the `onConflictDoUpdate` set, so a key left out persists a Cloud-cleared
     * value. A mirrored role means nothing for WRITES — a Cloud engine forwards every mutation with
     * the bearer and the hosted API applies `assertOrganizerRole` (`cloud-engine-census.test.ts`) —
     * so these columns feed the READ surfaces (the mailbox pane's reader banner), and a door switch
     * to standalone (`ensureLocalWorld`) then lets `standDownMemory` answer truthfully. */
    organizerRole: m.organizerRole ?? "organizer",
    organizedByKind: m.organizedBy?.kind ?? null,
    organizedByName: m.organizedBy?.name ?? null,
    organizedSince: asDate(m.organizedBy?.since ?? null),
    organizerState: m.organizerState ?? null,
    /* The notice's two instants travel with the role (mail 0088), and the argument is sharper: the
     * notice is DERIVED (`event_at > seen_at`), so a mirror carrying the role and not the instants
     * would show a Cloud desktop a changed organizer with no line saying so — or leave `seen_at`
     * NULL against a live `event_at` and re-show a notice already dismissed in the browser. BOTH,
     * never one: `event_at` alone re-shows a dismissed notice, `seen_at` alone hides a real one.
     * The hosted row is the authority for both; a Cloud client writes neither of its own — its
     * dismiss goes to the hosted route and the next pull brings the answer back. */
    organizerEventAt: asDate(m.organizerEventAt),
    organizerEventSeenAt: asDate(m.organizerEventSeenAt),
    /* And so do the two facts the pane reads beside them — the columns the mailbox pane and the
     * Screener derive their controls from. `organizerReleasedAt` separates a mailbox this account
     * let go on purpose from one whose holder vanished (both readers with no holder; only the first
     * has a sentence about something the person did). The holder's capabilities decide whether a
     * decision made here has anywhere to go: dropping them degrades to "nothing can be decided",
     * the safe screen while no organizer offers the channel and the WRONG one the day some do. The
     * hosted row is the authority for both; the capability travels as the DERIVED answer and is
     * stored back in the column the local read derives from, `false` writing NULL. */
    organizerReleasedAt: asDate(m.organizerReleasedAt),
    // The wall's pause (mail 0135): without it a paused row reads as one this account released.
    organizerParkedAt: asDate(m.organizerParkedAt),
    organizedByCapabilities: m.organizerAcceptsRequests === true ? CAPABILITY_REQUESTS : null,
    organizeConsentedAt: asDate(m.organizeConsentedAt),
    smtpMaxSizeBytes: m.smtpMaxSizeBytes ?? null,
    // The provider's own Junk folder (mail 0065). Mirrored rather than discovered: on a Cloud
    // account this install never attaches IMAP, so its own column would stay NULL for ever and
    // the rail and search would never name the folder junked mail went to. `?? null` on this
    // upsert's rule — a path cleared on Cloud must clear here too.
    junkFolder: m.junkFolder ?? null,
    // The recorded Sent folder (mail 0132), carried on the same rule: nothing attaches here, and
    // a path cleared on Cloud clears here too.
    sentFolder: m.sentFolder ?? null,
    // NOT decoration: `compose-from.ts` orders the From options by `createdAt` ascending and calls
    // the first sendable one the default sender. A mirror that stamped its own clock here would
    // pick a different default from the browser tab looking at the same account.
    createdAt: asDate(m.createdAt) ?? now,
  };
}

/**
 * Every table the MIGRATIONS key to `mailboxes` — the set {@link mailboxReferenced} must probe.
 * Hand-kept lists of foreign keys go stale silently, so `cloud-mirror-mailbox-refs.test.ts`
 * derives the same set from the migration SQL and refuses a difference. It was SEVEN until mail
 * 0118 added four more in SQL the ORM schema does not declare. `junk_rescues` has keyed onto the
 * mailbox since mail 0117, inside its CREATE TABLE where that census did not read; mail 0201 names
 * the key, and a queued "not junk" holds its mailbox's row like any other reference.
 */
export const MAILBOX_REFERENCE_TABLES: readonly string[] = [
  "messages", "drafts", "message_instances", "message_failures", "unsubscribe_records",
  "mailbox_folders", "mailbox_credentials", "folder_ops", "away_replies",
  "mailbox_profile_mirror", "organizer_requests", "junk_rescues", "screener_learning",
];

/**
 * Does anything still point at this mailbox row? The guard on deleting a retired one.
 *
 * Only two of these tables can hold rows on the Cloud door — `messages` and `drafts`, both written
 * by this file — but every one is checked: this runs on a database that may have been a STANDALONE
 * install before the door was switched, and a delete that trips a foreign key aborts the whole
 * refresh transaction. An upgraded install whose responder had answered anybody is exactly that
 * case, and `away_replies.mailbox_id` is not moved by the re-key that moves the messages.
 */
async function mailboxReferenced(tx: Tx, id: string): Promise<boolean> {
  const hit = async (rows: Promise<readonly unknown[]>): Promise<boolean> => (await rows).length > 0;
  if (await hit(tx.select({ x: messages.id }).from(messages).where(eq(messages.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: drafts.id }).from(drafts).where(eq(drafts.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: messageInstances.id }).from(messageInstances).where(eq(messageInstances.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: messageFailures.id }).from(messageFailures).where(eq(messageFailures.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: unsubscribeRecords.id }).from(unsubscribeRecords).where(eq(unsubscribeRecords.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: mailboxFolders.id }).from(mailboxFolders).where(eq(mailboxFolders.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: mailboxCredentials.mailboxId }).from(mailboxCredentials).where(eq(mailboxCredentials.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: folderOps.id }).from(folderOps).where(eq(folderOps.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: awayReplies.id }).from(awayReplies).where(eq(awayReplies.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: mailboxProfileMirror.mailboxId }).from(mailboxProfileMirror).where(eq(mailboxProfileMirror.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: organizerRequests.id }).from(organizerRequests).where(eq(organizerRequests.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: junkRescues.id }).from(junkRescues).where(eq(junkRescues.mailboxId, id)).limit(1))) return true;
  if (await hit(tx.select({ x: screenerLearning.mailboxId }).from(screenerLearning).where(eq(screenerLearning.mailboxId, id)).limit(1))) return true;
  return false;
}

/**
 * Remove retired mailbox rows nothing references any more — the second half of the synthetic row's
 * retirement, and why it is a two-step. A FRESH install reaches this in the refresh transaction
 * with the synthetic row holding zero references (the refresh precedes the first drain), so it goes
 * at once; an UPGRADED install reaches it with every mirrored message still pointing at that row,
 * so it survives as a tombstone until the re-key has moved them and runs again after the drain.
 * The zero-reference guard makes the two cases one rule, and is the honest answer for a mailbox
 * REMOVED on Cloud: its mail is still here, so its row stays, as `mailboxes_active_address_uq` expects.
 */
async function dropRetiredMailboxes(tx: Tx, world: LocalWorld, hostedIds: readonly string[]): Promise<string[]> {
  const rows = await tx.select({ id: mailboxes.id }).from(mailboxes).where(
    and(
      eq(mailboxes.accountId, world.accountId),
      eq(mailboxes.status, "disabled"),
      ...(hostedIds.length > 0 ? [notInArray(mailboxes.id, [...hostedIds])] : []),
    ),
  );
  const dropped: string[] = [];
  for (const row of rows) {
    if (await mailboxReferenced(tx, row.id)) continue;
    await tx.delete(mailboxes).where(eq(mailboxes.id, row.id));
    dropped.push(row.id);
  }
  return dropped;
}

/** What one mailbox refresh did, for the log line and for the tests that watch the ordering. */
export interface MailboxRefreshOutcome {
  /** Every local mailbox id after the refresh — what an incoming DTO's `mailboxId` is checked against. */
  known: Set<string>;
  /** Rows that were active and are not live in the hosted answer: the synthetic row, or a removed mailbox. */
  retired: string[];
  /** Retired rows nothing referenced, so they are gone rather than tombstoned. */
  dropped: string[];
}

/**
 * Apply one hosted mailbox list into the local table — retire, upsert, prune, IN ONE TRANSACTION,
 * in that order. The order is a unique-constraint dodge: `mailboxes_active_address_uq` is
 * `(account_id, lower(address)) where status <> 'disabled'`, and the synthetic row's address is
 * the hosted mailbox's, so inserting while it is still `connected` violates it — retiring first
 * frees the index. The single transaction is why `GET /mailboxes` never answers `[]`: split, a
 * reader between transactions sees only tombstones and gets "No mailbox connected". A retirement is
 * an ordinary tombstone with `disabled_reason` NULL — a reason would let a later launch resurrect it.
 */
export async function applyMailboxRefresh(
  db: LocalDb,
  world: LocalWorld,
  hosted: readonly MailboxDTO[],
  now: Date,
): Promise<MailboxRefreshOutcome> {
  const hostedIds = hosted.map((m) => m.id);
  // The index's own test: a row is live while it is not `disabled`.
  const liveIds = hosted.filter((m) => m.status !== "disabled").map((m) => m.id);
  const dia = dialect(db);
  return db.transaction(async (tx) => {
    /* THE ACCOUNT'S TOMBSTONE, FIRST. `mailboxes` is the account's own table, and an erasure
       leaves the `accounts` row standing, so a refresh landing after the sweep would put every
       mailbox back. Nothing is written and the caller is handed the ids it already has — the
       drain's `known` set — so the page it is about skips every row instead of failing. */
    if (await readAccountErasedAt(tx, dia, world.accountId) != null) {
      const all = await tx.select({ id: mailboxes.id }).from(mailboxes)
        .where(eq(mailboxes.accountId, world.accountId));
      return { known: new Set(all.map((r) => r.id)), retired: [], dropped: [] };
    }
    // (i) RETIRE every live row the account does not hold live — the synthetic row on a first
    //     refresh, a mailbox removed on any later one. The list carries removed rows too, in id
    //     order, so one still live here goes now: its address's new live row may come first in (ii).
    const retired = await tx.update(mailboxes)
      .set({ status: "disabled", disabledReason: null })
      .where(and(
        eq(mailboxes.accountId, world.accountId),
        ne(mailboxes.status, "disabled"),
        ...(liveIds.length > 0 ? [notInArray(mailboxes.id, liveIds)] : []),
      ))
      .returning({ id: mailboxes.id });

    // (ii) UPSERT the hosted rows, keyed on the HOSTED id.
    for (const m of hosted) {
      const row = mailboxRow(world, m, now);
      await tx.insert(mailboxes).values({ id: m.id, ...row } as typeof mailboxes.$inferInsert)
        .onConflictDoUpdate({ target: mailboxes.id, set: row });
    }

    // (iii) PRUNE. A tombstone nothing references is not a mailbox, it is a phantom disconnection
    //       in somebody's Settings pane.
    const dropped = await dropRetiredMailboxes(tx, world, hostedIds);

    const all = await tx.select({ id: mailboxes.id }).from(mailboxes)
      .where(eq(mailboxes.accountId, world.accountId));
    return { known: new Set(all.map((r) => r.id)), retired: retired.map((r) => r.id), dropped };
  });
}

/**
 * Replace a message's tag assignments with exactly the ones its DTO carries. It is a REPLACE, not
 * an upsert, because `labels` is the whole set — an unassign arrives as the same `message` change
 * with one fewer id — so an insert-only apply would add tags and never remove one; delete-then-
 * insert inside the page transaction gives the set semantics the wire has, idempotently. An id
 * naming a tag we have NOT got is skipped, not stubbed: `message_tags.tag_id` has a foreign key,
 * {@link APPLY_ORDER} lands a tag before its assignment, and the residual (a tag create fallen
 * below the retention horizon) is better skipped than hung on a nameless stub the client can't draw.
 */
async function applyLabels(tx: Tx, world: LocalWorld, messageId: string, labels: readonly string[] | undefined): Promise<void> {
  await tx.delete(messageTags).where(eq(messageTags.messageId, messageId));
  if (!labels || labels.length === 0) return;
  for (const tagId of new Set(labels)) {
    const known = await tx.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId)).limit(1);
    if (known.length === 0) continue;
    await tx.insert(messageTags)
      .values({ accountId: world.accountId, messageId, tagId })
      .onConflictDoNothing();
  }
}

/**
 * THE HOSTED ACCOUNT IS GONE — the one refusal a mirror may not retry past.
 *
 * `410` alone does not say it: `/sync` already answers 410 for a cursor below the retention
 * horizon, which is a re-bootstrap and not an ending. The discriminator is the error CODE the
 * fence's own edge writes (`account_erased`, `packages/services/src/erasure-fence.ts`).
 */
class CloudAccountErased extends Error {
  constructor() {
    super("the hosted account has been deleted");
    this.name = "CloudAccountErased";
  }
}

/** Does this answer say the hosted account was erased? Reads a CLONE, so the caller keeps its body. */
async function answersAccountErased(res: Response): Promise<boolean> {
  if (res.status !== 410) return false;
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown } } | null;
    return body?.error?.code === "account_erased";
  } catch {
    // An unparseable 410 is the cursor's, which the drain already knows how to answer.
    return false;
  }
}

/**
 * A profile DTO's rules back into the document's list, each at the index its id names, the gaps
 * `null` (the projection skips an entry it cannot read, and skips `null` the same way). An id
 * that does not name an index, or an index out of order, keeps the DTO's own order instead.
 */
function profileDocRules(rules: readonly RuleDTO[]): unknown[] {
  const entry = (r: RuleDTO) => ({
    kind: r.kind, match: r.match, destination: r.destination, priority: r.priority,
    provenance: r.provenance, enabled: r.enabled,
    subjectContains: r.subjectContains, bodyContains: r.bodyContains,
    // The document's stamp, so the local door says a person decided it; the rule's age stands in for when.
    ...(r.personDecided === true ? { personDecidedAt: r.updatedAt } : {}),
  });
  const at = rules.map((r) => /^profile:[^:]+:(\d{1,5})$/.exec(r.id)?.[1]);
  const ordered = at.every((n, i) => n !== undefined && (i === 0 || Number(n) > Number(at[i - 1])));
  if (!ordered) return rules.map(entry);
  const list: unknown[] = Array.from({ length: Number(at[at.length - 1] ?? -1) + 1 }, () => null);
  rules.forEach((r, i) => { list[Number(at[i])] = entry(r); });
  return list;
}

/**
 * The thread STUB two arms write before their own row, so an FK holds when the thread's own
 * change has not arrived — its own function, and behind the account fence, because `threads` is
 * a table the account alone owns. `false` means the account is erased and nothing was written:
 * the caller SKIPS its own row too, or it would write a message pointing at a thread that is not
 * there.
 */
async function insertThreadStub(
  tx: Tx, dia: Dialect, world: LocalWorld, threadId: string, now: Date,
): Promise<boolean> {
  if (await readAccountErasedAt(tx, dia, world.accountId) != null) return false;
  await tx.insert(threads)
    .values({ id: threadId, accountId: world.accountId, updatedAt: now })
    .onConflictDoNothing({ target: threads.id });
  return true;
}

/**
 * An address a list posts as (mail 0150), behind the account fence: the table hangs off no
 * mailbox, so the ACCOUNT's own stamp is asked, as the account arms ask it. An erased account
 * records nothing and its message arm goes on.
 */
async function recordListAddress(tx: Tx, dia: Dialect, world: LocalWorld, address: string): Promise<void> {
  if (await readAccountErasedAt(tx, dia, world.accountId) != null) return;
  await tx.insert(listAddresses).values({ accountId: world.accountId, address })
    .onConflictDoNothing({ target: [listAddresses.accountId, listAddresses.address] });
}

/**
 * The replay's ACCOUNT-OWNED arms, behind the erasure fence.
 *
 * `accounts` survives Art. 17 erasure, so a row keyed to the account alone has no structural
 * refusal for a writer arriving after the sweep — the same window `packages/services/src/
 * erasure-fence.ts` was written about, and this store is swept by the same code. The stamp is
 * read FIRST and the change is SKIPPED on one, never thrown: `applyPage` has no catch above it
 * and the cursor moves only when it returns, so a throw would re-pull the same page for ever.
 */
async function applyAccountUpsert(
  tx: Tx,
  dia: Dialect,
  world: LocalWorld,
  ch: SyncChange,
  now: Date,
  gen: BootstrapGen | null,
): Promise<boolean | "partial"> {
  if (await readAccountErasedAt(tx, dia, world.accountId) != null) return false;
  switch (ch.type) {
    case "settings": {
      /**
       * The account's settings row — applied for its STAMP, never for authority. The hosted-door
       * consent reads forward to the hosted account, so nothing a user sees is served from these
       * columns; this write moves the local row's `updated_at` so the local `/sync`'s
       * `materializeSettings` answers a stamp that MOVED, which tells the shell to re-ask. Two
       * columns are deliberately NOT written: `folders_enabled_at` (`reconcileLocalFoldersFlag`
       * derives the flag from what the feed sent, and a second writer would fight it) and the
       * per-mailbox exceptions (they live on the mirrored `mailboxes` rows, not this change's).
       */
      const st = ch.entity as {
        dormancyDays?: number | null; autoSuggestAt?: string | null;
        blockRemoteImagesAt?: string | null; loadTrackingPixelsAt?: string | null;
        blockAutoUnsubscribeAt?: string | null; locale?: string | null; updatedAt?: string;
        calendarEnabledAt?: string | null;
      } | undefined;
      if (!st) return false;
      const stamp = asDate(st.updatedAt) ?? now;
      const cols = {
        dormancyDays: st.dormancyDays ?? null,
        autoSuggestAt: asDate(st.autoSuggestAt),
        blockRemoteImagesAt: asDate(st.blockRemoteImagesAt),
        loadTrackingPixelsAt: asDate(st.loadTrackingPixelsAt),
        blockAutoUnsubscribeAt: asDate(st.blockAutoUnsubscribeAt),
        locale: st.locale ?? null,
        updatedAt: stamp,
      };
      await tx.insert(accountSettings)
        .values({ accountId: world.accountId, ...cols })
        .onConflictDoUpdate({ target: accountSettings.accountId, set: cols });
      // And the calendar's switch, which the local feed's gate reads (`cloud-mirror-calendar.ts`).
      await storeCalendarSwitch(tx, dia, world.accountId, st.calendarEnabledAt);
      return true;
    }
    case "thread": {
      const t = ch.entity as ThreadDTO | undefined;
      if (!t) return false;
      await tx.insert(threads).values({
        id: t.id,
        accountId: world.accountId,
        subject: t.subject ?? "",
        participants: t.participants ?? [],
        lastMessageAt: asDate(t.lastMessageAt),
        muted: !!t.muted,
        updatedAt: asDate(t.updatedAt) ?? now,
      }).onConflictDoUpdate({
        target: threads.id,
        set: {
          subject: t.subject ?? "",
          participants: t.participants ?? [],
          lastMessageAt: asDate(t.lastMessageAt),
          muted: !!t.muted,
          updatedAt: asDate(t.updatedAt) ?? now,
        },
      });
      gen?.thread.add(t.id);
      return true;
    }
    case "tag": {
      const t = ch.entity as TagDTO | undefined;
      if (!t) return false;
      const body = {
        accountId: world.accountId,
        name: t.name,
        hue: t.hue ?? "moss",
        updatedAt: asDate(t.updatedAt) ?? now,
      };
      /* ON CONFLICT on the ID, not on the account/name unique index. Two tags cannot share a name
         on the hosted account either, so the index is satisfied by the source; targeting the id is
         what makes a RENAME land as a rename instead of colliding with the row it is renaming. */
      await tx.insert(tags).values({ id: t.id, createdAt: asDate(t.createdAt) ?? now, ...body })
        .onConflictDoUpdate({ target: tags.id, set: body });
      gen?.tag.add(t.id);
      return true;
    }
    case "rule": {
      const r = ch.entity as RuleDTO | undefined;
      if (!r) return false;
      const stats = r.stats ?? { hits: 0, lastHitAt: null, demotions: 0 };
      const body = {
        accountId: world.accountId,
        kind: r.kind,
        match: r.match,
        destination: r.destination,
        priority: r.priority ?? 0,
        provenance: r.provenance ?? "manual",
        enabled: r.enabled ?? true,
        // The rule's second term. `?? null` and not omission: this object is ALSO the
        // `onConflictDoUpdate` set, so leaving the key out would make a term that was CLEARED in
        // Cloud persist for ever in the local mirror — the row would keep filing a narrow slice of
        // the sender's mail after the user had widened the rule back to all of it. A mirror that
        // cannot un-set a field is not a mirror.
        subjectContains: r.subjectContains ?? null,
        // The third term (mail 0052): `?? null` for the identical un-set reason.
        bodyContains: r.bodyContains ?? null,
        hits: stats.hits ?? 0,
        lastHitAt: asDate(stats.lastHitAt),
        demotions: stats.demotions ?? 0,
        // The backlog pass stamps the sender sheet reads, in the conflict set for the term's
        // un-set reason: an account that asks for the pass again clears `doneAt`, here too.
        retroRequestedAt: asDate(r.retro?.requestedAt),
        retroDoneAt: asDate(r.retro?.doneAt),
        // A re-filing owed, so this store answers the same `retro.from` (`pendingRefileFrom`).
        refileFrom: r.retro?.from ?? null,
        refileAt: r.retro?.from ? asDate(r.retro.requestedAt) : null,
        // A person decided it (their press is consent to a hold for want of confirmation). The wire says
        // whether, not when: the rule's own last change stands in; no placement reads the instant.
        personDecidedAt: r.personDecided === true ? asDate(r.updatedAt) ?? now : null,
        updatedAt: asDate(r.updatedAt) ?? now,
      };
      /* THE CREATION INSTANT TRAVELS WITH THE RULE, in the insert AND the conflict set. Without
         it every mirrored rule took this process's insert time, so all of them shared one instant
         and the Rules list's newest-first order (`rulesList`) read one moment for all of them. It
         decides no placement: a sender's twins are ranked by the router's order, which reads no
         instant. Absent or unparseable on the wire leaves the column alone, the message arm's rule
         for `created_at`. */
      const ruleCreated = asDate(r.createdAt);
      const created = ruleCreated && Number.isFinite(ruleCreated.getTime()) ? { createdAt: ruleCreated } : {};
      await tx.insert(rules).values({ id: r.id, ...body, ...created })
        .onConflictDoUpdate({ target: rules.id, set: { ...body, ...created } });
      gen?.rule.add(r.id);
      return true;
    }
    case "approval": {
      const a = ch.entity as ApprovalDTO | undefined;
      if (!a) return false;
      /* BOTH REFERENCES ARE FOREIGN KEYS since mail 0118, and both holders can be absent here (a
         message this mirror skipped, a decision in a later page). The draft arm's rule: keep the
         pointer only when its holder is mirrored, land the row DEGRADED as `"partial"` so the
         stale-resume ledger leaves the replay free to re-deliver it whole once the holder lands.
         Writing them unguarded was the released 0.20.0's first-pull 23503 wedge. */
      const wantsMessage = Boolean(a.messageId);
      const messageId = a.messageId && (await messagePresent(tx, a.messageId)) ? a.messageId : null;
      const wantsDecision = Boolean(a.routingDecisionId);
      const routingDecisionId =
        a.routingDecisionId && (await routingDecisionPresent(tx, a.routingDecisionId))
          ? a.routingDecisionId
          : null;
      const body = {
        accountId: world.accountId,
        kind: a.kind,
        messageId,
        routingDecisionId,
        action: a.proposed?.action ?? "",
        summary: a.proposed?.summary ?? "",
        payload: (a.proposed?.payload ?? null) as unknown,
        confidence: a.confidence ?? null,
        status: a.status,
        expiresAt: asDate(a.expiresAt),
        updatedAt: asDate(a.updatedAt) ?? now,
      };
      await tx.insert(approvals).values({ id: a.id, ...body })
        .onConflictDoUpdate({ target: approvals.id, set: body });
      gen?.approval.add(a.id);
      return (wantsMessage && messageId === null) || (wantsDecision && routingDecisionId === null)
        ? "partial"
        : true;
    }
    default:
      return false;
  }
}

/**
 * Apply one non-delete change. Returns false when a foreign-key referent is missing and the row is
 * skipped — the cursor still advances (a later update re-emits it), the forward-compatible posture
 * `apply.ts` takes. That re-emission is true of the FK skips and FALSE of the mailbox one: a
 * message whose thread has not arrived changes again, but a message naming a MAILBOX this database
 * lacks does not (mail at rest emits nothing), which is why the refresh runs BEFORE the drain and
 * is a hard failure. `known` is every local mailbox id whatever its status (a tombstone satisfies
 * the FK), because attributing mail to a DIFFERENT mailbox is the one thing this may never do — a
 * message it cannot place honestly is better absent.
 */
/**
 * THE AWAY RESPONDER'S OWN REPLY, MIRRORED AS THE LEDGER FACT THE LOCAL DOOR READS. The hosted row
 * says `autoReplyByUs`; the local door derives that flag (`autoReplyByUsWhere`) from an
 * `away_replies` row naming the reply's Message-ID, and the wire carries neither the ledger nor raw
 * headers. So a flagged row writes that one fact, once per id; `false` or absent writes nothing,
 * because the hosted ledger never un-answers anybody. The row is the account's and names one
 * mailbox, so a flagged row asks both stamps before its first statement, account then mailbox, in
 * the page's own transaction, and an erased one SKIPS the write as every replay arm here does: its
 * refusal is caught, never thrown past the page. An unflagged row writes nothing and asks nothing.
 */
async function mirrorAutoReply(
  tx: Tx, dia: Dialect, world: LocalWorld, mailboxId: string,
  m: Pick<MessageDTO, "autoReplyByUs" | "messageIdHeader" | "to" | "date">, now: Date,
): Promise<boolean> {
  const header = (m.messageIdHeader ?? "").trim();
  // A CARRIER, not a reader of what the row means (the engagement census's line): only a TRUE flag
  // is a fact to write, so it is asked in the positive form.
  const flagged = m.autoReplyByUs === true;
  if (!flagged || header === "") return false;
  // THE FENCE, after the flag and before the first statement: asked first, it cost every mirrored
  // message two reads on a first sync for a row that writes nothing.
  try {
    await fenceErased(tx, dia, { accountId: world.accountId, mailboxId });
  } catch (err) {
    if (err instanceof AccountErasedError || err instanceof MailboxErasedError) return false;
    throw err;
  }
  const minted = `<${header}>`;
  const held = await tx.select({ id: awayReplies.id }).from(awayReplies)
    .where(and(eq(awayReplies.accountId, world.accountId), eq(awayReplies.mintedMessageId, minted)))
    .limit(1);
  if (held.length > 0) return false;
  const at = asDate(m.date) ?? now;
  await tx.insert(awayReplies).values({
    accountId: world.accountId, mailboxId, messageId: null,
    sender: (m.to?.[0]?.address ?? "").trim().toLowerCase(), outcome: "sent",
    mintedMessageId: minted, decidedAt: at, sentAt: at,
  });
  return true;
}

/**
 * THE ORGANIZER'S ARRANGEMENT, stored as the document this store's own reader would cache: each
 * rule at its index, so `profile:<mailbox>:<index>` names the same rule on both doors. No locator
 * — nothing here reads the mailbox — and the hosted read instant. Only for a mirrored mailbox, and
 * behind BOTH stamps in a function of its own: this table's key to the account is SQL-only.
 */
async function applyProfileUpsert(
  tx: Tx, dia: Dialect, world: LocalWorld, ch: SyncChange, now: Date,
  gen: BootstrapGen | null, known: ReadonlySet<string>,
): Promise<boolean> {
  const p = ch.entity as MailboxProfileDTO | undefined;
  if (!p || p.mailboxId !== ch.id || !Array.isArray(p.rules)) return false;
  if (!known.has(ch.id)) return false;
  try {
    await fenceErased(tx, dia, { accountId: world.accountId, mailboxId: ch.id });
  } catch (err) {
    if (err instanceof AccountErasedError || err instanceof MailboxErasedError) return false;
    throw err;
  }
  const doc = { rules: profileDocRules(p.rules), ...(Array.isArray(p.applied) ? { applied: p.applied } : {}) };
  const readAt = asDate(p.asOf) ?? now;
  const row = { accountId: world.accountId, uidvalidity: null, uid: null, doc, readAt };
  await tx.insert(mailboxProfileMirror).values({ mailboxId: ch.id, ...row })
    .onConflictDoUpdate({ target: mailboxProfileMirror.mailboxId, set: row });
  gen?.mailbox_profile.add(ch.id);
  return true;
}

/** A row that only names a file of the server: no key, and a name, which one that ended here has lost. */
const COPIED_FILE = and(isNull(draftFiles.dekEnc), ne(draftFiles.filename, ""));

/**
 * WHICH FILES THE SERVER HOLDS FOR A DRAFT, as the draft's record names them. The list alone,
 * without a key: the bytes stay on the server and are read there, and nothing here ever cleans the
 * store behind them. The record states the whole list, so what it does not name goes. An id that
 * belongs to another draft here is refused, unless that draft is leaving: an Undo after Discard gives
 * a new draft the files of the discarded one. `leaves` answers for a draft whether it goes: by this
 * page, or, while the whole account is read again, whether nothing has named it so far (one that is
 * gone is found only at the end). A file whose bytes lie on this computer is never touched.
 */
async function copyDraftFiles(tx: Tx, accountId: string, d: DraftDTO, leaves: (draftId: string) => boolean): Promise<void> {
  await tx.delete(draftFiles).where(and(
    eq(draftFiles.accountId, accountId), eq(draftFiles.draftId, d.id), COPIED_FILE,
  ));
  for (const [i, f] of (d.files ?? []).entries()) {
    const stated = {
      draftId: d.id, filename: f.filename, contentType: f.contentType,
      sizeBytes: f.sizeBytes, contentSha256: f.contentSha256, pieces: f.pieces, received: f.received,
      readyAt: f.ready ? new Date(d.updatedAt) : null,
      expiresAt: new Date(f.keptUntil),
      // Their order on the letter: the list is read back by this column.
      createdAt: new Date(Date.parse(d.createdAt) + i),
    };
    const it = and(eq(draftFiles.accountId, accountId), eq(draftFiles.id, f.id));
    const [held] = await tx.select({ draftId: draftFiles.draftId, key: draftFiles.dekEnc, name: draftFiles.filename }).from(draftFiles).where(it).limit(1);
    if (held === undefined) await tx.insert(draftFiles).values({ accountId, id: f.id, ...stated }).onConflictDoNothing();
    else if (held.key === null && held.name !== "" && leaves(held.draftId)) await tx.update(draftFiles).set(stated).where(it);
  }
}

const NO_DRAFTS: ReadonlySet<string> = new Set();

async function applyUpsert(
  tx: Tx,
  /**
   * This store's dialect, for the erasure fence's row read — a transaction object carries no
   * brand. `dia` and not `d`: the draft arm below names its DTO `d`, and one letter reused
   * across a switch that long is how the wrong value gets read.
   */
  dia: Dialect,
  world: LocalWorld,
  ch: SyncChange,
  now: Date,
  gen: BootstrapGen | null,
  known: ReadonlySet<string>,
  /** The drafts this page deletes: their files may be another draft's in the same page. */
  leaving: ReadonlySet<string> = NO_DRAFTS,
): Promise<boolean | "partial"> {
  switch (ch.type) {
    /* ── THE ROWS THE ACCOUNT OWNS — one door, one fence ───────────────────────────────────
       These five write tables whose only owner is the account, so nothing structural refuses a
       replay that lands after an Art. 17 sweep: they go through {@link applyAccountUpsert},
       which reads the account's tombstone first and SKIPS on a stamp. They are in their own
       function rather than fenced in place because the arms below write rows a MAILBOX owns and
       ask that mailbox's stamp instead — a reach the erasure census distinguishes, and a fence
       standing over both would describe the wrong erasure for the mailbox half. */
    case "settings":
    case "thread":
    case "tag":
    case "rule":
    case "approval":
      return applyAccountUpsert(tx, dia, world, ch, now, gen);
    case "mailbox_profile":
      return applyProfileUpsert(tx, dia, world, ch, now, gen, known);
    case "folder": {
      // ONE OF THE MAILBOX'S OWN FOLDERS (the folders foundation). The local row takes the
      // HOSTED entity's id verbatim — the local /sync materializes folder entities BY ROW ID
      // and the shell deep-links `#/folder/<id>`, so hosted and local links are one namespace.
      // Guarded on the mirrored mailbox exactly as messages are: never re-attributed, never
      // invented. The local "Use folders" flag is reconciled after the page (see applyPage) —
      // the local SyncService gates its folder reads on it, and the honest local value is
      // derived from what the hosted feed actually sent.
      const f = ch.entity as { id?: string; name?: string; mailboxId?: string } | undefined;
      if (!f?.name || !f.mailboxId) return false;
      if (!known.has(f.mailboxId)) return false;
      /* AND THE MAILBOX'S OWN TOMBSTONE — `known` holds tombstones too, so membership is not
         liveness: a mailbox erased on THIS install keeps its row, and this row's key to it
         refuses the account sweep alone. Asked inside the page's transaction.
         SKIPPED, NOT THROWN, and measured rather than assumed: `applyPage` has no catch above it
         and the cursor moves only when it returns, so a throw would re-pull the same page for
         ever — one erased mailbox stopping the mirror for every other one on the device. A skip
         is what the unknown mailbox already gets. */
      if (await readMailboxErasedAt(tx, dia, f.mailboxId) !== null) return false;
      await tx.insert(mailboxFolders).values({
        id: ch.id, mailboxId: f.mailboxId, accountId: world.accountId, folder: f.name, updatedAt: now,
      }).onConflictDoUpdate({
        target: mailboxFolders.id,
        set: { mailboxId: f.mailboxId, folder: f.name, updatedAt: now },
      });
      gen?.folder.add(ch.id);
      return true;
    }
    case "message": {
      const m = ch.entity as MessageDTO | undefined;
      if (!m) return false;
      // The mailbox this message belongs to has to be mirrored before the message can be. See the
      // header: never re-attributed, never invented.
      if (!known.has(m.mailboxId)) return false;
      // A thread STUB before the message, so the FK holds even when the thread's own change has
      // not arrived. A later `thread` change overwrites the stub with the real row.
      if (m.threadId && !(await insertThreadStub(tx, dia, world, m.threadId, now))) return false;
      /* And the tombstone — the folder arm's note, same key and same verb. AFTER the stub and
         immediately before the mail: a thread row belongs to the ACCOUNT, and this arm asks about
         the MAILBOX, so guarding the stub on it would be a refusal aimed at the wrong erasure
         (the census prints exactly that). A skipped message leaves its stub, which is what an
         un-arrived thread already leaves. */
      if (await readMailboxErasedAt(tx, dia, m.mailboxId) !== null) return false;
      const display = {
        /* THE ATTRIBUTION, AND IT IS IN THE CONFLICT SET FOR A REASON. This object is both the
           insert's display half and the `onConflictDoUpdate` set; `mailbox_id` used to be in
           neither, written once from the synthetic local id at insert time. Leaving it out of the
           set here would make the re-key a no-op — every already-mirrored message would keep the
           id it was first written with, which is precisely the row this slice exists to correct. */
        mailboxId: m.mailboxId,
        messageIdHeader: m.messageIdHeader ?? null,
        subject: m.subject ?? "",
        fromAddress: m.from?.address ?? "",
        fromName: m.from?.name ?? null,
        date: asDate(m.date),
        /* THE SORT INSTANT, carried into the local `arrived_at` so the local door's own
           `sortAtOf(date, arrived_at)` re-derives exactly the wire's `sortAt` — idempotent by
           construction: a `sortAt` equal to `date` is within tolerance of itself, and one that
           was clamped to arrival differs from `date` beyond tolerance and clamps to itself
           again. Absent on the wire (old server, unrecorded arrival) leaves NULL: the header
           decides, as it did before the field. In the conflict set for the display half's rule. */
        arrivedAt: asDate(m.sortAt ?? null),
        // Whom an answer goes to and who wrote, where Cloud said so: this store holds no headers to read them from.
        nativeLocator: {
          folder: m.folder, ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.authors ? { authors: m.authors } : {}),
          ...(m.replyToUnclear ? { replyToUnclear: true } : {}),
          ...(m.answersId ? { answersId: m.answersId } : {}),
        },
        noAi: !!m.sensitivity?.no_ai,
        noForward: !!m.sensitivity?.no_forward,
        noKb: !!m.sensitivity?.no_kb,
        priority: !!m.sensitivity?.priority,
        sensitivityCategory: m.sensitivity?.category ?? null,
        threadId: m.threadId ?? null,
        unread: !!m.unread,
        /* THE READING STAMP TRAVELS WITH THE FLAG (owner ruling 2026-09-18: the stamp is the
           invariant). This set used to carry `unread` alone, so every read row on a paired
           install was unstamped and "Earlier" there had no reading order at all. In the
           conflict set: a stamp Cloud cleared (mark-unread) clears here too. */
        lastReadAt: asDate(m.lastReadAt ?? null),
        /* THE OPEN READ travels too, or a paired install keeps arrival for a row read at the top of
           Earlier on the account's other devices. In the conflict set: a stamp Cloud cleared (an
           unread) clears here. Absent on the wire (a server older than the field) is NULL: arrival. */
        openReadAt: asDate(m.openReadAt ?? null),
        /* THE PROVIDER'S VERDICT ON THE CLAIMED AUTHOR travels too, so the local door re-emits the
           hosted answer and a forged `From` stays a claim here. Absent on the wire is NULL, "nobody
           asked" — the permissive reading an older server's rows always had. In the conflict set. */
        authVerdict: m.authVerdict ?? null,
        /* THE IDENTITY FACT Cloud computed (mail 0148), so the local door re-emits the chip, the
           reader line and the held pictures. Absent on the wire is NULL ("never checked"), `null`
           is `'none'`, the claim is `'impersonation'` with its brand. In the conflict set: a
           backfill that marks a row later repaints it here. */
        senderCheck: m.senderCheck === undefined ? null
          : m.senderCheck === null ? "none" : m.senderCheck.reason === "impersonation" ? "impersonation" : null,
        senderCheckBrand: m.senderCheck?.reason === "impersonation" ? m.senderCheck.brand : null,
        // …and which writer gave it (mail 0149), so the local queue never lists what Cloud's never
        // does. Absent on the wire (an older server) is NULL, dated by the arrival as there.
        senderCheckBy: m.senderCheck?.reason === "impersonation" ? (m.senderCheck.by ?? null) : null,
        // …and the gate's hold for want of confirmation (mail 0176), so the local queue waits as Cloud's does.
        unconfirmedHold: m.senderCheck?.held === true ? true : null,
        snippet: m.snippet ?? "",
        toAddresses: m.to ?? [],
        ccAddresses: m.cc ?? [],
        hasAttachments: !!m.hasAttachments,
        attachmentCount: m.attachmentCount ?? 0,
        updatedAt: asDate(m.updatedAt) ?? now,
      };
      /* THE ARRIVAL, AND IT IS IN THE CONFLICT SET. `created_at` defaults to the moment THIS
         process wrote the row, which on a mirror is not when the mailbox recorded the message —
         and the cutline dates an undated message by exactly that column, so the local reader
         would call every dateless sender active for ever. Carried from the wire when the server
         sends it (the same instant each time, so the update is idempotent); omitted for a server
         older than the field, which leaves the row as it was rather than moving it to now. */
      const arrived = asDate(m.arrivedAt);
      // `created_at` is NOT NULL: an unparseable value must leave the column alone, never reach it.
      const rowArrival = arrived && Number.isFinite(arrived.getTime()) ? { createdAt: arrived } : {};
      await tx.insert(messages).values({
        id: m.id,
        accountId: world.accountId,
        // A mirror carries no raw body, so it derives no dedup/body hash. `dedup_key` is unique per
        // mailbox; keying it to the message id keeps the constraint honest without a body to hash.
        bodyHash: "",
        dedupKey: `cloud:${m.id}`,
        ...display,
        ...rowArrival,
      }).onConflictDoUpdate({ target: messages.id, set: { ...display, ...rowArrival } });
      /* THE LIST FACT Cloud computed (mail 0150): a claim from an address a list posts as. The
         local door re-derives it from this table, so the address is recorded here; nothing on this
         store removes one, so a later page cannot unsay it. Bounded as the server's own door is. */
      const listed = m.senderCheck?.list === true ? (m.from?.address ?? "").trim().toLowerCase() : "";
      if (listed.includes("@") && listed.length <= 254) await recordListAddress(tx, dia, world, listed);
      // `folder_state.desired_folder` is what `message-service.ts` projects as the message's folder.
      await tx.insert(folderState).values({
        messageId: m.id,
        accountId: world.accountId,
        desiredFolder: m.folder,
        observedFolder: m.folder,
        lastSetBy: "external",
        reconcileStatus: "reconciled",
        updatedAt: now,
      }).onConflictDoUpdate({
        target: folderState.messageId,
        set: { desiredFolder: m.folder, observedFolder: m.folder, updatedAt: now },
      });
      // The tag assignments this message carries. Written from the message change because that is
      // how the wire delivers them — see {@link applyLabels}.
      await applyLabels(tx, world, m.id, m.labels);
      await mirrorAutoReply(tx, dia, world, m.mailboxId, m, now);
      /* THE INVITATION THE LETTER CARRIES (mail 0204) rides the message record, as its tags do:
         written from the field, and gone when a later record carries none. The local door
         re-derives the field from this row, so the copy shows what Cloud shows. */
      await putInvitationCopy(tx as never, { accountId: world.accountId, messageId: m.id, mailboxId: m.mailboxId }, m.invitation ?? null);
      // Needs action (mail 0249) rides the record the same way: written from the field, gone without it.
      await putNeedsActionCopy(tx as never, {
        accountId: world.accountId, messageId: m.id, domain: needsActionSenderKey(m.from?.address ?? ""),
      }, m.needsAction);
      gen?.message.add(m.id);
      // Mark the thread STUB too: a surviving message pins its thread via the FK, so the sweep must
      // not treat that thread as a phantom even when the thread's own change never arrives.
      if (m.threadId) gen?.thread.add(m.threadId);
      return true;
    }
    case "message_state": {
      const s = ch.entity as MessageStateDTO | undefined;
      if (!s) return false;
      if (!(await messagePresent(tx, s.messageId))) return false;
      /**
       * The hosted row's id, carried — the one field this case left to `defaultRandom()`.
       * `MessageStateDTO` is the only DTO on the wire with no `id`, so this insert let PGlite mint a
       * random uuid while `applyPage` recorded the change-log under the HOSTED id, and the local
       * `/sync` — materializing by `message_states.id` — found nothing and served a DELETE
       * tombstone: parked and piled mail vanished from the Ohbox and Resurface while
       * `MessageDTO.triage` (joined by MESSAGE id) kept its chip. The conflict target stays
       * `message_id`, so rows minted before this HEAL in place on the next page; `id` is in the set.
       */
      const stateId = ch.id;
      await tx.insert(messageStates).values({
        id: stateId,
        accountId: world.accountId,
        messageId: s.messageId,
        state: s.state,
        bubbleUpAt: asDate(s.bubbleUpAt),
        setAt: asDate(s.setAt) ?? now,
        updatedAt: asDate(s.updatedAt) ?? now,
      }).onConflictDoUpdate({
        target: messageStates.messageId,
        set: {
          id: stateId,
          state: s.state,
          bubbleUpAt: asDate(s.bubbleUpAt),
          setAt: asDate(s.setAt) ?? now,
          updatedAt: asDate(s.updatedAt) ?? now,
        },
      });
      // Marked by the ROW id, which is what `sweepPhantoms` now selects and what `applyDelete`
      // keys on — one spelling of this entity's identity across all three.
      gen?.message_state.add(stateId);
      return true;
    }
    case "draft": {
      const d = ch.entity as DraftDTO | undefined;
      if (!d) return false;
      // The mailbox a draft SENDS FROM, same rule as a message's. A draft whose sender this mirror
      // cannot name is one the hosted API would refuse on send anyway.
      if (!known.has(d.mailboxId)) return false;
      if (d.threadId && !(await insertThreadStub(tx, dia, world, d.threadId, now))) return false;
      // And the tombstone — the message arm's note, same key, verb and placement: a draft is the
      // person's own unsent words, and an erased mailbox is not where they go back.
      if (await readMailboxErasedAt(tx, dia, d.mailboxId) !== null) return false;
      // `in_reply_to_message_id` has an FK; keep it only when the parent is mirrored. A draft
      // whose parent is absent still lands (user writing is never dropped) but lands DEGRADED —
      // reported as `"partial"` below so the stale-resume freshen's supersession ledger never
      // treats it as the entity's full state: the replay's own copy of the same draft, applying
      // AFTER its parent message lands (message precedes draft in APPLY_ORDER), is what
      // restores the reply relationship, and a ledger that superseded it would leave the draft
      // detached until its next edit (found in the diet's client half).
      const wantsReplyParent = Boolean(d.inReplyToMessageId);
      const inReplyTo = d.inReplyToMessageId && (await messagePresent(tx, d.inReplyToMessageId))
        ? d.inReplyToMessageId
        : null;
      // The forward's original, on the same rule: kept only when it is mirrored.
      const wantsForwardOriginal = Boolean(d.forwardOfMessageId);
      const forwardOf = d.forwardOfMessageId && (await messagePresent(tx, d.forwardOfMessageId))
        ? d.forwardOfMessageId
        : null;
      /* ── THE ONE FIELD A PAGE MAY LEAVE OUT, AND `?? ""` WAS THE WAY TO LOSE MAIL ─────────
         `DraftDTO.body` is `null` when a bounded page would not carry it (a stored body past
         `DRAFT_BODY_MAX_BYTES`). Coalescing that to `""` wrote an EMPTY body over the mirror's
         copy, and `drafts.body` is `NOT NULL` here, so this store cannot say "unknown" the way
         the browser mirror can — the compose surface would then open an empty editor on a
         message that is not empty and autosave the blank back to the account. So the body is
         left out of the write entirely: a row we already hold keeps its text and lands
         `"partial"` (the ledger must not read it as the entity's full state), and a row we have
         never seen is not created at all, which is the arm an unknown mailbox already takes.
         The next single-row read or edit carries the body and settles it. */
      const bodyCarried = typeof d.body === "string";
      /* AND THE RICH HALF TAKES THE SAME RULE WHEN THE PAGE DROPPED BOTH. `bodyOmitted: "sent"`
         means the page carried NEITHER encoding (a sent draft's text is history the bootstrap
         does not ship), so `html: null` there is "not carried" and not "this draft is plain" —
         writing it would blank the rich copy of a message somebody sent, which is the same loss
         the body rule above exists to refuse, one field along. `over_ceiling` drops only the
         plain half and its `html` is real, so it is not this arm. */
      // A page over its byte budget withholds both the rich text and the alternate reply.
      const pageWithheld = d.bodyOmitted === "over_page_budget";
      const htmlCarried = !pageWithheld && d.bodyOmitted !== "sent";
      if (!bodyCarried && !(await draftPresent(tx, d.id))) return false;
      const copied = {
        accountId: world.accountId,
        // The draft's OWN sending mailbox — see the message branch. A draft written against the
        // synthetic id could never be sent: the hosted `PUT /drafts` refuses a mailbox that does
        // not belong to the account, which is the 400 every Cloud-door send used to collect.
        mailboxId: d.mailboxId,
        threadId: d.threadId ?? null,
        inReplyToMessageId: inReplyTo,
        forwardOfMessageId: forwardOf,
        // The kept files ride their forward; the desktop's window reads them from this copy.
        forwardParts: forwardOf ? d.forwardParts ?? null : null,
        subject: d.subject ?? "",
        ...(bodyCarried ? { body: d.body as string } : {}),
        ...(htmlCarried ? { html: d.html ?? null } : {}),
        to: d.to ?? [],
        cc: d.cc ?? [],
        bcc: d.bcc ?? [],
        attachmentNames: d.attachmentNames ?? null,
        forwardSources: d.forwardSources ?? null,
        ...(!pageWithheld ? { replyAlternate: d.replyAlternate ?? null } : {}),
        sendFiles: d.sendFiles ?? 0,
        rationale: d.rationale ?? null,
        status: d.status,
        // The appointment the window's Scheduled row names; Cloud sends it, never this mirror.
        sendAt: asDate(d.sendAt),
        // Only the booking revision travels. A mirror has no sender clock or key to run the send with.
        sendClock: d.status === "scheduled" && d.scheduleRevision ? `mirror:${d.scheduleRevision}` : null,
        sendError: d.sendError ?? null,
        updatedAt: asDate(d.updatedAt) ?? now,
      };
      // The name of the save stands over this copy's own content, and over a whole one alone.
      const savedBy = d.savedBy && bodyCarried && htmlCarried
        ? draftSavedAs({ ...copied, body: d.body as string, html: d.html ?? null, replyAlternate: d.replyAlternate ?? null }, d.savedBy) : null;
      const body = { ...copied, savedBy };
      if (bodyCarried) {
        await tx.insert(drafts).values({ id: d.id, ...body, body: d.body as string })
          .onConflictDoUpdate({ target: drafts.id, set: body });
      } else {
        // UPDATE, never an upsert: an insert would need a `body` value, and the only one
        // available is the empty string this branch exists to refuse. The row was present a
        // statement ago; if it has since gone, nothing is written and nothing is invented.
        await tx.update(drafts).set(body).where(eq(drafts.id, d.id));
      }
      // The list of the server's files follows the record, once the row stands (both ways).
      if (await draftPresent(tx, d.id)) {
        await copyDraftFiles(tx, world.accountId, d, (id) => (gen === null ? leaving.has(id) : !gen.draft.has(id)));
      }
      gen?.draft.add(d.id);
      if (d.threadId) gen?.thread.add(d.threadId);   // the thread stub this draft pinned
      return !bodyCarried || !htmlCarried || (wantsReplyParent && inReplyTo === null)
        || (wantsForwardOriginal && forwardOf === null)
        ? "partial"
        : true;
    }
    case "routing_decision": {
      const rd = ch.entity as RoutingDecisionDTO | undefined;
      if (!rd) return false;
      if (!(await messagePresent(tx, rd.messageId))) return false;
      // `matched_rule_id` carries a composite FK since mail 0118 — the approval arm's rule, one
      // pointer instead of two: kept only when the rule is mirrored, else the row lands without
      // its attribution as `"partial"` and the replay's own copy restores it.
      const wantsRule = Boolean(rd.matchedRuleId);
      const matchedRuleId = rd.matchedRuleId && (await rulePresent(tx, rd.matchedRuleId))
        ? rd.matchedRuleId
        : null;
      const body = {
        accountId: world.accountId,
        messageId: rd.messageId,
        inputProvenance: rd.inputProvenance,
        matchedRuleId,
        destination: rd.destination,
        confidence: rd.confidence ?? null,
        rationale: rd.rationale ?? null,
        spam: !!rd.spam,
        status: rd.status,
        updatedAt: asDate(rd.updatedAt) ?? now,
      };
      await tx.insert(routingDecisions).values({ id: rd.id, ...body })
        .onConflictDoUpdate({ target: routingDecisions.id, set: body });
      gen?.routing_decision.add(rd.id);
      return true;
    }
    case "screener_suggestion": {
      /* The narrow wire entity, landed as a provenance-scoped `routing_decisions` row — the same
         table the hosted store keeps it in, so the local page read serves it by the same query.
         The wire carries no rationale by design and the local row stores none; `created_at` is
         the wire's `boughtAt`, so a locally re-served entity keeps the hosted purchase time.
         Marked in `gen.routing_decision`: same table, same phantom sweep. */
      const s = ch.entity as ScreenerSuggestionDTO | undefined;
      if (!s) return false;
      if (!(await messagePresent(tx, s.messageId))) return false;
      const body = {
        accountId: world.accountId,
        messageId: s.messageId,
        inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
        matchedRuleId: null,
        destination: s.destination,
        confidence: s.confidence ?? null,
        screenerTopic: s.topic ?? null,
        // Keep the verdict beside the filing fields when serving the device feed again.
        senderReason: encodeScreenerAdvice(s.modelSpam ? "spam_hold" : s.reasonCode ?? "none", {
          decision: s.decision, destination: s.destination, spam: s.spam, confidence: s.confidence,
          modelSpam: s.modelSpam ?? (s.spam && s.modelConfidence !== undefined ? true : undefined),
          modelConfidence: s.modelConfidence, holdReason: s.holdReason,
          reasonCode: s.reasonCode, reasonBrand: s.reasonBrand, reasonCount: s.reasonCount,
        }),
        rationale: s.learnedReason === "webinar" ? "You usually screen out webinar invitations" : null,
        spam: !!s.spam,
        status: s.review ? SCREENER_REVIEW_STATUS : s.failed ? SCREENER_SUGGESTION_FAILED
          : s.personalized === true ? SCREENER_LEARNED_SUGGESTION_STATUS : SCREENER_SUGGESTION_STATUS,
        createdAt: asDate(s.boughtAt) ?? now,
        updatedAt: asDate(s.updatedAt) ?? now,
      };
      await tx.insert(routingDecisions).values({ id: s.id, ...body })
        .onConflictDoUpdate({ target: routingDecisions.id, set: body });
      gen?.routing_decision.add(s.id);
      return true;
    }
    default: {
      // The calendar's kinds are stored by their own file, and marked for the bootstrap's sweep.
      // Anything else is forward-compatible: an unknown type is skipped exactly as `apply.ts`
      // tolerates an unknown entity rather than wedging the feed.
      const stored = await upsertCalendarChange(tx, dia, world, ch, now);
      if (stored && isCalendarRecordKind(ch.type)) gen?.[ch.type].add(ch.id);
      return stored;
    }
  }
}

/**
 * Apply one delete, children before the message so its own FKs are clear — and every `message_id`
 * foreign key, not just the ones this file writes. A missed FK-holder does not lose one row: it
 * ABORTS the whole page transaction (23503), the cursor never advances, and the retry replays it,
 * wedging the mirror while it looks transient (measured 2026-08-24: one draft's
 * `in_reply_to_message_id` pinned the cursor two days). The hosted store's delete is a `deleted_at`
 * stamp, so this clears every table `schema-mail.ts` points at `messages.id`, the five the Cloud
 * door never writes included. A replying draft is DETACHED (→ NULL), never deleted, and every
 * detach is reported so the local `/sync` redraws the survivor.
 */
interface DetachedSurvivor { type: "message" | "draft"; id: string }

/**
 * How many survivor announcements one `recordChanges` call may carry. PGlite 0.2.17 accepts at
 * most 32,767 bind parameters per statement, and a change-log insert spends six per row, so an
 * unchunked batch THROWS (`RangeError: Invalid array length`) at exactly 5,462 rows — the same
 * wedge this slice removes, reached by repairing it (a page rolls back, the cursor never advances,
 * every poll replays). 1,000 rows is 6,000 parameters: under the cap, ~5 statements for the
 * largest plausible thread.
 */
const DETACHED_BATCH_MAX = 1000;

/** Announce detached survivors on the local change log, in parameter-safe slices. */
async function recordDetached(tx: Tx, world: LocalWorld, detached: readonly DetachedSurvivor[]): Promise<void> {
  for (let i = 0; i < detached.length; i += DETACHED_BATCH_MAX) {
    await recordChanges(tx, detached.slice(i, i + DETACHED_BATCH_MAX).map((d) => ({
      accountId: world.accountId, entityType: d.type, entityId: d.id, op: "update" as const, meta: null,
    })));
  }
}

async function applyDelete(
  tx: Tx, ch: SyncChange, detached: DetachedSurvivor[] | undefined, world: LocalWorld,
): Promise<boolean> {
  switch (ch.type) {
    case "mailbox": {
      /* THE HOSTED ACCOUNT ERASED A MAILBOX. The same table walk the standalone removal runs, in
         THIS page's transaction — one spelling of "what a mailbox's mail is", so a table added to
         one door cannot be forgotten on the other. The local `mailboxes` row is left to
         `makeMailboxRefresh`, which mirrors its status from the hosted row like every other
         mailbox fact; this takes the MAIL. Unconditionally `true`: a receipt for a mailbox this
         mirror never held deletes nothing and still has to be recorded on the local log, because
         the window's mirror may hold rows this database no longer does. */
      // The hosted erasure deleted the drafts too, so this copy takes them all.
      await deleteMailboxRows(tx, ch.id, { unsentDrafts: "delete" });
      return true;
    }
    case "message": {
      if (!(await messagePresent(tx, ch.id))) return false;
      const replying = await tx.select({ id: drafts.id }).from(drafts)
        .where(or(eq(drafts.inReplyToMessageId, ch.id), eq(drafts.forwardOfMessageId, ch.id)));
      await tx.update(drafts).set({ inReplyToMessageId: null })
        .where(eq(drafts.inReplyToMessageId, ch.id));
      // The forward's twin: a draft forwarding this message keeps its note.
      await tx.update(drafts).set({ forwardOfMessageId: null, forwardParts: null })
        .where(eq(drafts.forwardOfMessageId, ch.id));
      for (const d of replying) detached?.push({ type: "draft", id: d.id });
      await tx.delete(folderState).where(eq(folderState.messageId, ch.id));
      await tx.delete(messageStates).where(eq(messageStates.messageId, ch.id));
      await tx.delete(messageBodies).where(eq(messageBodies.messageId, ch.id));
      await tx.delete(routingDecisions).where(eq(routingDecisions.messageId, ch.id));
      // The assignments hang off the message by FK, so they go before it.
      await tx.delete(messageTags).where(eq(messageTags.messageId, ch.id));
      // The standalone era's children (see header) — empty on a pure Cloud-door database.
      await tx.delete(messageInstances).where(eq(messageInstances.messageId, ch.id));
      await tx.delete(flagState).where(eq(flagState.messageId, ch.id));
      await tx.delete(trackerEvents).where(eq(trackerEvents.messageId, ch.id));
      await tx.delete(attachments).where(eq(attachments.messageId, ch.id));
      /* The examined ledger holds TWO keys into this walk — its own `message_id` and its
         `record_id` into the records deleted next — so both go first, or this delete is the
         header's own 23503. Found while fixing the approvals wedge; standalone-era, empty on a
         pure Cloud-door database, and one seeded row proved the walk incomplete. */
      await tx.delete(unsubscribeExamined).where(eq(unsubscribeExamined.messageId, ch.id));
      await tx.delete(unsubscribeExamined).where(inArray(
        unsubscribeExamined.recordId,
        tx.select({ id: unsubscribeRecords.id }).from(unsubscribeRecords)
          .where(eq(unsubscribeRecords.messageId, ch.id)),
      ));
      await tx.delete(unsubscribeRecords).where(eq(unsubscribeRecords.messageId, ch.id));
      // The search document (mail 0125) hangs off the message by FK, written by a standalone-era
      // ingest or the store's own backfill.
      await tx.delete(messageSearch).where(eq(messageSearch.messageId, ch.id));
      await tx.delete(messages).where(eq(messages.id, ch.id));
      return true;
    }
    case "mailbox_profile":
      // The arrangement alone: the mailbox and its mail are not this entity's.
      await tx.delete(mailboxProfileMirror).where(eq(mailboxProfileMirror.mailboxId, ch.id));
      return true;
    case "folder":
      // The inventory row alone: a folder entity's delete says "stop showing this folder", never
      // anything about mail — the messages that lived there keep their own lifecycle (the
      // hosted feed tombstones them separately if they go).
      await tx.delete(mailboxFolders).where(eq(mailboxFolders.id, ch.id));
      return true;
    case "tag":
      // Assignments first, for the same FK reason, and this is also what a deleted tag MEANS: the
      // messages stay, they simply stop carrying it.
      await tx.delete(messageTags).where(eq(messageTags.tagId, ch.id));
      await tx.delete(tags).where(eq(tags.id, ch.id));
      return true;
    case "thread": {
      if (!(await threadPresent(tx, ch.id))) return false;
      // The thread's drafts are DETACHED, never deleted with it (see the header): the hosted
      // store still holds them, and their send records (`outbound_sends.draft_id`, standalone
      // era) would otherwise be one more foreign key wedging the page. A later hosted edit of
      // the draft re-points it — the upsert's own thread stub covers a thread that is gone.
      const orphaned = await tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.threadId, ch.id));
      await tx.update(drafts).set({ threadId: null }).where(eq(drafts.threadId, ch.id));
      for (const d of orphaned) detached?.push({ type: "draft", id: d.id });
      // Notes hang off the thread by a NOT NULL FK (standalone era; the Cloud door writes none),
      // so they cannot be detached — they go with the thread they annotate.
      await tx.delete(threadNotes).where(eq(threadNotes.threadId, ch.id));
      // Same wedge as the message case, from the other side: `messages.thread_id` is an FK, and
      // a hosted merge deletes the losing thread (`thread-service.ts#merge`). Ordinarily the same
      // page re-points every message first (updates apply before deletes), but a message whose
      // upsert was SKIPPED — unknown mailbox, or its update fell below the feed's retention
      // horizon — still holds the old thread id, and one such row would pin the cursor for ever.
      // Detach rather than delete: the message is real mail; its own next update re-threads it.
      const unthreaded = await tx.select({ id: messages.id }).from(messages).where(eq(messages.threadId, ch.id));
      await tx.update(messages).set({ threadId: null })
        .where(eq(messages.threadId, ch.id));
      for (const m of unthreaded) detached?.push({ type: "message", id: m.id });
      await tx.delete(threads).where(eq(threads.id, ch.id));
      return true;
    }
    case "message_state":
      // BY ROW ID, the same identity the upsert carries. Keyed on `message_id` this matched
      // nothing for a hosted delete, whose change names the row — so an un-park done on another
      // device left the pile entry standing here for ever.
      await tx.delete(messageStates).where(eq(messageStates.id, ch.id));
      return true;
    case "rule":
      await tx.delete(rules).where(eq(rules.id, ch.id));
      return true;
    case "draft":
      // Send records reference the draft (standalone era; the Cloud door proxies sends to the
      // hosted account and writes none locally).
      await tx.delete(outboundSends).where(eq(outboundSends.draftId, ch.id));
      // The copy's list of the server's files goes with the draft; the bytes stay on the server. A file whose
      // bytes lie here is ended instead: its row alone knows where they are, and the clean-up takes both.
      await tx.delete(draftFiles).where(and(eq(draftFiles.accountId, world.accountId), eq(draftFiles.draftId, ch.id), COPIED_FILE));
      await endDraftFiles(tx, world.accountId, [ch.id], new Date());
      await tx.delete(drafts).where(eq(drafts.id, ch.id));
      return true;
    case "approval":
      await tx.delete(approvals).where(eq(approvals.id, ch.id));
      return true;
    case "routing_decision":
    // A suggestion's tombstone (a re-buy's replaced row, a reset) — the same row identity.
    case "screener_suggestion":
      await tx.delete(routingDecisions).where(eq(routingDecisions.id, ch.id));
      return true;
    default:
      // The calendar's kinds, children first; anything else is a kind this copy keeps nothing of.
      return removeCalendarChange(tx, world, ch);
  }
}

/**
 * THE SEARCH DOCUMENTS OF THE LETTERS A PAGE STORED, in the page's own transaction. A Postgres
 * store finds a letter by its document alone (mail 0200 took the columns that read a letter
 * without one), and no pass builds documents on a mirror, so the mirror writes each letter's with
 * the letter and again with its body. The device's own tables cover every row: nothing is written
 * there. Chunked for the reason the detached batch is.
 */
async function writeSearchDocuments(
  tx: Tx, world: LocalWorld, messageIds: readonly string[], hold: () => Promise<void>,
): Promise<void> {
  if (messageIds.length === 0 || dialect(tx).name !== "pg") return;
  for (let i = 0; i < messageIds.length; i += DETACHED_BATCH_MAX) {
    await hold();
    await upsertMessageSearchRows(tx, await searchInputsFromStore(tx, world.accountId, messageIds.slice(i, i + DETACHED_BATCH_MAX)));
  }
}

type PageStep = { ch: SyncChange; remove: boolean };

/** Keep a letter and its placement in the Ohbox in the same store transaction. */
async function groupPageLetters(db: LocalDb, accountId: string, steps: PageStep[]): Promise<PageStep[][]> {
  const messagesById = new Map<string, PageStep>();
  const stateDeletes = new Set<string>();
  for (const step of steps) {
    const { ch, remove } = step;
    if (ch.type === "message") {
      const earlier = messagesById.get(ch.id);
      // Keep all dependents between a message upsert and its later tombstone.
      if (earlier && earlier.remove !== remove) return [steps];
      if (!earlier) messagesById.set(ch.id, step);
    } else if (ch.type === "message_state" && remove) {
      stateDeletes.add(ch.id);
    }
  }
  if (messagesById.size === 0) return steps.map((step) => [step]);

  // The wire names a state tombstone by row ID. It has no message ID in its payload.
  const deletedStateOwners = new Map<string, string>();
  const stateIds = [...stateDeletes];
  for (let i = 0; i < stateIds.length; i += DETACHED_BATCH_MAX) {
    const rows = await db.select({ id: messageStates.id, messageId: messageStates.messageId })
      .from(messageStates).where(and(
        eq(messageStates.accountId, accountId),
        inArray(messageStates.id, stateIds.slice(i, i + DETACHED_BATCH_MAX)),
      ));
    for (const row of rows) deletedStateOwners.set(row.id, row.messageId);
  }
  for (const { ch, remove } of steps) {
    if (ch.type !== "message_state" || remove || !stateDeletes.has(ch.id)) continue;
    const state = ch.entity as MessageStateDTO | undefined;
    if (!state) continue;
    const previousOwner = deletedStateOwners.get(ch.id);
    if (previousOwner && previousOwner !== state.messageId) return [steps];
    deletedStateOwners.set(ch.id, state.messageId);
  }

  const groups = new Map<PageStep, PageStep[]>();
  for (const step of steps) {
    const { ch, remove } = step;
    const messageId = ch.type === "message" ? ch.id
      : ch.type === "message_state" ? (remove ? deletedStateOwners.get(ch.id) : (ch.entity as MessageStateDTO | undefined)?.messageId)
        : undefined;
    const anchor = (messageId ? messagesById.get(messageId) : undefined) ?? step;
    const group = groups.get(anchor);
    if (group) group.push(step);
    else groups.set(anchor, [step]);
  }
  // Put each group at the message's position. Its own steps retain parent-first upserts and
  // child-first deletes. Other entities keep their original order.
  return steps.flatMap((step) => {
    const group = groups.get(step);
    return group ? [group] : [];
  });
}

/**
 * Apply one `/sync` page in store turns, recording each applied entity with its store write.
 * `gen` marks touched rows so the bootstrap sweep can tell survivors from phantoms.
 */
export async function applyPage(
  db: LocalDb,
  world: LocalWorld,
  resp: SyncResponse,
  now: Date,
  gen: BootstrapGen | null,
  known: ReadonlySet<string>,
  /**
   * When present, every change that ACTUALLY applied adds its wire identity (`type:id`) here —
   * the stale-resume freshen's ledger of what it landed, which the replay behind it uses to
   * skip the superseded copies (see `drainSync`). Applied-only on purpose: a row applyUpsert
   * FK-skipped was NOT landed, so the replay must stay free to deliver it once its referent
   * arrives.
   */
  appliedKeys?: Set<string>,
  /**
   * When present, the page is applied ROW BY ROW under savepoints and a row that fails an
   * integrity constraint (class 23) is handed here instead of aborting the page — the caller's
   * second attempt after a whole-page 23503, never the fast path. Everything else about the page
   * (ordering, recording, the husk sweep) is identical, which is the point of it being a mode of
   * this function rather than a second one.
   */
  quarantine?: QuarantineSink | null,
  /** How long one turn may hold the store; see {@link STORE_TURN_MS}. */
  turnMs: number = STORE_TURN_MS,
  /** Asked between turns: true leaves the page there ({@link PageCut}), for a quit to wait a turn. */
  leave?: () => boolean,
  options?: { betweenTurns?: () => Promise<void>; newLettersOnly?: boolean },
): Promise<number> {
  const changes: SyncChange[] = [
    ...resp.changes.creates, ...resp.changes.updates, ...resp.changes.moves, ...resp.changes.deletes,
  ];
  if (changes.length === 0) return 0;
  changes.sort((a, b) => a.seq - b.seq);   // rule 1: ascending seq
  const nonDeletes = changes.filter((c) => c.op !== "delete");
  const deletes = changes.filter((c) => c.op === "delete");
  /* A DELETE LOSES TO A LATER CHANGE IN ITS OWN PAGE. The apply is grouped by KIND — every create
     in APPLY_ORDER, then every delete in reverse — because a delete's detached survivors are
     batched per kind. That grouping decided which of two changes to ONE entity won: delete a
     message on another device and restore it, both between two polls, and one page carries both;
     the restore applied in the first loop, the delete in the second, and the message was gone
     with the cursor advanced past the only copy of the event. So a delete applies only when
     nothing LATER in the same page names its `type:id` — the grouping and APPLY_ORDER stand. */
  const latestSeq = new Map<string, number>();
  for (const c of changes) {
    const key = `${c.type}:${c.id}`;
    const seen = latestSeq.get(key);
    if (seen === undefined || c.seq > seen) latestSeq.set(key, c.seq);
  }
  const supersededInPage = (ch: SyncChange): boolean =>
    (latestSeq.get(`${ch.type}:${ch.id}`) ?? ch.seq) > ch.seq;

  const leaving = new Set(deletes.filter((ch) => ch.type === "draft" && !supersededInPage(ch)).map((ch) => ch.id));

  /* Every create in APPLY_ORDER, then every delete in reverse. */
  const steps: PageStep[] = [];
  for (const type of APPLY_ORDER) {
    for (const ch of nonDeletes) if (ch.type === type) steps.push({ ch, remove: false });
  }
  for (const type of [...APPLY_ORDER].reverse()) {
    for (const ch of deletes) if (ch.type === type && !supersededInPage(ch)) steps.push({ ch, remove: true });
  }
  /* A mailbox erasure and the savepoint retry both keep the original whole-page order. */
  const whole = quarantine != null || changes.some((c) => c.type === "mailbox" && c.op === "delete");
  const groups = whole ? [steps] : await groupPageLetters(db, world.accountId, steps);
  const orderedSteps = groups.flatMap((group) =>
    group.map((step, index) => ({ ...step, startsGroup: index === 0 })),
  );
  const movesFolders = changes.some((c) => c.type === "folder");
  let at = 0;
  const turn = async (tx: Tx) => {
    let settings: SyncChange | undefined;
    /* ONE TURN OF THE PAGE, ITS CPU WORK IN TURNS OF THE LOOP (`loop-hold.ts`). A turn commits
       whole or not at all. The page's cursor moves only after its last turn, so a page cut by a
       fault or a quit is asked for again and its upserts land a second time on the same rows. */
    const hold = loopHold();
    const began = performance.now();
    let applied = 0;
    /** The messages this turn changed upstream — the bodies it re-owes; see the sweep below. */
    const touchedMessages: string[] = [];
    const record = async (t: Tx, type: EntityType, id: string, op: ChangeOp, move?: SyncChange["move"]): Promise<void> => {
      await recordChange(t, {
        accountId: world.accountId,
        entityType: type,
        entityId: id,
        op,
        meta: op === "move" && move ? { from: move.from ?? null, to: move.to } : null,
      });
    };

    const upsertOne = async (t: Tx, ch: SyncChange): Promise<void> => {
      if (options?.newLettersOnly && await messagePresent(t, ch.id)) return;
      const outcome = await applyUpsert(t, dialect(db), world, ch, now, gen, known, leaving);
      if (outcome) {
        // Every entity keeps its hosted id verbatim — EXCEPT the settings row, whose id IS an
        // account id, and the one identity the two worlds do not share is the account's own:
        // the local `materializeSettings` answers only for the LOCAL account and reads a
        // foreign id as "not this account's" — a null entity, which the local feed then
        // drains as a DELETE. Re-keyed here so the doorbell that arrived rings instead of
        // tombstoning the very record it announces.
        await record(t, ch.type, ch.type === "settings" ? world.accountId : ch.id, ch.op, ch.move);
        // A PARTIAL apply (a reply draft landed with its parent still unmirrored) is real
        // enough to record and count, but it is NOT the entity's full state — the ledger
        // must leave the replay's own copy free to heal it once the parent lands.
        if (outcome !== "partial") appliedKeys?.add(`${ch.type}:${ch.id}`);
        if (ch.type === "message") touchedMessages.push(ch.id);
        applied++;
      }
    };
    const deleteOne = async (t: Tx, ch: SyncChange): Promise<void> => {
      const detached: DetachedSurvivor[] = [];
      /* An erased mailbox's own conversations are announced before the walk takes them — the hosted
         feed tombstones them itself; these are rows it never named (an older erasure, a standalone era). */
      if (ch.type === "mailbox") await announceExclusiveThreads(t, world.accountId, ch.id);
      if (await applyDelete(t, ch, detached, world)) {
        await record(t, ch.type, ch.id, "delete");
        appliedKeys?.add(`${ch.type}:${ch.id}`);
        // The survivors the delete DETACHED (a draft losing its reply target, a message losing
        // its thread) changed too, and the feed did not name them — see applyDelete's header.
        // Batched (not a per-row loop holding the seq counter), and CHUNKED (not one statement
        // that dies on PGlite's bind-parameter cap) — see DETACHED_BATCH_MAX.
        await recordDetached(t, world, detached);
        applied++;
      }
    };
    /**
     * Run one change directly (the fast path), or — quarantining — under its own SAVEPOINT, so a
     * row that fails an integrity constraint rolls back alone and is handed to the sink while the
     * rest of the page lands and the cursor can advance. Only class-23 errors are caught: a
     * network or resource failure mid-page must still abort the page and retry whole.
     */
    const guarded = async (step: (t: Tx) => Promise<void>, ch: SyncChange): Promise<boolean> => {
      if (!quarantine) {
        await step(tx);
        return true;
      }
      try {
        await tx.transaction(async (sp) => { await step(sp as unknown as Tx); });
        return true;
      } catch (err) {
        const facts = integrityFacts(err);
        if (!facts) throw err;
        quarantine.take(ch, facts);
        return false;
      }
    };

    let folders = false;
    // Finish the whole group even if its first write spends the budget.
    for (let taken = 0; at < orderedSteps.length; at++, taken++) {
      if (taken > 0 && orderedSteps[at]!.startsGroup && performance.now() - began >= turnMs) break;
      const { ch, remove } = orderedSteps[at]!;
      await hold();
      const before = applied;
      const landed = await guarded(remove ? (t) => deleteOne(t, ch) : (t) => upsertOne(t, ch), ch);
      // Only a released savepoint contributes to the turn's hosted settings.
      if (landed && !remove && ch.type === "settings" && applied > before) settings = ch;
      folders ||= ch.type === "folder";
    }
    /* A MESSAGE THAT CHANGED UPSTREAM RE-OWES A REFILLABLE HUSK OF ITS BODY. The hosted side
       refills a `junk_filed`/`expunged`/`storage_cap` husk on its own and records THAT message
       change; a body is not a `/sync` entity, so the change is the only word this mirror gets.
       Without this the husk row stood, {@link fetchMissingBodies} offers only ABSENT rows, and a
       message restored from Junk on another device opened blank here for ever. Dropping the row
       marks the body owed, and the same pull's body pass fetches it. A husk whose message did not
       change is never re-asked, and a `too_large` one is not refillable ({@link
       REFILLABLE_WITHHELD}) so its row stands. Chunked for the reason the detached batch is —
       PGlite's bind-parameter cap. With the letters of its own turn, as their documents are. */
    for (let i = 0; i < touchedMessages.length; i += DETACHED_BATCH_MAX) {
      await hold();
      await tx.delete(messageBodies).where(and(
        inArray(messageBodies.messageId, touchedMessages.slice(i, i + DETACHED_BATCH_MAX)),
        inArray(messageBodies.withheldReason, [...REFILLABLE_WITHHELD]),
      ));
    }
    await writeSearchDocuments(tx, world, touchedMessages, hold);
    // A page that moved the folder inventory also settles the local flag it is read behind —
    // same transaction, so the local /sync can never see rows the flag disowns or vice versa.
    // In the turn that moved it, and in the page's last turn as the whole page always did.
    if (folders || (movesFolders && at >= orderedSteps.length)) {
      await reconcileLocalFoldersFlag(tx, dialect(db), world, now);
    }
    await loopTurn();
    return { applied, settings };
  };
  let landed = 0;
  do {
    const committed = await db.transaction(turn);
    if (committed.settings) keepHostedDevices(world.accountId, committed.settings.entity);
    landed += committed.applied;
    // The commit is a stretch of its own: what follows it (the next turn, the marks' fsync, the
    // cursor) waits a turn of the loop, and a reader waiting for the store takes its place here.
    await loopTurn();
    if (at < orderedSteps.length) {
      if (leave?.() === true) throw new PageCut();
      await options?.betweenTurns?.();
      if (leave?.() === true) throw new PageCut();
    }
  } while (at < orderedSteps.length);
  return landed;
}

/**
 * The mark-and-sweep. After a `since=0` bootstrap drain, delete every managed mail row the
 * generation never touched — the phantoms. FK-safe, children before parents: routing decisions,
 * approvals, drafts, message states and rules first (each an independent phantom off a surviving
 * message), then messages (whose delete cascades bodies, states and folder_state as a tombstone
 * would), then threads last, whose delete detaches surviving drafts rather than taking user writing
 * with them. Each swept entity appends a local DELETE change-log row so the projection drops it too,
 * and {@link applyDelete} is reused verbatim so the cascade matches the incremental path.
 */
async function sweepPhantoms(
  db: LocalDb, world: LocalWorld, gen: BootstrapGen, now: Date, scope: "mail" | "calendar" | "all",
): Promise<number> {
  return db.transaction(async (tx) => {
    let swept = 0;
    const hold = loopHold();
    const sweepOne = async (type: EntityType, id: string): Promise<void> => {
      await hold();
      const ch: SyncChange = { type, op: "delete", id, seq: 0, updatedAt: now.toISOString() };
      const detached: DetachedSurvivor[] = [];
      if (await applyDelete(tx, ch, detached, world)) {
        await recordChange(tx, { accountId: world.accountId, entityType: type, entityId: id, op: "delete", meta: null });
        // Survivors the sweep detached are announced exactly as the incremental path announces
        // them — a change the projection never hears about is a row it never redraws. Batched
        // and chunked for the incremental path's reasons (the seq counter is a lock; the bind
        // parameters are a cap) — see DETACHED_BATCH_MAX.
        await recordDetached(tx, world, detached);
        swept++;
      }
    };

    if (scope !== "calendar") {
      for (const r of await tx.select({ id: routingDecisions.id }).from(routingDecisions).where(eq(routingDecisions.accountId, world.accountId)))
        if (!gen.routing_decision.has(r.id)) await sweepOne("routing_decision", r.id);
      for (const r of await tx.select({ id: approvals.id }).from(approvals).where(eq(approvals.accountId, world.accountId)))
        if (!gen.approval.has(r.id)) await sweepOne("approval", r.id);
      for (const r of await tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.accountId, world.accountId)))
        if (!gen.draft.has(r.id)) await sweepOne("draft", r.id);
      // By ROW id, like every other type: a `message_state`'s /sync id IS its row id (the DTO is
      // the one with no `id` field, which is what made this read as the messageId).
      //
      // SKIPPED ENTIRELY for a generation written under another keying, because its marks name
      // messageIds and this query names row ids: every live state would read as unmarked and be
      // deleted — which is the defect this release fixes, arriving through its own repair. Skipping
      // can only LEAVE a row, and there is almost nothing to leave: the replay re-applies each
      // state under its hosted id onto the unique `message_id`, so the row is healed in place, and
      // a state whose message really is a phantom goes with that message's cascade below.
      if (!gen.keyingStale) {
        for (const r of await tx.select({ id: messageStates.id }).from(messageStates).where(eq(messageStates.accountId, world.accountId)))
          if (!gen.message_state.has(r.id)) await sweepOne("message_state", r.id);
      }
      for (const r of await tx.select({ id: rules.id }).from(rules).where(eq(rules.accountId, world.accountId)))
        if (!gen.rule.has(r.id)) await sweepOne("rule", r.id);
      for (const r of await tx.select({ id: messages.id }).from(messages).where(eq(messages.accountId, world.accountId)))
        if (!gen.message.has(r.id)) await sweepOne("message", r.id);
      for (const r of await tx.select({ id: threads.id }).from(threads).where(eq(threads.accountId, world.accountId)))
        if (!gen.thread.has(r.id)) await sweepOne("thread", r.id);
      /* Tags LAST. A tag deleted on Cloud is a tag whose messages survive and stop carrying it, so
         sweeping one has to happen after the messages it might still be attached to have settled —
         `applyDelete` clears the assignments with it. */
      for (const r of await tx.select({ id: tags.id }).from(tags).where(eq(tags.accountId, world.accountId)))
        if (!gen.tag.has(r.id)) await sweepOne("tag", r.id);
      /* Folder entities the bootstrap never named — a folder deleted (or the feature disabled)
         while this mirror was offline. Scoped through the mirrored mailbox list: `mailbox_folders`
         has no account column, and the mirrored mailboxes ARE this account's. */
      for (const r of await tx.select({ id: mailboxFolders.id }).from(mailboxFolders)
        .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
        .where(eq(mailboxes.accountId, world.accountId)))
        if (!gen.folder.has(r.id)) await sweepOne("folder", r.id);
      /* An arrangement the bootstrap never named — the document went, or the mailbox is no longer
         one the account only reads. Keyed by mailbox, the entity's own id. */
      for (const r of await tx.select({ id: mailboxProfileMirror.mailboxId }).from(mailboxProfileMirror)
        .where(eq(mailboxProfileMirror.accountId, world.accountId)))
        if (!gen.mailbox_profile.has(r.id)) await sweepOne("mailbox_profile", r.id);
      await reconcileLocalFoldersFlag(tx, dialect(db), world, now);
    }
    if (scope !== "mail") {
      /* The calendar's records the bootstrap never named: removed upstream while this copy was away,
         their deletes since compacted. Children first, each its own local deletion. */
      for (const r of await tx.select({ id: calEvents.id }).from(calEvents).where(eq(calEvents.accountId, world.accountId)))
        if (!gen.calendar_event.has(r.id)) await sweepOne("calendar_event", r.id);
      for (const r of await tx.select({ id: calSuggestions.id }).from(calSuggestions).where(eq(calSuggestions.accountId, world.accountId)))
        if (!gen.calendar_suggestion.has(r.id)) await sweepOne("calendar_suggestion", r.id);
      for (const r of await tx.select({ id: calCalendars.id }).from(calCalendars).where(eq(calCalendars.accountId, world.accountId)))
        if (!gen.calendar.has(r.id)) await sweepOne("calendar", r.id);
      for (const r of await tx.select({ id: calConnections.id }).from(calConnections).where(eq(calConnections.accountId, world.accountId)))
        if (!gen.calendar_connection.has(r.id)) await sweepOne("calendar_connection", r.id);
    }
    await loopTurn();
    return swept;
  });
}

/**
 * THE LOCAL "USE FOLDERS" FLAG, derived from what the hosted feed actually sent. The local
 * SyncService (cloud-read serves the shell from this database with the SAME service the hosted
 * API uses) gates folder reads on `account_settings.folders_enabled_at` — and the honest local
 * value is exactly "does this mirror hold folder entities": the hosted feed emits them ONLY
 * while the hosted flag is on, and deletes them all on a disable. So: rows present ⇒ ensure the
 * flag is set; none ⇒ ensure it is NULL. (An enabled-but-folderless hosted account mirrors to
 * NULL here, which serves the same empty answer the hosted /sync gives — the shell's own switch
 * reads the hosted /consent over the bridge and stays authoritative for the interface.)
 */
async function reconcileLocalFoldersFlag(
  tx: Tx, dia: Dialect, world: LocalWorld, now: Date,
): Promise<void> {
  // `account_settings` is the account's own table — the replay's arms take this same read, and
  // this writer runs at the end of a sweep, minutes after the page that armed it.
  if (await readAccountErasedAt(tx, dia, world.accountId) != null) return;
  const [row] = await tx.select({ id: mailboxFolders.id }).from(mailboxFolders)
    .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
    .where(eq(mailboxes.accountId, world.accountId)).limit(1);
  const wantOn = row !== undefined;
  const [settings] = await tx.select({ at: accountSettings.foldersEnabledAt })
    .from(accountSettings).where(eq(accountSettings.accountId, world.accountId)).limit(1);
  const isOn = (settings?.at ?? null) !== null;
  if (wantOn === isOn) return;
  await tx.insert(accountSettings)
    .values({ accountId: world.accountId, foldersEnabledAt: wantOn ? now : null })
    .onConflictDoUpdate({
      target: accountSettings.accountId,
      set: { foldersEnabledAt: wantOn ? now : null, updatedAt: now },
    });
}

/**
 * The one-time stale-mirror tag repair: apply `GET /sync/snapshot` pages into a mirror whose cursor
 * ran past tags it never asked for. `CLOUD_SYNC_TYPES` gained `"tag"` after the first mirrors were
 * running, and `types=` is a REQUEST, so those mirrors were served no tag change and the old tags
 * sit BELOW their cursor — a delta only looks forward and never delivers them (a fresh `since=0`
 * sign-in is unaffected, which is why the fix looked proven). Tags alone light no chip: assignments
 * ride `MessageDTO.labels` and {@link applyLabels} SKIPS an id for a missing tag, so the caller
 * ({@link repairStaleTags}) pages to the labeled tail to re-hang older tagged mail. It rewrites no
 * message row, touches only non-empty `labels`, and is idempotent per message.
 */
async function applyTagBackfill(
  db: LocalDb,
  world: LocalWorld,
  snap: SnapshotResponse,
  now: Date,
): Promise<{ tags: number; messages: number }> {
  return db.transaction(async (tx) => {
    const hold = loopHold();
    let tagCount = 0;
    for (const ch of snap.changes) {
      if (ch.type !== "tag" || ch.op === "delete") continue;
      await hold();
      // A tag names no mailbox, so the empty set below is not a shortcut — it is the honest
      // statement that this repair touches nothing a mailbox id could gate.
      if (await applyUpsert(tx, dialect(db), world, ch, now, null, EMPTY_MAILBOXES)) {
        await recordChange(tx, { accountId: world.accountId, entityType: "tag", entityId: ch.id, op: "create", meta: null });
        tagCount++;
      }
    }

    let msgCount = 0;
    // AFTER the tags, in the same transaction, for the FK reason `APPLY_ORDER` exists.
    for (const ch of snap.changes) {
      if (ch.type !== "message" || ch.op === "delete") continue;
      const m = ch.entity as MessageDTO | undefined;
      if (!m?.labels || m.labels.length === 0) continue;
      await hold();
      // Only messages this mirror already holds. A snapshot message that is missing locally is not
      // this repair's business — the drain owns the mail, and it will carry its labels when it lands.
      if (!(await messagePresent(tx, m.id))) continue;
      await applyLabels(tx, world, m.id, m.labels);
      // An `update`, because the message existed before this ran. This row is the only reason the
      // window re-reads the message: without it the projection never asks again and the chips stay
      // off until something else touches the message.
      await recordChange(tx, { accountId: world.accountId, entityType: "message", entityId: m.id, op: "update", meta: null });
      msgCount++;
    }
    await loopTurn();
    return { tags: tagCount, messages: msgCount };
  });
}

export function createCloudMirror(cfg: CloudMirrorConfig): CloudMirror {
  const now = cfg.now ?? ((): Date => new Date());
  // A failed calendar read stays owed even while a bootstrap is still replaying mail.
  let calendarRetryAt: number | null = null;
  let calendarPagesLeft = 0;
  const pageLimit = cfg.pageLimit ?? DEFAULT_PAGE_LIMIT;
  const storeTurnMs = cfg.storeTurnMs ?? STORE_TURN_MS;
  const cursor = readCursor(cfg.cursorPath);
  /** The bootstrap generation's on-disk marks, beside the cursor. See {@link BootstrapGen}. */
  const genPath = genPathFor(cfg.cursorPath);
  let calendarSweep = cursor.calendarSweepPending ? loadBootstrapGen(genPath) : null;
  // A new mirror has read nothing of the account's devices yet (`cloud-mirror-devices.ts`).
  forgetHostedDevices(cfg.world.accountId);
  let stopped = false;
  /**
   * The abort every loop in this file checks. Set by `stop()` and never cleared: a mirror that has
   * been asked to leave does not come back, it is replaced by the next launch's.
   */
  let aborted = false;
  /** Asked between a page's turns: a stop leaves the page there, and the next launch asks for it again. */
  const leaving = (): boolean => aborted;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Optimistic: a mirror is assumed reachable until a pull proves otherwise. */
  let reachable = true;
  /* THE SAME INSTRUMENT AS THE STANDALONE DOOR'S, from the same stamps — one per mirror, because
     the "already announced" half is per launch. `cfg.log` is optional here, so an install with no
     logger reports nothing rather than needing a second code path. See `first-sync.ts`. */
  const firstSync = createFirstSyncReporter(cfg.log ?? ((): void => {}));
  /**
   * THE HOSTED ACCOUNT WAS DELETED and this mirror has stopped. Latched by the one answer that
   * says so ({@link CloudAccountErased}); nothing is pulled and nothing is written afterwards.
   * Process-local by design: the local rows stay exactly as they are, readable. The same answer
   * ends the session (`cloud-auth.ts`), whose seal the engine discards, so a relaunch starts at
   * sign-in rather than acting on a remembered verdict.
   */
  let accountErased = false;
  /** Pulls this store refused since the last completed one, and when the streak became a stuck copy. */
  let storeFaults = 0;
  let storeFaultSince: string | null = null;
  /**
   * EVERY HOSTED READ THIS MIRROR MAKES, through one door, so "a 410 `account_erased` on any of
   * them stops the mirror" is a property of the door rather than of eight call sites.
   */
  const fetchCloud = async (path: string, init?: RequestInit): Promise<Response> => {
    const res = await cfg.auth.authedFetch(path, init);
    if (await answersAccountErased(res)) throw new CloudAccountErased();
    return res;
  };
  const readSync = (query: URLSearchParams, signal?: AbortSignal) =>
    fetchCloud(`/sync?${query.toString()}`, signal ? { signal } : undefined);
  const readSnapshot = (query: URLSearchParams, signal?: AbortSignal) =>
    fetchCloud(`/sync/snapshot?${query.toString()}`, signal ? { signal } : undefined);
  /** The doors' refusals Cloud answered, kept by identity: `runPull`'s catch reads them, never a message. */
  const cloudRefusals = new WeakSet<object>();
  /**
   * A DOOR'S REFUSAL, and whether Cloud itself made it: a 4xx {@link answeredByCloud} vouches for (our
   * API's error body: the account's 402, a 403, a 404). A 5xx, an edge's 502 or 504, the hosting
   * platform's own error page, a 429 (later) and an answer this process built keep the offline path,
   * so in an outage the window's changes are held uncounted and land after. Only Cloud's own 402 is
   * the account's wall, and it is read here, at every door a pull can meet it.
   */
  const refusal = async (res: Response, message: string): Promise<Error> => {
    const e = new Error(message);
    const cloud = res.status >= 400 && (await answeredByCloud(res));
    walled = cloud && res.status === 402;
    if (cloud) cloudRefusals.add(e);
    return e;
  };
  /** Was this failure Cloud's own refusal? Walked through `cause`, as {@link abortedByStop} is. */
  const cloudRefused = (err: unknown): boolean => {
    let cur: unknown = err;
    for (let depth = 0; depth < 4 && cur !== null && typeof cur === "object"; depth++) {
      if (cloudRefusals.has(cur)) return true;
      cur = (cur as { cause?: unknown }).cause;
    }
    return false;
  };
  /** The single-flight pull: the poll timer and an echo-await share ONE drain. */
  let inflight: Promise<number> | null = null;
  /* THE ECHO'S CLOCK, read inside a pull. `asked` numbers every hosted `/sync` page and mailbox
     list as it is ASKED; `horizonAsk` is the ask of the last page that committed with nothing
     more to give, `boxesAsk` of the last mailbox list applied. `quietUntil` is a hosted
     `Retry-After`, which no await pulls before. `progressed` wakes the awaits. */
  let asked = 0;
  let horizonAsk = 0;
  let boxesAsk = 0;
  let quietUntil = 0;
  /** The last refused answer at any door was Cloud's own `402`; cleared when the drain is served. */
  let walled = false;
  const waiters = new Set<() => void>();
  const progressed = (): void => { for (const w of [...waiters]) w(); };
  /* `quietUntil` and every echo or chain deadline below are MONOTONIC instants: a wall clock stepped
     back would hold the pulls for the length of the step. The header is read against the wall clock,
     where an HTTP-date lives. */
  const noteRetryAfter = (res: Response): void => {
    if (res.status !== 429 && res.status !== 503) return;
    const ms = retryAfterMs(res, Date.now());
    if (ms !== null) quietUntil = Math.max(quietUntil, monotonicNow() + ms);
  };
  /** Current reconnect delay; grows on failure, resets on success. See {@link scheduleAfter}. */
  let backoffMs = RECONNECT_BASE_MS;
  /** Pulls in a row that applied nothing with nobody at the window: the step on {@link IDLE_POLL_LADDER_MS}. */
  let quietPulls = 0;
  const idleLadder = cfg.idlePollLadderMs ?? IDLE_POLL_LADDER_MS;
  /**
   * THE TIMES THIS COPY HOLDS A LETTER BOOKED FOR (`bubbled_up` with its `bubbleUpAt`), read after
   * each completed pull: the idle poll is armed for them ({@link createResurfaceWatch}), so a letter
   * coming back at nine shows here within a short step of the organizer's flip rather than on the
   * minute-long rest. Empty is the steady state of almost every copy.
   */
  let bookedTimes: number[] = [];
  /** The hourly budget those brought-forward polls draw on, across bookings ({@link createResurfaceWatch}). */
  const resurfaceWatch = createResurfaceWatch();
  const readBookedTimes = async (): Promise<number[]> => {
    const rows = await cfg.db.select({ at: messageStates.bubbleUpAt }).from(messageStates)
      .where(and(
        eq(messageStates.accountId, cfg.world.accountId),
        eq(messageStates.state, "bubbled_up"),
        gt(messageStates.bubbleUpAt, new Date(now().getTime() - RESURFACE_WATCH_MS)),
      ))
      .orderBy(asc(messageStates.bubbleUpAt))
      .limit(BOOKED_TIMES_MAX);
    return rows.flatMap((r) => (r.at ? [r.at.getTime()] : []));
  };
  /** When the last pull began, a person was last seen and the armed poll is due (monotonic). */
  let lastPullAt = Number.NEGATIVE_INFINITY;
  let lastPersonAt = Number.NEGATIVE_INFINITY;
  type PollKind = "steady" | "retry" | "deferred";
  let pollDueAt = 0;
  let pollKind: PollKind | null = null;
  /**
   * Every mailbox id this database holds, as of the last refresh — what an incoming `mailboxId` is
   * checked against before a message or draft may be written under it. Empty until the first
   * refresh, which is why nothing drains before one has run.
   */
  let knownMailboxes: ReadonlySet<string> = EMPTY_MAILBOXES;
  /** The ids the hosted account named last, for the post-drain prune. */
  let hostedMailboxIds: string[] = [];
  /**
   * THE QUARANTINE — rows a page could not store, keyed `type:id`, restored from the cursor file
   * so a relaunch neither forgets the rows nor forgets to say so. The Map is authoritative;
   * {@link syncQuarantine} mirrors it into `cursor.quarantine`, which every existing cursor write
   * persists. A row leaves by ONE of two doors: the post-pull retry applies it, or a LATER change
   * to the same entity lands through the ordinary drain (the held copy is then stale — re-applying
   * it would regress the row — so {@link landPage} drops it by key).
   */
  const quarantine = new Map<string, QuarantinedRow>(
    cursor.quarantine.map((r) => [`${r.ch.type}:${r.ch.id}`, r]),
  );
  const syncQuarantine = (): void => {
    cursor.quarantine = [...quarantine.values()];
  };
  /** The overflow ledger IS the cursor's object, so every cursor write persists it. */
  const overflow = cursor.overflow;
  const quarantineSink: QuarantineSink = {
    take: (ch, facts) => {
      const key = `${ch.type}:${ch.id}`;
      const held = quarantine.get(key);
      // An older seq never replaces a newer held copy. A full quarantine keeps the refusal's KEY
      // in the overflow ledger, so the count stays true (see QuarantineOverflow).
      if (held && held.ch.seq > ch.seq) return;
      if (!held && quarantine.size >= QUARANTINE_MAX) {
        const was = overflow.keys.get(key);
        if (was && was.seq > ch.seq) return;
        if (!was && overflow.keys.size >= (cfg.overflowMax ?? OVERFLOW_MAX)) {
          overflow.floor = cursor.bootstrapping ? "fresh" : overflow.floor ?? "stale";
        } else {
          overflow.keys.set(key, { seq: ch.seq, fresh: cursor.bootstrapping });
        }
        cfg.log?.("cloud_row_quarantine_full", {
          count: quarantine.size, overflow: overflow.keys.size, kind: ch.type, errorCode: facts.code,
          constraint: facts.constraint,
          reason: "the quarantine is at its cap, so this refused row is counted by key and not " +
            "retried; a later change to the entity re-delivers it",
        });
        return;
      }
      // A free slot takes the refusal with its payload, out of the key-only ledger.
      overflow.keys.delete(key);
      quarantine.set(key, { ch, constraint: facts.constraint, tableName: facts.tableName });
      syncQuarantine();
      cfg.log?.("cloud_row_quarantined", {
        kind: ch.type, errorCode: facts.code,
        constraint: facts.constraint,
        table: facts.tableName,
        count: quarantine.size,
        reason: "this row violates a local constraint, so it is held aside while the rest of its " +
          "page lands and the cursor advances; it is re-applied after every completed pull",
      });
    },
  };
  /**
   * The hosted account's own message count per mailbox — see {@link CloudMirror.hostedCounts}.
   * Empty until a counted refresh lands, and an empty map is served as "no number", never as 0.
   */
  let hostedCounts = new Map<string, number>();
  /** The hosted first-import stamps — see {@link CloudMirror.hostedImports}. Empty until a refresh lands. */
  let hostedImports = new Map<string, string | null>();
  /** The hosted gap offers — see {@link CloudMirror.hostedGaps}. Empty until a refresh lands. */
  let hostedGaps = new Map<string, HostedGap | null>();
  let hostedNameOffers = new Map<string, string>();
  /** The hosted scan stamps — see {@link CloudMirror.hostedSyncs}. Empty until a refresh lands. */
  let hostedSyncs = new Map<string, string | null>();
  /** The hosted filing figures — see {@link CloudMirror.hostedFilings}. Empty until a refresh lands. */
  let hostedFilings = new Map<string, HostedFiling>();
  /** The server's word on fetching — see {@link CloudMirror.hostedFetching}. Empty until a refresh lands. */
  let hostedFetching = new Map<string, HostedFetching>();
  /** When that word was last read from the server. `-Infinity` ⇒ never, or lapsed. */
  let fetchingReadAt = Number.NEGATIVE_INFINITY;
  const NO_FETCHING: ReadonlyMap<string, HostedFetching> = new Map();
  /** When counts were last ASKED for (not when they last changed). `-Infinity` ⇒ never. */
  let countsAskedAt = Number.NEGATIVE_INFINITY;
  /**
   * Did the last drain leave the hosted account with more to give? Set from `/sync`'s `hasMore`,
   * cleared by the counted ask it triggers.
   *
   * This is the signal that matters: a mirror that is behind is exactly the case where the
   * denominator is worth a request, and `hasMore` is the hosted account saying so in the answer
   * the mirror was already reading.
   */
  let sawBacklog = false;
  let historyPending = false;
  const catchingUp = () => cursor.bootstrapping || isBootstrapCursor(cursor.sync)
    || historyPending || (inflight !== null && mirrorStale(cursor.lastDrainAt, now()));
  /**
   * Did anything get deleted since the counts were read? A drain that applies TOMBSTONES moves the
   * local number down while the held total stays, so the total is a little high until it is read
   * again, and the next refresh asks for fresh ones. A phantom sweep counts as a delete, since it
   * also removes local rows. See {@link countsOutdated} for what happens to the held counts.
   */
  let sawDeletes = false;
  /**
   * A delete made the held counts old. While a first download runs, the window shows each
   * mailbox's progress against its total, and the next refresh may be a whole download away, so
   * the counts stay. At rest they are dropped: Settings states what this computer holds against
   * the account, and a total that is too high would make that sentence false.
   */
  const countsOutdated = (more: boolean): void => {
    sawDeletes = true;
    const downloading = more || catchingUp() || [...hostedImports.values()].some((v) => v === null);
    if (!downloading) hostedCounts = new Map();
  };

  /** The cloud seq the cursor encodes — the inverse of `SyncService.encodeCursor`. */
  const cloudSeq = (): bigint => {
    if (isBootstrapCursor(cursor.sync)) return 0n;
    try { return syncService.decodeCursor(cursor.sync).seq; } catch { return 0n; }
  };

  /**
   * Pull the account's mailboxes and apply them. Runs at the start of every pull, before the drain,
   * and a failure here fails the WHOLE pull — the safe direction. Continuing without a mailbox set
   * skips every message it cannot attribute, and on a `since=0` bootstrap a skipped message is one
   * the generation never marked, so the trailing sweep would delete it: a transient 500 would empty
   * somebody's mirror. The cost of throwing is bounded and visible — `runPull` flips `reachable`
   * false unless Cloud itself refused (a 4xx with our API's error body), the read surface keeps
   * serving every held row, the write-through proxy answers `503 offline_read_only`, and the poll
   * retries on the backoff a failed `/sync` uses (a refused account's on the flat minute).
   */
  /**
   * May this refresh ask for the counts? Reasons named rather than folded into a shorter interval,
   * because each is a different question: this process has NEVER ASKED (the launch after days
   * closed — "never asked", not "holds no numbers", or an account that serves no counts would ask
   * one aggregate a minute for ever); a BOOTSTRAP is running (the denominator is all that makes the
   * count mean anything); the last drain saw `hasMore`; the last drain applied a DELETE (the held
   * total is now too high); or the numbers are older than {@link HOSTED_COUNTS_TTL_MS}. The floor
   * ({@link HOSTED_COUNTS_MIN_GAP_MS}) is checked FIRST, so no combination puts two within a minute.
   */
  const countsWanted = (): boolean => {
    const t = now().getTime();
    if (t - countsAskedAt < HOSTED_COUNTS_MIN_GAP_MS) return false;
    if (countsAskedAt === Number.NEGATIVE_INFINITY) return true;
    if (cursor.bootstrapping) return true;
    if (sawBacklog) return true;
    if (sawDeletes) return true;
    return t - countsAskedAt >= HOSTED_COUNTS_TTL_MS;
  };

  /* ONE MAILBOX LIST AT A TIME, applied in the order asked: the echo asks one of its own beside a
     pull's, and an answer read earlier must never be written over one read later. */
  let boxesLane: Promise<unknown> = Promise.resolve();
  const refreshMailboxes = (): Promise<MailboxRefreshOutcome> => {
    const run = boxesLane.then(refreshMailboxesNow, refreshMailboxesNow);
    // A refresh that failed renews nothing: the server's word on fetching lapses with it.
    boxesLane = run.catch(() => { fetchingReadAt = Number.NEGATIVE_INFINITY; });
    return run;
  };
  const refreshMailboxesNow = async (): Promise<MailboxRefreshOutcome> => {
    /* THE ONE PLACE COUNTS ARE ASKED FOR. `packages/api`'s route computes them only for
       `?counts=1`, so the ordinary refresh — three a minute — stays the cheap read it has always
       been, and the aggregate happens on the cadence above and nowhere else. The local read
       surface must never compute a count of its OWN: a mirror's aggregate under a hosted field
       name would read "N of N" for ever, which is worse than saying nothing. */
    const wantCounts = countsWanted();
    if (wantCounts) {
      /* STAMPED WHEN THE REQUEST IS ISSUED, and this is not a detail. Stamping after a successful
         apply looks tidier and re-opens the storm from the failure side: a malformed answer or a
         failed local apply THROWS out of this function, the stamp never lands, and the reconnect
         backoff (1 s, 2 s, 4 s, …) re-asks for the full-table aggregate on every retry. What the
         floor is protecting is the ACCOUNT's database, so what has to be recorded is the ASK. */
      countsAskedAt = now().getTime();
    }
    const ask = ++asked;
    const res = await fetchCloud(wantCounts ? "/mailboxes?counts=1" : "/mailboxes");
    if (!res.ok) {
      noteRetryAfter(res);
      throw await refusal(res, `the hosted /mailboxes answered HTTP ${res.status}`);
    }
    const body = (await res.json()) as { items?: unknown };
    // A wire boundary, so the shape is checked rather than assumed — an answer that is not a list
    // would otherwise retire every local mailbox and take the mirror with it.
    if (!Array.isArray(body.items)) {
      throw new Error("the hosted /mailboxes answered something that is not a mailbox list");
    }
    const hosted = body.items as MailboxDTO[];
    const out = await applyMailboxRefresh(cfg.db, cfg.world, hosted, now());
    knownMailboxes = out.known;
    // REBUILT WHOLE on every refresh, and only a string or null is kept: a wire boundary.
    const imports = new Map<string, string | null>();
    for (const m of hosted) {
      const v: unknown = m.initialImportCompletedAt;
      if (typeof v === "string" || v === null) imports.set(m.id, v);
    }
    hostedImports = imports;
    // The gap offers, rebuilt whole on the same rule: whole counts of 0 or more, or `null`, nothing else.
    const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
    const gaps = new Map<string, HostedGap | null>();
    for (const m of hosted) {
      const v: unknown = m.gapLetters;
      const k: unknown = m.gapStrangers;
      if (v === null) gaps.set(m.id, null);
      else if (count(v)) gaps.set(m.id, count(k) ? { letters: v, strangers: k } : { letters: v });
    }
    hostedGaps = gaps;
    hostedNameOffers = new Map(hosted.flatMap((m) => (typeof m.senderNameOffer === "string" ? [[m.id, m.senderNameOffer]] : [])));
    // The hosted scan stamps, rebuilt whole on the same rule: a string or null, nothing else.
    const syncs = new Map<string, string | null>();
    for (const m of hosted) {
      const v: unknown = m.lastSyncAt;
      if (typeof v === "string" || v === null) syncs.set(m.id, v);
    }
    hostedSyncs = syncs;
    // The filing figures, rebuilt whole: a well-formed `filing` or nothing.
    const filings = new Map<string, HostedFiling>();
    for (const m of hosted) {
      const f = hostedFilingOf(m);
      if (f !== null) filings.set(m.id, f);
    }
    hostedFilings = filings;
    // The server's word on fetching, rebuilt whole: a well-formed word or `null`, nothing else.
    const fetching = new Map<string, HostedFetching>();
    for (const m of hosted) {
      const f = hostedFetchingOf(m);
      if (f !== undefined) fetching.set(m.id, f);
    }
    hostedFetching = fetching;
    fetchingReadAt = now().getTime();
    hostedMailboxIds = hosted.map((m) => m.id);
    boxesAsk = Math.max(boxesAsk, ask);
    await cfg.onMailboxes?.().catch(() => undefined);
    progressed();
    if (wantCounts) {
      /* The ask is already stamped (above, at issue time) — what lands here is the ANSWER. Both
         reasons that bought this request are spent whether or not it carried numbers: a hosted
         build that serves no `messageCount` must not re-trigger on the next refresh for ever,
         which was the request storm this cadence exists to prevent, reached through its own
         failure case. */
      sawBacklog = false;
      sawDeletes = false;
      /* A mailbox the account no longer names loses its count. One the account still names keeps
         its last known count until an answer carries a newer one: the window would otherwise drop
         a known total back to unknown. */
      const next = new Map<string, number>();
      for (const m of hosted) {
        // `typeof`-guarded even though the DTO types it as `number | undefined`: this is a wire
        // boundary, and a hosted build that answers a string or a null here must not put a
        // non-number into a sum.
        const n = m.messageCount;
        const held = hostedCounts.get(m.id);
        if (typeof n === "number" && Number.isFinite(n) && n >= 0) next.set(m.id, n);
        else if (held !== undefined) next.set(m.id, held);
      }
      hostedCounts = next;
    }
    if (out.retired.length > 0 || out.dropped.length > 0) {
      /* THREE COUNTS AND NO ADDRESS. `count` is how many mailboxes the account has, `pruned` how
         many local rows it no longer holds live (retired to tombstones, because mail still points at
         them) and `dropped` how many of those were then removed outright. The names are the ones
         `ALLOWED_FIELDS` already carries — a mailbox address on this line would be exactly the
         identifying signal that census exists to keep off it. */
      cfg.log?.("cloud_mailboxes_refreshed", {
        count: hosted.length,
        pruned: out.retired.length,
        dropped: out.dropped.length,
        reason: "a local mailbox row the hosted account does not hold live was retired; mail that still " +
          "points at it keeps it as a tombstone, and a row nothing references is removed",
      });
    }
    return out;
  };

  /** The mailbox ids a page's messages and drafts name — the pre-scan the refetch decision reads. */
  const mailboxIdsNamedBy = (resp: SyncResponse): Set<string> => {
    const out = new Set<string>();
    for (const ch of [...resp.changes.creates, ...resp.changes.updates, ...resp.changes.moves]) {
      if (ch.type === "message") {
        const m = ch.entity as MessageDTO | undefined;
        if (m?.mailboxId) out.add(m.mailboxId);
      } else if (ch.type === "draft") {
        const d = ch.entity as DraftDTO | undefined;
        if (d?.mailboxId) out.add(d.mailboxId);
      } else if (ch.type === "folder") {
        // A page can name a NEW mailbox through its folder inventory alone — a just-connected
        // mailbox whose first mirrored change is a folder entity. Without this the apply's
        // known-mailbox guard dropped the folder while the cursor advanced past it, and no
        // later refresh could recover it.
        const f = ch.entity as { mailboxId?: string } | undefined;
        if (f?.mailboxId) out.add(f.mailboxId);
      }
    }
    return out;
  };

  /**
   * Rules before mail — the bootstrap's one ordering promise. A `since=0` replay interleaves by
   * hosted seq, so a sender decided AFTER their mail replays mail-first, and the consent cutline
   * reads the absent rule as "no decision" — already-screened senders present in the Screener until
   * the replay catches up (measured; unknown is not undecided). So a bootstrap first drains
   * `?types=rule` from zero through the SAME `applyPage` without touching the committed cursor, and
   * re-runs on a resumed bootstrap; a failure propagates as any drain page failure. Reads are NOT
   * gated on this pass — the bridge renders before the first pull, and gating local reads on a
   * network request would blank a device whose mail is local; a client corrects on its next poll.
   */
  const drainRules = async (gen: BootstrapGen | null, from: string): Promise<{ applied: number; cut: boolean }> => {
    let applied = 0;
    let since = from;
    for (;;) {
      if (aborted) return { applied, cut: true };
      const q = new URLSearchParams({ since, limit: String(pageLimit), types: "rule" });
      const res = await fetchCloud(`/sync?${q.toString()}`);
      if (!res.ok) {
        throw await refusal(res, `the hosted /sync answered HTTP ${res.status} to the rules-first pass`);
      }
      const body = (await res.json()) as SyncResponse;
      applied += await applyPage(cfg.db, cfg.world, body, now(), gen, knownMailboxes, undefined, null, storeTurnMs, leaving);
      gen?.flush();
      reachable = true;
      since = body.cursor;
      rulesCursor = since;
      if (!body.hasMore) break;
    }
    return { applied, cut: false };
  };
  const drainRulesFirst = async (gen: BootstrapGen | null): Promise<{ applied: number; cut: boolean }> => {
    rulesRefreshOwed = false;
    return drainRules(gen, "0");
  };

  /**
   * THE RULES AGAIN, MID-BOOTSTRAP. The queue is read live from the account while this copy is
   * still replaying it, so a sender decided on another device leaves the queue long before the
   * replay reaches the rule. A queue answer asks for this ({@link CloudMirror.askRulesRefresh});
   * the pull runs it at its next page boundary, from where the last rules pass ended, so it lands
   * only what changed. Best-effort: a failure leaves the rule to the replay and the next ask.
   */
  let rulesCursor: string | null = null;
  let rulesRefreshOwed = false;
  let rulesRefreshAt = Number.NEGATIVE_INFINITY;
  const runOwedRulesRefresh = async (gen: BootstrapGen | null): Promise<number> => {
    if (!rulesRefreshOwed) return 0;
    rulesRefreshOwed = false;
    try {
      const r = await drainRules(gen, rulesCursor ?? "0");
      cfg.log?.("cloud_rules_refreshed", { count: r.applied });
      return r.applied;
    } catch (err) {
      cfg.log?.("cloud_rules_refresh_deferred", {
        err,
        reason: "the mid-bootstrap rules pass did not complete; the replay still carries the rules and the next queue answer asks again",
      });
      return 0;
    }
  };

  /**
   * One refetch of the mailbox list per drain — see {@link landPage}'s pre-scan. Reset at the top
   * of every drain, and shared by the window and the replay because both land pages of one pull.
   */
  let refetched = false;
  /**
   * Consecutive pulls refused at the opening window — see {@link drainWindowFirst}. Reset by a
   * landed window page; never persisted, so a relaunch gets its own {@link WINDOW_REFUSALS_MAX}.
   */
  let windowRefusals = 0;

  /**
   * LAND ONE PAGE OF ENTITIES — the half the window and the replay share, so the mailbox guard, the
   * FK-detaching delete path, the folder reconciliation and the generation marks behave identically
   * whichever phase delivered the page. Returns what it applied; the CALLER owns the cursor write
   * that follows, which is why the marks are flushed here and no cursor is.
   */
  const landPage = async (
    body: SyncResponse, gen: BootstrapGen | null, appliedKeys?: Set<string>,
    betweenTurns?: () => Promise<void>,
  ): Promise<number> => {
    /* A MAILBOX ADDED SINCE THE REFRESH AT THE TOP OF THIS PULL. The page is scanned BEFORE it is
       applied, so the extra request happens outside the page transaction rather than inside one —
       a network call under an open transaction is how a slow hop becomes a held lock. Once per
       drain: a page that still names an unknown mailbox after a fresh list is naming one the
       account does not have, and asking again per page would turn that into a request storm. */
    const named = mailboxIdsNamedBy(body);
    const unknown = [...named].filter((id) => !knownMailboxes.has(id));
    if (unknown.length > 0 && !refetched) {
      refetched = true;
      await refreshMailboxes();
    }
    const stillUnknown = [...named].filter((id) => !knownMailboxes.has(id));
    if (stillUnknown.length > 0) {
      cfg.log?.("cloud_mirror_unattributable", {
        count: stillUnknown.length,
        reason: "the feed carried mail for a mailbox the account did not list, so it is skipped " +
          "rather than filed under a different address; a later refresh picks it up",
      });
    }
    /* A TOMBSTONE IN THIS PAGE MAKES THE HELD COUNTS OLD — see `sawDeletes`. */
    if (body.changes.deletes.length > 0) countsOutdated(body.hasMore);
    /* A MAILBOX ERASED ON THE ACCOUNT: told before its receipt is applied, and outside the page's
       transaction. A refusal here is the pull's: the page stays unapplied and is asked for again. */
    if (body.changes.deletes.some((d) => d.type === "mailbox")) cfg.onMailboxErased?.();
    let applied: number;
    try {
      applied = await applyPage(
        cfg.db, cfg.world, body, now(), gen, knownMailboxes, appliedKeys, null, storeTurnMs, leaving, { betweenTurns },
      );
    } catch (err) {
      /* A ROW-LEVEL REFUSAL MUST NOT WEDGE THE MIRROR. An integrity error (23503 and kin) is
         deterministic: the retry-with-backoff above this replays the identical page for ever while
         the app looks settled — the released 0.20.0's first-pull wedge. So the page is re-applied
         row by row under savepoints, the refusing rows go to the quarantine (logged with their
         constraint), and the cursor advances past everything else. Anything non-integrity still
         throws: the poll's backoff is the right answer for a network or resource failure. */
      const facts = integrityFacts(err);
      if (!facts) throw err;
      cfg.log?.("cloud_page_integrity_refused", {
        errorCode: facts.code,
        constraint: facts.constraint,
        table: facts.tableName,
        reason: "a row of this page violates a local constraint; the page is re-applied row by " +
          "row so the refusing rows can be quarantined instead of pinning the cursor",
      });
      applied = await applyPage(cfg.db, cfg.world, body, now(), gen, knownMailboxes, appliedKeys, quarantineSink);
    }
    /* A LANDED PAGE SUPERSEDES ANY OLDER HELD COPY of the entities it names: the held row lost by
       seq, and re-applying it later would regress what this page just wrote. STRICTLY older — a
       held copy at the SAME seq is this page's own refused row, which the sink just took and the
       retry still owes. */
    if (quarantine.size > 0 || overflow.keys.size > 0) {
      let droppedHeld = false;
      for (const ch of [...body.changes.creates, ...body.changes.updates, ...body.changes.moves, ...body.changes.deletes]) {
        const key = `${ch.type}:${ch.id}`;
        const held = quarantine.get(key);
        if (held && held.ch.seq < ch.seq) {
          quarantine.delete(key);
          droppedHeld = true;
        }
        // The overflow key leaves by the same door: its entity's newer state has landed.
        const counted = overflow.keys.get(key);
        if (counted && counted.seq < ch.seq) overflow.keys.delete(key);
      }
      if (droppedHeld) syncQuarantine();
    }
    // AFTER the commit: the generation's marks land BEFORE either cursor moves past the page they
    // describe — the ordering {@link BootstrapGen.flush} rests on.
    gen?.flush();
    if (applied > 0) {
      try { await cfg.onLanded?.(applied); } catch { /* upkeep is a courtesy; the pull goes on */ }
    }
    return applied;
  };

  /**
   * The opening window — phase 1 of a bootstrap; the header's NEWEST FIRST section is the contract.
   * Pages `GET /sync/snapshot` from the cursor file's `window`, lands each through {@link landPage}
   * as a page of creates, and persists the next page's cursor only after it committed and its marks
   * flushed. `cursor.sync` is never written. Three answers are not the page asked for: a 410 to a
   * PERSISTED cursor re-reads from page 1 once per drain (its marks stay); a second 410 or a 410 to
   * a cursorless page is definitive (skip, uncounted); a 404 skips to the plain replay; anything
   * else non-OK is a REFUSAL — the first {@link WINDOW_REFUSALS_MAX}−1 propagate as a drain failure,
   * the next skips. The skip is not persisted here — `complete` rides the replay's first cursor write.
   */
  const drainWindowFirst = async (
    gen: BootstrapGen | null, live: LiveArrivalPeek,
  ): Promise<{ applied: number; cut: boolean }> => {
    let applied = 0;
    let restarted = false;
    if (cursor.window.phase !== "pending") await reconcileCalendarCopy(gen);
    for (;;) {
      if (aborted) return { applied, cut: true };
      applied += await runOwedRulesRefresh(gen);
      const w = cursor.window;
      if (w.phase === "complete") return { applied, cut: false };
      const q = new URLSearchParams({ limit: String(pageLimit) });
      if (w.phase === "paging") q.set("cursor", w.next);
      const asking = readSnapshot(q);
      const res = w.phase === "paging" ? await live.whileWaiting(asking, gen, cursor.sync) : await asking;
      if (res.status === 410 && w.phase === "paging" && !restarted) {
        restarted = true;
        cursor.window = { phase: "pending" };
        cfg.log?.("cloud_window_restarted", {
          reason: "the hosted snapshot refused the window's persisted page cursor; the window is " +
            "re-read from its first page inside the same bootstrap generation",
        });
        continue;
      }
      /* A 200 whose body is not JSON — an HTML fallback page, an empty 204 — is a REFUSAL like a
         non-snapshot body, not a transport failure: `res.json()` rejecting here would propagate past
         the count below and retry the window for ever on exactly the broken route the count exists
         to give up on. */
      let snap: SnapshotResponse | null = null;
      if (res.ok) {
        try {
          snap = (await res.json()) as SnapshotResponse;
        } catch {
          // A non-JSON answer is the refusal the branch below classifies.
          snap = null;
        }
      }
      if (snap === null || !Array.isArray(snap.changes)) {
        /* DEFINITIVE refusals skip at once: a 404 (no such route), and a 410 the one restart above
           did not cure — the server refusing the cursor it just issued, or refusing a cursorless
           page 1. Counting a 410 instead would let the restart's landed page 1 reset the count, and
           the drain would restart → page 1 → 410 → fail on every pull without ever reaching the
           replay. */
        windowRefusals = res.status === 404 || res.status === 410 ? WINDOW_REFUSALS_MAX : windowRefusals + 1;
        if (windowRefusals < WINDOW_REFUSALS_MAX) {
          throw await refusal(res, `the hosted /sync/snapshot answered HTTP ${res.status} to the opening window`);
        }
        cursor.window = { phase: "complete" };
        cfg.log?.("cloud_window_skipped", {
          status: res.status,
          reason: "the hosted snapshot did not answer the opening window (no such route, or refused " +
            "on consecutive pulls), so this bootstrap fills oldest-first from the feed alone; the " +
            "mirror converges the same, only later at the top",
        });
        return { applied, cut: false };
      }
      windowRefusals = 0;
      const page: SyncResponse = {
        changes: { creates: snap.changes, updates: [], moves: [], deletes: [] },
        cursor: cursor.sync,
        hasMore: snap.nextCursor !== null,
        serverTime: now().toISOString(),
      };
      live.anchor(snap);
      applied += await landPage(page, gen, undefined, () => live.turn(gen, page.cursor));
      // The window's position moves only after the page committed and its marks flushed. A
      // `nextCursor` that is not a non-empty string is the end of the window, not a page to ask
      // for: `cursor=undefined` would 410, restart, and loop.
      cursor.window = typeof snap.nextCursor === "string" && snap.nextCursor !== ""
        ? { phase: "paging", next: snap.nextCursor }
        : { phase: "complete" };
      writeCursor(cfg.cursorPath, cursor);
      if (cursor.window.phase === "complete") {
        try { cfg.onFirstWindow?.(); } catch { /* the hook is a hint; the pull goes on */ }
      }
      // A page LANDED, so Cloud demonstrably answers — the replay's own rule, from the first page.
      reachable = true;
      // Page one brings the calendar switch. Load its records before continuing through older mail.
      if (w.phase === "pending") await reconcileCalendarCopy(gen);
    }
  };

  /**
   * THE TRIAGE STATES FIRST, on a stale resume — before the newest page, its bodies and the replay.
   * A letter resurfaced (or put away) on another device while this copy was closed is usually an
   * OLDER letter: the newest page does not carry it, and its state sits in the backlog the replay
   * walks oldest-first behind the bodies and the calendar — a minute and more on a copy days behind,
   * while the web beside it showed the letter under Resurfaced. `types=message_state` from the
   * committed cursor is the states alone (a handful of rows), landed rows-only: `cursor.sync` is not
   * touched, and the replay re-applies the same current state when it reaches it. A state whose
   * letter this copy does not hold yet is skipped, as every child row is, and lands with the letter.
   * Best-effort and bounded: a failure or a long list leaves the rest to the replay.
   */
  /**
   * What the states-first ask landed, `type:id` → the seq it landed at: the replay skips its copy of
   * the same state at that seq or below (the freshen ledger's rule), so one hosted state is written
   * and announced to the window once, and an older copy in a later page never walks it back.
   */
  let statesFirstLanded = new Map<string, { seq: number; letter: string | null }>();
  const landStatesFirst = async (): Promise<void> => {
    let since = cursor.sync;
    /* A LATER (429, 503) IS NOT BEST-EFFORT: the server asked for quiet, so the pull stops here and
       the reconnect schedule waits out its `Retry-After` — the replay would be the very next ask. */
    let later = false;
    // Only a copy that has completed a pull before: a stampless warm cursor is a copy from before the
    // stamp, whose resume is a backlog of another kind (the engine's own gate, read the same way).
    if (!since || isBootstrapCursor(since) || !cursor.lastDrainAt) return;
    try {
      for (let page = 0; page < STATES_FIRST_PAGES_MAX; page++) {
        if (aborted) return;
        // `peek=1`: a side read, which the hosted feed never takes for this device having caught up.
        const q = new URLSearchParams({
          since, limit: String(drainPageLimit(true, pageLimit)), types: "message_state", peek: "1",
        });
        const res = await fetchCloud(`/sync?${q.toString()}`);
        if (!res.ok) {
          noteRetryAfter(res);
          later = res.status === 429 || res.status === 503;
          throw await refusal(res, `the hosted /sync answered HTTP ${res.status} to the states-first ask`);
        }
        const body = (await res.json()) as SyncResponse;
        const landed = new Set<string>();
        await applyPage(cfg.db, cfg.world, body, now(), null, knownMailboxes, landed, null, storeTurnMs, leaving);
        for (const ch of [...body.changes.creates, ...body.changes.updates, ...body.changes.moves, ...body.changes.deletes]) {
          const key = `${ch.type}:${ch.id}`;
          if (!landed.has(key)) continue;
          const named = (ch.entity as { messageId?: unknown } | undefined)?.messageId;
          const held = statesFirstLanded.get(key);
          statesFirstLanded.set(key, {
            seq: Math.max(ch.seq, held?.seq ?? ch.seq),
            letter: typeof named === "string" ? named : held?.letter ?? null,
          });
        }
        if (!body.hasMore) return;
        since = body.cursor;
      }
    } catch (err) {
      // An erased account ends the mirror here, as at every other door — `runPull` owns that.
      if (err instanceof CloudAccountErased || later) throw err;
      cfg.log?.("cloud_states_first_deferred", {
        err,
        reason: "the stale resume's triage states did not land ahead of the replay; the replay still carries them",
      });
    }
  };

  /**
   * A stale resume fetches the newest page before it replays its backlog — the engine's
   * `freshenStaleResume`, ported (INSTANT-ARCH §3.3/§8). The newest-first window exists only for the
   * cursor-0 bootstrap, so a WARM mirror reopened days later replayed oldest-first and the mail the
   * person wanted landed last. So when {@link CursorState.lastDrainAt} is past `STALE_RESUME_MS`,
   * fetch snapshot page 1 through the SAME {@link landPage} before the replay's first ask — sound
   * because every apply is an idempotent upsert of current state, a Cloud deletion is absent and the
   * replay's tombstone removes it, and `cursor.sync` is NEVER touched. NEVER during a bootstrap (its
   * pages land `gen: null`, so the sweep would delete them). Returns the ledger plus `asOfSeq`.
   */
  const freshenStaleResume = async (
    live: LiveArrivalPeek,
  ): Promise<{ keys: Set<string>; asOfSeq: number } | null> => {
    if (aborted) return null;
    // THE SHARED STALENESS VERDICT — `mirrorStale`, the same call the engine's `isStaleResume`
    // makes over its own stamp, absent-and-unparseable-are-stale arms included. The BOOTSTRAP
    // gate is this driver's own (the caller passes `sweep === null`); "am I bootstrapping" is a
    // fact about this mirror's generation file, not about the policy.
    if (!mirrorStale(cursor.lastDrainAt, now())) return null;
    await landStatesFirst();
    try {
      const q = new URLSearchParams({ limit: String(pageLimit) });
      const res = await fetchCloud(`/sync/snapshot?${q.toString()}`);
      let snap: SnapshotResponse | null = null;
      if (res.ok) {
        try {
          snap = (await res.json()) as SnapshotResponse;
        } catch {
          // A non-JSON answer defers this freshen — logged just below.
          snap = null;
        }
      }
      if (snap === null || !Array.isArray(snap.changes)) {
        cfg.log?.("cloud_freshen_deferred", {
          status: res.status,
          reason: "the hosted snapshot did not answer the stale-resume freshen; the replay from " +
            "the committed cursor still converges, only later at the top",
        });
        return null;
      }
      const page: SyncResponse = {
        changes: { creates: snap.changes, updates: [], moves: [], deletes: [] },
        cursor: cursor.sync,
        hasMore: false,
        serverTime: now().toISOString(),
      };
      live.anchor(snap);
      const appliedKeys = new Set<string>();
      const landed = await landPage(page, calendarSweep, appliedKeys, () => live.turn(calendarSweep, page.cursor));
      reachable = true;
      cfg.log?.("cloud_freshen_applied", {
        count: landed,
        reason: "this mirror resumed stale, so the newest page landed before the backlog replay " +
          "— the view is current after one round trip instead of after the whole replay",
      });
      // The freshened screenful's text, before the replay — the window's own rule, for the
      // window's reason: the body pass only runs after the drain returns, and a stale resume's
      // replay can hold that back for tens of seconds. Bounded, best-effort, and only when the
      // page actually landed rows — a freshen that changed nothing owes no ask.
      if (landed > 0) {
        try {
          await fetchMissingBodies(NEWEST_BODIES_FIRST);
        } catch (err) {
          cfg.log?.("cloud_freshen_bodies_deferred", {
            reason: "the freshened screenful's body ask failed; the body walk still owes every body",
            // The THROWN value, not a string: the hardened logger reduces it to class+code, and
            // `String(err)` collapses every failure to `errorClass: "String"` with no code.
            err,
          });
        }
      }
      return { keys: appliedKeys, asOfSeq: snap.asOfSeq };
    } catch (err) {
      cfg.log?.("cloud_freshen_deferred", {
        // Raw, for the class+code reduction — see the bodies deferral above.
        err,
        reason: "the stale-resume freshen did not complete; the replay from the committed cursor " +
          "still converges, only later at the top",
      });
      return null;
    }
  };

  /**
   * Drain `GET /sync` to the horizon. Returns what it applied and, when the drain was a `since=0`
   * bootstrap, the generation it marked so the caller can sweep phantoms afterwards.
   *
   * A drain that STARTS at `since=0` is a bootstrap — a first launch, a healed/absent cursor, or the
   * relaunch after a 410 deleted the cursor mid-drain. A 410 mid-drain resets to zero and restarts
   * the generation. An incremental drain (a real cursor) marks nothing and sweeps nothing.
   */
  const drainSync = async (): Promise<{ applied: number; sweep: BootstrapGen | null; cut: boolean }> => {
    let applied = 0;
    // A drain that begins at since=0 — a first launch, or a healed/absent cursor — or that finds an
    // unfinished bootstrap is a BOOTSTRAP: tag what it touches, sweep at the end. It RESUMES from
    // the committed cursor when its generation file is there to mark into (the union of marks across
    // segments covers exactly the pages the feed served, the sweep's whole requirement) and
    // restarts from zero when it is not — restart-on-every-interruption never finishes a large
    // mailbox, which is why the generation persists. A cursor in an older FORMAT is the fourth way
    // in: its rows carry the wrong mailbox attribution, so the whole feed replays through the
    // corrected upsert, never resumed (see {@link CURSOR_VERSION}).
    let sweep: BootstrapGen | null = null;
    const reKeying = cursor.version < CURSOR_VERSION;
    if (isBootstrapCursor(cursor.sync) || cursor.bootstrapping || reKeying ||
        (cursor.calendarSweepPending && calendarSweep === null)) {
      // The re-key RESUMES on the same terms as any bootstrap: an interrupted replay whose marks
      // survived continues from its committed cursor, and every seq still passes through the
      // corrected upsert exactly once. This is the upgraded-install case measured live — the
      // replay is the account's whole feed, and a form that restarted it from zero on every
      // interruption never finished on a real mailbox. (`bootstrapping` is only ever true for a
      // replay that STARTED from zero, so resuming it cannot skip the re-key's early pages; the
      // version stamp still lands only when the sweep completes.)
      // A window still paging is the OTHER shape an interrupted bootstrap takes: the feed cursor
      // is still zero (phase 1 never writes it) and the marks on disk are the window's. Resumed on
      // the same terms — against the loaded generation — never re-read from page 1.
      const resumed = cursor.bootstrapping && (!isBootstrapCursor(cursor.sync) || cursor.window.phase !== "pending")
        ? loadBootstrapGen(genPath)
        : null;
      if (resumed) {
        sweep = resumed;
        cfg.log?.("cloud_bootstrap_resumed", {
          reason: resumed.keyingStale
            ? "an interrupted bootstrap continues from its committed cursor, and its marks were " +
              "written under an earlier keying, so the one type whose keying moved is not swept " +
              "against ids those marks cannot name"
            : "an interrupted bootstrap continues from its committed cursor against the same " +
              "generation's marks, instead of replaying the whole feed from zero",
        });
      } else {
        if (reKeying && !isBootstrapCursor(cursor.sync)) {
          // The event name IS the fact, so the line carries only the reason — the same discipline
          // `packages/core/src/log.ts` prescribes for the cron passes: a version number would be a
          // new allowlist entry to say what the event already says.
          cfg.log?.("cloud_mirror_rekey", {
            reason: "this mirror's mail was filed under a local placeholder mailbox rather than the " +
              "account's own; the feed is replayed from the start so every row is re-attributed",
          });
        }
        cursor.sync = "0";
        cursor.bootstrapping = true;
        // A new generation owes the whole window, whatever an older file said about an earlier one.
        cursor.window = { phase: "pending" };
        cursor.calendarSnapshotFor = null;
        cursor.calendarSnapshotProgress = null;
        cursor.calendarSweepPending = false;
        calendarSweep = null;
        sweep = newBootstrapGen(genPath);
        beginOverflowGeneration(overflow);
      }
    }
    refetched = false;
    // A bootstrap (fresh, resumed, re-keyed — anything that set `sweep`) owes the rules-first
    // pass before its first page; the 410 branch below re-owes it with the fresh generation.
    let rulesFirstOwed = sweep !== null;
    // …and, after the rules, the opening window. The header's NEWEST FIRST section is the contract.
    // A replay resumed past its window owes nothing here: `drainWindowFirst` reads the persisted
    // `complete` and returns without an ask, so the file is the one place that decision lives.
    let windowOwed = sweep !== null;
    let restarted = false;
    // A WARM resume converges its newest page FIRST when the mirror is stale — before the loop,
    // once per drain, and only outside a bootstrap (whose window owns "newest first" and whose
    // sweep would eat unmarked rows — see the method). `stale-resume` in `cloud-mirror.test.ts`
    // watches the gate and the ordering red.
    //
    // The freshen's return value is the backlog diet's second half (stage 3): the ledger of
    // what it landed, at what point. The replay below then (a) asks for DENSE pages — the
    // server coalesces a stale span, so page count is the cost that matters — and (b) skips
    // every change the ledger supersedes, because re-upserting a row the freshen just wrote is
    // the measured majority of the desktop replay's serial PGlite work.
    const newLivePeek = () => createLiveArrivalPeek<BootstrapGen | null>({
      fetch: async (route, query, signal) => {
        const response = await (route === "snapshot" ? readSnapshot : readSync)(query, signal);
        if (response.status === 429 || response.status === 503) {
          noteRetryAfter(response);
          throw await refusal(response, "the hosted feed asked the mirror to wait");
        }
        return response;
      },
      fatal: (err) => err instanceof CloudAccountErased || quietUntil > monotonicNow(),
      leaving,
      land: async (page, gen) => {
        const landed = await applyPage(
          cfg.db, cfg.world, page, now(), gen, knownMailboxes, undefined, null, storeTurnMs, leaving,
          { newLettersOnly: true },
        );
        gen?.flush();
        if (landed > 0) {
          try { await cfg.onLanded?.(landed); } catch { /* A later page asks again. */ }
        }
      },
    });
    let live = newLivePeek();
    statesFirstLanded = new Map();
    const freshened = sweep === null ? await freshenStaleResume(live) : null;
    if (sweep === null && cursor.calendarSnapshotFor === null) await reconcileCalendarCopy(calendarSweep);
    for (;;) {
      // BETWEEN PAGES, so a quit costs at most the page already in flight. `sweep: null` is the
      // load-bearing half: a bootstrap generation that stopped early has marked only part of the
      // account, and sweeping against it would delete rows the feed simply had not reached yet.
      // `cursor.bootstrapping` is left SET, so the next launch restarts the bootstrap in full.
      if (aborted) return { applied, sweep: null, cut: true };
      if (rulesFirstOwed) {
        rulesFirstOwed = false;
        const rf = await drainRulesFirst(sweep);
        applied += rf.applied;
        if (rf.cut) return { applied, sweep: null, cut: true };
      }
      if (sweep !== null) applied += await runOwedRulesRefresh(sweep);
      if (windowOwed) {
        windowOwed = false;
        const w = await drainWindowFirst(sweep, live);
        applied += w.applied;
        if (w.cut) return { applied, sweep: null, cut: true };
        // ── THE FIRST SCREENFUL'S TEXT, BEFORE THE REPLAY — not after it ────────────────────
        //
        // The replay behind this point can run for HOURS on a large account, and the body pass
        // (`backfillBodies`) only runs after `drainSync` returns — so without this ask the
        // window's messages sat bodiless for the replay's whole life, opening blank in exactly
        // the period the newest-first bootstrap exists to make usable (an argument was made for the
        // CHANGELOG's sentence against the code, which is the standard the sentence is written
        // to). One bounded newest-first ask, and best-effort: a failure costs nothing the walk
        // does not still owe, so it is logged and the replay proceeds.
        try {
          await fetchMissingBodies(NEWEST_BODIES_FIRST);
        } catch (err) {
          cfg.log?.("cloud_window_bodies_deferred", {
            reason: "the window's first-screenful body ask failed; the body walk still owes every body",
            err,
          });
        }
        // The between-pages stop check, REPEATED after this await: `stop()` can set the flag
        // while the pre-pass is in flight, and falling through would start the replay's next
        // /sync request after shutdown was asked for — past the shell's grace window (review
        // round). Same cut shape as the loop's own check: the bootstrap resumes next launch.
        if (aborted) return { applied, sweep: null, cut: true };
      }
      const q = new URLSearchParams({
        since: cursor.sync || "0",
        // A warm-STALE replay is a backlog catch-up and asks for the dense page — the shared
        // `BACKLOG_PAGE_LIMIT`, through `drainPageLimit`, which is the same decision the
        // engine's drain makes. Keyed on the freshen's own verdict so the ask and
        // the freshen can never fire on different staleness readings; a freshen that failed or
        // found the mirror current leaves the deployed page size untouched. `sweep === null`
        // too: a mid-drain 410 turns this drain INTO a bootstrap, and bootstraps keep their
        // deployed shape (this slice does not touch mark-and-sweep behaviour).
        limit: String(drainPageLimit(freshened !== null && sweep === null, pageLimit)),
        types: CLOUD_SYNC_TYPES.join(","),
      });
      const ask = ++asked;
      const asking = readSync(q);
      const res = sweep !== null || freshened !== null || historyPending
        ? await live.whileWaiting(asking, sweep ?? calendarSweep, cursor.sync)
        : await asking;
      if (res.status === 410 && !restarted && !isBootstrapCursor(cursor.sync)) {
        // Give each pull one restart. A refusal from zero or from the restarted replay goes to
        // the poll's backoff with the last committed page and its marks intact.
        restarted = true;
        // The cursor fell behind the retention horizon (`sync-service.ts` — a malformed or
        // sub-horizon cursor). DELETE the cursor file and re-bootstrap from zero. A since=0 replay
        // carries only CURRENT entities, so anything deleted on Cloud while we were away is absent
        // from it and would linger locally as a phantom — the fresh generation below tags what the
        // bootstrap touches so the trailing sweep removes exactly the rest. `bootstrapping` is
        // persisted by the first page commit below, so a crash mid-bootstrap still resumes as one.
        deleteCursor(cfg.cursorPath);
        cursor.sync = "0";
        // The body walk restarts with it. Not `unresolved`, which would consult the import stamp
        // and, on a mirror that had finished, settle on `complete` — leaving the bodies to
        // {@link fetchMissingBodies}. That would be cheaper and it would also be correct, since
        // bodies are immutable once ingested and the sweep takes a phantom's body with the
        // phantom. It is not what this does, because a 410 is the one moment the mirror is told
        // its own position is untrustworthy, and rebuilding from zero is the answer that does not
        // depend on the local rows being right. It costs one walk, on a path reached only when a
        // cursor has fallen below the feed's retention horizon.
        cursor.bodies = { phase: "walking", after: null };
        cursor.bootstrapping = true;
        // A fresh generation, never a resume: the 410 is the one moment the mirror's own position
        // is untrustworthy, and that verdict covers any marks it made from that position.
        sweep = newBootstrapGen(genPath);
        live = newLivePeek();
        beginOverflowGeneration(overflow);
        applied = 0;
        // The re-bootstrap owes the rules-first pass AND the window again, against the fresh
        // generation — whatever the last window had got to describes marks that no longer exist.
        rulesFirstOwed = true;
        cursor.window = { phase: "pending" };
        cursor.calendarSnapshotFor = null;
        cursor.calendarSnapshotProgress = null;
        cursor.calendarSweepPending = false;
        calendarSweep = null;
        windowOwed = true;
        cfg.log?.("cloud_cursor_expired", { reason: "410 from /sync; re-bootstrapping from since=0 with mark-and-sweep" });
        continue;
      }
      if (!res.ok) {
        noteRetryAfter(res);
        throw await refusal(res, `the hosted /sync answered HTTP ${res.status}`);
      }
      let body = (await res.json()) as SyncResponse;
      if (body.hasMore) historyPending = true;
      // The freshen-supersession skip (stage 3). A change at `seq ≤ asOfSeq` for an identity the
      // freshen LANDED is a superseded copy — the freshen's copy is the entity's state AT `asOfSeq`,
      // tombstones included — so dropping it is the engine's older-or-equal seq guard expressed for
      // a mirror with no per-row seq. Anything newer, or anything the freshen could not land,
      // applies as before, and the cursor still advances over what was skipped. `sweep === null` is
      // LOAD-BEARING: a mid-drain 410 arms a fresh generation while `freshened` still holds the
      // pre-410 ledger, so a bootstrap page filtered by it would leave the skipped identities
      // UNMARKED and the sweep would delete them — the skip exists only outside bootstraps. The
      // states-first ask's landings ({@link statesFirstLanded}) are skipped by the same rule, at
      // the seq each one landed at.
      // A page that DELETES a letter (its state goes with it) or a state first forgets what the early
      // ask landed for it, so the replay's later copy — the letter restored with its state — applies.
      // Only a delete that APPLIES: one a later change on the same page names is skipped by the apply
      // (`applyPage`'s rule), the early state then still stands, and so must its guard.
      const latestInPage = new Map<string, number>();
      for (const ch of [...body.changes.creates, ...body.changes.updates, ...body.changes.moves, ...body.changes.deletes]) {
        const key = `${ch.type}:${ch.id}`;
        latestInPage.set(key, Math.max(ch.seq, latestInPage.get(key) ?? ch.seq));
      }
      for (const ch of body.changes.deletes) {
        if ((latestInPage.get(`${ch.type}:${ch.id}`) ?? ch.seq) > ch.seq) continue;
        if (ch.type === "message_state") statesFirstLanded.delete(`${ch.type}:${ch.id}`);
        if (ch.type !== "message") continue;
        for (const [key, early] of statesFirstLanded) if (early.letter === ch.id) statesFirstLanded.delete(key);
      }
      if ((freshened !== null || statesFirstLanded.size > 0) && sweep === null) {
        const superseded = (ch: SyncChange): boolean => {
          const key = `${ch.type}:${ch.id}`;
          if (freshened !== null && ch.seq <= freshened.asOfSeq && freshened.keys.has(key)) return true;
          const early = statesFirstLanded.get(key);
          return early !== undefined && ch.seq <= early.seq;
        };
        body = {
          ...body,
          changes: {
            creates: body.changes.creates.filter((c) => !superseded(c)),
            updates: body.changes.updates.filter((c) => !superseded(c)),
            moves: body.changes.moves.filter((c) => !superseded(c)),
            deletes: body.changes.deletes.filter((c) => !superseded(c)),
          },
        };
      }
      // The pre-scan, the apply and the marks flush are {@link landPage}'s — the window's pages
      // go through the identical sequence, which is what keeps the two phases one mirror.
      try {
        const gen = sweep ?? calendarSweep;
        if (body.hasMore) await live.turn(gen, body.cursor);
        applied += await landPage(body, gen, undefined, body.hasMore ? () => live.turn(gen, body.cursor) : undefined);
      } catch (err) {
        // A page left between its turns is the stop between pages, one page early.
        if (aborted && err instanceof PageCut) return { applied, sweep: null, cut: true };
        throw err;
      }
      // AFTER the commit and the flush: a crash before this line re-applies the page next launch,
      // which converges, and the marks are already on disk ahead of the cursor that names them.
      cursor.sync = body.cursor;
      writeCursor(cfg.cursorPath, cursor);
      // A page LANDED, so Cloud demonstrably answers: reachable heals per page, not only when
      // the whole pull completes. Without this, an install part-way through a long bootstrap
      // wore the "this install is offline" banner while actively landing pages.
      reachable = true;
      // The hosted account has more to give, which is the one cheap signal that this mirror is
      // BEHIND. Read at the top of the next pull to decide whether the denominator is worth an
      // aggregate; nothing else reads it, and it changes no drain decision here.
      if (body.hasMore) sawBacklog = true;
      if (!body.hasMore) {
        historyPending = false;
        horizonAsk = Math.max(horizonAsk, ask);
      }
      progressed();
      if (!body.hasMore) break;
      if (sweep !== null && calendarRetryAt !== null) await reconcileCalendarCopy(sweep);
    }
    return { applied, sweep, cut: false };
  };

  /**
   * The stale-mirror tag repair, once per install (see {@link applyTagBackfill} for the damage).
   * Three gates in cost order, each also a correctness statement: the cursor flag (never asked
   * twice); ZERO local tag rows AND a repair that never started (any tag means the type was
   * served — unless this repair's own first page put it there, which is how a run that failed on
   * page 2 retired itself); and the hosted account HAS tags. A failed probe is NOT a failed pull
   * — it swallows and retries, or the write-through proxy goes `503 offline_read_only`. It drains
   * the WHOLE snapshot (the tail carries tagged mail older than the window), sets the flag only on
   * completion, and is an idempotent upsert, so a crash re-run converges.
   */
  /**
   * THE FIRST SNAPSHOT PAGE, fetched at most once per pull across BOTH one-time repairs (tags,
   * folders). `undefined` = not asked yet; `null` = asked and did not answer, so the second
   * repair defers with the first instead of dialling again. The repairs are the only readers,
   * and once both are marked consumed the cache is never consulted again.
   */
  let snapshotPage1: SnapshotResponse | null | undefined;
  const fetchSnapshotPage = async (pageCursor?: string): Promise<SnapshotResponse | null> => {
    if (!pageCursor && snapshotPage1 !== undefined) return snapshotPage1;
    const q = new URLSearchParams({ limit: String(pageLimit) });
    if (pageCursor) q.set("cursor", pageCursor);
    const res = await fetchCloud(`/sync/snapshot?${q.toString()}`);
    if (!res.ok) {
      if (!pageCursor) snapshotPage1 = null;
      cfg.log?.("cloud_tag_backfill_deferred", {
        status: res.status,
        reason: "a snapshot page for the one-time tag repair did not answer; the mirror is " +
          "unaffected and the next pull retries",
      });
      return null;
    }
    const snap = (await res.json()) as SnapshotResponse;
    // A wire boundary, so the shape is checked rather than assumed: marking the repair done off a
    // body that is not a snapshot would spend the one chance this install gets at it.
    if (!pageCursor) snapshotPage1 = Array.isArray((snap as { changes?: unknown }).changes) ? snap : null;
    if (!Array.isArray(snap.changes)) {
      cfg.log?.("cloud_tag_backfill_deferred", {
        reason: "a snapshot page answered something that is not a snapshot; the mirror is " +
          "unaffected and the next pull retries",
      });
      return null;
    }
    return snap;
  };

  const repairStaleTags = async (): Promise<number> => {
    if (cursor.tagBackfill) return 0;
    const markConsidered = (): void => {
      cursor.tagBackfill = true;
      writeCursor(cfg.cursorPath, cursor);
    };

    const held = await cfg.db.select({ id: tags.id }).from(tags)
      .where(eq(tags.accountId, cfg.world.accountId)).limit(1);
    // AND THIS REPAIR HAS NEVER STARTED. "Any tag means the type was served" is only true of a
    // mirror whose tags nobody put there: page 1 of a failed run writes tags, and reading those
    // back as the detection signal retired the repair permanently — the paging loop below
    // carefully returns WITHOUT marking on a failed page, and this gate undid it on the next
    // launch. A repair that has applied a page finishes by finishing.
    if (held.length > 0 && !cursor.tagBackfillBegun) {
      markConsidered();
      return 0;
    }

    try {
      let totalTags = 0;
      let totalMessages = 0;
      let pageCursor: string | undefined;
      for (;;) {
        // Asked to leave mid-repair: return WITHOUT marking it considered, so the next launch
        // starts again from page 1. The apply is idempotent, so the re-run converges.
        if (aborted) return totalTags;
        const snap = await fetchSnapshotPage(pageCursor);
        if (!snap) return totalTags;   // a page failed → NOT marked done; the next pull retries
        // BEFORE the write that makes the presence gate lie, and persisted, so a crash between
        // the two leaves the next launch able to tell "nobody put tags here" from "I did".
        if (!cursor.tagBackfillBegun) {
          cursor.tagBackfillBegun = true;
          writeCursor(cfg.cursorPath, cursor);
        }
        const written = await applyTagBackfill(cfg.db, cfg.world, snap, now());
        totalTags += written.tags;
        totalMessages += written.messages;
        if (!snap.nextCursor) break;
        pageCursor = snap.nextCursor;
      }
      markConsidered();
      if (totalTags > 0) {
        cfg.log?.("cloud_tag_backfill_applied", {
          tags: totalTags,
          messages: totalMessages,
          reason: "this mirror was bootstrapped before the drain asked for tags, so its tags sat " +
            "below the cursor and no delta could ever deliver them",
        });
      }
      return totalTags;
    } catch (err) {
      cfg.log?.("cloud_tag_backfill_deferred", {
        err,
        reason: "the one-time tag repair did not complete; the mirror is unaffected and the next " +
          "pull retries",
      });
      return 0;
    }
  };

  /**
   * THE CALENDAR, READ WHOLE WHEN ITS SWITCH WENT ON. The feed sends no calendar change while the
   * account's switch is off, and a copy whose switch went off let its calendar go
   * (`storeCalendarSwitch`), so a switch turned on again finds this copy without the events nobody
   * changed since. Read the hosted calendar snapshot as soon as the opening mail page brings the
   * switch. Each page lands through the same apply path and marks the current bootstrap generation.
   * A failed or incomplete snapshot leaves the read owed, including when the mail replay succeeded.
   */
  const reconcileCalendarCopy = async (gen: BootstrapGen | null): Promise<void> => {
    if (aborted) return;
    const [row] = await cfg.db.select({ at: calSettings.enabledAt }).from(calSettings)
      .where(eq(calSettings.accountId, cfg.world.accountId)).limit(1);
    const on = row?.at ? row.at.toISOString() : null;
    if (cursor.calendarSnapshotProgress !== null && cursor.calendarSnapshotProgress.enabledAt !== on) {
      cursor.calendarSnapshotProgress = null;
      calendarRetryAt = null;
      writeCursor(cfg.cursorPath, cursor);
    }
    if (on === cursor.calendarSnapshotFor || calendarPagesLeft === 0
      || (calendarRetryAt !== null && monotonicNow() < calendarRetryAt)) return;
    const settle = (): void => {
      cursor.calendarSnapshotFor = on;
      cursor.calendarSnapshotProgress = null;
      writeCursor(cfg.cursorPath, cursor);
    };
    if (on === null) return settle();
    // The settings record named too: the hosted reader serves the calendar only to a request that hears its switch.
    const types = "settings,calendar_connection,calendar,calendar_event,calendar_suggestion";
    let pageCursor = cursor.calendarSnapshotProgress?.next ?? undefined;
    const seen = new Set<string>();
    calendarRetryAt = monotonicNow() + CALENDAR_RETRY_MS;
    try {
      while (calendarPagesLeft > 0) {
        if (aborted) return;
        calendarPagesLeft--;
        const q = new URLSearchParams({ phase: "calendar", types, limit: String(pageLimit) });
        if (pageCursor) {
          q.set("cursor", pageCursor);
          seen.add(pageCursor);
        }
        const res = await fetchCloud(`/sync/snapshot?${q.toString()}`);
        if (!res.ok) {
          if (pageCursor && (res.status === 400 || res.status === 410)) {
            // The snapshot still owes a complete walk before bootstrap can sweep its marks.
            cursor.calendarSnapshotProgress = { enabledAt: on, next: null };
            writeCursor(cfg.cursorPath, cursor);
          }
          return;
        }
        const page = (await res.json()) as SnapshotResponse;
        if (page.calendarWindow === undefined || !Array.isArray(page.changes)) return;
        const next = page.nextCursor;
        if (next != null && (typeof next !== "string" || next.length === 0 || next.length > 2048 || seen.has(next))) return;
        await landPage({
          changes: { creates: page.changes, updates: [], moves: [], deletes: [] },
          cursor: cursor.sync, hasMore: false, serverTime: now().toISOString(),
        }, gen);
        if (next == null) {
          calendarRetryAt = null;
          return settle();
        }
        cursor.calendarSnapshotProgress = { enabledAt: on, next };
        writeCursor(cfg.cursorPath, cursor);
        pageCursor = next;
      }
    } catch (err) {
      if (err instanceof CloudAccountErased) throw err;
      // Leave the calendar read owed and continue the mail pull.
      return;
    }
    calendarRetryAt = null;
  };

  /**
   * The one-time folder backfill — `repairStaleTags`' shape for its reason, with one gate
   * difference. Between the drain first asking for `folder` entities and the apply loop learning to
   * store them, a mirror could drain folder creates, drop them, and persist a cursor past them — a
   * delta only looks forward, so the Folders rail stays empty for the life of the install. Unlike
   * tags, "no local folder rows" is AMBIGUOUS (the account may have folders off), so there is no
   * present-rows gate: the snapshot's page 1 is the answer itself (it carries folder entities iff
   * the hosted flag is on), and applying it plus reconciling the local flag settles both readings.
   * Marked considered only when read; a failed fetch retries; the apply is idempotent.
   */
  const repairStaleFolders = async (bootstrapped: boolean): Promise<number> => {
    if (cursor.folderBackfill) return 0;
    // A pull that just BOOTSTRAPPED replayed the whole account through the folder-capable
    // apply — the entities are already here natively, so the repair is consumed without a
    // fetch. Only a mirror carrying a PRE-FOLDERS cursor forward has anything to recover.
    if (bootstrapped) {
      cursor.folderBackfill = true;
      writeCursor(cfg.cursorPath, cursor);
      return 0;
    }
    let snap: SnapshotResponse | null = null;
    try {
      snap = await fetchSnapshotPage();
    } catch (err) {
      // Non-fatal by contract, like every other outcome of this one-time repair: a transport
      // rejection must not fail an otherwise successful pull or mark the mirror offline. Not
      // marked consumed — the next pull retries.
      cfg.log?.("cloud_folder_backfill_deferred", {
        err,
        reason: "the one-time folder repair could not read the snapshot; the mirror is " +
          "unaffected and the next pull retries",
      });
      return 0;
    }
    if (!snap) return 0;   // did not answer → not marked; the next pull retries
    const folderChanges = snap.changes.filter((c) => c.type === "folder" && c.op !== "delete");
    let appliedCount = 0;
    // The mirrored mailboxes as the DATABASE holds them — the drain's own known-set is a local
    // of the pull and may not be populated on this path.
    const knownRows = await cfg.db.select({ id: mailboxes.id }).from(mailboxes)
      .where(eq(mailboxes.accountId, cfg.world.accountId));
    const knownHere = new Set(knownRows.map((r) => r.id));
    await cfg.db.transaction(async (tx) => {
      for (const ch of folderChanges) {
        if (await applyUpsert(tx, dialect(cfg.db), cfg.world, ch, now(), null, knownHere)) {
          await recordChange(tx, {
            accountId: cfg.world.accountId, entityType: "folder", entityId: ch.id, op: "create", meta: null,
          });
          appliedCount++;
        }
      }
      await reconcileLocalFoldersFlag(tx, dialect(cfg.db), cfg.world, now());
    });
    cursor.folderBackfill = true;
    writeCursor(cfg.cursorPath, cursor);
    if (appliedCount > 0) {
      cfg.log?.("cloud_folder_backfill_applied", {
        folders: appliedCount,
        reason: "this mirror drained folder entities before the apply loop stored them, so they " +
          "sat below the cursor and no delta could ever re-deliver them",
      });
    }
    return appliedCount;
  };

  /**
   * The one-time rule-instant repair — `repairStaleFolders`' shape. Every rule a pre-fix build
   * mirrored carries the insert instant as `created_at`, and no delta re-delivers a rule nobody
   * edits, so the corrected `rule` arm alone never reaches them. Snapshot page 1 carries every
   * rule: re-applying it rewrites the instants, and each rule is announced on the local log so an
   * open window re-reads them. A bootstrap has just replayed every rule through the corrected arm
   * and consumes the repair without a fetch. Marked considered only when read; a failure retries.
   */
  const repairRuleInstants = async (bootstrapped: boolean): Promise<number> => {
    if (cursor.ruleInstantRepair) return 0;
    if (bootstrapped) {
      cursor.ruleInstantRepair = true;
      writeCursor(cfg.cursorPath, cursor);
      return 0;
    }
    let snap: SnapshotResponse | null = null;
    try {
      snap = await fetchSnapshotPage();
    } catch (err) {
      cfg.log?.("cloud_rule_instant_repair_deferred", {
        err,
        reason: "the one-time rule repair could not read the snapshot; the mirror is unaffected " +
          "and the next pull retries",
      });
      return 0;
    }
    if (!snap) return 0;   // did not answer → not marked; the next pull retries
    const ruleChanges = snap.changes.filter((c) => c.type === "rule" && c.op !== "delete");
    let appliedCount = 0;
    await cfg.db.transaction(async (tx) => {
      const rewritten: string[] = [];
      for (const ch of ruleChanges) {
        if (await applyUpsert(tx, dialect(cfg.db), cfg.world, ch, now(), null, new Set())) rewritten.push(ch.id);
      }
      // Through the one door every rule delta takes (`rule-state-delta-census`), on the LOCAL log.
      if (rewritten.length > 0) await recordRuleDelta(tx, cfg.world.accountId, rewritten, "update");
      appliedCount = rewritten.length;
    });
    cursor.ruleInstantRepair = true;
    writeCursor(cfg.cursorPath, cursor);
    if (appliedCount > 0) {
      cfg.log?.("cloud_rule_instant_repair_applied", {
        rules: appliedCount,
        reason: "this mirror's rules were written without their creation instants, so a sender's " +
          "rule twins resolved in the wrong order",
      });
    }
    return appliedCount;
  };

  /**
   * The one-time arrangement repair — `repairRuleInstants`' shape, asked once whatever the pull
   * was: a bootstrap in flight across the upgrade applied its page 1 without the type. Snapshot
   * page 1 carries every arrangement; each lands through the `mailbox_profile` arm and is
   * announced on the local log. Marked only once read; a failure retries on the next pull.
   */
  const repairProfiles = async (): Promise<number> => {
    if (cursor.profileRepair) return 0;
    let snap: SnapshotResponse | null = null;
    try {
      snap = await fetchSnapshotPage();
    } catch (err) {
      cfg.log?.("cloud_profile_repair_deferred", {
        err,
        reason: "the one-time arrangement repair could not read the snapshot; the next pull retries",
      });
      return 0;
    }
    if (!snap) return 0;
    const profiles = snap.changes.filter((c) => c.type === "mailbox_profile" && c.op !== "delete");
    let appliedCount = 0;
    await cfg.db.transaction(async (tx) => {
      for (const ch of profiles) {
        if (!(await applyUpsert(tx, dialect(cfg.db), cfg.world, ch, now(), null, knownMailboxes))) continue;
        await recordChange(tx, {
          accountId: cfg.world.accountId, entityType: "mailbox_profile", entityId: ch.id, op: "update", meta: null,
        });
        appliedCount += 1;
      }
    });
    cursor.profileRepair = true;
    writeCursor(cfg.cursorPath, cursor);
    if (appliedCount > 0) {
      cfg.log?.("cloud_profile_repair_applied", {
        count: appliedCount,
        reason: "this mirror did not carry the organizer's arrangement for the mailboxes the account only reads",
      });
    }
    return appliedCount;
  };

  /** Re-read only drafts this copy already holds. The snapshot carries at least one draft
   * per page while any remain, even if the message walk continues after them. */
  const repairDraftDetails = async (): Promise<void> => {
    if (cursor.draftDetailsRepair && cursor.draftSourcesRepair) return;
    const held = await cfg.db.select({ id: drafts.id }).from(drafts)
      .where(and(eq(drafts.accountId, cfg.world.accountId), eq(drafts.status, "draft")));
    const pending = new Set(held.map((row) => row.id));
    let pageCursor: string | undefined;
    while (pending.size > 0) {
      if (aborted) return;
      let snap: SnapshotResponse | null;
      try {
        snap = await fetchSnapshotPage(pageCursor);
      } catch (err) {
        if (err instanceof CloudAccountErased) throw err;
        cfg.log?.("cloud_draft_repair_deferred", {
          err, reason: "the draft repair could not read the snapshot and will retry on the next pull",
        });
        return;
      }
      if (!snap) return;
      const changes = snap.changes.filter((ch) => ch.type === "draft" && ch.op !== "delete");
      if (!changes.length) break;
      const updates = changes.filter((ch) => pending.delete(ch.id)).map((ch) => ({ ...ch, op: "update" as const }));
      if (updates.length) {
        await landPage({
          changes: { creates: [], updates, moves: [], deletes: [] },
          cursor: cursor.sync, hasMore: false, serverTime: now().toISOString(),
        }, null);
      }
      if (!snap.nextCursor) break;
      pageCursor = snap.nextCursor;
    }
    cursor.draftDetailsRepair = true;
    cursor.draftSourcesRepair = true;
    writeCursor(cfg.cursorPath, cursor);
  };

  /**
   * The one-time suggestion repair. An older build kept a suggestion without the AI's own answer, so a letter it
   * called Spam stood there undecided, and no delta re-delivers a suggestion nobody buys again. The feed asked for
   * this one type from its start carries each as it stands now; those this copy holds land again, and the feed's own
   * cursor stays where it is. The rows say whether anything is owed: a bootstrap an older build began holds its pages.
   */
  const repairSuggestions = async (): Promise<void> => {
    if (cursor.suggestionRepair) return;
    const held = await cfg.db.select({ id: routingDecisions.id }).from(routingDecisions).where(and(
      eq(routingDecisions.accountId, cfg.world.accountId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      sql`coalesce(${routingDecisions.senderReason}, '') not like '%"decision"%'`,
    ));
    const pending = new Set(held.map((row) => row.id));
    let since = "0";
    while (pending.size > 0) {
      if (aborted) return;
      let body: SyncResponse;
      try {
        const q = new URLSearchParams({ since, limit: String(pageLimit), types: "screener_suggestion" });
        const res = await fetchCloud(`/sync?${q.toString()}`);
        if (!res.ok) throw await refusal(res, `the hosted /sync answered HTTP ${res.status} to the suggestion repair`);
        body = (await res.json()) as SyncResponse;
      } catch (err) {
        if (err instanceof CloudAccountErased) throw err;
        cfg.log?.("cloud_suggestion_repair_deferred", {
          err, reason: "the suggestion repair could not read the feed and will retry on the next pull",
        });
        return;
      }
      const updates = [...body.changes.creates, ...body.changes.updates]
        .filter((ch) => ch.type === "screener_suggestion" && pending.delete(ch.id))
        .map((ch) => ({ ...ch, op: "update" as const }));
      if (updates.length) {
        await landPage({
          changes: { creates: [], updates, moves: [], deletes: [] },
          cursor: cursor.sync, hasMore: false, serverTime: now().toISOString(),
        }, null);
      }
      if (!body.hasMore) break;
      // A page that goes nowhere answered nothing: asked again on the next pull.
      if (body.cursor === since) return;
      since = body.cursor;
    }
    cursor.suggestionRepair = true;
    writeCursor(cfg.cursorPath, cursor);
  };

  /**
   * The one-time away-reply repair — `repairRuleInstants`' shape. A pre-fix build mirrored every
   * message without the hosted `autoReplyByUs`, and no delta re-delivers a reply nobody edits. Only
   * the account's OWN rows can carry it, so the newest of those are re-read from Cloud (bounded),
   * and each flagged one gets its fact and an announcement so an open window re-reads it. A
   * bootstrap replayed every message through the corrected arm and consumes it without a read.
   */
  const repairAutoReplies = async (bootstrapped: boolean): Promise<number> => {
    if (cursor.autoReplyRepair) return 0;
    if (!bootstrapped) {
      const flagged: Array<{ row: { id: string; mailboxId: string }; dto: MessageDTO }> = [];
      try {
        const own = await cfg.db.select({ id: messages.id, mailboxId: messages.mailboxId }).from(messages)
          .where(and(
            eq(messages.accountId, cfg.world.accountId), isNull(messages.deletedAt),
            sql`${messages.messageIdHeader} is not null`,
            sql`lower(${messages.fromAddress}) in (select lower(${mailboxes.address}) from ${mailboxes} where ${mailboxes.accountId} = ${cfg.world.accountId})`,
          ))
          .orderBy(desc(messages.date)).limit(AUTO_REPLY_REPAIR_MAX);
        for (let i = 0; i < own.length; i += AUTO_REPLY_REPAIR_WIDTH) {
          await Promise.all(own.slice(i, i + AUTO_REPLY_REPAIR_WIDTH).map(async (row) => {
            const res = await fetchCloud(`/messages/${encodeURIComponent(row.id)}`);
            if (res.status === 404) return;   // gone on Cloud; its tombstone is on its way
            if (!res.ok) throw new Error(`GET /messages/:id answered ${res.status}`);
            const dto = (await res.json()) as MessageDTO;
            if (dto?.autoReplyByUs === true) flagged.push({ row, dto });
          }));
        }
      } catch (err) {
        cfg.log?.("cloud_auto_reply_repair_deferred", {
          err,
          reason: "the one-time away-reply repair could not read the account's own messages; the " +
            "mirror is unaffected and the next pull retries",
        });
        return 0;
      }
      let applied = 0;
      await cfg.db.transaction(async (tx) => {
        for (const { row, dto } of flagged) {
          if (await readMailboxErasedAt(tx, dialect(cfg.db), row.mailboxId) !== null) continue;
          if (!(await mirrorAutoReply(tx, dialect(cfg.db), cfg.world, row.mailboxId, dto, now()))) continue;
          await recordChange(tx, {
            accountId: cfg.world.accountId, entityType: "message", entityId: row.id, op: "update", meta: null,
          });
          applied++;
        }
      });
      cursor.autoReplyRepair = true;
      writeCursor(cfg.cursorPath, cursor);
      if (applied > 0) {
        cfg.log?.("cloud_auto_reply_repair_applied", {
          messages: applied,
          reason: "this mirror held the away responder's replies without their flag, so the " +
            "desktop's Ohbox listed them as the person's own mail",
        });
      }
      return applied;
    }
    cursor.autoReplyRepair = true;
    writeCursor(cfg.cursorPath, cursor);
    return 0;
  };

  /**
   * Message ids the hosted account did not answer for. See {@link fetchMissingBodies} — asked at
   * most once per launch, so a message deleted on Cloud between the drain that mirrored it and the
   * tombstone that removes it cannot make every later pull re-ask for a body that is not there.
   */
  const unanswered = new Set<string>();

  /** Upsert one page of bodies. Not a `/sync` entity, so no change-log row. */
  const storeBodies = async (items: readonly MessageBodyBatchItem[]): Promise<number> => {
    let written = 0;
    const stored: string[] = [];
    await cfg.db.transaction(async (tx) => {
      const hold = loopHold();
      for (const item of items) {
        await hold();
        // The FK requires the message; a body whose message is not yet mirrored is skipped, and
        // {@link fetchMissingBodies} is what comes back for it once the message lands.
        if (!(await messagePresent(tx, item.messageId))) continue;
        const row = {
          text: item.text ?? "",
          html: item.html ?? null,
          loadedRemoteContent: !!item.loadedRemoteContent,
          // The hosted store's withheld marker, mirrored verbatim (mail 0062 — the local journal
          // has the column too). Without it a withheld body lands here as an empty COMPLETE one
          // and the desktop tells the lie the marker exists to end; with it, the same honest
          // state renders on every tier. EVERY marker, not the cap alone: a `junk_filed`
          // husk stored as an ordinarily empty row opened blank for ever, because the marker is
          // the only thing that tells {@link applyPage} which row to re-owe once its message
          // changes. The mirror's own counter is untouched — this store copies the hosted one.
          withheldReason: mirroredWithheld(item.withheld),
          // The hosted headers never come here; the one fact the reader needs of them does.
          headers: item.damaged === true ? { [DAMAGED]: ["1"] } : {},
        };
        await tx.insert(messageBodies).values({ messageId: item.messageId, accountId: cfg.world.accountId, ...row })
          .onConflictDoUpdate({ target: messageBodies.messageId, set: row });
        stored.push(item.messageId);
        written++;
      }
      // The body's words join each letter's search document.
      await writeSearchDocuments(tx as unknown as Tx, cfg.world, stored, hold);
      await loopTurn();
    });
    await loopTurn();
    return written;
  };

  /**
   * Decide what an old cursor's `bodies: null` meant — the migration read, and a one-way door.
   * Every pre-walk install carries `null` for two populations of unequal size: a mirror up more
   * than the few minutes a walk takes has FINISHED it, while only a brand-new install between its
   * first `/sync` and first body page has not started. The discriminator on disk is
   * `initial_import_completed_at` ({@link stampSynced} stamps it when a pass drains with the walk
   * spent): stamped ⇒ complete, unstamped ⇒ walk. A wrong "walk" costs one pass; a wrong "complete"
   * leaves mail blank for ever. It reads every ACTIVE mirrored row ({@link mailboxRow} does not copy
   * the hosted stamp); no rows at all is `walking`.
   */
  const activeMirroredMailboxes = async (): Promise<Array<{ id: string; importedAt: Date | null }>> =>
    cfg.db.select({ id: mailboxes.id, importedAt: mailboxes.initialImportCompletedAt })
      .from(mailboxes)
      .where(and(eq(mailboxes.accountId, cfg.world.accountId), ne(mailboxes.status, "disabled")));

  const resolveBodiesWalk = async (): Promise<BodiesWalk> => {
    const rows = await activeMirroredMailboxes();
    const finished = rows.length > 0 && rows.every((r) => r.importedAt !== null);
    return finished ? { phase: "complete" } : { phase: "walking", after: null };
  };

  /**
   * THE FIRST PASS: keyset-walk `GET /messages/bodies` to the end of the account, once.
   *
   * It ends by writing `complete`, which is the state that was missing — see {@link BodiesWalk}. The
   * cursor advances only after a page has been committed, so an interrupted walk (a quit, a dropped
   * network) resumes from the last page that landed rather than from the beginning.
   */
  const walkAllBodies = async (): Promise<number> => {
    let written = 0;
    for (;;) {
      const walk = cursor.bodies;
      if (walk.phase !== "walking" || aborted) return written;
      const q = new URLSearchParams({ limit: String(DEFAULT_BODIES_LIMIT) });
      if (walk.after !== null) q.set("after", walk.after);
      const res = await fetchCloud(`/messages/bodies?${q.toString()}`);
      if (!res.ok) throw await refusal(res, `the hosted /messages/bodies answered HTTP ${res.status}`);
      const page = (await res.json()) as Page<MessageBodyBatchItem>;
      written += await storeBodies(page.items);
      cursor.bodies = page.nextCursor === null
        ? { phase: "complete" }
        : { phase: "walking", after: page.nextCursor };
      writeCursor(cfg.cursorPath, cursor);
      if (page.nextCursor === null) return written;
    }
  };

  /**
   * The steady state: fetch bodies for the messages this mirror holds that have none, and nothing
   * else — zero rows means zero requests, what a settled mailbox does every poll. The obvious
   * incremental source is the drain's own output, and it is wrong at scale: a `since=0` re-bootstrap
   * applies EVERY message, so driving off the feed re-requests every body; and a body skipped by the
   * FK skip in {@link storeBodies} is in no later page, so nothing comes back for it. Asking the
   * database which messages have no body answers both with one indexed read that cannot drift. It is
   * also why the keyset walk's terminal state is safe: `getBodies` LEFT-JOINs, so a completed walk
   * wrote a row (empty if that is the account's answer) for every message, and "missing" means absent.
   */
  /**
   * ASK THE HOSTED ids MODE FOR A SET OF BODIES and store what comes back.
   *
   * Extracted verbatim from {@link fetchMissingBodies} so the cap-marker repair below asks the
   * same way rather than growing a second, subtly different copy of the leftover-round rule. Every
   * caller therefore inherits the two-meanings discipline documented inside, and `storeBodies`
   * stays the single writer — which is what keeps the withheld normalization and the
   * mirror-never-touches-the-counter rule in one place.
   */
  const askForIds = async (wanted: readonly string[]): Promise<number> => {
    let written = 0;
    for (let i = 0; i < wanted.length; i += BODIES_IDS_MAX) {
       /*
        * An absent id has TWO meanings, and only one is "stop asking". The ids mode drops an id for
        * two reasons the wire cannot distinguish: the account does not own it (a 404 would be an
        * existence oracle) and `BODIES_BYTE_BUDGET` was crossed before its row was reached (whose
        * contract is the OPPOSITE — asked per message by the client). Reading every absence as the
        * first parked ids in `unanswered`, so a message after a budget's worth mirrored blank for
        * ever (owner report, 2026-08-21). The discriminator is the answer's shape: an OWNED message
        * always yields an item (the service LEFT-JOINs), so absence from a non-empty answer is the
        * budget and an empty answer is "none owned" — re-ask the leftovers, mark only from empty.
        */
      let batch = wanted.slice(i, i + BODIES_IDS_MAX);
      for (let round = 0; batch.length > 0 && round < BODIES_IDS_MAX; round++) {
        if (aborted) return written;
        const res = await fetchCloud(`/messages/bodies?ids=${batch.join(",")}`);
        if (!res.ok) throw await refusal(res, `the hosted /messages/bodies answered HTTP ${res.status}`);
        const page = (await res.json()) as Page<MessageBodyBatchItem>;
        written += await storeBodies(page.items);
        const answered = new Set(page.items.map((item) => item.messageId));
        const leftover = batch.filter((id) => !answered.has(id));
        if (page.items.length === 0) {
          // The whole ask went unanswered: this account owns none of these ids any more.
          for (const id of leftover) unanswered.add(id);
          break;
        }
        batch = leftover;
      }
    }
    return written;
  };

  /**
   * Newest first, here too — the gap is filled from the top of the list down. Which body-less
   * messages a pull asks for first used to be uuid order, a random permutation, so the message at
   * the top of the list could get its body LAST; after the newest-first bootstrap the list is
   * current within seconds while bodies still arrived in that random order, so a newest message
   * opened blank until the fill reached it. The order is now the list's own — `date desc nulls
   * last, id desc`, the snapshot window's sort (`sync-service.ts`). Ordering ONLY: same gap
   * predicate, `BODIES_CATCHUP_MAX` bound, `unanswered` filter and `askForIds` writer as before.
   */
  const NEWEST_FIRST = [sql`${messages.date} desc nulls last`, desc(messages.id)];

  /**
   * HOW MANY BODY-LESS MESSAGES THE LAST ASK FOUND TO WANT, after the `unanswered` filter. Read by
   * one consumer, the rest latch below; `-1` is "no ask has been made".
   */
  let lastGapWanted = -1;
  /** See {@link CloudMirror.bodyGapReads}. */
  let gapReads = 0;
  /**
   * THE BODY GAP IS KNOWN EMPTY — a settled mirror's poll then costs a comparison instead of an
   * anti-join over every message the account has. It latches shut only on an ask over the WHOLE
   * gap that found nothing to want, and it is cleared by anything that could open one: a drain
   * that applied rows, a bootstrap, the cap-marker repair. FALSE by default and on every path this
   * file does not name, which is the direction an omission must fail in — an unasked question is
   * never "there is nothing to ask".
   */
  let bodyGapKnownEmpty = false;

  const fetchMissingBodies = async (limit: number = BODIES_CATCHUP_MAX): Promise<number> => {
    gapReads += 1;
    const rows = await cfg.db.select({ id: messages.id })
      .from(messages)
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(eq(messages.accountId, cfg.world.accountId), isNull(messageBodies.messageId)))
      .orderBy(...NEWEST_FIRST)
      .limit(limit);
    const wanted = rows.map((r) => r.id).filter((id) => !unanswered.has(id));
    lastGapWanted = wanted.length;
    if (wanted.length === 0) return 0;
    return askForIds(wanted);
  };

  /**
   * The one-time cap-marker repair — an old sidecar's empty row is not the same fact as an empty
   * message. A pre-cap sidecar ignores `item.withheld` and inserts an ordinary empty row; upgrading
   * adds `withheld_reason` NULL, indistinguishable from "ordinarily empty", and {@link
   * fetchMissingBodies} only offers ABSENT rows, so a withheld body serves as empty for ever. A
   * {@link CURSOR_VERSION} bump leaves `bodies` alone and fetches none, and widening the predicate
   * is a standing poll with no termination — so termination is a property of the CURSOR, considered
   * once and recorded (absent files read `false`, the population that needs it). Deferred WITHOUT
   * marking while the first body walk runs, or it would ask twice and mark done over a filling mirror.
   */
  const repairCapMarkers = async (): Promise<number> => {
    if (cursor.capMarkerRepair) return 0;
    if (cursor.bodies.phase !== "complete") return 0;   // deliberately NOT marked — see above
    const markConsidered = (): void => {
      cursor.capMarkerRepair = true;
      writeCursor(cfg.cursorPath, cursor);
    };

    let examined = 0;
    let written = 0;
    // The keyset's start is ABSENT, not the empty string: `message_id` is a uuid column and
    // `> ''` is not a uuid, so seeding it that way makes the very first page throw — which the
    // catch below would then log as a deferral, leaving the repair silently doing nothing on every
    // launch. That is how this pass first "passed" its own test while healing not one row.
    let after: string | null = null;
    try {
      for (;;) {
        // Asked to leave mid-repair: return WITHOUT marking, so the next launch starts again. The
        // upsert in `storeBodies` makes the re-run converge.
        if (aborted) return written;
        const rows = await cfg.db.select({ id: messageBodies.messageId })
          .from(messageBodies)
          .innerJoin(messages, eq(messages.id, messageBodies.messageId))
          .where(and(
            eq(messages.accountId, cfg.world.accountId),
            eq(messageBodies.text, ""),
            isNull(messageBodies.html),
            isNull(messageBodies.withheldReason),
            ...(after === null ? [] : [gt(messageBodies.messageId, after)]),
          ))
          .orderBy(asc(messageBodies.messageId))
          .limit(BODIES_IDS_MAX);
        if (rows.length === 0) break;
        const ids = rows.map((r) => r.id);
        after = ids[ids.length - 1]!;
        examined += ids.length;
        written += await askForIds(ids.filter((id) => !unanswered.has(id)));
      }
    } catch (err) {
      // A failed page leaves the flag UNSET: the next launch resumes rather than losing the
      // repair. Never fatal to the pull — the mirror is exactly as correct as it was before.
      cfg.log?.("cloud_cap_marker_repair_deferred", {
        reason: "a bodies page failed; the mirror is unaffected and the next launch retries",
        // The THROWN value, as the two deferral lines above it pass it: `String(err)` collapses
        // every failure to `errorClass: "String"` with no code and no cause, which is the whole
        // record this line is. Held by the `err` census at the foot of `log-census.test.ts`.
        err,
      });
      return written;
    }
    // COMPLETION IS "every matching row was EXAMINED once", not "every row changed": a row the
    // server no longer carries stays as it is, and the sweep owns deletions.
    markConsidered();
    // `examined`/`written` and not `offered`: the logger keeps an allow-list of field names and
    // silently drops anything absent from it, so an unlisted name is a line that says nothing.
    if (examined > 0) cfg.log?.("cloud_cap_marker_repair_done", { examined, written });
    return written;
  };

  /**
   * The one-time re-ask of every local `storage_cap` husk, on {@link repairCapMarkers}' shape. An
   * older sidecar kept a cap husk through the message change the storage refill records, so a letter
   * whose text came back upstream before this build opens empty here. Each is asked once, and the
   * cursor records that, so a husk still withheld upstream is not asked again but by its next change.
   */
  const repairCapRefills = async (): Promise<number> => {
    if (cursor.capRefillRepair) return 0;
    if (cursor.bodies.phase !== "complete") return 0;   // not marked: the walk is still filling
    let examined = 0;
    let written = 0;
    let after: string | null = null;
    try {
      for (;;) {
        if (aborted) return written;
        const rows = await cfg.db.select({ id: messageBodies.messageId })
          .from(messageBodies)
          .innerJoin(messages, eq(messages.id, messageBodies.messageId))
          .where(and(
            eq(messages.accountId, cfg.world.accountId),
            eq(messageBodies.withheldReason, "storage_cap"),
            ...(after === null ? [] : [gt(messageBodies.messageId, after)]),
          ))
          .orderBy(asc(messageBodies.messageId))
          .limit(BODIES_IDS_MAX);
        if (rows.length === 0) break;
        const ids = rows.map((r) => r.id);
        after = ids[ids.length - 1]!;
        examined += ids.length;
        written += await askForIds(ids.filter((id) => !unanswered.has(id)));
      }
    } catch (err) {
      cfg.log?.("cloud_cap_refill_repair_deferred", {
        reason: "a bodies page failed; the mirror is unaffected and the next launch retries", err,
      });
      return written;
    }
    cursor.capRefillRepair = true;
    writeCursor(cfg.cursorPath, cursor);
    if (examined > 0) cfg.log?.("cloud_cap_refill_repair_done", { examined, written });
    return written;
  };

  /**
   * The body pass: walk the account once, then keep only the newcomers topped up. `walkAllBodies`
   * is a keyset walk in the SERVER's order (`messages.id`, a uuid — a random permutation) and must
   * stay so: the `after` cursor is what makes an interrupted walk resume. So during a bootstrap the
   * list is current within seconds while the bodies at its TOP arrive whenever uuid space reaches
   * them. The fix is not to reorder the walk but to put a bounded newest-first ask IN FRONT of each
   * turn — {@link fetchMissingBodies} in the list's order, capped at {@link NEWEST_BODIES_FIRST} —
   * so each pull takes the next newest screenful and the two converge on the same set. The bounded
   * price is the bodies the walk re-sends (`storeBodies` upserts); the walk's own state is untouched.
   */
  const backfillBodies = async (): Promise<number> => {
    if (cursor.bodies.phase === "unresolved") {
      cursor.bodies = await resolveBodiesWalk();
      writeCursor(cfg.cursorPath, cursor);
    }
    if (cursor.bodies.phase === "walking") {
      const newest = await fetchMissingBodies(NEWEST_BODIES_FIRST);
      if (aborted) return newest;
      return newest + await walkAllBodies();
    }
    /* AND A COMPLETED WALK ASKS ONLY WHEN THE GAP COULD HAVE OPENED. The query below is an
       anti-join over every message the account holds, and on a settled mirror it returned nothing
       on every poll for ever. The set it reads grows in exactly one way — a message arriving
       without its body — and the drain above says whether any arrived. So an ask that finds
       nothing to want latches, an applied row unlatches, and a mirror nobody is writing to pays a
       boolean. `-1` from a limited ask cannot latch: only the whole-gap ask below writes it. */
    if (bodyGapKnownEmpty) return 0;
    const filled = await fetchMissingBodies();
    if (lastGapWanted === 0) bodyGapKnownEmpty = true;
    return filled;
  };

  const runPull = async (): Promise<number> => {
    calendarPagesLeft = 8;
    /* WHEN THIS PULL BEGAN, for the first-import clock below. A pull walks the whole feed before it
       can stamp anything, so the pull that finds a first import open is where a large mirror's
       first pages land; handing the reporter the moment it reported would leave that pull outside
       the duration it announces. See `first-sync.ts`. */
    const pullStartedAt = performance.now();
    try {
      /* THE MAILBOXES FIRST, ALWAYS. A message's `mailbox_id` is a foreign key and the drain writes
         it verbatim from the feed, so the rows it points at have to exist before the first page is
         applied. This ordering is the whole reason the mirror can attribute mail honestly, and a
         version of it that ran AFTER the drain would skip every message of a mailbox added since
         the last pull — a first pull on a fresh install would land nothing at all. */
      // The repairs' shared snapshot cache is PER PULL: a page-1 failure cached across pulls
      // would return the same refusal forever and the promised next-pull retry would never dial.
      snapshotPage1 = undefined;
      await refreshMailboxes();
      const { applied, sweep, cut } = await drainSync();
      /* A ROW THAT LANDED MAY HAVE LANDED WITHOUT ITS BODY, so the gap is open again — see
         {@link bodyGapKnownEmpty}. Here rather than inside the drain: this is the one place that
         knows a whole pull's applied count, and the latch is about the pull. */
      if (applied > 0) bodyGapKnownEmpty = false;
      // REACHABLE MEANS REACHABLE. The drain came back, so Cloud demonstrably answers — flip the
      // flag here, not only at the end of the whole pull. It used to flip only after the sweep,
      // the tag repair and the body walk all completed, so an install part-way through a long
      // bootstrap wore the "this install is offline" banner for the replay's whole life while
      // it was actively landing pages — measured on an upgraded install whose replay was
      // interrupted for days: the person read "offline" on a machine that was online the whole
      // time. Writes forward correctly from here too: the proxy's gate is this flag, and Cloud
      // is the thing that just answered.
      reachable = true;
      // SERVED: the account answers again, so a walled cadence ends and a parked wake may dial.
      walled = false;
      try { cfg.onServed?.(); } catch { /* the hook is a hint; the pull goes on */ }
      if (cut) {
        cfg.log?.("cloud_pull_stopped", {
          count: applied,
          reason: "the mirror was asked to stop mid-drain; the committed cursor holds where it " +
            "got to and the next launch resumes from it",
        });
        return applied;
      }
      // Sweep BEFORE bodies: a phantom message is gone, so `backfillBodies` never fetches its body.
      if (sweep) {
        const deferCalendar = cursor.calendarSnapshotProgress !== null;
        const swept = await sweepPhantoms(cfg.db, cfg.world, sweep, now(), deferCalendar ? "mail" : "all");
        calendarSweep = deferCalendar ? sweep : null;
        cursor.calendarSweepPending = deferCalendar;
        if (swept > 0) {
          cfg.log?.("cloud_mirror_swept", { count: swept, reason: "bootstrap phantoms removed after a since=0 re-pull" });
          // Rows left the mirror without a tombstone in the feed, which is the same arithmetic
          // problem a delete is: the held total is now above what either side holds.
          countsOutdated(false);
        }
        // The bootstrap AND its sweep have completed: clear the flag so the next drain resumes
        // incrementally instead of re-bootstrapping. The format version rides the same write —
        // this is the point where a re-key has finished, and until it lands the next launch
        // correctly starts over.
        cursor.bootstrapping = false;
        // The window belonged to the generation that just finished; the next bootstrap owes its own.
        cursor.window = { phase: "pending" };
        cursor.version = CURSOR_VERSION;
        settleOverflowAfterBootstrap(overflow);
        writeCursor(cfg.cursorPath, cursor);
        // A fill that never had a window to land (a server without one) is done here.
        try { cfg.onFirstWindow?.(); } catch { /* the hook is a hint; the pull goes on */ }
        // A deferred calendar sweep still needs these marks when its snapshot resumes.
        if (!deferCalendar) deleteBootstrapGen(genPath);
        /* AND NOW THE RETIRED ROWS CAN GO. On an upgraded install the placeholder mailbox was
           still holding every mirrored message when the refresh retired it, so it survived as a
           tombstone; the re-pull above has just moved them onto the account's own mailboxes, and a
           tombstone nobody references would otherwise render in Settings as a mailbox that has
           disconnected itself. */
        const dropped = await cfg.db.transaction((tx) => dropRetiredMailboxes(tx, cfg.world, hostedMailboxIds));
        if (dropped.length > 0) {
          cfg.log?.("cloud_mailboxes_refreshed", {
            dropped: dropped.length,
            reason: "the placeholder mailbox this mirror used to file mail under holds none of it " +
              "any more and has been removed",
          });
        }

      }
      // AFTER the drain, so a bootstrap has already delivered the tags natively and is skipped by
      // the zero-tags gate rather than by a special case for it.
      await repairStaleTags();
      await reconcileCalendarCopy(calendarSweep);
      if (calendarSweep !== null && cursor.calendarSnapshotProgress === null) {
        await sweepPhantoms(cfg.db, cfg.world, calendarSweep, now(), "calendar");
        calendarSweep = null;
        cursor.calendarSweepPending = false;
        writeCursor(cfg.cursorPath, cursor);
        deleteBootstrapGen(genPath);
      }
      await repairStaleFolders(sweep !== null && sweep !== undefined);
      await repairRuleInstants(sweep !== null && sweep !== undefined);
      await repairProfiles();
      await repairDraftDetails();
      await repairAutoReplies(sweep !== null && sweep !== undefined);
      await repairSuggestions();
      /* THE QUARANTINE'S WAY BACK IN — after the drain and the sweep (whose generation never
         marked these rows), before the body pass (a healed message gets its body this same pull).
         The drain that just ran may have landed the holders the held rows were refused for, so
         they are re-applied through the same page path; rows that still refuse re-enter through
         the sink, everything else leaves. This runs on EVERY completed pull, so the shell's
         "Sync now" press — which ends in `pullOnce` — is also the person-facing retry. */
      if (quarantine.size > 0) {
        const held = [...quarantine.values()].map((r) => r.ch);
        quarantine.clear();
        const synthetic: SyncResponse = {
          changes: {
            creates: held.filter((c) => c.op !== "delete"),
            updates: [], moves: [],
            deletes: held.filter((c) => c.op === "delete"),
          },
          cursor: cursor.sync, hasMore: false, serverTime: now().toISOString(),
        };
        const healed = await applyPage(
          cfg.db, cfg.world, synthetic, now(), null, knownMailboxes, undefined, quarantineSink,
        );
        syncQuarantine();
        writeCursor(cfg.cursorPath, cursor);
        cfg.log?.("cloud_quarantine_retry", {
          count: held.length, applied: healed, failed: quarantine.size,
          reason: "held rows re-applied after the pull; rows whose holders have arrived land and " +
            "leave the quarantine",
        });
      }
      await backfillBodies();
      // AFTER the body pass, deliberately: `backfillBodies` is what resolves the walk and moves it
      // to `complete`, and the repair defers (without marking) while it is still walking — so
      // running it first would defer for ever on an install whose walk finishes in this same pull.
      await repairCapMarkers();
      await repairCapRefills();
      if (aborted) {
        cfg.log?.("cloud_pull_stopped", {
          count: applied,
          reason: "the mirror was asked to stop after the drain; nothing is stamped, because a " +
            "pass that did not finish is not a pass that finished",
        });
        return applied;
      }
       /* The two stamps the progress surface reads (see {@link stampSynced}) — on a mirrored install
          this process is the only writer, and without them the window's sync line cannot tell a
          first import from a settled mailbox. The body walk reaching its end is part of "drained":
          the mail list completes before its bodies, and a first import that claims finished while
          messages open blank claimed too early. It is also the fact {@link resolveBodiesWalk} reads
          back later. ON EVERY ACTIVE MIRRORED ROW, never a tombstone: the old single synthetic id is
          gone (stamping it updates no row and the line says "Syncing your mail" for ever), and a
          removed mailbox has no import to report finishing. */
      for (const row of await activeMirroredMailboxes()) {
        const stamps = await stampSynced(cfg.db, row.id, now(), cursor.bodies.phase === "complete");
        await firstSync.report(row.id, stamps, () => mirroredMessageCount(cfg.db, row.id), pullStartedAt);
      }
      // THE PULL'S LAST WORD — this mirror drained the hosted feed to its horizon at this
      // moment, on this process's own clock. Written at COMPLETION and nowhere earlier, exactly
      // as the engine writes LAST_DRAIN_AT_META: a pull that failed or was cut above leaves the
      // old stamp standing, so the next pull still reads as a stale resume and freshens again.
      // What `freshness()` reports and what the freshen compares are this one write.
      cursor.lastDrainAt = now().toISOString();
      try {
        bookedTimes = await readBookedTimes();
      } catch {
        // Best-effort: without the times the poll keeps its ladder, as it did before they were read.
        bookedTimes = [];
      }
      storeFaults = 0;
      storeFaultSince = null;
      writeCursor(cfg.cursorPath, cursor);
      // A completed pull is the definition of reachable: the local database keeps serving what it
      // holds either way, but the proxy needs to know it can forward a write again.
      reachable = true;
      cfg.log?.("cloud_pull_applied", { count: applied });
      return applied;
    } catch (err) {
      /* THE ONE REFUSAL THAT ENDS THE MIRROR. Not offline and not retryable: the account this
         copy belongs to has been deleted, so every later pull would ask about rows that are gone
         and every later apply would write for an account nobody has. Latched, said once, and the
         pull reports nothing applied rather than throwing — a throw here would arm the reconnect
         backoff, which is a schedule for an answer that will never change. */
      if (err instanceof CloudAccountErased) {
        accountErased = true;
        reachable = false;
        cfg.log?.("cloud_account_erased", {
          reason: "the hosted account has been deleted; nothing more is mirrored, and the engine " +
            "removes this computer's copy of that account's mail",
        });
        return 0;
      }
      // OFFLINE UNLESS CLOUD REFUSED. A 4xx Cloud answered with our API's error body (the account's
      // 402 included) leaves the mirror reachable, so the window's forwards meet it (the wall). No
      // answer, a server error, a 429, the hosting platform's own error page, an answer built here or
      // a store failure is offline: the proxy answers `503 offline_read_only` off this flag, and the
      // poll keeps retrying and flips it back on success.
      if (storeRefused(err) && !(stopped && abortedByStop(err)) && ++storeFaults >= STORE_FAULT_STREAK) {
        storeFaultSince ??= now().toISOString();
      }
      reachable = cloudRefused(err);
      throw err;
    }
  };

  /** One queued follow-up, at most — see {@link CloudMirror.kick}. */
  let kickQueued = false;

  /** Share one drain to serialize cursor writes. A held request reserves the poll at the deadline. */
  const pull = (willScheduleNextPoll = false): Promise<number | "deferred"> => {
    if (accountErased) return Promise.resolve(0);
    if (inflight !== null) return inflight;
    if (stopped) return Promise.resolve(0);
    const began = monotonicNow();
    if (quietUntil > began) {
      if (pollKind !== "deferred" || pollDueAt !== quietUntil) armPoll(quietUntil, "deferred");
      return Promise.resolve("deferred");
    }
    const resumesDeferredPoll = pollKind === "deferred";
    if (resumesDeferredPoll) {
      if (timer) clearTimeout(timer);
      timer = null;
      pollKind = null;
    }
    lastPullAt = began;
    inflight = runPull().then((applied) => {
      quietPulls = applied > 0 || lastPersonAt >= began ? 0 : quietPulls + 1;
      return applied;
    }).finally(() => {
      inflight = null;
      progressed();
      if (kickQueued) {
        kickQueued = false;
        kick();
      }
    });
    if (resumesDeferredPoll && !willScheduleNextPoll) continuePolling(inflight);
    return inflight;
  };

  const kick = (): void => {
    if (stopped || accountErased) return;
    if (inflight) {
      kickQueued = true;
      return;
    }
    void pull().catch(() => {
      // `runPull` updates reachability. The poll owns retries so wake traffic shares the backoff.
    });
  };

  /**
   * Resolves "yes" the moment `covered()` holds (checked at every page, list and settle),
   * "settled" when `work` settles first, "late" at `end`. Never awaits the work past the deadline.
   */
  const until = (covered: () => boolean, work: Promise<unknown>, end: number): Promise<"yes" | "settled" | "late"> =>
    new Promise((resolve) => {
      let done = false;
      const finish = (v: "yes" | "settled" | "late"): void => {
        if (done) return;
        done = true;
        waiters.delete(check);
        clearTimeout(timer);
        resolve(v);
      };
      const check = (): void => { if (covered()) finish("yes"); };
      waiters.add(check);
      const timer = setTimeout(() => finish("late"), Math.max(0, end - monotonicNow()));
      void work.then(() => finish(covered() ? "yes" : "settled"), () => finish(covered() ? "yes" : "settled"));
      check();
    });

  /**
   * THE ONE ECHO LOOP: ask (`ask` starts the work — a pull, a list), wait inside it, and stop at
   * the deadline or a hosted `Retry-After` that falls beyond it. A stopped mirror covers nothing.
   */
  const echo = async (covered: () => boolean, ask: () => Promise<unknown>, deadlineMs: number): Promise<boolean> => {
    const end = monotonicNow() + Math.max(0, deadlineMs);
    for (;;) {
      if (covered()) return true;
      if (aborted || accountErased) return false;
      if (quietUntil > monotonicNow()) {
        if (quietUntil >= end) return false;
        await until(() => false, new Promise((r) => setTimeout(r, quietUntil - monotonicNow())), end);
        continue;
      }
      const r = await until(covered, ask(), end);
      if (r === "yes") return true;
      if (r === "late" || monotonicNow() >= end) return false;
      // A pull that settled short of the target (offline, or it began before the write): once
      // more, after a breath, so a dead network is not asked in a hot loop.
      await until(covered, new Promise((w) => setTimeout(w, Math.min(50, end - monotonicNow()))), end);
    }
  };

  /* THE FOLLOW-UP CHAINS, keyed by route: a second cut on a route adds its need to the live chain.
     A hosted `Retry-After` is waited out, or ends the chain when it falls past the cap. Each end
     wakes the waits, so a local `/sync` held on a chain (`cloud-engine.ts`) never outlives it. */
  interface Need { covered: () => boolean; ask: () => Promise<unknown> }
  const chains = new Map<string, Need[]>();
  const stepsMs = cfg.followUpStepsMs ?? FOLLOW_UP_STEPS_MS;
  const capMs = cfg.followUpCapMs ?? FOLLOW_UP_CAP_MS;
  const nap = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  const runChain = async (needs: Need[], end: number): Promise<void> => {
    const done = (): boolean => needs.every((n) => n.covered());
    const over = (): boolean => aborted || accountErased || monotonicNow() >= end;
    for (const step of stepsMs) {
      if ((await until(done, nap(step), end)) === "yes" || over()) return;
      if (quietUntil > monotonicNow()) {
        if (quietUntil >= end) return;
        if ((await until(done, nap(quietUntil - monotonicNow()), end)) === "yes" || over()) return;
      }
      if ((await until(done, Promise.all(needs.filter((n) => !n.covered()).map((n) => n.ask())), end)) === "yes") return;
    }
  };
  /** The needs of writes answered before their echo, each until its chain ends. */
  const laterNeeds = new Set<Need>();
  const followUp = (key: string, need: Need, later: boolean): void => {
    if (aborted || accountErased) return;
    if (later) laterNeeds.add(need);
    const live = chains.get(key);
    if (live) { live.push(need); return; }
    const needs = [need];
    chains.set(key, needs);
    void runChain(needs, monotonicNow() + capMs).finally(() => {
      if (chains.get(key) === needs) chains.delete(key);
      for (const n of needs) laterNeeds.delete(n);
      progressed();
    });
  };
  const echoed = async (need: Need, deadlineMs: number, key: string | undefined, later = false): Promise<boolean> => {
    const ok = await echo(need.covered, need.ask, deadlineMs);
    if (!ok && key !== undefined) followUp(key, need, later);
    return ok;
  };
  const laterEchoed = (): boolean => aborted || [...laterNeeds].every((n) => n.covered());
  const awaitLaterEchoes = async (deadlineMs: number): Promise<boolean> =>
    laterEchoed() || (await until(laterEchoed, new Promise<never>(() => undefined), monotonicNow() + Math.max(0, deadlineMs))) === "yes";

  const awaitCloudSeq = (target: bigint, deadlineMs: number, key?: string, later = false): Promise<boolean> =>
    echoed({ covered: () => cloudSeq() >= target, ask: () => pull().catch(() => undefined) }, deadlineMs, key, later);

  const awaitFreshPull = (deadlineMs: number, need: { sync?: boolean; mailboxes?: boolean } = {}, key?: string, later = false): Promise<boolean> => {
    const from = asked;
    const sync = need.sync ?? true;
    const boxes = need.mailboxes ?? false;
    const covered = (): boolean => (!sync || horizonAsk > from) && (!boxes || boxesAsk > from);
    let listed: Promise<unknown> | null = null;
    return echoed({ covered, ask: () => {
      if (boxes && boxesAsk <= from && listed === null) listed = refreshMailboxes().catch(() => undefined).finally(() => { listed = null; });
      return sync ? pull().catch(() => undefined) : (listed ?? Promise.resolve());
    } }, deadlineMs, key, later);
  };

  const awaitFollowUp = (deadlineMs: number): Promise<boolean> => {
    if (chains.size === 0 || aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const wake = (): void => { waiters.delete(wake); clearTimeout(t); resolve(true); };
      const t = setTimeout(() => { waiters.delete(wake); resolve(false); }, Math.max(0, deadlineMs));
      waiters.add(wake);
    });
  };

  const localSeq = async (): Promise<bigint> => {
    const rows = await cfg.db.select({ next: accountSyncState.nextSeq }).from(accountSyncState)
      .where(eq(accountSyncState.accountId, cfg.world.accountId)).limit(1);
    return rows[0]?.next ?? 0n;
  };

  /* With a live wake stream the flip arrives as a frame of its own; without one, the booked times
     arm the poll (see {@link bookedTimes}). */
  const steadyPollMs = (): number => {
    if (cfg.pollIntervalMs !== undefined) return cfg.pollIntervalMs;
    const live = cfg.wakeLive?.();
    if (live === true) return DEFAULT_CLOUD_POLL_MS;
    return resurfaceWatch.delay(
      live === "waiting" ? 120_000 : idleLadder[Math.min(quietPulls, idleLadder.length - 1)]!,
      bookedTimes, now().getTime(), idleLadder[0]!,
    );
  };
  /**
   * Schedule the next pull. A SUCCESS resets the backoff and polls at the steady cadence; a FAILURE
   * retries on an exponential backoff bounded by {@link RECONNECT_MAX_MS}, so a dropped network or a
   * spent token reconnects promptly without hammering, except a refused account's, which asks again
   * every {@link WALLED_POLL_MS}. Either way the next drain RESUMES FROM THE CURSOR FILE — the last
   * committed page already wrote it — so no progress is re-fetched.
   */
  const scheduleAfter = (failed: boolean): void => {
    if (stopped || accountErased) return;
    const retryDelay = walled ? cfg.walledPollMs ?? WALLED_POLL_MS : backoffMs;
    backoffMs = failed && !walled ? Math.min(backoffMs * 2, RECONNECT_MAX_MS) : RECONNECT_BASE_MS;
    // Pull completion may already have reserved the deadline for a queued wake.
    if (pollKind === "deferred") return;
    const at = monotonicNow();
    const due = Math.max(at + (failed ? retryDelay : steadyPollMs()), quietUntil);
    armPoll(due, failed || quietUntil > at ? "retry" : "steady");
  };
  const continuePolling = (pulling: Promise<number | "deferred">): void => {
    void pulling.then((result) => {
      if (result !== "deferred") scheduleAfter(false);
    }).catch((err: unknown) => {
      // The local database keeps serving what it holds and the next pull resumes from the cursor.
      const fk = integrityLogFields(err);
      if (!(stopped && abortedByStop(err))) {
        cfg.log?.("cloud_pull_failed", { err, constraint: fk.constraint, table: fk.table, reason: "the pull did not complete; the mirror keeps serving what it holds and retries with backoff" });
      }
      scheduleAfter(true);
    });
  };
  const armPoll = (due: number, kind: PollKind): void => {
    if (timer) clearTimeout(timer);
    pollKind = kind;
    pollDueAt = due;
    const armed = setTimeout(() => {
      if (timer !== armed) return;
      timer = null;
      pollKind = null;
      continuePolling(pull());
    }, Math.max(0, Math.ceil(due - monotonicNow())));
    timer = armed;
    armed.unref?.();
  };

  return {
    pullOnce: async () => {
      const result = await pull();
      return result === "deferred" ? 0 : result;
    },
    bodyGapReads: () => gapReads,
    kick,
    personSeen: () => {
      if (stopped || accountErased) return;
      quietPulls = 0;
      lastPersonAt = monotonicNow();
      if (pollKind !== "steady" || lastPersonAt < quietUntil || cfg.pollIntervalMs !== undefined || cfg.wakeLive?.()) return;
      const due = Math.max(lastPersonAt, lastPullAt + idleLadder[0]!);
      if (due < pollDueAt) armPoll(due, "steady");
    },
    draining: () => inflight !== null,
    catchingUp,
    calendarReadFor: () => cursor.calendarSnapshotFor,
    online: () => reachable,
    markConnectivity: (v: boolean) => {
      reachable = v;
    },
    bootstrapping: () => cursor.bootstrapping || isBootstrapCursor(cursor.sync),
    askRulesRefresh: () => {
      if (stopped || aborted || accountErased) return false;
      if (!cursor.bootstrapping && !isBootstrapCursor(cursor.sync)) return false;
      const t = now().getTime();
      if (t - rulesRefreshAt < RULES_REFRESH_MIN_GAP_MS) return false;
      rulesRefreshAt = t;
      rulesRefreshOwed = true;
      // A pull in flight takes it at its next page; with none, the next pull's own rules pass does.
      if (!inflight) kick();
      return true;
    },
    accountErased: () => accountErased,
    cloudSeq,
    awaitCloudSeq,
    awaitFreshPull,
    awaitLaterEchoes,
    followUps: () => chains.size,
    awaitFollowUp,
    localSeq,
    // The live map, not a copy: the only caller reads it synchronously to decorate one response,
    // and the map is REPLACED rather than mutated on each counted refresh, so a reader can never
    // observe a half-built one.
    hostedCounts: () => hostedCounts,
    hostedImports: () => hostedImports,
    hostedGaps: () => hostedGaps,
    hostedNameOffers: () => hostedNameOffers,
    hostedSyncs: () => hostedSyncs,
    hostedFilings: () => hostedFilings,
    hostedFetching: () => (now().getTime() - fetchingReadAt > STALE_RESUME_MS ? NO_FETCHING : hostedFetching),
    // THE SHARED THREE-STATE DERIVATION — literally the function `OhmailEngine.freshness()`
    // calls, over this mirror's own stamp and this process's own clock. One derivation, three
    // renderers (the web ladder, the phone's wordmark line, the desktop window over
    // `GET /mirror/freshness`), so a label can never disagree with a freshen.
    freshness: () => mirrorFreshness(cursor.lastDrainAt, now()),
    storeFault: () => storeFaultSince,
    quarantined: () => ({
      count: quarantine.size + overflow.keys.size,
      retrying: quarantine.size,
      exact: overflow.floor === null,
      constraint: quarantine.values().next().value?.constraint ?? null,
    }),
    async start() {
      // The device counters are a separate read. A slow probe must not delay the first mail pull.
      const devicesAtStart = fetchCloud("/sync/snapshot?limit=1").then(async (res) => {
        if (!res.ok || stopped) return;
        const page: unknown = await res.json();
        if (!stopped) keepHostedDevicesAtStart(cfg.world.accountId, page);
      }).catch(() => { /* The ordinary pull reports hosted failures. */ });
      // A first pull that fails is a bad network or an expired token, not a launch failure: the
      // mirror serves what it holds and the poll retries (on backoff). Scheduling regardless is what
      // keeps a transient bootstrap failure from stopping the mirror forever.
      try {
        const result = await pull(true);
        if (result !== "deferred") scheduleAfter(false);
      } catch (err) {
        const fk = integrityLogFields(err);
        if (!(stopped && abortedByStop(err))) {
          cfg.log?.("cloud_pull_failed", { err, constraint: fk.constraint, table: fk.table, reason: "the first pull did not complete; the mirror serves what it holds and the poll retries with backoff" });
        }
        scheduleAfter(true);
      }
      await devicesAtStart;
    },
    async stop() {
      stopped = true;
      forgetHostedDevices(cfg.world.accountId);
      // Set BEFORE the await, or the walk this is waiting on never sees the ask and the wait is
      // the very hang it exists to prevent.
      aborted = true;
      if (timer) clearTimeout(timer);
      timer = null;
      pollKind = null;
      // No chain outlives the mirror, and a drain held on one is answered now.
      chains.clear();
      progressed();
      // A pull that fails on the way out is still a pull that has left, which is all a caller
      // closing the database needs to know.
      await inflight?.catch(() => undefined);
    },
  };
}
