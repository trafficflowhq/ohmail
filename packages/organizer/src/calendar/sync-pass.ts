/**
 * THE CALENDAR'S SYNC: one turn of one connection. In order: the account's binding, the two gates
 * (the account's calendar is on, the provider is served here), the sign-in, the calendar listing
 * and verified provider identity, then queued writes and due reads. Pages settle in short
 * transactions so that a first read never holds the person's mail.
 *
 * Nothing is dialled and nothing is decrypted before both gates said yes. A provider is reached
 * only through the request port it was made with; the rows a turn writes take their account and
 * connection from the turn's key, never from anything a provider answered. A word that waits for
 * the person is written only where the stored sign-in is still the one this turn opened.
 */
import { calendarKey, type ProviderWord } from "@ohmail/cal-providers";
import { and, eq, ne, or, isNull, notInArray, sql } from "drizzle-orm";
import { calCalendars, calConnections, calWrites } from "@trafficflow/db";
import {
  oauthIdentityAmbiguous,
  organizerPrincipalAddress,
  ownOrganizerAddresses,
  publishCalendarOrganizerChanges,
} from "@trafficflow/db/calendar";
import {
  applyListing,
  mergeDuplicateCalendars,
  pruneUnlistedCalendars,
  storedCalendars,
  type DuplicateCalendar,
  type StoredCalendar,
} from "./calendars.js";
import {
  credentialBound,
  inConnection,
  passDb,
  sweepDisconnectedCalendar,
  writeOwedNow,
  type ConnectionDb,
  type ConnectionKey,
} from "./connection.js";
import { exchangeInvitationPass } from "./exchange-invitations.js";
import { releaseReadings, remember } from "./memory.js";
import { firstReadUpgrades } from "./reading-progress.js";
import { holdCalendar, readCalendar, type ReadingContext, type TurnBudget } from "./reading.js";
import {
  CalendarKeyRingFault,
  forgetCalendarBearer,
  openPassSignIn,
  sealedCredentialOf,
  type PassSignIn,
} from "./sign-in.js";
import {
  calendarEnabledAt,
  holdCalendarUntil,
  holdConnectionUntil,
  markConnectionRead,
  setConnectionState,
  storeProviderSchedule,
} from "./state.js";
import type { CalendarNoticeInput, CalendarSyncDeps, CalendarSyncOutcome, DueConnection } from "./types.js";
import { readStoredZones } from "./stored-zones.js";
import { checkOutlookReplies } from "./write-reply-check.js";
import {
  CALDAV_DISCOVERY_CEILING_MS,
  CALDAV_LEGACY_LOOKUP_FAULTS,
  FAILING_FROM,
  LIST_EVERY_MS,
  OFF_RECHECK_MS,
  PAGE_LINK_RESET_AFTER,
  READING_PLACE_WAIT_MS,
  SIGN_IN_ASKED_AGAIN_MS,
  readerRevisionFor,
  MS_TOKEN_UPGRADE_INTERVAL_MS,
  TURN_HARD_MS,
  TURN_MS,
  TURN_PAGES,
  WAIT_DAY_MS,
  WORD_PLAN,
  actsOnConnection,
  doublingWait,
  faultWord,
  REREADS_PER_PASS,
  turnOverdue,
  waitFor,
  type CalendarSyncFault,
} from "./words.js";

const PROVIDER_WORDS: ReadonlySet<string> = new Set<ProviderWord>(["google", "caldav", "microsoft", "ics"]);
export const isProviderWord = (word: string): word is ProviderWord => PROVIDER_WORDS.has(word);

/** CalDAV can move a principal between hosts. A path alone is only meaningful on the same origin. */
function sameCalDavPrincipal(
  stored: string,
  found: string,
  before: readonly string[] | null,
  discovered: readonly string[],
): boolean {
  if (stored === found) return true;
  if (calendarKey("caldav", stored) !== calendarKey("caldav", found)) return false;
  const oldOrigin = URL.parse(stored)?.origin;
  const newOrigin = URL.parse(found)?.origin;
  return (
    (oldOrigin !== undefined && oldOrigin === newOrigin) ||
    discovered.some((address) => before?.includes(address))
  );
}

/** One more failure in a row of `id`, and how many that makes. */
function failed(deps: CalendarSyncDeps, id: string): number {
  const n = (deps.memory.failures.get(id) ?? 0) + 1;
  remember(deps.memory.failures, id, n);
  return n;
}

/** What can be refused beside a calendar's own events. */
const LISTING = "listing";
const WRITES = "writes";

/** Counts a refusal of a sign-in that worked; how long until it is asked again, or nothing: the person is asked. */
function signInRefusedAgain(
  deps: CalendarSyncDeps,
  id: string,
  what: string,
  listAt: number | undefined,
): number | undefined {
  const last = deps.memory.signInRefusals.get(id);
  const times = (last?.times ?? 0) + 1;
  const wait = SIGN_IN_ASKED_AGAIN_MS[times - 1];
  if (wait === undefined) return undefined;
  const at = deps.clock.now();
  remember(deps.memory.signInRefusals, id, {
    times,
    at,
    listAt,
    what: new Set([...(last?.what ?? []), what]),
  });
  return wait;
}

/** A press soon after a refusal does not ask the server again: how long the connection still waits. */
function signInRests(deps: CalendarSyncDeps, id: string): number | undefined {
  const last = deps.memory.signInRefusals.get(id);
  if (last === undefined) return undefined;
  const since = deps.clock.now() - last.at;
  return since < SIGN_IN_ASKED_AGAIN_MS[0]! ? SIGN_IN_ASKED_AGAIN_MS[last.times - 1]! - since : undefined;
}

/** A refused sign-in's wait stands in the row alone: no worker keeps it for itself, so that a repaired one is heard. */
const wakes = (outcome: CalendarSyncOutcome): CalendarSyncOutcome =>
  outcome.kind === "backed_off" ? { ...outcome, wakes: true } : outcome;

/** The listing's own deadline waits as well: it would ask with the same refused sign-in. */
const notBefore = (at: number | undefined, floor: number) =>
  at === undefined ? undefined : Math.max(at, floor);

