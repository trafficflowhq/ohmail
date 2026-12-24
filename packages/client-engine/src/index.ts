/**
 * @ohmail/client-engine — the delta-first client spine (brief §4):
 *   MirrorStore  — IndexedDB (web) / in-memory (SSR, tests) local mirror
 *                  with the idempotent, seq-guarded apply;
 *   Adapters     — HttpAdapter (the real /sync + mutation protocol) behind
 *                  one interface; the sample world's adapter is test support, not here;
 *   OhmailEngine — bootstrap → drain → apply, optimistic mutation queue
 *                  (user-always-wins), wake-signal hook, local search.
 */

/**
 * THE DURABLE WRITE DOOR — the one place a browser jar is touched, for every root that has one.
 *
 * Also reachable as `@ohmail/client-engine/durable`, and a host with no engine (the admin
 * console, the landing bundle) must use that leaf: `durable.ts` imports nothing, so the leaf
 * costs one file where the barrel costs the whole engine.
 */
export * from "./durable.js";

/**
 * THE BOOKED-RESURFACE POLL — the shared drain policy's rule for arming a spaced-out poll at a
 * letter's booked time, so a surface with no wake stream shows the flip within a short step of it.
 * The phone's cadence reads it here; the desktop's mirror from `@trafficflow/core/drain-policy`.
 */
export {
  bookedResurfaceTimes, createResurfaceWatch, RESURFACE_FAST_POLLS_PER_HOUR, RESURFACE_WATCH_MS, resurfaceWatchDelay,
  type ResurfaceWatch,
} from "@trafficflow/core/drain-policy";

/**
 * ONE READING OF A MUTATION RESULT, for every completion sentence on every surface. Exported from
 * the barrel rather than as a leaf because both surfaces already compile it, and a reducer a
 * surface cannot import is a reducer a surface writes again.
 */
export { PRESS_THREW, pressVerdict, tallyVerdicts } from "./press-verdict.js";
export type { PressAnswer, PressTally, PressVerdict } from "./press-verdict.js";

/**
 * WHAT A REFRESH ANSWER SAYS — the phone's and the paired browser's one reading of `/auth/refresh`.
 * Barrel for `session-gate`'s reason: both hosts compile the engine and the module imports nothing.
 */
export {
  ACCOUNT_ERASED,
  CREDENTIAL_REFUSED,
  ERASED_ANSWER_HEADER,
  isCredentialRefusal,
  isDesktopApprovalConfirm,
  isSessionRefusal,
  readRefreshAnswer,
  REFRESH_MISSING,
  REFRESH_REUSE_CAUSE,
  REFRESH_REVOKED,
  SESSION_REFUSAL_CODES,
  type RefreshAnswer,
} from "./refresh-answer.js";

/** The two update answers and the header a client names itself in: one reading, one spelling, every host. */
export {
  CLIENT_TOO_OLD_CODE,
  CLIENT_TOO_OLD_STATUS,
  readUpdateAnswer,
  SERVER_UPDATING_CODE,
  SERVER_UPDATING_STATUS,
  updateAnswerOf,
  type UpdateAnswer,
} from "./update-answer.js";
export {
  CLIENT_HEADER,
  CLIENT_KINDS,
  CLIENT_RELEASE_UNSTATED,
  clientHeaders,
  clientHeaderValue,
  type ClientKind,
} from "./client-header.js";

/**
 * A DEAD SESSION STOPS ASKING, and heals on a schedule. Barrel rather than a leaf for
 * `press-verdict`'s reason: the two hosts that need it already compile the engine, and the
 * module imports nothing, so a host that only reads `SESSION_HEAL_BACKOFF_MS` pays one file.
 */
export {
  createSessionHeal,
  SESSION_ENDED_CODE,
  SESSION_HEAL_BACKOFF_MS,
  sessionEndedResponse,
  type SessionHeal,
  type SessionHealTimers,
} from "./session-gate.js";
/** A store read the session refused is asked again once it renews — one rule, browser and phone. */
export {
  createSessionReask,
  REASK_MAX,
  sessionRefused,
  storeRefused,
  wireFailed,
  type DrainDoor,
  type SessionReask,
  type SessionRenewalDoor,
  type StoreReadSource,
} from "./session-reask.js";
/** A file list the wire failed is asked again on a completed drain — one door, browser and phone. */
export { watchWireFailedLists } from "./attachment-reask.js";

/**
 * UNKNOWN IS NOT EMPTY — one reading of what a message list may say about itself, for the phone
 * (which has rendered every list through it since `surface.ts`) and the web (which enforced the
 * same rule by hand per view, and the Ohbox missed). Barrel and not a leaf for `press-verdict`'s
 * reason: both surfaces already compile this package, and a rule a surface cannot import is a
 * rule a surface writes again — differently.
 */
export { countWhen, listSurface, metaWhen, mirrorCountInput, saysEmpty, waitingSurfaceInput } from "./list-surface.js";
export { notifiedSenderName } from "./notified-sender.js";
// A held letter's identity column as a press reads it, under an `unverified` line too.
export { heldCheckOf } from "./held-check.js";
export { firstContactTime } from "./first-contact.js";
// Where the Ohbox's mail went: the visit mark, the filed counts and the last check.
export {
  CHECKED_FACTS_MAX_AGE_MS, FILED_PILES, FILED_SINCE_SCAN_MAX, OHBOX_VISIT_ID, filedSinceVisit, lastCheckedAt,
  mailboxCheckedAt, ohboxVisitMark,
} from "./ohbox-where.js";
export type { CheckedRow, FiledPile, FiledSince, OhboxVisitMeta } from "./ohbox-where.js";
export { actionOriginOf, isLifted, withSettledLifts, type ActionOrigin } from "./needs-action.js";
export type { ListSurface, ListSurfaceInput, MirrorCountFacts, WaitingSurfaceFacts, WaitingWhy } from "./list-surface.js";

/**
 * The nameless-attachment naming pair, re-exported from core so every client names a
 * nameless calendar part the same way (`toAttachmentItem` here already does; the mobile
 * app's fixture tiles need the same rule and reach core only through this package).
 */
export { CALENDAR_FALLBACK_FILENAME, isCalendarMime } from "@trafficflow/core/ics";

/**
 * The event card's facts and words, from core's browser-safe leaf: the events a message carries,
 * once each, and the formatters both readers draw them with. The phone reaches core only here.
 */
