/**
 * The one port every provider stands behind: the same three requests for Google, CalDAV, Microsoft
 * and a subscription by address, answered in the calendar core's types, and beside the reader the
 * writer of the three that take writes. Types only.
 *
 * A reader answers; it does not throw. A provider's refusal, a network's and an address the gate
 * refuses are all an `Answer` with a word of the closed list. A throw out of a reader is a fault of
 * this program. A writer is held to the same.
 *
 * A writer is handed what a reading handed out (an object's `id`, its `version`, its `text`) and a
 * typed draft; it is never handed an address, a header or a query. An `upsert`'s `version` is the
 * precondition of a change, its `text` the object a change is written back from, a calendar says
 * whether it is `writable`, and a checked sign-in names the `principal`.
 */
import type {
  CalEvent,
  CalendarRefusal,
  EventTime,
  Instant,
  PartStat,
  ReadRefusal,
  RRule,
} from "@ohmail/cal-core";
import type { ProviderRefusal, WriteRefusal } from "./refusals.js";

/** The provider's word, as a connection is stored with it. */
export type ProviderWord = "google" | "caldav" | "microsoft" | "ics";

/** Now, in epoch milliseconds. Always handed in: nothing in this package reads a clock of its own. */
export interface Clock {
  now(): number;
}

/**
 * A sign-in for one call. Each kind hands its value out through a function, so that a credential
 * that is logged or serialised by mistake shows nothing.
 */
export type Credential =
  /** Google, Microsoft. The caller trades its lasting sign-in for a short one, once a pass, and keeps it for that pass only. */
  | {
      readonly kind: "bearer";
      accessToken(
        signal: AbortSignal,
      ): Promise<
        | { readonly ok: true; readonly token: string }
        | { readonly ok: false; readonly reason: ProviderRefusal; readonly retryAfterMs: number | null }
      >;
    }
  /** CalDAV. Revealed only where the Authorization line is built, and only for a host it may travel to. */
  | { readonly kind: "basic"; readonly user: string; password(): string }
  /** A subscription: the address is the secret. */
  | { readonly kind: "address"; url(): string };

/**
 * A connection's sign-in, as a caller hands it to every call of ONE TURN. For CalDAV the object
 * itself is the turn: the hosts a server names are admitted for the calls made with this very
 * object and for no other, so a caller makes a new one for each turn and keeps none.
 */
export interface Connection {
  readonly provider: ProviderWord;
  readonly credential: Credential;
  /** CalDAV: the address the person typed, as the sign-in was sealed for it. `null` for the other three. */
  readonly start: string | null;
  /** This CalDAV turn already has saved calendars. */
  readonly established?: true;
}

/** One calendar: the provider's id of it, or for CalDAV its collection's address. A subscription has one calendar; its id is not read. */
export interface CalendarRef {
  readonly id: string;
}

export interface CalendarInfo {
  /**
   * The reminders a new event of this calendar starts with, in minutes before its start: those of an
   * event at a time, and those of a whole day. Both absent where the listing did not ask for them.
   * They are read and kept beside the calendar; nothing writes them to the provider.
   */
  readonly defaultReminders?: readonly number[];
  readonly defaultDayReminders?: readonly number[];
  readonly id: string;
  readonly name: string | null;
  readonly color: string | null;
  readonly writable: boolean;
  readonly owned?: true;
  /** A subscribed collection listed inside a CalDAV account. */
  readonly subscribed?: true;
  /** A failed capability probe reports null. An absent flag means the calendar lacks the capability. */
  readonly nativeMove?: true | null;
  /** Whether CalDAV schedules invitations. A failed probe reports null. */
  readonly autoSchedule?: true | null;
  /** Whether changes can be asked by token. Where not, `readChanges` answers the whole set each time. */
  readonly byToken: boolean;
  /** The zone the calendar is meant to be read in, where the provider names one. */
  readonly zone: string | null;
}

/** Where a calendar's reading stands. Opaque to every caller, and at most `TOKEN_MAX_CHARS` long. */
export interface ChangeToken {
  readonly provider: ProviderWord;
  readonly value: string;
}