/** What was refused worked again. The rest is not forgotten because of it, unless its calendar is gone. */
function signInTaken(
  deps: CalendarSyncDeps,
  id: string,
  took: readonly string[],
  calendars: readonly { readonly id: string }[],
): void {
  const last = deps.memory.signInRefusals.get(id);
  if (last === undefined) return;
  const what = [...last.what].filter(
    (one) =>
      !took.includes(one) && (one === LISTING || one === WRITES || calendars.some((cal) => cal.id === one)),
  );
  if (what.length > 0) deps.memory.signInRefusals.set(id, { ...last, what: new Set(what) });
  else deps.memory.signInRefusals.delete(id);
}

/** The discovery delay, with any explicit provider wait applied on top. */
function discoveryRetry(deps: CalendarSyncDeps, id: string, providerWait: number) {
  const failures = failed(deps, `discovery:${id}`);
  const delay = Math.min(doublingWait(failures), CALDAV_DISCOVERY_CEILING_MS);
  return { untilMs: deps.clock.now() + Math.max(delay, providerWait), failures };
}

// CalDAV has no provider listing token. Store the lookup deadline here, along with an event
// hold if the roster needs to wake for discovery before that hold expires.
function discoveryToken(lookupAt?: number, eventHoldAt?: number): string {
  return eventHoldAt === undefined ? `caldav:${lookupAt ?? 0}` : `caldav:${lookupAt ?? 0}:${eventHoldAt}`;
}

function discoveryTimes(token: string | null): { lookupAt?: number; eventHoldAt?: number } {
  const [lookupAt, eventHoldAt] = token?.startsWith("caldav:")
    ? token.slice("caldav:".length).split(":").map(Number)
    : [];
  return {
    lookupAt: lookupAt !== undefined && Number.isFinite(lookupAt) && lookupAt > 0 ? lookupAt : undefined,
    eventHoldAt:
      eventHoldAt !== undefined && Number.isFinite(eventHoldAt) && eventHoldAt > 0 ? eventHoldAt : undefined,
  };
}

const MS_UPGRADE_PREFIX = "outlook-token-upgrade:";

function upgradeAt(token: string | null): number {
  if (!token?.startsWith(MS_UPGRADE_PREFIX)) return 0;
  const at = Number(token.slice(MS_UPGRADE_PREFIX.length));
  return Number.isSafeInteger(at) && at > 0 ? at : 0;
}

/** Coverage of the provider's channels, asked only while the turn can still read a page. */
export async function coverageForTurn(
  pagesLeft: number,
  deps: Pick<CalendarSyncDeps, "noticeCoverage">,
  noticeInput: CalendarNoticeInput,
): Promise<ReadonlyMap<string, number> | undefined> {
  return pagesLeft <= 0 ? undefined : deps.noticeCoverage?.(noticeInput);
}

interface TurnOptions {
  readonly budget?: CalendarSyncDeps["turn"];
  readonly yieldAsked?: () => boolean;
  readonly save?: true;
  readonly saveTurnMs?: number;
}

/**
 * One connection's turn. `signal` ends with the worker's stop, or with the reason
 * `CalendarTurnOverdue` when the turn's own time ran out: the first writes nothing (`halted`), the
 * second is said on the connection as `timeout` and waited out like any other.
 *
 * A fault of this program or of the store is thrown, as a crash would end the turn; whoever runs
 * turns says it on the row with {@link calendarTurnFailed}.
 */
export async function calendarSyncPass(
  deps: CalendarSyncDeps,
  c: DueConnection,
  signal: AbortSignal,
  opts: TurnOptions = {},
): Promise<CalendarSyncOutcome> {
  let readsOn = false;
  try {
    const outcome = await turnOf(deps, c, signal, opts);
    readsOn = (outcome.kind === "synced" && outcome.more) || outcome.kind === "halted";
    return outcome;
  } finally {
    // Only a connection that reads on at once keeps a reading from this turn to the next: one that waits holds no place.
    if (!readsOn) releaseReadings(deps.memory, c.id);
  }
}

async function openMoveDestination(
  deps: CalendarSyncDeps,
  db: ConnectionDb,
  calendarId: string,
  source: ConnectionKey,
  signIn: PassSignIn,
  checkAccess: boolean,
  signal: AbortSignal,
) {
  const destination = await inConnection(db, source, async ({ tx }) => {
    const [row] = await tx
      .select({ connectionId: calCalendars.connectionId })
      .from(calCalendars)
      .where(and(eq(calCalendars.accountId, source.accountId), eq(calCalendars.id, calendarId)))
      .limit(1);
    return row ?? null;
  });
  if (destination === "gone" || !destination) return null;
  const key = { accountId: source.accountId, id: destination.connectionId };
  const gate = await inConnection(db, key, async ({ tx, held }) => {
    if (
      !isProviderWord(held.provider) ||
      held.provider === "ics" ||
      oauthIdentityAmbiguous(held.provider, held.organizerAddresses) ||
      (await calendarEnabledAt(tx, key.accountId)) === null
    )
      return null;
    const [calendar] = await tx
      .select({ id: calCalendars.providerId, access: calCalendars.access })
      .from(calCalendars)
      .where(
        and(
          eq(calCalendars.accountId, key.accountId),
          eq(calCalendars.connectionId, key.id),
          eq(calCalendars.id, calendarId),
        ),
      )
      .limit(1);
    const provider = deps.providers.get(held.provider);
    return calendar &&
      provider?.writer?.readForMove &&
      (provider.reader.readWriteAccess || calendar.access === "owner" || calendar.access === "writer")
      ? {
          held,
          calendar,
          word: held.provider,
          provider,
          sealed: key.id === source.id ? null : await sealedCredentialOf(tx, key, held.provider),
        }
      : null;
  });
  if (gate === "gone" || !gate || !gate.provider.writer) return null;
  const opened =
    key.id === source.id
      ? { ok: true as const, signIn }
      : await openPassSignIn(deps, { db, key }, gate.sealed, gate.held, gate.word, gate.provider);
  const reader = gate.provider.reader;
  if (!opened.ok) return checkAccess && reader.readWriteAccess ? ("retry" as const) : null;
  const connection = opened.signIn.connection;
  if (checkAccess && reader.readWriteAccess) {
    const access = await reader.readWriteAccess(connection, gate.calendar, gate.held.principal, signal);
    if (access === null || signal.aborted) return "retry" as const;
    if (access !== "owner" && access !== "writer") return null;
    const destinationDb = credentialBound(db, key, opened.signIn.stillStored);
    if ((await inConnection(destinationDb, key, async () => true)) === "gone") return "retry" as const;
  }
  return {
    writer: gate.provider.writer,
    cal: gate.calendar,
    connection,
    organizer: gate.held.organizerAddresses?.[0],
    markDue: () => markMoveDue(db, key, calendarId, deps.clock.now()),
  };
}