export { calendarEventsOf, withoutCalendarBodies } from "./calendar-events.js";
export { askPlaces, type PlaceSuggestOutcome, type PlaceSuggestTransport } from "./place-suggest.js";
export {
  distinctCalendarEvents, formatIcsWhen, icsDateGlyph, icsKicker, icsPeople, icsRecurrence, icsWeekdayName, parseIcsEvent,
  type DistinctCalendarEvent, type IcsEventPreview, type IcsFormatOptions, type IcsKickerKey, type IcsRecurrenceSaying,
  type IcsTime, type IcsWeekday,
} from "@trafficflow/core/ics";

/** The Outlook Web App invitation stub, read from body text: both readers, the phone and the web, ask core. */
export { owaInvitationStub, owaStubDrawn, type OwaInvitationStub } from "@trafficflow/core/ics";

/**
 * WHICH OF A SENDER'S MAIL A SCREENING PRESS MAY MOVE ITSELF — re-exported from core so the two
 * client planners (the webapp shell's `sender-screening.ts`, the phone's `live.ts`) ask ONE
 * question and the fifty they move stay a subset of what the worker's pass would move. Here
 * because this package is the one both of them compile; the phone reaches core only through it.
 */
export {
  retroPassWouldMove, retroWalkWouldMove, refileWouldMove, REFILE_UNDO_WINDOW_MS, REFILE_HOLD_MS, type RetroCandidateRow,
} from "@trafficflow/core/destinations";

/**
 * WHETHER SOMEBODY STILL ORGANIZES A MAILBOX — a named holder whose lease has not lapsed. The
 * reader refusal's one decider, re-exported from core so the phone's claim card asks what the
 * server's refusal and the web's panes ask; the phone reaches core only through this package.
 */
export {
  gateKept, holderIsLive, nothingOrganizesWhy, organizerSituation, standingOf,
  type NothingOrganizesWhy, type OrganizerSituation, type OrganizerSituationFacts, type StandingSituation,
} from "@trafficflow/core/reader-refusal";
/* The shared-provider list and the one rule-door question, for the phone, which links no core:
   a domain there is never offered as a scope, the server refusing it the same way. */
export { isSharedProviderDomain, sharedProviderAllowRefusal } from "@trafficflow/core/rule-order";
export { OHBOX_UNSCREENED_MESSAGES_MAX } from "@trafficflow/core/rule-order";
/* The gate's one question about a stored verdict, for the phone: a letter its provider failed. */
export { authScreens } from "@trafficflow/core/sender-headers";

/**
 * THE PAIRING LINK'S SHAPE — composed by the desktop's Devices pane, parsed by the phone. Here
 * because this is the one package both of those already compile, and a composer and a parser
 * that disagree is a QR code that cannot be scanned with nothing on either machine to look at.
 * See `pair-link.ts` for the fragment's form and why the key fingerprint rides in it.
 */
export {
  PAIR_PIN_VERSION,
  isPairPin,
  originNeedsPin,
  pairLink,
  parsePairLink,
  shortPin,
  type PairLink,
} from "./pair-link.js";

/** THE ONE MAILTO PARSER — the phone's composer reads a link with it, as the desktop does. */
export { emptyDraft as emptyMailtoDraft, isMailto, parseMailto, type MailtoDraft } from "./mailto.js";

/** THE DRAFT CEILING — the phone says it before the wire, as the web does. */
export { DRAFT_BODY_MAX_BYTES, draftOverCeiling } from "./draft-ceiling.js";

/**
 * The folder-name validator, re-exported from core's browser-safe leaf (the `/ics` rule above):
 * the honest sentence BEFORE the wire is the SERVER's own rules, and every client that offers
 * the stage-2 folder verbs needs them — the webapp reaches core directly, the mobile app
 * reaches core only through this package. `canonicalDestination` is the News pile's alias, for
 * the phone's readers that compare a folder with a rule's place.
 */
export {
  FOLDER_PATH_MAX,
  RESERVED_FOLDER_LEAF,
  canonicalDestination,
  folderNameError,
  type FolderNameError,
} from "@trafficflow/core/folder-name";

/**
 * The outgoing message's signature block — state model + serialization, shared by every
 * compose surface on every client (the webapp shell re-exports it; the mobile sheet imports
 * it through its live seam). See `signature.ts` for the whole contract.
 */
export {
  SIG_FOLLOWING,
  effectiveSignature,
  effectiveSignatureHtml,
  signatureHtml,
  withSignature,
  withoutSignature,
  type SignatureState,
} from "./signature.js";

// THE NOTIFICATION GATE. Every surface that can draw a notice decides here and nowhere else,
// which is what makes "fully off" a property of the tree rather than of three emitters that
// each have to remember the master switch. Pure: no platform, no catalogue, no sentence.
export {
  DEFAULT_CHANNELS,
  channelsAreLive,
  decideNotices,
  mayDrawKind,
  mayPost,
  type NoticePermission,
  type NotificationChannels,
} from "./notifications.js";