export interface PageRequest {
  /** Records wanted, at most `MAX_PAGE_LIMIT`. A subscription is one text and answers in one page whatever is asked. */
  readonly limit: number;
  /** The `more` cursor of the page before, or `null` for the first. */
  readonly cursor: string | null;
  /** Optional identity of the current reading. Provider caches tied to it are discarded when the reading ends. */
  readonly scope?: object;
  /** Microsoft only: the days asked for. A wider window is a new reading from no token. */
  readonly window: { readonly start: Instant; readonly end: Instant } | null;
}

export type ChangeItem =
  /**
   * A stored object, new or changed. `id` is the provider's id of it: Google's and Microsoft's event
   * id, CalDAV's member address, a subscription's UID. A series and its changed days are several
   * items (`event.rules`, `event.recurrenceId`); where they are one stored object they share `id`,
   * `version` and `text`. `text` is that object whole, as the calendar format writes it, for CalDAV
   * and a subscription; `null` for Google and Microsoft, which store no calendar text.
   * `audienceIncomplete` marks a reading with omitted or unrepresentable participants.
   * `resourceIncomplete` marks an object whose text yielded only some of its calendar components.
   * `selfResponse` is the calendar owner's response, separate from the guest list.
   * `remindersUnread` marks an event that keeps its calendar's default reminders where the answer
   * does not name them (Google's answer about one event): its stored reminders stand.
   */
  | {
      readonly kind: "upsert";
      readonly id: string;
      readonly version: string;
      readonly event: CalEvent;
      readonly text: string | null;
      readonly audienceIncomplete?: true;
      readonly resourceIncomplete?: true;
      readonly portableCopy?: true;
      readonly googleDefaultEvent?: true;
      /** The provider identifies this calendar as the organizer of the event. */
      readonly calendarOrganizer?: true;
      readonly selfAttendee?: string | null;
      readonly selfResponse?: PartStat;
      readonly remindersUnread?: true;
    }
  /** The stored object of this id is no longer there. */
  | { readonly kind: "gone"; readonly id: string }
  /** One day of a series was cancelled, and the provider says so by a record of its own. */
  | { readonly kind: "cancelled_occurrence"; readonly uid: string; readonly originalStart: EventTime };

/** Why one record was left out of a page: the calendar reader's own word, or `unreadable` for a record that is no event. */
export type LeftReason = CalendarRefusal | "unreadable";

export interface ChangePage {
  /**
   * `delta`: what changed since the token. `whole`: everything the calendar holds, in one or more
   * pages; what is in none of them once the cursor says `end` is gone. A subscription is always
   * `whole`; so is a CalDAV calendar that keeps no token.
   */
  readonly mode: "delta" | "whole";
  /** The calendar is as the token left it (a 304, an equal tag, an equal text): nothing to apply, and `items` is empty. */
  readonly unchanged: boolean;
  readonly items: readonly ChangeItem[];
  /**
   * Records the reader left out, each with its word. A calendar read with something left out is one to show, never one to write back.
   * `series` (Microsoft): the UID of the series a left-out record is a day of, so that only that series' days go unproven; `null`
   * for a record that is the day of no series it could hide; absent where the reader cannot tell.
   */
  readonly left: readonly {
    readonly id: string;
    readonly reason: LeftReason;
    readonly series?: string | null;
  }[];
  readonly cursor:
    | { readonly kind: "more"; readonly value: string }
    | { readonly kind: "end"; readonly token: ChangeToken | null };
  /**
   * Microsoft only: the days of the window it was asked for, as identities. An expanded day is
   * never an item and never stored; the caller compares these with what its own expansion gives.
   */
  readonly expanded: {
    readonly window: { readonly start: Instant; readonly end: Instant };
    readonly seen: readonly {
      readonly uid: string;
      readonly originalStart: EventTime;
      readonly providerId?: string;
    }[];
  } | null;
  /** The least time before the next ask, where the answer names one (a subscription's own wish, inside the floor and the ceiling); `null` otherwise. */
  readonly refreshMs: number | null;
}

export type Answer<T> =
  | { readonly ok: true; readonly value: T }
  /** `retryAfterMs`: how long the provider asked to be left alone, at most a day. `read`: the calendar reader's word, when the refusal is `unreadable` or `too_large` because of the text. */
  | {
      readonly ok: false;
      readonly reason: ProviderRefusal;
      readonly retryAfterMs: number | null;
      readonly read?: ReadRefusal;
    };