async function markMoveDue(db: ConnectionDb, key: ConnectionKey, calendarId: string, now: number) {
  await inConnection(db, key, async ({ tx, held }) => {
    if (held.status === "active" && held.errorCode === null) {
      await holdConnectionUntil(tx, key, new Date(now));
      await holdCalendarUntil(tx, key, calendarId, new Date(now));
    }
  });
}

async function turnOf(
  deps: CalendarSyncDeps,
  c: DueConnection,
  signal: AbortSignal,
  opts: TurnOptions,
): Promise<CalendarSyncOutcome> {
  const account = passDb(deps.db, c.accountId);
  const key: ConnectionKey = { accountId: c.accountId, id: c.id };
  /** The worker is stopping. A call its stop ended answers `timeout` like a late one: that word is never written. */
  const stopping = (): boolean => deps.halted() || (signal.aborted && !turnOverdue(signal));
  if (stopping()) return { kind: "halted" };
  if (c.status === "removing") {
    forgetCalendarBearer(deps.memory, key);
    const swept = await sweepDisconnectedCalendar(account, key);
    if (swept === null) return { kind: "gone" };
    return {
      kind: "synced",
      calendars: 0,
      pages: 0,
      changed: 0,
      dropped: swept.deleted.cal_events ?? 0,
      more: !swept.done,
    };
  }

  const word = isProviderWord(c.provider) ? c.provider : null;
  const provider = word === null ? null : deps.providers.get(word);
  const gate = await inConnection(
    account,
    key,
    async ({ tx, held }) => {
      if (opts.save) {
        const [owed] = await tx
          .select({ id: calWrites.id })
          .from(calWrites)
          .innerJoin(
            calCalendars,
            and(eq(calCalendars.id, calWrites.calendarId), eq(calCalendars.accountId, calWrites.accountId)),
          )
          .where(
            and(
              eq(calWrites.accountId, key.accountId),
              eq(calCalendars.connectionId, key.id),
              writeOwedNow(),
            ),
          )
          .limit(1);
        if (!owed) return { kind: "empty" as const };
      }
      const on = await calendarEnabledAt(tx, key.accountId);
      if (on === null || word === null || provider === null) {
        await holdConnectionUntil(tx, key, new Date(deps.clock.now() + OFF_RECHECK_MS));
        if (on === null) return { kind: "calendar_off" as const };
        // Said on the connection, so the person sees why it is not read; no request was made.
        await setConnectionState(tx, key, held, {
          status: held.status,
          errorCode: "provider_off",
          synced: false,
        });
        return { kind: "provider_off" as const };
      }
      const [replyClock] =
        word === "microsoft" && deps.drainWrites !== undefined
          ? await tx
              .select({ startedAt: sql<string>`clock_timestamp()::text` })
              .from(calConnections)
              .where(and(eq(calConnections.id, key.id), eq(calConnections.accountId, key.accountId)))
          : [];
      return {
        kind: "open" as const,
        held,
        repliesBefore: replyClock?.startedAt,
        sealed: await sealedCredentialOf(tx, key, word),
        calendars: await storedCalendars(tx, key),
        own: await ownOrganizerAddresses(tx, key.accountId, held.principal),
      };
    },
    { lock: "no key update" },
  );
  if (gate === "gone") return { kind: "gone" };
  if (gate.kind === "empty")
    return { kind: "synced", calendars: 0, pages: 0, changed: 0, dropped: 0, more: true, writesOwedAt: null };
  if (gate.kind !== "open") return { kind: "off", why: gate.kind };
  // Both gates said yes: the word and the provider are known from here on.
  const w = word!;
  const p = provider!;

  // Before anybody is asked: a sign-in that waits for the person must not keep the stored hours wrong.
  const zoned = opts.save
    ? { changed: 0, more: false }
    : await readStoredZones(deps, account, key, w, gate, { signal, yieldAsked: opts.yieldAsked });
  if (typeof zoned === "string") return { kind: zoned };
  // The connection stays due, and its next turn goes on here: a refused sign-in would end its turns before the last file.
  if (zoned.more)
    return { kind: "synced", calendars: 0, pages: 0, changed: zoned.changed, dropped: 0, more: true };

  const opened = await openPassSignIn(deps, { db: account, key }, gate.sealed, gate.held, w, p);
  if (!opened.ok) {
    forgetCalendarBearer(deps.memory, key);
    return settleConnection(deps, account, key, null, opened.word, null);
  }
  const knownCalDav = w === "caldav" && gate.calendars.length > 0;
  const hasRead = (gate.held.lastSyncedAt?.getTime() ?? 0) >= (gate.sealed?.storedAt.getTime() ?? Infinity);
  const signIn: PassSignIn = knownCalDav
    ? { ...opened.signIn, connection: { ...opened.signIn.connection, established: true } }
    : opened.signIn;
  const db = credentialBound(account, key, signIn.stillStored);
  const interrupted = () => ({ kind: signIn.superseded() ? ("superseded" as const) : ("gone" as const) });
  const resourceFault = (reason: string): string =>
    reason === "sign_in_refused" && signIn.tradeRefusal() === null && signIn.dropBearer()
      ? "unavailable"
      : reason;

  const { lookupAt, eventHoldAt } = discoveryTimes(knownCalDav ? gate.held.listToken : null);
  let discoveryAt = lookupAt;
  const eventHold =
    eventHoldAt !== undefined &&
    eventHoldAt > deps.clock.now() &&
    eventHoldAt === gate.held.nextPollAt?.getTime() &&
    gate.held.errorCode !== null
      ? eventHoldAt
      : undefined;
  let incomplete: { readonly retryAfterMs: number | null } | undefined;
  const markIncomplete = (retryAfterMs: number | null) => {
    incomplete = { retryAfterMs: Math.max(incomplete?.retryAfterMs ?? 0, retryAfterMs ?? 0) || null };
    deps.memory.unlisted.delete(key.id);
  };
  const legacyHold =
    knownCalDav &&
    gate.held.status === "failing" &&
    CALDAV_LEGACY_LOOKUP_FAULTS.includes(gate.held.errorCode ?? "") &&
    gate.held.listToken === null &&
    (gate.held.nextPollAt?.getTime() ?? 0) > deps.clock.now();
  const settle = (
    reason: string,
    retryAfterMs: number | null,
    discovery = false,
    retryHostFor: string | null = null,
    refused = discovery ? LISTING : WRITES,
  ) => {
    const wait = incomplete?.retryAfterMs ?? 0;
    if (discovery) retryAfterMs = Math.max(wait, retryAfterMs ?? 0) || retryAfterMs;
    else if (incomplete) discoveryAt = discoveryRetry(deps, key.id, wait).untilMs;
    return settleConnection(
      deps,
      db,
      key,
      signIn,
      reason,
      retryAfterMs,
      retryHostFor,
      knownCalDav
        ? { discovery, discoveryAt, eventHold, legacyHold, refused: hasRead ? refused : null }
        : undefined,
    );
  };
  const before = hasRead ? undefined : deps.memory.signInRefusals.get(key.id);
  if (before !== undefined) {
    // The refused words' wait ends with them: the listing is due when it was before.
    discoveryAt = before.listAt;
    deps.memory.signInRefusals.delete(key.id);
  }
  const rests = signInRests(deps, key.id);
  if (rests !== undefined) {
    deps.memory.failures.delete(key.id);
    discoveryAt = notBefore(discoveryAt, deps.clock.now() + rests);
    return wakes(await settle("unavailable", rests));
  }

  const oauth = w === "google" || w === "microsoft";
  let principal = gate.held.principal;
  let schedulingAddresses = w === "caldav" ? (gate.held.organizerAddresses ?? []) : [];
  let identityAmbiguous = oauthIdentityAmbiguous(w, gate.held.organizerAddresses);
  let owners = gate.own;
  let changed = zoned.changed;
  let calendars = gate.calendars;
  let missing: readonly string[] | null = null;
  /** The provider answered a calendar listing this turn, even if the list was empty. */
  let freshList = false;
  /** What the sign-in was taken for this turn. */
  const took: string[] = [];
  let duplicates: readonly DuplicateCalendar[] = [];
  const listingContext = { db, key, memory: deps.memory, halted: deps.halted };
  const listedAt = deps.memory.listedAt.get(key.id);
  // A subscription is one calendar whose id never changes, and listing it fetches its whole file: it is
  // listed once, while it has no row, and from then on asked only as often as the file itself wishes.
  const listsAgain =
    w !== "ics" &&
    (legacyHold ||
      deps.clock.now() >= (discoveryAt ?? (listedAt === undefined ? 0 : listedAt + LIST_EVERY_MS)));
  if (w === "caldav" && (listsAgain || gate.held.organizerAddresses === null || principal === null)) {
    const identity = await p.reader.checkSignIn(signIn.connection, signal);
    if (stopping()) return { kind: "halted" };
    if (signIn.superseded()) return { kind: "superseded" };
    // Withdraw cached aliases if a new discovery is ambiguous or cannot bind the principal.
    if (!identity.ok && identity.reason !== "unreadable" && identity.reason !== "no_service")
      return settle(identity.reason, identity.retryAfterMs, true);
    const addresses =
      !identity.ok || identity.value.principal === null
        ? []
        : [
            ...new Set(
              identity.value.addresses.flatMap((value) => {
                const address = organizerPrincipalAddress(value);
                return address && address.length <= 254 && !/[\s<>?,]/.test(address) ? [address] : [];
              }),
            ),
          ]
            .sort()
            .slice(0, 32);
    const found = identity.ok ? identity.value.principal : null;
    const refreshed = await inConnection(
      db,
      key,
      async ({ tx, held }) => {
        if (
          found !== null &&
          held.principal !== null &&
          !sameCalDavPrincipal(held.principal, found, held.organizerAddresses, addresses)
        ) {
          return "different_account";
        }
        const bound = found ?? held.principal;
        if (
          held.principal !== bound ||
          JSON.stringify(held.organizerAddresses) !== JSON.stringify(addresses)
        ) {
          await tx
            .update(calConnections)
            .set({ principal: bound, organizerAddresses: addresses })
            .where(and(eq(calConnections.accountId, key.accountId), eq(calConnections.id, key.id)));
          await publishCalendarOrganizerChanges(
            tx,
            key.accountId,
            key.id,
            held.organizerAddresses ?? [],
            addresses,
          );
        }
        return bound;
      },
      { lock: "no key update" },
    );
    if (refreshed === "gone") return interrupted();
    if (refreshed === "different_account")
      return settleConnection(deps, db, key, signIn, "sign_in_refused", null);
    if (!identity.ok) return settle(identity.reason, identity.retryAfterMs, true);
    if (found === null && refreshed !== null) return settle("unreadable", null, true);
    if (knownCalDav && identity.incomplete) markIncomplete(identity.incomplete.retryAfterMs);
    principal = refreshed;
    schedulingAddresses = addresses;
  }
  if (calendars.length === 0 || listsAgain) {
    const listed = await p.reader.listCalendars(signIn.connection, signal);
    if (stopping()) return { kind: "halted" };
    if (signIn.superseded()) return { kind: "superseded" };
    if (!listed.ok) return settle(resourceFault(listed.reason), listed.retryAfterMs, true);
    if (knownCalDav && listed.incomplete) markIncomplete(listed.incomplete.retryAfterMs);
    if (incomplete === undefined) {
      discoveryAt = undefined;
      deps.memory.failures.delete(`discovery:${key.id}`);
    }
    if (oauth && listed.principal !== undefined) {
      const found = listed.principal;
      const ambiguous = found === null;
      if (found !== null && principal !== null && found !== principal) {
        return settleConnection(deps, db, key, signIn, "sign_in_refused", null);
      }
      if (identityAmbiguous !== ambiguous || (found !== null && principal !== found)) {
        const refreshed = await inConnection(
          db,
          key,
          async ({ tx, held }) => {
            if (found !== null && held.principal !== null && held.principal !== found)
              return "different_account";
            const bound = found ?? held.principal;
            const marked = oauthIdentityAmbiguous(w, held.organizerAddresses);
            if (bound !== held.principal || marked !== ambiguous) {
              await tx
                .update(calConnections)
                .set({ principal: bound, organizerAddresses: ambiguous ? [] : null })
                .where(and(eq(calConnections.accountId, key.accountId), eq(calConnections.id, key.id)));
              if (!ambiguous) {
                // Even unchanged revisions need their attendee projected for the newly verified identity.
                await tx
                  .update(calCalendars)
                  .set({ syncToken: null, nextPollAt: null, readCheckpoint: null, readOwner: null })
                  .where(
                    and(eq(calCalendars.accountId, key.accountId), eq(calCalendars.connectionId, key.id)),
                  );
              }
              await publishCalendarOrganizerChanges(
                tx,
                key.accountId,
                key.id,
                held.principal === null ? [] : [held.principal],
                bound === null ? [] : [bound],
                marked !== ambiguous,
              );
            }
            return {
              principal: bound,
              calendars: await storedCalendars(tx, key),
              owners: await ownOrganizerAddresses(tx, key.accountId, bound),
            };
          },
          { lock: "no key update" },
        );
        if (refreshed === "gone") return interrupted();
        if (refreshed === "different_account")
          return settleConnection(deps, db, key, signIn, "sign_in_refused", null);
        principal = refreshed.principal;
        identityAmbiguous = ambiguous;
        calendars = refreshed.calendars;
        owners = refreshed.owners;
        releaseReadings(deps.memory, key.id);
      }
      if (ambiguous && principal !== null) return settleConnection(deps, db, key, signIn, "unreadable", null);
    }
    const applied = await applyListing(
      listingContext,
      listed.value,
      calendars,
      (id) => calendarKey(w, id),
      incomplete !== undefined,
    );
    if (!applied.ok) return applied.why === "gone" ? interrupted() : { kind: applied.why };
    freshList = true;
    took.push(LISTING);
    changed += applied.changed;
    if (incomplete === undefined) {
      missing = applied.missing;
      duplicates = applied.duplicates;
    }
    // A recovery lookup during an event hold leaves the ordinary listing due on its own schedule.
    if (eventHold === undefined) remember(deps.memory.listedAt, key.id, deps.clock.now());
  }

  // A lookup can be due during an event hold. Keep the hold and leave removals until a turn
  // that can first drain the pending writes.
  if (eventHold !== undefined) {
    if (missing !== null) remember(deps.memory.unlisted, key.id, new Set(missing));
    if (incomplete) discoveryAt = discoveryRetry(deps, key.id, incomplete.retryAfterMs ?? 0).untilMs;
    const settled = await inConnection(
      db,
      key,
      ({ tx }) => storeProviderSchedule(tx, key, discoveryToken(discoveryAt, eventHold)),
      { lock: "no key update" },
    );
    return settled === "gone"
      ? interrupted()
      : { kind: "synced", calendars: 0, pages: 0, changed, dropped: 0, more: false };
  }

  // A due listing refreshes access before the drain checks each queued write.
  let drainNext: Date | null = null;
  let accessChanges = 0;
  if (deps.drainWrites !== undefined && !identityAmbiguous && (w === "ics" || principal !== null)) {
    const drained = await deps.drainWrites({
      ...(opts.save && { turnMs: opts.saveTurnMs ?? 5000 }),
      db,
      key,
      provider: p,
      connection: signIn.connection,
      signal,
      moveDestination: (calendarId, checkAccess) =>
        openMoveDestination(deps, db, calendarId, key, signIn, checkAccess, signal),
    });
    if (signIn.superseded()) return { kind: "superseded" };
    const asked = drained.nextAttemptAt;
    accessChanges = drained.accessChanges ?? 0;
    changed += accessChanges;
    // A time no clock holds would make this turn's settle throw, every turn: such an answer asks for nothing.
    drainNext = asked !== null && Number.isFinite(asked.getTime()) ? asked : null;
    if (stopping()) return { kind: "halted" };
    if (turnOverdue(signal)) return settle("timeout", null);
    // The provider asked a write to wait: nothing more of the connection is asked before that has passed, its readings neither.
    if (drained.wait !== undefined)
      return settle(resourceFault(drained.wait.word), drained.wait.retryAfterMs);
    if (drainNext === null) took.push(WRITES);
  }

  /** Calendars this turn's listing removed: the channels of a provider's notices that rang for them are ended, though nothing was read. */
  let removedCalendars = 0;
  if (missing !== null) {
    const merged = await mergeDuplicateCalendars(listingContext, duplicates);
    if (!merged.ok) return merged.why === "gone" ? interrupted() : { kind: merged.why };
    changed += merged.changed;
    const pruned = await pruneUnlistedCalendars(listingContext, missing);
    if (!pruned.ok) return pruned.why === "gone" ? interrupted() : { kind: pruned.why };
    changed += pruned.changed;
    removedCalendars = pruned.removed;
  }
  if (freshList || accessChanges > 0) {
    const again = await inConnection(db, key, ({ tx }) => storedCalendars(tx, key));
    if (again === "gone") return interrupted();
    calendars = again;
  }

  const turn = opts.save
    ? { pages: 0, ms: 0 }
    : (opts.budget ?? deps.turn ?? { pages: TURN_PAGES, ms: TURN_MS });
  const budget: TurnBudget = {
    yieldAsked: opts.yieldAsked,
    pagesLeft: turn.pages,
    deadline: deps.clock.now() + turn.ms,
  };
  const noticeInput = { db, key, provider: p, connection: signIn.connection, calendars, signal };
  const noticeCoverage = await coverageForTurn(budget.pagesLeft, deps, noticeInput);
  const reading: ReadingContext = {
    deps,
    db,
    key,
    word: w,
    provider: p,
    signIn,
    signal,
    budget,
    rereads: { left: REREADS_PER_PASS },
    ...(noticeCoverage === undefined ? {} : { noticeCoverage }),
    map: {
      zones: deps.zones,
      ownAddresses: identityAmbiguous ? new Set<string>() : owners,
      principal,
      schedulingAddresses,
    },
  };
  let pages = 0;
  let dropped = 0;
  let read = 0;
  let more = opts.save === true;
  const completed: string[] = [];
  /** A calendar's reading found no place to be kept: it stays due, and the connection looks again shortly. */
  let crowded = false;
  const deferred: string[] = [];
  let upgradeDue = upgradeAt(gate.held.listToken);
  const needsUpgrade = p.reader.needsTokenUpgrade;
  const upgrades =
    needsUpgrade && calendars.some((cal) => cal.syncToken === null && cal.errorCode !== "ended")
      ? await firstReadUpgrades(db, key, needsUpgrade)
      : new Set<string>();
  if (upgrades === "gone") return interrupted();
  for (const cal of calendars) {
    if (cal.errorCode === "ended") upgrades.delete(cal.id);
    else if (cal.syncToken !== null && needsUpgrade?.(cal.syncToken)) upgrades.add(cal.id);
  }
  const olderOutlookReader =
    w === "microsoft" &&
    calendars.some(
      (cal) =>
        cal.errorCode !== "ended" &&
        cal.syncToken !== null &&
        cal.readerRevision !== readerRevisionFor(cal.access, w, p.reader.revision),
    );
  // Both rollout triggers share one slice for the entire Outlook connection, including delta.
  const paced = upgrades.size > 0 || olderOutlookReader || upgradeDue > deps.clock.now();
  const ordered = paced
    ? [...calendars].sort((a, b) => (a.nextPollAt?.getTime() ?? 0) - (b.nextPollAt?.getTime() ?? 0))
    : calendars;
  for (const cal of ordered) {
    if (cal.errorCode === "ended") continue;
    const open = deps.memory.readings.has(cal.id);
    if (!open && cal.nextPollAt !== null && cal.nextPollAt.getTime() > deps.clock.now()) continue;
    if (stopping()) return { kind: "halted" };
    if (turnOverdue(signal)) return settle("timeout", null);
    if (paced && upgradeDue > deps.clock.now()) {
      deferred.push(cal.id);
      continue;
    }
    if (budget.yieldAsked?.() || budget.pagesLeft <= 0 || deps.clock.now() >= budget.deadline) {
      more = true;
      break;
    }
    const upgradingToken = upgrades.has(cal.id);
    let reservation: string | undefined;
    if (paced) {
      const reserved = await inConnection(
        db,
        key,
        async ({ tx, held }) => {
          const now = deps.clock.now();
          const until = upgradeAt(held.listToken);
          if (until > now) return { until };
          // Keep the allowance spent even if the worker stops during the request.
          const at = now + TURN_HARD_MS + MS_TOKEN_UPGRADE_INTERVAL_MS;
          const token = MS_UPGRADE_PREFIX + at;
          await storeProviderSchedule(tx, key, token);
          return { until: at, token };
        },
        { lock: "no key update" },
      );
      if (reserved === "gone") return interrupted();
      reservation = reserved.token;
      upgradeDue = reserved.until;
      if (reservation === undefined) {
        deferred.push(cal.id);
        continue;
      }
    }
    const r = await readCalendar(
      {
        ...reading,
        map: {
          ...reading.map,
          ownCalendar: cal.access === "owner",
          sharedWritableCalendar: cal.access === "writer",
        },
        ...(upgradingToken && { upgradingToken: true as const }),
        ...(paced && { paced: true as const }),
      },
      cal,
    );
    if (r.kind === "gone") return interrupted();
    if (r.kind === "halted" || r.kind === "superseded") return { kind: r.kind };
    if (reservation !== undefined) {
      const next = await inConnection(
        db,
        key,
        async ({ tx, held }) => {
          if (held.listToken !== reservation) return upgradeAt(held.listToken);
          const at = deps.clock.now() + MS_TOKEN_UPGRADE_INTERVAL_MS;
          await storeProviderSchedule(tx, key, MS_UPGRADE_PREFIX + at);
          if (r.kind === "more") await holdCalendarUntil(tx, key, cal.id, new Date(at));
          return at;
        },
        { lock: "no key update" },
      );
      if (next === "gone") return interrupted();
      upgradeDue = next;
    }
    pages += r.pages;
    changed += r.changed;
    if (r.kind === "more") {
      if (paced) {
        deferred.push(cal.id);
        continue;
      }
      more = true;
      break;
    }
    if (r.kind === "no_place") {
      crowded = true;
      continue;
    }
    if (r.kind === "waiting") continue;
    if (r.kind === "done") {
      if (gate.repliesBefore !== undefined) completed.push(cal.id);
      read += 1;
      took.push(cal.id);
      dropped += r.dropped;
      deps.memory.failures.delete(`calendar:${cal.id}`);
      deps.memory.failures.delete(`host:${cal.id}`);
      continue;
    }
    if (actsOnConnection(r.word, w)) {
      if (w === "ics" && r.word === "ended")
        await holdCalendar(db, key, cal, "ended", new Date(deps.clock.now() + WAIT_DAY_MS));
      const retryHost = w === "caldav" && r.word === "host_changed" && r.continuing === true;
      return settle(
        resourceFault(r.word),
        r.retryAfterMs,
        r.duringDiscovery === true,
        retryHost ? cal.id : null,
        cal.id,
      );
    }
    if ((await settleCalendar(deps, db, key, cal, r.word, r.retryAfterMs, upgradingToken)) === "gone")
      return interrupted();
    if (knownCalDav && r.duringDiscovery) markIncomplete(r.retryAfterMs);
  }

  if (incomplete) discoveryAt = discoveryRetry(deps, key.id, incomplete.retryAfterMs ?? 0).untilMs;

  const settled = await inConnection(
    db,
    key,
    async ({ tx, held }) => {
      if (opts.save) {
        // A save turn read nothing: the connection's word, its stamps and its wait are the last read's, and only a
        // read changes them. A write's own next try may ask for the connection sooner than it stands, never later.
        const nowMs = deps.clock.now();
        const standing = held.nextPollAt?.getTime() ?? nowMs;
        const sooner =
          drainNext === null ? standing : Math.max(nowMs, Math.min(standing, drainNext.getTime()));
        if (sooner < standing) await holdConnectionUntil(tx, key, new Date(sooner));
        // A listing this turn asked for keeps its schedule as a read's close would write it, so the read that follows does not ask again.
        const listing = discoveryAt === undefined ? null : discoveryToken(discoveryAt);
        if (knownCalDav && listing !== held.listToken) {
          await tx
            .update(calConnections)
            .set({ listToken: listing })
            .where(and(eq(calConnections.id, key.id), eq(calConnections.accountId, key.accountId)));
        }
        return;
      }
      const [next] = await tx
        .select({
          at: sql<
            number | null
          >`floor(extract(epoch from min(coalesce(${calCalendars.nextPollAt}, now()))) * 1000)`,
        })
        .from(calCalendars)
        .where(
          and(
            eq(calCalendars.accountId, key.accountId),
            eq(calCalendars.connectionId, key.id),
            or(isNull(calCalendars.errorCode), ne(calCalendars.errorCode, "ended")),
            deferred.length ? notInArray(calCalendars.id, deferred) : undefined,
          ),
        );
      const nowMs = deps.clock.now();
      let at = next?.at === null || next?.at === undefined ? nowMs + LIST_EVERY_MS : Number(next.at);
      if (deferred.length > 0) at = Math.min(at, upgradeDue);
      if (drainNext !== null) at = Math.min(at, drainNext.getTime());
      // Someone asked for this connection while the turn ran (a press's wake after its drain, a retry): kept, never written over.
      const asked = held.nextPollAt?.getTime() ?? null;
      if (asked !== (gate.held.nextPollAt?.getTime() ?? null)) at = Math.min(at, asked ?? nowMs);
      if (more) at = nowMs;
      else if (crowded) at = Math.max(at, nowMs + READING_PLACE_WAIT_MS);
      at = Math.max(at, nowMs);
      // The listing is asked again within the hour whatever the calendars say; a subscription has no listing to ask for.
      if (w !== "ics")
        at = Math.min(at, discoveryAt ?? (deps.memory.listedAt.get(key.id) ?? nowMs) + LIST_EVERY_MS);
      await holdConnectionUntil(
        tx,
        key,
        new Date(at),
        knownCalDav ? (discoveryAt === undefined ? null : discoveryToken(discoveryAt)) : undefined,
      );
      await markConnectionRead(tx, key);
      await setConnectionState(tx, key, held, {
        status: "active",
        errorCode: null,
        synced: freshList || read > 0,
      });
    },
    { lock: "no key update" },
  );
  if (settled === "gone") return interrupted();
  // The count of failed reads is a read's to clear.
  if (!opts.save) {
    deps.memory.failures.delete(key.id);
    signInTaken(deps, key.id, took, calendars);
  }

  const replyWait =
    gate.repliesBefore !== undefined &&
    completed.length > 0 &&
    !identityAmbiguous &&
    principal !== null &&
    !stopping()
      ? await checkOutlookReplies(
          { db, key, provider: p, connection: signIn.connection, signal },
          reading.map,
          gate.repliesBefore,
          completed,
        )
      : undefined;
  if (replyWait !== undefined) {
    await inConnection(
      db,
      key,
      async ({ tx, held }) => {
        const until = Math.max(held.nextPollAt?.getTime() ?? 0, deps.clock.now() + replyWait);
        await holdConnectionUntil(tx, key, new Date(until));
      },
      { lock: "no key update" },
    );
  }

  // Invitations that came as an Outlook Web App link are looked up in this connection's own calendar.
  // What it finds or fails at is no part of the turn's outcome.
  if (replyWait === undefined && !more && p.invitations !== undefined && !stopping()) {
    try {
      await exchangeInvitationPass({
        db,
        key,
        provider: p,
        connection: signIn.connection,
        memory: deps.memory,
        zones: deps.zones,
        now: () => deps.clock.now(),
        signal,
        log: deps.log,
      });
    } catch (err) {
      deps.log.warn("calendar_exchange_invitations_failed", { accountId: key.accountId, err });
    }
  }

  const noticesOwed = deps.memory.noticesOwed.has(key.id);
  if (
    replyWait === undefined &&
    !more &&
    deps.notices !== undefined &&
    (read > 0 || removedCalendars > 0 || noticesOwed)
  ) {
    const live = calendars.filter((cal) => cal.errorCode !== "ended");
    const told = await deps.notices({
      db,
      key,
      provider: p,
      connection: signIn.connection,
      calendars: live,
      signal,
    });
    // Channels it could not end this turn are ended on the next, even where that turn reads nothing.
    if (told?.owed === true) remember(deps.memory.noticesOwed, key.id, true);
    else deps.memory.noticesOwed.delete(key.id);
  }
  return {
    kind: "synced",
    calendars: read,
    pages,
    changed,
    dropped,
    more,
    ...(deps.drainWrites && { writesOwedAt: drainNext?.getTime() ?? null }),
  };
}