// THE NOTICES' SEAM: the kinds and what each may say, the device's choices, what a surface hands
// in to draw them, and what the page leaves the phone's native side.
export {
  CALENDAR_NOTICE_KINDS, MAIL_NOTICE_KINDS, NOTICE_ACTS, NOTICE_COUNT_MAX, NOTICE_KINDS, NOTICE_KIND_FACTS,
  NOTICE_LEAD_MAX_MIN, NOTICE_NAMES_EVENT, noticeCount, noticeKindsOf,
  type CalendarNotice, type CalendarNoticeKind, type Clock, type EventLabel, type MailNotice, type MailNoticeKind,
  type Notice, type NoticeAct, type NoticeDate, type NoticeDevice, type NoticeKind, type NoticeKindFacts,
  type NoticeStart, type NoticeSurface,
} from "./notices/kinds.js";
export {
  LOCKED_LABEL, NOTICE_TEXT_MAX, cleanNoticeText, cleanWidgetLine, eventLabel, noticeTitleOf, type NoticeTitle,
} from "./notices/label.js";
export {
  SUMMARY_AT_START, calendarChoicesOf, mailChoicesOf, noticeChoicesOf, noticeStartsOn,
  type CalendarNoticeChoices, type MailNoticeChoices, type NoticeChoices, type NoticeWhere,
} from "./notices/choices.js";
export {
  AHEAD_DAYS, AHEAD_ID_MAX, AHEAD_LATE_MS, AHEAD_MAX, type AheadSet, type NoticeAhead, type NoticeEmitter, type CalendarSummaryDetails, type MailNoticeDetails, type NoticeTaken,
} from "./notices/emitter.js";
export type { CalendarLook, CalendarSample, CalendarStanding, NoticeDevices, NoticeGate, NoticeSample, SendStanding } from "./notices/gate.js";
export { TOLD_DEVICES_PREFIX, devicesOf, noticeSampleOf } from "./notices/sample.js";
export {
  aheadAlert, aheadSet, alertNotice, answeredNotice, cancelledNotice, dueNotice, foundNotice, invitationNotice,
  movedNotice, summaryNotice,
  type AheadWhen, type NoticedEvent,
} from "./notices/make.js";
export { readAhead, readAheadSet, readCalendarSnapshot, readLabel } from "./notices/closed.js";
export { leadWords, type LeadWords } from "./notices/lead.js";
export {
  NOTICE_PRESSES, NOTICE_PRESS_WRITES, decidePress, pressWrites, type NoticePress, type NoticePressAnswer, type PressedOn,
} from "./notices/press.js";
export {
  AlertBook, eventRings, mayRing, ringingLeads, type RingAsk, type RungCalendar, type RungEvent,
} from "./notices/ring.js";
export { noticeFields, type NoticeFacts, type NoticeFields, type NoticeWording } from "./notices/fields.js";
export {
  CALENDAR_SNAPSHOT_FILE, CALENDAR_SNAPSHOT_VERSION, SNAPSHOT_DAYS, SNAPSHOT_DAY_EVENTS_MAX,
  SNAPSHOT_WEEK_RADIUS, SNAPSHOT_WEEK_MARKS_PER_DAY,
  type CalendarSnapshot, type SnapshotDay, type SnapshotEvent, type SnapshotMonth, type SnapshotSummary, type SummaryEvent,
} from "./notices/snapshot.js";

// Wire vocabulary + errors.
export {
  CursorExpiredError,
  SnapshotCursorRefusedError,
  MutationRejectedError,
  SyncAbortedError,
  UnsupportedMutationError,
  FOLDER_OF_VIEW,
  VIEW_OF_FOLDER,
  folderLeaf,
  isCalendarQueueType, isProtectedMessage,
  encodeSeqCursor,
  decodeSeqCursor,
  // The runtime list of the wire's mutation kinds — what lets the verb-parity harness enumerate
  // every user verb and refuse a new one until its parity is proven (see types.ts).
  MUTATION_KINDS,
  // The closed set behind `MessageBody.withheld` — exported because the surface owes each
  // member its own sentence (the reading pane's per-marker copy), and a surface that cannot
  // name the type re-derives it as string literals that drift.
  type MirrorEntityType,
  HELD_RELEASE_TYPE,
  ASKED_HELD_TYPE,
  RETIRED_DECIDED_TYPE,
  UNSCREENED_TYPE,
  SCREENER_WAITING_TYPE,
  SCREENER_WAITING_PAGE_ID,
  MAILBOX_PROFILE_TYPE,
  type SyncChange,
  SYNC_ENTITY_TYPES,
  NAMED_FEED_KINDS,
  type SyncResponse,
  type TriageState,
  FEED_SINCE_ID,
  waterlineIdOf,
} from "./types.js";

// Consent, the dormancy cutline, and History — presentation by who wrote, not by where it sits.
export {
  DEFAULT_DORMANCY_DAYS,
  consentIndex,
  consentPartition,
  cutlineFor,
  cutlineOfMailbox,
  decidedDestination,
  historyView,
  mailboxProfiles,
  messagePlacement,
  physicalFolderOf,
  presentationReader,
  readScreeningByMailbox,
  screeningDegrade,
  senderActivity,
  widestWindowOf,
  type BodyTextReader,
  type ConsentCounts,
  type ConsentIndex,
  type ConsentOptions,
  type ConsentPartition,
  type MailboxScreening,
  type ScreeningSource,
  type MessagePlacement,
  type SenderActivity,
} from "./consent-cutline.js";

// The screening sheet's rule twins: the winner a press is read against, and what it writes.
export {
  pressOverTwins,
  pressLadder,
  pressedAddressWrites,
  ownRuleAddresses,
  ruleTwins,
  twinWinner,
  oneRowPerKey,
  ruleKeyOf,
  heldRuleId,
  heldRuleKey,
  type TwinPress,
  type TwinPressState,
} from "./rule-twins.js";

// The Content Door's on-demand arm — the one session-body pattern (mechanics + the stored-body
// wire vocabulary) every surface binds instead of re-deriving; see the module header.
export {
  createSessionBodyDoor, narrowOlderBody, olderBodyVia,
  type OlderBodyOutcome, type OlderBodyWire,
  type SessionBodyDoor, type SessionBodyDoorOptions, type SessionBodyHeld,
} from "./session-body.js";

// Apply core (the convergence oracle) + stores.
export { applyToRecords, flattenResponse, maxSeqOf, recordKey, type MirrorRecord } from "./apply.js";
export {
  BaseMirrorStore, MemoryMirrorStore, MirrorGenerationChanged, OUTBOX_PROTOCOL, carriedOutboxMarks, decideOutboxRow, isOutboxKey,
  type EntityReader, type MirrorStore, type OutboxNotice, type OutboxNotices, type OutboxRowAct, type OutboxRowVerdict,
} from "./store.js";
export {
  IndexedDbMirrorStore, prepareCalendarCopies,
  LEGACY_MIRROR_DB,
  MIRROR_DB_PREFIX,
  clearAllMirrors,
  detachedSendMayWait,
  holdsMirrorOf,
  mirrorDbName,
  purgeLegacyMirror,
  type IndexedDbMirrorStoreOptions,
} from "./idb.js";
export { OutboxNoticeBus, outboxNoticeChannel, type NoticeChannel } from "./outbox-notices.js";
// The React Native arm of the mirror: same layout and ownership discipline as idb.ts, over an
// INJECTED SQL executor (expo-sqlite in the app, node:sqlite in tests) — no Node built-in, no
// browser global, so the module is inert everywhere the executor is not injected.
export {
  SqlMirrorStore,
  type SqlExecutor,
  type SqlMirrorStoreOptions,
  type SqlRow,
  type SqlStatement,
  type SqlValue,
} from "./sql-store.js";

// An instant as a wall clock in the reader's zone, and back. The one place that arithmetic lives —
// `selectors.ts` bands stamps with it and `apps/webapp/app/shell/format.ts` mints its resurface
// horizons with it, rather than each keeping a copy that drifts on a DST edge.
export {
  composeZonedWallClock,
  platformZone,
  firstDayOffset,
  morningDayOffset,
  SMALL_HOURS_END,
  zonedDayNumber,
  zonedFields,
  zonedInstant,
  zonedWeekday,
  type WallClockVerdict,
  type ZonedComposition,
  type ZonedFields,
  type ZonedWallClock,
} from "./zone.js";