export type VerifiedEvent =
  | { readonly kind: "missing" }
  | { readonly kind: "outside" }
  | { readonly kind: "reread" }
  | {
      readonly kind: "current";
      readonly item: Extract<ChangeItem, { kind: "upsert" }> | null;
      readonly reread?: true;
    };

export interface EventVerification {
  readonly id: string;
  readonly items: readonly Extract<ChangeItem, { kind: "upsert" }>[];
  readonly held: { readonly version: string | null; readonly answer: string | null } | undefined;
  readonly window: { readonly start: number; readonly end: number } | null;
}

/** A CalDAV lookup returned usable responses alongside an incomplete answer. */
export interface IncompleteDiscovery {
  readonly retryAfterMs: number | null;
}

export interface CalendarReader {
  /**
   * Above 0 where this reader's answers are not those of the provider's reader before it (Outlook's
   * notes read as text): a calendar read whole under another revision is read whole once more, paced.
   */
  readonly revision?: number;
  /** Resolve conflicting snapshots against the current copy. A refusal leaves the reading's token where it was. */
  verifySelfResponse?(
    c: Connection,
    cal: CalendarRef,
    target: EventVerification,
    signal: AbortSignal,
  ): Promise<Answer<VerifiedEvent>>;
  readonly provider: ProviderWord;
  /** Does the sign-in open? `principal` is where the provider says the person's own resources begin (CalDAV), `addresses` the calendar addresses it lists for them. */
  checkSignIn(
    c: Connection,
    signal: AbortSignal,
  ): Promise<
    Answer<{ readonly principal: string | null; readonly addresses: readonly string[] }> & {
      readonly incomplete?: IncompleteDiscovery;
    }
  >;
  /** OAuth listings report the verified mailbox address, or null if the listing cannot identify it. */
  listCalendars(
    c: Connection,
    signal: AbortSignal,
  ): Promise<
    Answer<readonly CalendarInfo[]> & {
      readonly principal?: string | null;
      readonly incomplete?: IncompleteDiscovery;
    }
  >;
  /** A collection's current grant, if the server supplies one. */
  readWriteAccess?(
    c: Connection,
    cal: CalendarRef,
    principal: string | null,
    signal: AbortSignal,
  ): Promise<"reader" | "writer" | "owner" | null>;
  /** Whether an event read failed while looking up the saved collection's host. */
  isDiscoveryFailure?(answer: Answer<ChangePage>): boolean;
  /** A stored token from an older reader version that needs a full reread. */
  needsTokenUpgrade?(token: string): boolean;
  /** One page of what changed since `since`, or from the beginning when it is `null`. */
  readChanges(
    c: Connection,
    cal: CalendarRef,
    since: ChangeToken | null,
    page: PageRequest,
    signal: AbortSignal,
  ): Promise<Answer<ChangePage>>;
}

// ── a provider's notices ──────────────────────────────────────────────────────

/**
 * One channel asked of a provider: where its notices go, and the word each of them must carry.
 * The address is the composing program's own, never an answer's and never a stored one. The word
 * leaves through a function, as a credential does, so an ask that is logged by mistake shows nothing.
 */
export interface NoticeChannelAsk {
  /** The channel's id where the caller names it (Google). A provider that names its own (Microsoft) is not sent it. */
  readonly id: string;
  readonly address: string;
  word(): string;
  /** The latest moment the channel may live to, in epoch milliseconds. A provider's own maximum cuts it shorter. */
  readonly untilMs: number;
}

/** A channel as its provider answered it. Nothing of it is an address. */
export interface NoticeChannel {
  /** The id its notices name: the one asked for, or the provider's own. */
  readonly id: string;
  /** Google's name for what the channel watches: a notice repeats it and a close needs it. `null` at Microsoft. */
  readonly resourceId: string | null;
  /** When the provider ends the channel, in epoch milliseconds: never later than was asked. */
  readonly expiresAtMs: number;
}

/**
 * The notice half of a provider that has one: `null` for CalDAV and a subscription. A channel only
 * shortens a wait. What changed is still read by `readChanges`: no notice is asked to carry any of
 * it, and no second address is ever named to a provider.
 */