/**
 * A word that acts on the whole connection, written, and the turn's end. A word that waits for
 * the person is written only where the stored sign-in is still the one this turn opened; a refusal
 * of this deployment's own registration in a trade waits for time, never for the person.
 */
async function settleConnection(
  deps: CalendarSyncDeps,
  db: ConnectionDb,
  key: ConnectionKey,
  signIn: PassSignIn | null,
  reason: string,
  retryAfterMs: number | null,
  retryHostFor: string | null = null,
  caldav?: {
    discovery: boolean;
    discoveryAt: number | undefined;
    eventHold: number | undefined;
    legacyHold: boolean;
    /** What a refused sign-in was refused for; null: these words have read nothing yet. */
    refused: string | null;
  },
): Promise<CalendarSyncOutcome> {
  const fault = faultWord(reason);
  if (caldav && fault === "sign_in_refused") {
    const wait =
      caldav.refused === null
        ? undefined
        : signInRefusedAgain(deps, key.id, caldav.refused, caldav.discoveryAt);
    if (wait !== undefined) {
      // Its own count decides how long, and when the person hears of it.
      deps.memory.failures.delete(key.id);
      return wakes(
        await settleConnection(
          deps,
          db,
          key,
          signIn,
          "unavailable",
          Math.max(wait, retryAfterMs ?? 0),
          null,
          { ...caldav, discoveryAt: notBefore(caldav.discoveryAt, deps.clock.now() + wait) },
        ),
      );
    }
    deps.memory.signInRefusals.delete(key.id);
  }
  const registrationRefused = fault === "sign_in_refused" && signIn?.tradeRefusal()?.reason === fault;
  // A listing that offers no calendars, like a refused registration, is a passing failure: retried quietly, never failing at once.
  const timing = registrationRefused || fault === "no_service" ? "unavailable" : fault;
  let act = WORD_PLAN[timing];
  if (act === "calendar_day" || act === "calendar_retry") act = "connection_day";
  const now = deps.clock.now();
  const outcome = await inConnection(
    db,
    key,
    async ({ tx, held }): Promise<CalendarSyncOutcome> => {
      if (act === "reconnect" || act === "ended") {
        await holdConnectionUntil(tx, key, new Date(now + WAIT_DAY_MS));
        await setConnectionState(tx, key, held, { status: "reconnect", errorCode: fault, synced: false });
        return { kind: "stopped", word: fault };
      }
      if (act === "off") {
        await holdConnectionUntil(tx, key, new Date(now + OFF_RECHECK_MS));
        await setConnectionState(tx, key, held, { status: held.status, errorCode: fault, synced: false });
        return { kind: "off", why: "provider_off" };
      }
      // A first page can succeed every time a refused continuation starts over.
      const retryHost = retryHostFor !== null;
      const retry = caldav?.discovery ? discoveryRetry(deps, key.id, retryAfterMs ?? 0) : undefined;
      const failures =
        retry?.failures ??
        (retryHost
          ? failed(deps, `host:${retryHostFor}`)
          : act === "retry"
            ? failed(deps, key.id)
            : FAILING_FROM);
      const wait =
        retryHost && failures < FAILING_FROM
          ? doublingWait(failures)
          : waitFor(timing, failures, retryAfterMs);
      const until =
        retry?.untilMs ??
        now +
          (caldav?.legacyHold && act === "connection_day"
            ? Math.min(wait, CALDAV_DISCOVERY_CEILING_MS)
            : wait);
      const discoveryAt = retry?.untilMs ?? caldav?.discoveryAt;
      if (caldav?.eventHold !== undefined) {
        await storeProviderSchedule(tx, key, discoveryToken(discoveryAt, caldav.eventHold));
        return { kind: "backed_off", word: fault, untilMs: until };
      }
      const eventHold = retry === undefined && discoveryAt !== undefined ? until : undefined;
      await holdConnectionUntil(tx, key, new Date(until), caldav && discoveryToken(discoveryAt, eventHold));
      await setConnectionState(tx, key, held, {
        status:
          failures >= FAILING_FROM || (retry !== undefined && act === "connection_day")
            ? "failing"
            : held.status,
        errorCode: fault,
        synced: false,
      });
      return { kind: "backed_off", word: fault, untilMs: until };
    },
    { lock: "no key update" },
  );
  if (caldav?.discovery && outcome !== "gone" && outcome.kind === "backed_off") {
    deps.memory.listedAt.delete(key.id);
    deps.memory.unlisted.delete(key.id);
  }
  return outcome === "gone" ? { kind: signIn?.superseded() ? "superseded" : "gone" } : outcome;
}