// EVERY TIME OF DAY IN THE PRODUCT. The bands, the clock, and the reason the clock is not
// `Intl`-formatted are in `stamp.ts`; `messageDisplayTime` keeps its name through `selectors.ts`.
export {
  appointmentStamp,
  clock,
  dateClock,
  dateLocale,
  dateStamp,
  dateTimeStamp,
  fullDateTime,
  longDateStamp,
  messageStamp,
  shortCivilDateStamp,
  shownDateOf,
  weekdayClock,
  weekdayDateClock,
} from "./stamp.js";

// Selectors.
export { awaitsAnyReplyCopy, awaitsReplyCopy, continuedReply } from "./reply-reader.js";
export {
  bodyOf,
  isOwnSent,
  isOwnOutbound,
  isItipAcknowledgement,
  isResurfaced,
  messageIdKey,
  messageDisplayTime,
  // The shared whole-mirror date order — one sort per (reader, version), which every
  // whole-mirror selector filters from. Exported for the cache-identity guard.
  messagesByDateDesc,
  messagesIn,
  ohboxView,
  // Read state AS DRAWN — resurface presents unread, derived from the pin and never stamped
  // (owner ruling 2026-08-31). Exported because every surface draws rows: the shell's views,
  // the phone's `toMail` projection, and the convergence guard that asserts the two agree.
  presentsUnread,
  // The pile derivation, exported so a guard can assert DISJOINTNESS over it directly rather
  // than inferring it from two lists that happen to agree on one fixture — see
  // `pileOfState`, which both `triagePiles` and `parkedMessageIds` read.
  parkedMessageIds,
  pileOfState,
  // ONE ROW PER CONVERSATION under Resurfaced, derived from the per-message pin already on the
  // wire — additive beside `ohboxView.resurfaced`, which stays per message. Exported because both
  // the web app and the phone render the same rows from it.
  isFromSomeone,
  newestFromSomeone,
  resurfacedFocus,
  resurfacedThreads,
  // ONE ROW PER CONVERSATION across every Ohbox section — the key both folds and the census read.
  conversationKeyOf,
  searchConversationKeyOf,
  // The instant a row dates a message by (`Date:` else arrival) — exported so the surfaces order
  // and open by the rule the selector sorts by, rather than each re-spelling it.
  arrivalMs,
  winningStates,
  // The park fact's one carrier, stamped onto every message the mirror hands out. `read()`
  // applies it; exported so a guard can drive the projection directly and so an embedder
  // wrapping its own reader can keep it.
  oneSourceReader,
  feedPartition,
  readsPartition,
  receiptsByDay,
  // ACTION, its own place: the list per letter, its one count, and what the other places leave out.
  actionView,
  actionIds,
  isInAction,
  placeViewOf,
  type ActionView,
  type ReceiptsWords,
  draftsList,
  // Whether a draft row carries its text at all — see {@link EngineDraft.body}. Exported so the
  // compose surfaces and autosave read the shipped rule rather than each testing for null.
  draftBodyKnown,
  scheduledSendsList,
  // The drafts a mailbox removal keeps and names.
  unsentDraftsOf,
  HELD_SEND_RECHECK_MS, SENDING_STALE_AFTER_MS,
  rulesList,
  rulesAsRun,
  storedRuleDestination,
  heldReleaseDismissedOf,
  heldReleaseFingerprintOf,
  heldReleaseGroups,
  heldReleaseTotalOf,
  unscreenedGroups,
  unscreenedTotalOf,
  unscreenedTotalIsFloor,
  unscreenedStillReading,
  screenerAdviceAi,
  mirrorSuggestionIdOf,
  screenerSegments,
  failedAtGateOf,
  screenerRowsOfStore,
  screenerWaitingOf,
  screenerWaitingNames,
  senderKey,
  sendingMailboxId,
  triagePiles,
  pileRowIdsOf,
  FOLDED_PILES,
  tagsCrossView,
  threadOf,
  // ONE ANSWERED CHECK, asked by the pass's model and the card's count alike (it walks a thread).
  weAnswered,
  isForwardedByUs,
  threadParticipants,
  threadParticipantsIndex,
  // HOW LONG A CONVERSATION IS, once — the server's length where the mirror holds the thread row.
  // Exported because both surfaces put that number on a row: the web app through
  // `resurfacedThreads`, the phone through its own projection.
  conversationSize,
  heldUnpinned,
  threadSizeIndex,
  threadMarksIndex,
  placedThreadMembers,
  threadMarkOf,
  type ThreadMark,
  threadSubject,
  THREAD_PARTICIPANTS_MAX,
  // A verdict's husk moved out of the spam pile, and how long "loading" may stand over it.
  isJunkHuskLeaving,
  JUNK_REFILL_BOUND_MS,
  type OhboxView,
  type ResurfacedThreadRow,
  type ThreadSize,
  type FeedPartition,
  type ReceiptsDayGroup,
  type ScreenerSegments,
  type TagGroup,
  type TriagePileEntry,
  type TriagePiles,
} from "./selectors.js";

// The Ohbox as ROWS, one per conversation across its sections — the fold every surface draws.
export {
  foldOhboxRows,
  pileSubjectIds,
  doneSubjectIds,
  landsOnFiledIn,
  pinsSpentBy,
  ohboxRows,
  ohboxUnreadIds,
  ownFaceOfRow,
  rowDoneIds,
  rowOpenTarget,
  triageSubjectIds,
  type OhboxRow,
  type OhboxRowLists,
  type OhboxRowSection,
} from "./ohbox-rows.js";

// The address book — every correspondent the mirror knows, for the compose field.
export {
  addressBook,
  searchSenderBook,
  formatRecipient,
  isRobotAddress,
  matchAddresses,
  rankOf,
  type AddressBookEntry,
} from "./address-book.js";

// Search.
/** The stores' inside-a-word rule, re-exported so the phone says its reach with the same function. */
export { substringOpen } from "@trafficflow/core/search-rank";
export {
  addressMatchKey,
  SearchIndex,
  type AddressCounts,
  type AddressDirection,
  type AddressResult,
  type LocalSearchResult,
  type SearchDelta,
  type SearchFacets,
  type SearchHit,
  type SearchMatch,
} from "./search.js";