export interface CalendarNotices {
  readonly provider: ProviderWord;
  /**
   * Who names a channel's id. `caller`: the id asked is the id answered, so the caller keeps its
   * record before it asks (Google, whose first notice can arrive before its answer does).
   * `provider`: the id is known from the answer alone (Microsoft).
   */
  readonly names: "caller" | "provider";
  open(
    c: Connection,
    cal: CalendarRef,
    ask: NoticeChannelAsk,
    signal: AbortSignal,
  ): Promise<Answer<NoticeChannel>>;
  /** Extend a provider-owned subscription under its existing id. */
  renew?(c: Connection, id: string, untilMs: number, signal: AbortSignal): Promise<Answer<number>>;
  /** End a channel. One the provider no longer knows is ended. */
  close(
    c: Connection,
    channel: { readonly id: string; readonly resourceId: string | null },
    signal: AbortSignal,
  ): Promise<Answer<null>>;
}

// ── writing ──────────────────────────────────────────────────────────────────

/**
 * The name a write is made under: the queue row's own id as 32 lower-case hex. Every id a writer
 * makes for a new object (Google's event id, a CalDAV member's name and its UID, Graph's
 * `transactionId`) is made from it and from nothing a person or a letter wrote, so every attempt of
 * one write names the same object, and two writes never name one.
 */
export interface WriteKey {
  readonly hex: string;
}

/** One invitee as a person wrote it: a mail address, the name shown, and whether the presence is optional. */
export interface EventInvitee {
  readonly email: string;
  readonly name: string | null;
  readonly optional: boolean;
  /** A room or another resource booked for the event, written as one where the provider says so. */
  readonly resource?: true;
}

/** An event as a person wrote it. An end always, never a length; a whole day ends at the next day's start. */
export interface EventDraft {
  readonly start: EventTime;
  readonly end: EventTime;
  readonly summary: string;
  readonly description: string | null;
  readonly location: string | null;
  /** The call's link, https only. */
  readonly url: string | null;
  readonly busy: boolean;
  readonly private: boolean;
  readonly rule: RRule | null;
  /** The account's own address where the event has invitees: the writer never takes it from what a person typed. */
  readonly organizer: string | null;
  readonly attendees: readonly EventInvitee[];
  /** Reminders, each in minutes before the start. */
  readonly alarms: readonly number[];
}

/** A change to a stored object: a field present is written, a field absent stays as the provider holds it. */
export type EventChange = Partial<EventDraft>;

export interface MasterEditReceipt {
  readonly version: string;
  readonly exceptionEndMs?: number;
  /** A digest of the selected exception's fields outside the approved change. */
  readonly exceptionSnapshot?: string;
}

/** The stored object a write is made on, as a reading handed it out. */
export interface WriteTarget {
  /** On the first reply to a single meeting, compare a newer provider copy with the reviewed invitation. */
  readonly sameInvitation?: (item: Extract<ChangeItem, { kind: "upsert" }>) => boolean;
  /**
   * The event's own clock, handed in where a timed event becomes whole days: Outlook is told the days
   * from midnight to midnight on that clock. A new whole-day event has no clock to name (Graph's list
   * of calendars carries no zone) and is told in UTC.
   */
  readonly originalZone?: string;
  /**
   * The notes the change was made on, handed in with a change of an event's notes: the store's, while
   * its row stands as the device held it; left out where the row was written since. A writer that can
   * only replace a body whole (Microsoft) writes where the provider's text is these very notes, and
   * nowhere else: a store that holds a preview of them would write the preview back as the whole.
   */
  readonly storedNotes?: string | null;
  readonly retryMove?: true;
  /**
   * A move: the copy the store holds on the calendar the event leaves is its organizer's (Google's
   * `organizer.self`). Only then can a guest's copy found there on a retry be what the move left
   * behind; a copy that was a guest's before says nothing of a move.
   */
  readonly organizerCopy?: true;
  /** A copy-and-delete move can omit notifications when it has no guests. */
  readonly moving?: true;
  /** The separately stored occurrence the person selected, in the series' original clock. */
  readonly exception?: { readonly id: string; readonly version: string; readonly occurrence: EventTime };
  /** The exact version returned when the master part of this same edit was accepted. */
  readonly masterReceipt?: MasterEditReceipt;
  readonly rememberMasterReceipt?: (receipt: MasterEditReceipt) => Promise<void>;
  /** Exact provider version accepted for a queued edit of a local draft. */
  readonly draftEdit?: {
    readonly acceptedVersion?: string;
    readonly rememberVersion: (version: string) => Promise<void>;
  };
  /** A confirmed change of a stored series, rather than a single event. */
  readonly recurringSeries?: true;
  /** The queue's stable key for recovering a provider write after an unanswered attempt. */
  readonly writeKey?: WriteKey;
  /** A cancellation may be checked against the provider after an unanswered attempt. Never send it again on this version. */
  readonly caldavReadOnly?: true;
  readonly cancellationMessage?: string;
  readonly seriesCancellation?: {
    readonly overrides: readonly { id: string; version: string }[];
    readonly message: string;
  };
  /** These scopes were chosen for a series with no guests. */
  readonly personalSeries?: true;
  /** The selected shared copy accepts ordinary fields under a versioned write. An audience requires organizer authority. */
  readonly sharedCopy?: true;
  /** The confirmed audience of a single-event change or cancellation. */
  readonly audience?: { readonly organizer: string | null; readonly guests: readonly string[] };
  /** `upsert.id` as a reading handed it. */
  readonly id: string;
  /** `upsert.version` as stored; never empty. A writer that cannot send it as a precondition reads the object first. */
  readonly version: string;
  /** CalDAV: the stored object as the server sent it. `null` for the others. */
  readonly text: string | null;
  /** One day of the series `id` names, by its original start; `null` for the object whole. */
  readonly occurrence: EventTime | null;
}