/** A word that acts on one calendar: its copy stays, its word is shown, and it waits. */
async function settleCalendar(
  deps: CalendarSyncDeps,
  db: ConnectionDb,
  key: ConnectionKey,
  cal: StoredCalendar,
  word: CalendarSyncFault,
  retryAfterMs: number | null,
  upgradingToken: boolean,
): Promise<"gone" | void> {
  const act = WORD_PLAN[word];
  const now = deps.clock.now();
  if (act === "ended") return holdCalendar(db, key, cal, "ended", new Date(now + WAIT_DAY_MS));
  if (act === "calendar_retry") {
    const n = failed(deps, `calendar:${cal.id}`);
    // A provider's page link refused again and again, or a token it no longer knows: read from no token.
    const reset = word === "token_gone" || (word === "page_link_refused" && n >= PAGE_LINK_RESET_AFTER);
    if (reset && word === "page_link_refused") deps.memory.failures.delete(`calendar:${cal.id}`);
    return holdCalendar(db, key, cal, word, new Date(now + waitFor(word, n, retryAfterMs)), {
      resetToken: reset && !upgradingToken,
    });
  }
  return holdCalendar(db, key, cal, word, new Date(now + waitFor(word, 1, retryAfterMs)));
}

/**
 * A TURN THAT THREW, said on its row, so that a connection nobody can read is seen and the roster
 * stops handing it over every tick. A fault of this program or of the store is nobody's sign-in:
 * the connection reads `unknown` and waits, doubling, `failing` from the third in a row. A key ring
 * that could not open the sign-in is the host's: the row waits and says nothing.
 *
 * Returns when the connection is asked again, or `null` where it is no longer there. It can throw
 * where the store itself is what failed; the caller then keeps the wait in its own memory.
 */
export async function calendarTurnFailed(
  deps: CalendarSyncDeps,
  c: DueConnection,
  err: unknown,
): Promise<number | null> {
  const db = passDb(deps.db, c.accountId);
  const key: ConnectionKey = { accountId: c.accountId, id: c.id };
  if (err instanceof CalendarKeyRingFault) {
    const until = deps.clock.now() + doublingWait(failed(deps, key.id));
    const held = await inConnection(db, key, ({ tx }) => holdConnectionUntil(tx, key, new Date(until)), {
      lock: "no key update",
    });
    return held === "gone" ? null : until;
  }
  const outcome = await settleConnection(deps, db, key, null, "unknown", null);
  return outcome.kind === "backed_off" ? outcome.untilMs : null;
}

/** A parked account's connection is looked at again at `until`, through its own binding; nothing a person sees moves. */
export async function parkConnection(
  pool: CalendarSyncDeps["db"],
  c: DueConnection,
  until: Date,
): Promise<void> {
  const key: ConnectionKey = { accountId: c.accountId, id: c.id };
  await inConnection(passDb(pool, c.accountId), key, ({ tx }) => holdConnectionUntil(tx, key, until), {
    lock: "no key update",
  });
}