// Mutation semantics (shared optimistic/demo source of truth).
export {
  decideFolder,
  forwardSubject,
  hasSendRecipients,
  // Where a move may put a letter of a mailbox: the six, or a person's folder this mirror lists with no command on it.
  movableInto,
  mutationEffects,
  replySubject,
  sentOverlayMessage,
  walkOwed,
  type EffectContext,
  type MutationEffect,
} from "./mutations.js";

// Forward is always offered; the press asks once on `no_forward` and fetches an off-mirror body.
export { forwardOffered, forwardPress, type ForwardAsk, type ForwardPress } from "./forward-offer.js";

// Undo semantics — every verb's undo class, and the wire's own reversal for the "inverse" kinds.
export { feedLineUndo, inverseMutations, inverseOfPress, undoInOrder, UNDO_CLASS, type UndoClass, type UndoSubject } from "./undo.js";
// One chunk size for a read pressed over a set and for its Undo (the route caps a PATCH at 200 ids).
export { MARK_SEEN_CHUNK, chunkMarkSeen, narrowRead } from "./mark-seen-chunk.js";
// The thread-read rule both readers share: when a message in an entered conversation turns read.
export {
  EVIDENCE_WINDOW_MS, THREAD_READ_FADE_MS, THREAD_READ_HOLD_MS, THREAD_TOP_LINES, THREAD_UNREAD_BACK_MS, createThreadRead,
  type LineBox, type ThreadPanel, type ThreadRead, type ThreadView,
} from "./reader-seen-rules.js";
// The thread's squares: which one is current while the reader scrolls, and where a press lands.
export { WALK_LINE, threadWalk, type Walk, type WalkGeometry, type WalkPin } from "./thread-walk.js";

// The routing verbs' delayed commit — the half of a screening plan the wire cannot reverse.
export {
  armRoutingIntent,
  decideIntentsKey,
  disarmRoutingIntent,
  isDecideIntent,
  isReleaseIntent,
  isRoutingIntent,
  isScreenIntent,
  releaseIntentsKey,
  ROUTING_INTENT_IDS_MAX,
  ROUTING_INTENT_TTL_MS,
  ROUTING_INTENTS_MAX,
  ROUTING_INTENTS_PREFIX,
  routingIntentsKey,
  routingSubject,
  SCREEN_SHOWN_MAX,
  screenIntentsKey,
  takeRoutingIntents,
  type AnyRoutingIntent,
  type DecideIntent,
  type JarIntent,
  type ReleaseIntent,
  type RoutingIntent,
  type ScreenIntent,
} from "./routing-intents.js";
export {
  createRoutingWindow,
  type RoutingOpen,
  type RoutingWindow,
  type RoutingWindowDeps,
  type TabWindows,
} from "./routing-window.js";
// Where a surface with no `localStorage` keeps that window's journal: a client-local mirror row.
export {
  COMPOSE_FILE_TYPE, COMPOSE_LETTER_TYPE, INLINE_DRAFT_WRITE_TYPE, ROUTING_JOURNAL_TYPE,
  isPendingOutboxSend, isSendSaveRefusal,
} from "./types.js";
// The held press's presentation — a row shown where it was filed while its rule waits.
export { presentAt } from "./present-at.js";
export {
  LANDING_HOLD_MS, createLandingHold,
  type LandingHold, type LandingHoldEntry, type LandingHoldRow, type LandingPlaces, type LandingSettle,
} from "./landing-hold.js";

// Send + Done — the composer's second send action, as one rule every surface reads: whether it
// is offered at all, what the release is, and that it runs only after an accepted send.
export {
  applySendAndDone,
  asSendAndDoneIntent,
  intentOf,
  releasePlanAt,
  sendAndDone,
  sendAndDonePlanFor,
  type OhboxSection,
  type SendAndDoneOutcome,
  type SendAndDonePlan,
  type SendAndDoneRelease,
} from "./send-and-done.js";

// Adapters.
export type { DraftFilesDoor } from "./draft-files-door.js";
export { bytesOfBase64, DRAFT_FILES_NONE, DraftFilesUp, type PickedFile, type PickedState } from "./draft-files-up.js";
export type {
  CreatedDraftRow, EngineAdapter, ReadIntent, SyncParams,
  WithdrawSendAnswer, ScheduleFilesAnswer,
  FetchingStanding, PullRing,
} from "./adapters/adapter.js";
export {
  HttpAdapter,
  // The deadline a body fetch runs under. Exported so a SURFACE that says "still coming" can
  // bound that sentence by the engine's own number instead of guessing one: a spinner is only
  // honest for as long as a request can still be in the air, and this is how long that is.
  BODY_FETCH_TIMEOUT_MS,
  // The drain's two read deadlines, which the browser's adapter opts into (`syncDeadlines`).
  SYNC_ANSWER_TIMEOUT_MS,
  SYNC_BODY_TIMEOUT_MS,
  // The client↔server view vocabularies and the single table that joins them. Exported so the
  // translation can be checked against the server's own list rather than only through a request.
  SERVER_VIEW_OF,
  // The ceiling the INLINE send transport can carry. Exported because the compose form needs the
  // same number for a different job — it states a promise, this decides a transport — and the
  // parity suite pins both to the send service's constant.
  SEND_INLINE_MAX_TOTAL_BYTES,
  // The save refusals a resumed send treats as the edit's own (`drafts-sent-words-frozen.test.ts` proves each).
  EDIT_OWN_REFUSALS,
  FORWARD_PARTS_HELLO_MS,
  type FetchLike,
  type HttpAdapterOptions,
  type ServerMessageView,
} from "./adapters/http-adapter.js";
// The calendar's connect door as a setup reaches it: the six calls (the adapter is one), and the
// ways an answer names as this build knows them.
export { CALENDAR_WAYS, calendarWaysOf, type CalendarConnectTransport, type CalendarSetupAdapter, type CalendarSetupTransport } from "./calendar-connect.js";
export type { WireCall } from "./adapters/route-path.js";

// The retrying read transport: one wrapper over the client's idempotent GETs, shared by the
// adapter and by the desktop window's roster polls. Exported so a caller wraps the shipped rule
// rather than writing a second backoff, and so a guard reads the shipped attempt bound.
export {
  RETRYING_READ_ATTEMPTS,
  retryAfterMsOf,
  retryingRead,
} from "./adapters/retrying-read.js";