/**
 * What a write came to. `items` are what a reading would hand for the object after the write: an
 * `upsert`, a `gone`, or a `cancelled_occurrence`, so the store and the provider meet through the
 * reading's own mapper. A writer answers; it does not throw.
 */
export type WriteAnswer =
  /**
   * `written`: the provider took this very request (its 2xx or a saved receipt of that response), and `items`
   * are the object as that request left it. CalDAV needs a matching strong tag or a strong
   * read-back tag on the same content. Without that evidence, followers keep the version they
   * were recorded on, even when this write succeeded.
   */
  | {
      readonly ok: true;
      readonly items: readonly ChangeItem[];
      readonly written?: true;
      readonly answerPending?: never;
      /** Outlook returned a materially different occurrence after the reply was dispatched. */
      readonly answerChanged?: true;
    }
  /** An occurrence answer was accepted. Further attempts only read the selected instance. */
  | {
      readonly ok: true;
      readonly items: readonly [];
      readonly answerPending: true;
      readonly written?: never;
      readonly answerChanged?: never;
    }
  | {
      readonly ok: false;
      readonly reason: ProviderRefusal | WriteRefusal;
      readonly retryAfterMs: number | null;
    };

/** An invitee's own answer, as the calendar format words it. */
export type WriteReply = "ACCEPTED" | "TENTATIVE" | "DECLINED";

/** A notification may have left once the selected event is recorded in the queue. */
export type AnswerDispatch =
  | { readonly phase: "ready" }
  | {
      readonly phase: "sending" | "accepted";
      readonly id: string;
      readonly source: string;
      /** The occurrence's verified spelling of a master whose canonical ID is source. */
      readonly seriesAlias?: string;
      /** The displayed start of a moved exception, for finding its replacement if its ID changes. */
      readonly startsAt?: number;
      readonly answerSnapshot?: string;
      readonly removed?: true;
    };

export interface WriteAnswerRequest {
  readonly as: string;
  readonly reply: WriteReply;
  readonly retry?: true;
  readonly dispatch?: AnswerDispatch;
  /** Report failed provider checks separately from a successfully observed pending answer. */
  readonly observeReply?: true;
  /** Commits the dispatch under the current claim before the provider can receive it. */
  readonly rememberDispatch?: (
    dispatch: AnswerDispatch,
    sent?: Extract<AnswerDispatch, { id: string }>,
  ) => Promise<void>;
}

/**
 * The series the days of a series become from one of its days on (the second half of a press on a
 * day and the days after it): its own name (`key`, as `create`'s), its start, its end, its repeat,
 * and the fields the person named for it. Every other line is the series' own.
 */
export interface SeriesContinuation {
  /** Exact provider receipt for this continuation, held by the durable second row. */
  readonly createdVersion?: string;
  readonly rememberCreatedVersion?: (version: string | null) => Promise<void>;
  readonly key: WriteKey;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly rule: RRule;
  readonly change: EventChange;
  /** The carried fields for a provider which exposes the master as structured data. */
  readonly event?: EventDraft;
  /** This split creates its continuation before trimming. Recovery must find that same object. */
  readonly requireExisting?: true;
  /** The continuation's stable creation time, from its queue row. */
  readonly createdAtMs?: number;
}