// What a window says about its own failed pull — the closed record the desktop carries to the
// local engine's log, and the classifier that builds it from a drain's rejection.
export {
  WINDOW_SYNC_FAILURE_REASONS,
  classifyWindowSyncFailure,
  type WindowSyncFailure,
  type WindowSyncFailureReason,
} from "./window-sync-failure.js";
// A Search's timings as the window measured them, for the same door (`window_search_phases`).
export { SEARCH_PHASE_VERDICTS, type SearchPhaseVerdict, type WindowSearchPhases } from "./search-phases.js";

// The engine.
export {
  OhmailEngine,
  // The id-list cap the batch body read is split on. Exported for the same reason
  // `RENDERED_PINS` is: a guard that hand-copies a policy number goes green against a shipped
  // value it has never seen.
  BODIES_IDS_MAX,
  // How many on-screen messages the windowed prune holds. Exported so the guard reads the
  // shipped number rather than a hand-copied one — see `RENDERED_PINS` in engine.ts.
  RENDERED_PINS,
  // The stale-resume seam: the staleness threshold and the meta key the drain stamps. Exported
  // for the same reason the two above are — the guards must read the shipped values, not copies.
  STALE_RESUME_MS,
  BACKLOG_PAGE_LIMIT,
  LAST_DRAIN_AT_META,
  RECEIVED_MESSAGES_META,
  SENT_FOLDERS_META,
  SNAPSHOT_PREFIX_SEQ_META,
  STORE_POLICY_GENERATION,
  STORE_POLICY_GENERATION_META,
  WINDOW_REFILL_OWED_META,
  // The Freshness Contract's three states and the engine's one derivation of them — surfaces
  // render `engine.freshness()`, never a re-derivation from meta (INSTANT-ARCH §6.6).
  type FreshnessState,
  type MirrorFreshness,
  // The durable outbox's client-local record type. Exported so the kill-restart guards (and
  // any storage tooling) read the shipped name rather than a hand-copied string.
  OUTBOX_TYPE,
  // Where a verb goes once the client gives up on it — a separate collection rather than a flag,
  // so the replay set stays correct by construction. The surfaces that render the "could not be
  // saved" list read this name, and so do the guards.
  OUTBOX_ABANDONED_TYPE,
  OUTBOX_ENTRY_VERSION,
  // The supersession target rule. Exported so its table can be pinned directly rather than
  // inferred from end-to-end behaviour, which fixture shapes make an unreliable way to reach it.
  targetOf,
  type AbandonedMutation,
  // A verb waiting on the queue as the strip lists it — `OhmailEngine.queuedDiscards`.
  type QueuedChange,
  OUTBOX_ATTENTION_DELAY_MS, quietOutboxChange,
  // A send that waits to go, as Drafts lists it — `OhmailEngine.waitingSends`.
  type WaitingSend,
  NO_WAITING,
  // The boot replay's per-attempt deadline and the unkeyed-create replay horizon — exported so
  // the guards read the shipped numbers, not copies.
  OUTBOX_MUTATE_DEADLINE_MS, OUTBOX_REPLAY_DEADLINE_MS,
  OUTBOX_UNKEYED_CREATE_TTL_MS,
  // How long after its press a send left inside its undo window still goes by itself.
  SEND_ASKS_AFTER_MS,
  // How long one hung write may hold the outbox, how old it must be before a Try again ends its
  // wait, and the drain's belt for a door with no bound.
  OUTBOX_HOLD_CEILING_MS,
  OUTBOX_TRY_AGAIN_ENDS_HOLD_MS,
  DRAIN_REQUEST_CEILING_MS,
  // The give-up ceiling and its backoff, same reasoning: a guard that hard-codes 8 is asserting
  // against its own copy of the rule rather than against the shipped one.
  OUTBOX_MAX_SERVER_FAILURES,
  OUTBOX_UNREACHABLE_CEILING_MS,
  OUTBOX_BACKOFF_BASE_MS,
  OUTBOX_BACKOFF_CAP_MS,
  // How many backlog pages share one publish while a drain is catching up. Exported so the
  // guards read the shipped number rather than a copy of it.
  BACKLOG_PUBLISH_PAGES,
  // How long a refused snapshot cursor holds off the next re-snapshot, first and at most.
  SNAPSHOT_REFUSAL_HOLD_BASE_MS,
  SNAPSHOT_REFUSAL_HOLD_CAP_MS,
  // The eager recent-window hydration bounds. Exported so the guards read the shipped numbers.
  EAGER_BODIES_MAX,
  EAGER_BODIES_SLICE,
  // The ceiling on hydrated bodies held at once, for the same reason: a guard that hand-copies it
  // goes green against a shipped value it has never seen.
  BODY_CACHE_MAX,
  // The body limiter's width and how long a failed body stands before a surface re-asks it.
  // Exported so the Screener's held preview and the guards read the shipped numbers.
  MAX_CONCURRENT_BODIES,
  FAILED_BODY_HOLD_MS,
  // How long an optimistic Sent copy (and its seeded attachment list) stands before the TTL
  // sweep. Exported so the seed-lifecycle guards read the shipped number, not a copy.
  OPTIMISTIC_SENT_TTL_MS,
  // A forward copy's inherited-parts ceiling — the send service's own bound, mirrored. Exported
  // for the same reason.
  SENT_FORWARD_MAX_PARTS,
  // How long a request may wait on the organizer before the surface says so out loud. Exported
  // so the sentence's guard reads the shipped bound rather than a copy of it.
  ORGANIZER_REQUEST_SLOW_MS,
  type EngineLocks,
  type EngineOptions,
  type MutationResult,
  type MutationStatus,
  type OrganizerRequestView,
  // A rule verb waiting on this client's queue, for the rules surface.
  type QueuedRuleWrite,
  type AppliedRuleRequest,
  type UnsettledRulePress,
  type WaitingOnOrganizerView,
  // Cancel's vocabulary: what a withdrawal found, and the refusal code a withdrawn verb settles
  // with — a surface reads the code to say nothing rather than "it failed".
  type WithdrawOutcome,
  OUTBOX_WITHDRAWN_CODE,
  // Which queued or wire entry a new send press may join — both surfaces' lookups.
  joinableStandingSend,
  PRESS_AGE_KINDS,
  STALE_PRESS_CODE,
  // The two structural capabilities an adapter WRAPPER has to forward by hand. Exported so a
  // wrapper can name the types rather than re-derive them — see `SnapshotCapableAdapter` and
  // `ListMessagesCapableAdapter` in engine.ts.
  type ListOlderFn,
  type ListOlderOutcome,
  type StoreCoverage,
  type FetchMessageOutcome,
  type MessageByIdFn,
  type ListOlderWire,
  // The Trash pair — two more structural capabilities a wrapper forwards by hand, for the same
  // reason and with the same risk. See `ListTrashCapableAdapter` / `RestoreFromTrashCapableAdapter`.
  type ListTrashFn,
  type ListTrashOutcome,
  type ListTrashWire,
  type RestoreFromTrashFn,
  type RestoreFromTrashWire,
  type RestoreOutcome,
  type TrashRowWire,
  type FetchBodiesFn,
  type ServerSearchOutcome,
  type ServerEstimateOutcome,
  type ServerSearchPart,
  errorClassOf,
  SERVER_ADDRESS_DIRECTIONS,
  SERVER_ADDRESS_DIRECTIONS_SERVED,
  type ServerAddressDirection,
  type ServerAddressOpts,
  type ServerAddressOutcome,
  type ServerAddressSearchFn,
  type ServerAddressWire,
  SERVER_SEARCH_SORTS,
  type ServerSearchSort,
  type ServerSearchInit,
  type ServerSearchOpts,
  type ServerSearchFacets,
  type ServerSearchFilters,
  type SnapshotFn,
  type StorePolicy,
  type StagedPreview,
  STAGED_PREVIEWS_KEPT,
  DEFAULT_STORE_POLICY,
  type WakeSignalSource,
  /* The embedded pictures' fetch budget, re-exported so the REMOTE pictures on a pipe-door can
     spend against the same numbers instead of inventing a second set. They are one budget
     because they are one cost: bytes this app fetches on an open and carries in the frame. */
  INLINE_IMAGE_MAX_BYTES,
  INLINE_IMAGE_MAX_PARTS,
  INLINE_IMAGE_MAX_TOTAL_BYTES,
  PART_REASK_DELAYS_MS,
  type KeptAsNewDraft,
} from "./engine.js";
export { deleteIntentKey } from "./engine/trash.js";
/** One mailbox's byte asks in line: never more at once than the API's per-mailbox door admits. */
export { PART_FETCHES_PER_MAILBOX, BUSY_PATIENCE_MS } from "./part-lane.js";