/**
 * The writing half of a provider. No method sends a change without a precondition: a change and a
 * removal go against the target's version, a new object under a name that is new. No method takes
 * a setting that could stop invitees from hearing of a change: a provider that sends invitations
 * always sends them.
 */
export interface CalendarWriter {
  readonly provider: ProviderWord;
  findMoveCopy?(c: Connection, cal: CalendarRef, key: WriteKey, signal: AbortSignal): Promise<WriteAnswer>;
  readForMove?(c: Connection, cal: CalendarRef, id: string, signal: AbortSignal): Promise<WriteAnswer>;
  create(
    c: Connection,
    cal: CalendarRef,
    req: {
      readonly key: WriteKey;
      readonly event: EventDraft;
      readonly recover?: boolean;
      readonly moving?: true;
    },
    signal: AbortSignal,
  ): Promise<WriteAnswer>;
  change(
    c: Connection,
    cal: CalendarRef,
    target: WriteTarget,
    change: EventChange,
    signal: AbortSignal,
  ): Promise<WriteAnswer>;
  remove(c: Connection, cal: CalendarRef, target: WriteTarget, signal: AbortSignal): Promise<WriteAnswer>;
  /** The account's own answer as an invitee (`as`: its address on the event). */
  answer(
    c: Connection,
    cal: CalendarRef,
    target: WriteTarget,
    req: WriteAnswerRequest,
    signal: AbortSignal,
  ): Promise<WriteAnswer>;
  /**
   * The series `target.id` names ends before its day `target.occurrence` (that day and the days after
   * it go to a series of their own, or are let go): its repeat ends there, and the changed days it
   * holds from that day on go with the days they named. Against the target's version, as a change.
   * `then`: the series those days become, as the press's second half will ask it (`continueSeries`),
   * or `null` where they are let go. Nothing is sent of a press that cannot be finished: the writer
   * makes that series from the very copy it ends before it sends anything, and where it would refuse
   * it, refuses the end with that word. `mayBeDone`: may a series found ended exactly where this end
   * ends it be taken as this end's own (an earlier attempt of it landed)? Only where the queue says so
   * (not on a write's first attempt, nor where another write may have made that end); else such a
   * series is another copy than the one the write was made on (`version_stale`). `late`: the end is
   * too old to send: the member is only looked at, nothing is sent; found ended exactly so, on another
   * version than the target's and `mayBeDone`, it is answered as done; otherwise `version_stale`.
   */
  endSeries(
    c: Connection,
    cal: CalendarRef,
    target: WriteTarget,
    req: {
      readonly then: SeriesContinuation | null;
      readonly mayBeDone: boolean;
      readonly late?: boolean;
      /** The selected day and every later day are being deleted, so no continuation is created. */
      readonly deleteFollowing?: true;
    },
    signal: AbortSignal,
  ): Promise<WriteAnswer>;
  /**
   * A new object of the days of the series `from.id` names from its day `from.occurrence` on, made
   * from that series' own component as `from` holds it: every line the series carries, and its
   * excluded days from that day on, are carried; only what a new series must differ in is written
   * anew (its own name from `key`, its start and end, its repeat, and the fields `change` names).
   * Its invitees are asked again, its organizer's own line kept as it is. Under a name that is new,
   * as `create`; a writer that cannot make it so refuses it with its word. Made only where that
   * series no longer has those days (it ends before that day): where it goes on from it, they
   * stand there, and it is refused for its copy (`version_stale`), nothing sent.
   */
  continueSeries(
    c: Connection,
    cal: CalendarRef,
    req: SeriesContinuation & { readonly from: WriteTarget },
    signal: AbortSignal,
  ): Promise<WriteAnswer>;
  /**
   * A provider's own move of an event between two calendars of one connection; `null` where it has
   * none and a move is a create and a removal. Named apart from a mailbox's moves on purpose.
   */
  readonly moveEvent:
    | ((
        c: Connection,
        from: CalendarRef,
        to: CalendarRef,
        target: WriteTarget,
        signal: AbortSignal,
      ) => Promise<WriteAnswer>)
    | null;
}