/* THE MIRROR'S BOUNDS TABLE — total over every entity type, so a type added without an answer
   fails this package's build. Exported so a census outside the package can drive its claims. */
export {
  MIRROR_ENTITY_TYPES,
  MIRROR_BOUNDS,
  CASCADE_TYPES,
  type KnownMirrorEntityType,
  type MirrorBound,
} from "./mirror-bounds.js";

/* THE STORE'S TIMELINE — History's pages and month rail, read from the store, never the mirror. */
export {
  HISTORY_PAGE_ROWS,
  HISTORY_PAGE_CACHE_ROWS,
  UUID_MAX,
  uuidSuccessor,
  timelineSegments,
  segmentAt,
  readTimelineWire,
  mirrorCoverage,
  StorePageCache,
  storeInstantOf,
  storeKeyOf,
  storeSearchList,
  type StoreKeyset,
  type StoreSearchKey,
  type StoreTimeline,
  type StoreTimelineMonth,
  type StoreTimelineOutcome,
  type StorePageOpts,
  type StorePageOutcome,
  type TimelineSegment,
} from "./store-pages.js";
export {
  EMPTY_PAGES_FOLLOWED,
  PagedWalk,
  StoreTimelineWalker,
  StoreSearchWalker,
  STORE_ANSWER_TIMEOUT_MS,
  STORE_CUT_SHORT,
  STORE_PAGE_RETRY_MS,
  STORE_SEARCH_DEBOUNCE_MS,
  STORE_SEARCH_FOLLOWUP_HOLD_MS,
  type PageAnswer,
  type PageSource,
  type StoreSearchMeta,
  type StoreSearchState,
  type StoreTimelineState,
} from "./store-timeline.js";
export { VERB_TARGETS, verbTargetsOf } from "./shadow.js";

/* Which address a new mail leaves from — the web's compose-from re-exports it; the phone reads it. */
export { defaultFrom, optionsFromFacts, type FromFacts, type FromOption } from "./compose-from.js";

/* The one attach bound every compose surface states — the client mirror of the send service's
   cap rule, here because the webapp AND the phone composer read it. See its header. */
export {
  COMPOSE_ATTACH_MAX_TOTAL_BYTES,
  COMPOSE_FORWARD_MAX_TOTAL_BYTES,
  COMPOSE_ATTACH_MIME_ENVELOPE_BYTES,
  COMPOSE_ATTACH_STAGED_SURFACE_BYTES,
  COMPOSE_ATTACH_UNMEASURED_MESSAGE_BYTES,
  composeAttachBudgetFor,
  composeAttachCap,
  composeAttachCapBinding,
  type ComposeAttachCapBinding,
} from "./attach-cap.js";

/* The one picture-quality table the web and the phone composer shrink by. See its header. */
export {
  DEFAULT_IMAGE_QUALITY_LEVEL,
  IMAGE_QUALITY_LEVELS,
  IMAGE_QUALITY_RULES,
  encodableImageType,
  fitWithin,
  isImageQualityLevel,
  type ImageQualityLevel,
  type ImageQualityRule,
} from "./image-quality.js";

/* The provider presets every connect surface reads. A leaf that imports nothing — see its header
   for why the phone is the reason it lives here. */
export {
  AUTH_HINTS,
  PROTON,
  PROVIDERS,
  appPasswordPresetFor,
  asAuthHint,
  authHintPreset,
  authHintWantsLinks,
  discoveryRequestFor,
  domainOfAddress,
  hostsFor,
  isProtonAddress,
  passwordLabelKey,
  portMeansImplicitTls,
  presetForAddress,
  providerById,
  providerLabel,
  readDiscovery,
  serverGuessFor,
  type AuthHint,
  type DiscoveredServer,
  type Discovery,
  type ProviderPreset,
  type ServerGuess,
} from "./providers.js";

/** The derived stamp's deny list, shared by the web shell and the phone. */
export { NOT_DERIVED_FROM } from "./derived-stamp.js";

/**
 * WHAT THE CLIENT ENGINE COSTS THE WINDOW — the whole-mirror derivation's time (the worst pass,
 * and the median and p95 of the window beside it) and how many
 * version bumps asked for it, counted in `client-vitals.ts` and read by the `ui_vitals` reports
 * of the web shell (every five minutes) and the phone (every minute). Exported from the barrel
 * rather than as a leaf: both callers already compile this package.
 */
export {
  beginDerive,
  countNotify,
  noteMirrorMessages,
  peekClientEngineVitals,
  takeClientEngineVitals,
  type ClientEngineVitals,
} from "./client-vitals.js";

/**
 * The mail renderer's shared rule set — the allow-lists, URI gates, pixel classification and
 * CSS neutraliser both readers execute. The webapp's `MessageBody.tsx` is the reference
 * implementation; the phone's sanitizer runs these over its own parse. From the barrel rather
 * than a leaf: both callers already compile this package's main entry.
 */
export {
  BEACON_PATH,
  isBeaconShaped,
  BLANK_GIF,
  CID_URL,
  cidOfSrc,
  declaresPixelAttrs,
  drawsNoWords,
  FILLER_TOKEN,
  hiddenByOwnStyle,
  INERT_CSS_URL,
  INLINE_IMAGE_SRC,
  MAIL_ALLOWED_ATTR,
  MAIL_ALLOWED_TAGS,
  MAIL_MAX_HTML_CHARS,
  MAIL_PRESENTATION_ATTR,
  MAIL_URL_ATTR,
  mailHostOfUrl,
  neutraliseCss,
  REMOTE_URL,
  SAFE_HREF,
  tinyDimension,
  withoutFiller,
} from "./mail-render-rules.js";
// A picture's size from its own bytes, the image proxy's sizer: the phone's standalone door has no proxy.
export { imageDimensions, type ImageSize } from "@trafficflow/core/image-dimensions";
// Where a body's quoted history starts and ends — one reading for every reader. See `quoted-history.ts`.
export {
  QUOTED_HISTORY_LIMITS,
  isForwardSubject,
  quotedDomTree,
  quotedHistoryCut,
  quotedHistoryOfHtml,
  quotedHistoryOfText,
  quotedHistoryReadingOfHtml,
  quotedHistoryVerdictOfHtml,
  type QuotedAt,
  type QuotedHint,
  type QuotedDomNode,
  type QuotedNodeRange,
  type QuotedTextRange,
  type QuotedTree,
  type QuotedVerdict,
} from "./quoted-history.js";
// How light a letter is, at the width it is drawn: one gate for every reader. See `letter-paper.ts`.
export {
  BACKGROUND_VALUE_MAX,
  BG_SCAN_LIMIT,
  LETTER_BLOCK_DEPTH,
  LETTER_BREAKS_MAX,
  LETTER_MEDIA_HEIGHT_PX,
  LETTER_PRELUDE_MAX,
  LIGHT_LUMINANCE,
  NEUTRAL_CHROMA,
  READABLE_CONTRAST,
  backgroundTokens,
  contrastRatio,
  cssHex,
  letterBand,
  letterMediaAt,
  letterPaperOf,
  mailIsLight,
  paintedPaper,
  parseCssColor,
  relativeLuminance,
  type LetterBody,
  type LetterBreak,
  type LetterFrame,
  type LetterMedia,
  type LetterPaper,
  type LetterPaperInput,
  type Meter,
  type Rgb,
} from "./letter-paper.js";

// Which side failed for a file that could not be fetched — the one table both readers render from.
export { attachmentFaultClass, type AttachmentFaultClass } from "./attachment-fault.js";

// A screening press: the address rule it writes outranks its domain's, and after it the pressed
// rows as the list shows them, with the one sentence they earn.
export { outrankCoveringDomains } from "./address-rank.js";
// A rule's `match` as every reader keys it — the router's and the queue SQL's key, spaces only.
export { ruleMatchKey } from "@trafficflow/core/rule-order";
export { PROFILE_APPLIED_MAX, PROFILE_RULES_SENT_MAX } from "./profile-bound.js";
export { pressRuleId, pressRules, ruleForReleasedSender, rulesShown, type RulesShown } from "./rules-shown.js";
export {
  pressGained,
  pressOutcome,
  stayVerdict,
  type PressOutcome,
  type PressStay,
  type PressStayCause,
  type StayVerdict,
} from "./press-outcome.js";
export { isPersonsOwnFolder } from "./press-outcome.js";
// The press before it is made: where the list would show each row, and what the step asks.
export {
  landingOfMoves,
  planScreenCommit,
  pressForecast,
  PRESS_VISIBLE_ROWS,
  readerWithEffects,
  ruleFingerprint,
  rulesInPlay,
  cardReach,
  type CardReach,
  type ConflictCause,
  type ConflictGroup,
  type PressException,
  type PressForecast,
  type PressInput,
  type PressOutcomeForecast,
  type PressResolution,
  type RuleLine,
  type RulesInPlay,
  type InsidePlace,
} from "./press-forecast.js";
// What a screen-out says about the one-click unsubscribe before the press. See `unsubscribe-claim.ts`.
export {
  autoUnsubscribeConfirms, unsubscribeClaim, unsubscribeLetterOf, unsubscribeMayAsk, unsubscribePostureOf,
  type UnsubscribeClaim, type UnsubscribeLetter,
} from "./unsubscribe-claim.js";
// The local diagnostic file — core's one builder, for the phone. See `diagnostics.ts`.
export {
  DIAGNOSTIC_FILE_NAME,
  DIAGNOSTIC_LOG_LINES,
  buildDiagnosticBundle,
  diagnosticInstall,
  readSelfCheck,
  renderDiagnosticBundle,
  selfCheckSaid,
  supportBlock,
  supportBody,
  supportFacts,
  supportMailto,
  withSupportBlock,
  withoutSupportBlock,
  SUPPORT_ADDRESS,
  type SupportFacts,
  type SupportMailboxInput,
  type SupportWords,
  type DiagnosticBundle,
  type DiagnosticInput,
  type DiagnosticInstallRecord,
  type DiagnosticMailboxInput,
  type SelfCheck,
  type SelfCheckDiffer,
  type SelfCheckSaid,
  type SelfCheckUnreadable,
} from "./diagnostics.js";
// The filing refusal classes every client words, and their narrowing. See `filing-reasons.ts`.
export { FILING_REFUSAL_REASONS, filingRefusalReason } from "./filing-reasons.js";
// The first-import floor's bounded window, read by the web strip and the phone Screener alike.
export { IMPORT_FLOOR_MAX_MS, importFloorInWindow } from "./import-floor.js";
// One row per conversation in the Screener: the fold over the waiting rows and what a row's decision moves.
export { conversationKey, foldConversations, rowDecisions } from "./screener-conversations.js";

export { isMissingOutboxTarget } from "./adapters/refusal-shape.js";
