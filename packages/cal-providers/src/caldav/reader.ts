/**
 * CalDAV read behind the port, by the standards and for any server that keeps them: who is signed
 * in, the calendars for events, and one calendar's stored objects by the server's own token for
 * what changed (RFC 6578), or by its members' tags where it keeps no token.
 *
 * A stored object is handed over whole: its text as the server keeps it, its tag, and every event
 * the calendar core reads from it, a series and its changed days as several items of one address.
 * Nothing is expanded here.
 *
 * A reading in pages resumes after the last address handed out. A bounded uncut inventory can
 * be retained for the reading's lifetime. The pass ends with the token of its first listing:
 * an object that changes while the pass runs is told again by the next round.
 *
 * The hosts the server names and the discovery used to recover them are cached for ONE TURN, with
 * the `Connection` object the caller made for it. Only those hosts and the typed origin receive
 * the sign-in (`hosts.ts`).
 *
 * A listing the server itself cut short is read on only while the server lists it as it did: under
 * the token it handed back, or, where it words that token anew at every answer, with every member
 * handed out so far listed exactly as it was handed out. Otherwise that cut begins again.
 */
import { createHash } from "node:crypto";
import { DEFAULT_LIMITS, inKnownZones, readCalendar, type ZoneSource } from "@ohmail/cal-core";
import { CURSOR_MAX_CHARS, MAX_PAGES_PER_CALL, MAX_PAGE_LIMIT, TOKEN_MAX_CHARS } from "../limits.js";
import type { Answer, CalendarInfo, CalendarReader, IncompleteDiscovery, ChangeItem, ChangePage, ChangeToken, Connection, LeftReason } from "../port.js";
import type { AdapterDeps } from "../request/index.js";
import { hopOf } from "../request/shape.js";
import { addressOf, finding, refuse, samePlaceAt, tlsAlone, type Refused, type Session } from "./ask.js";
import { findHomes, findPrincipal, typedAddress, type Typed } from "./discover.js";
import { turnHostsOf } from "./hosts.js";
import { askHome, calendarsOf, collectionWriteAccess, fetchMembers, listBySync, listByTags, tagOf, type FoundMembers, type Listed, type Listing } from "./report.js";

/**
 * Multiget reports one page may send. One is the rule. More are sent only where an answer was past
 * the ceiling on bytes and the request was halved: eight halvings take a full page to one object,
 * and a dozen objects can then still be asked for one by one. A page that has spent them ends
 * there and the next one goes on. Never fewer than nine, or a page could end having read nothing.
 */
export const MAX_FETCHES_PER_PAGE = MAX_PAGES_PER_CALL;

const SYNC = "sync:";
const TAG = "ctag:";

/**
 * Statuses a server answers a sync report with when it does not know the token (RFC 6578 section
 * 3.2 names 403; servers also write 400, 409 and 412), or does not have the report (405, 415, 501).
 * With a token named the token is gone; with none the collection is read by its members' tags.
 */
const REFUSES_THE_REPORT: ReadonlySet<number> = new Set([400, 403, 405, 409, 412, 415, 501]);

/** Where a reading in pages stands. All of it is in the cursor a caller hands back. */
interface Standing {
  /** How the calendar is listed: by the sync report, or by its members' tags. */
  readonly way: "sync" | "tags";
  /** The reading began from no token, or from a tag that no longer stands: its pages are the whole calendar. */
  readonly whole: boolean;
  /** The token the sync report is asked with; empty for none. */
  readonly from: string;
  /** The address the page before ended with: the listing is cut after it. `null` at a listing's start. */
  readonly after: string | null;
  /** The token (or tag) of this listing as it was first asked. */
  readonly first: string | null;
  /** Digest of a cut's delivered prefix, or empty if unprovable. `null` means no cut. */
  readonly told: string | null;
}

const CURSOR_VERSION = 1;

function writeCursor(at: Standing): string | null {
  const text = JSON.stringify([CURSOR_VERSION, at.way, at.whole, at.from, at.after, at.first, at.told]);
  return text.length <= CURSOR_MAX_CHARS ? text : null;
}

function readCursor(text: string): Standing | null {
  if (text.length > CURSOR_MAX_CHARS) return null;
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    // No cursor of this reader's: the caller begins again.
    return null;
  }
  if (!Array.isArray(read) || read.length !== 7 || read[0] !== CURSOR_VERSION) return null;
  const [, way, whole, from, after, first, told] = read as unknown[];
  if ((way !== "sync" && way !== "tags") || typeof whole !== "boolean" || typeof from !== "string") return null;
  if ((after !== null && typeof after !== "string") || (first !== null && typeof first !== "string") || (told !== null && typeof told !== "string")) return null;
  return { way, whole, from, after, first, told };
}

/** Where a reading begins from a caller's token; `null` for a token that is none of this reader's. */
function standingOf(since: ChangeToken | null): Standing | null {
  if (since === null) return { way: "sync", whole: true, from: "", after: null, first: null, told: null };
  if (since.provider !== "caldav" || since.value.length > TOKEN_MAX_CHARS) return null;
  if (since.value.startsWith(SYNC) && since.value.length > SYNC.length) return { way: "sync", whole: false, from: since.value.slice(SYNC.length), after: null, first: null, told: null };
  if (since.value.startsWith(TAG) && since.value.length > TAG.length) return { way: "tags", whole: true, from: since.value.slice(TAG.length), after: null, first: null, told: null };
  return null;
}

const pageSize = (asked: number): number => (Number.isFinite(asked) ? Math.min(Math.max(Math.trunc(asked), 1), MAX_PAGE_LIMIT) : 1);

/** How many of a listing's members stand at or before this address: where the page after it begins. */
function countUpTo(members: readonly Listed[], after: string): number {
  const next = members.findIndex((m) => m.id > after);
  return next === -1 ? members.length : next;
}

/**
 * What a listing says of its first `count` members, as one short text: of each its address, what
 * the listing calls it and its tag. Two listings that say the same of them give the same text.
 * `null` where a member that is there came without a tag: nothing then tells whether it still is
 * the object that was handed out.
 */
function toldOf(members: readonly Listed[], count: number): string | null {
  const hash = createHash("sha256");
  for (let i = 0; i < count; i++) {
    const member = members[i]!;
    if (member.kind === "changed" && member.tag === null) return null;
    hash.update(JSON.stringify([member.id, member.kind, member.tag]));
  }
  return hash.digest("base64url");
}

type Left = { readonly id: string; readonly reason: LeftReason };

/** One listed member as what a page holds of it. */
function take(member: Listed, found: FoundMembers, items: ChangeItem[], left: Left[], zones: ZoneSource): Refused | null | undefined {
  if (member.kind === "removed") items.push({ kind: "gone", id: member.id });
  else if (member.kind !== "changed") left.push({ id: member.id, reason: "unreadable" });
  else {
    const fetched = found(member);
    // A member the answer does not hold is left for the whole batch to be replayed.
    if (fetched === undefined) return undefined;
    if (fetched === "gone") items.push({ kind: "gone", id: member.id });
    else if ("ok" in fetched) {
      if (fetched.reason !== "unreadable") return fetched;
      left.push({ id: member.id, reason: "unreadable" });
    } else {
      const read = readCalendar(fetched.text, DEFAULT_LIMITS);
      if (!read.ok) left.push({ id: member.id, reason: read.reason });
      else {
        const version = fetched.tag ?? member.tag ?? "";
        const incomplete = read.dropped.length > 0;
        for (const event of inKnownZones(read.calendar.events, read.calendar.timezones, zones)) items.push({
          kind: "upsert", id: member.id, version, event, text: fetched.text,
          ...(incomplete && { resourceIncomplete: true }),
        });
        // Read with something left out: what was read is shown, and the object is named as one not to write back.
        if (incomplete) left.push({ id: member.id, reason: read.dropped[0]!.reason });
        // An object that holds no event (a task, or nothing any more) is none of a calendar's.
        else if (read.calendar.events.length === 0) items.push({ kind: "gone", id: member.id });
      }
    }
  }
  return null;
}

/** Where a server says the signed-in person's calendars are, and whether the sign-in had to turn to TLS alone on the way there. */
type Found = { readonly ok: true; readonly tlsOnly: boolean; readonly principal: string; readonly homes: readonly string[]; readonly addresses: readonly string[]; readonly incomplete?: IncompleteDiscovery; readonly retryAfterMs: number | null } | Refused;

const LOCATED = new WeakMap<Connection, Promise<Found>>();
/** The calendar homes as they answered when a turn followed them: the origins the server keeps the calendars at in that turn. */
const HOMES = new WeakMap<Connection, readonly string[]>();

/**
 * The discovery, whole (`discover.ts`, steps 1 to 3): asked of the sealed record's own starts with
 * the session of the discovery, so that the hosts the server names on the way are the turn's.
 */
async function find(s: Session, typed: Typed): Promise<Found> {
  const who = await findPrincipal(finding(s), typed);
  if (!who.ok) return who;
  const homes = await findHomes(who.session, who.principal);
  const retryAfterMs = Math.max(who.retryAfterMs ?? 0, homes.retryAfterMs ?? 0) || homes.retryAfterMs;
  if (!homes.ok) return homes.reason === "sign_in_refused" ? homes : refuse(homes.reason, retryAfterMs);
  return { ok: true, tlsOnly: who.session.auth.tlsOnly, principal: who.principal, homes: homes.homes,
    addresses: homes.addresses, retryAfterMs, ...((who.incomplete || homes.incomplete) && { incomplete: { retryAfterMs } }) };
}

/**
 * What a call asks with: the typed address read, the sign-in, and the hosts it may travel to in
 * this turn. THE ONE BUILDER OF A CALDAV SIGN-IN: the reader and the writer both make it here, and
 * the turn is the caller's `Connection` object (`hosts.ts`).
 */
export function caldavSession(deps: AdapterDeps, c: Connection, signal: AbortSignal): { readonly ok: true; readonly session: Session; readonly typed: Typed } | Refused {
  if (c.credential.kind !== "basic") return refuse("sign_in_refused");
  const typed = c.start === null ? null : typedAddress(c.start);
  if (typed === null) return refuse("address_invalid");
  const hosts = turnHostsOf(c, typed);
  const session: Session = {
    deps, signal, hosts, established: c.established,
    // Typed with TLS (`secured` is the TLS form of an address typed without): the password then never travels without it,
    // whatever address a server's answer or a caller's stored calendar names.
    auth: { credential: c.credential, admits: hosts.admits, tlsOnly: typed.secured === null },
    locate: async (refused) => {
      let lookup = LOCATED.get(c);
      if (lookup === undefined) {
        lookup = find(session, typed);
        LOCATED.set(c, lookup);
      }
      const found = await lookup;
      if (!found.ok) return refuse(found.reason, found.retryAfterMs, true);
      const to = hopOf(new URL(refused), null);
      if (hosts.admits(to)) return { ok: true, url: refused };
      const lookupHomes = await hosts.once(async () => {
        // An alias can redirect to the calendar's host. Follow the principal's homes at most once per turn.
        const discover = found.tlsOnly ? tlsAlone(session) : session;
        const answered: string[] = [];
        HOMES.set(c, answered);
        let failed: Refused | null = null;
        let incomplete = found.incomplete !== undefined;
        let wait = found.retryAfterMs ?? 0;
        for (const home of found.homes) {
          const admitted = hosts.admits(to);
          const answer = await askHome(discover, home);
          if (!answer.ok || c.established) wait = Math.max(wait, answer.retryAfterMs ?? 0);
          if (answer.ok) answered.push(answer.url);
          // The home that named the refused host failed: its word is the answer.
          else {
            incomplete = true;
            if (!admitted && hosts.admits(to)) failed = answer;
          }
        }
        return { failed, incomplete, retryAfterMs: wait || null };
      });
      if (lookupHomes.failed !== null) {
        const { reason, retryAfterMs } = lookupHomes.failed;
        return refuse(reason, reason === "sign_in_refused" ? retryAfterMs : lookupHomes.retryAfterMs, true);
      }
      if (hosts.admits(to)) return { ok: true, url: refused };
      // The server no longer names the stored host: the same place inside a home that answered this turn.
      for (const home of HOMES.get(c) ?? []) {
        const moved = samePlaceAt(refused, home);
        if (moved !== null && hosts.admits(hopOf(new URL(moved), null))) return { ok: true, url: moved };
      }
      return refuse("host_changed", lookupHomes.retryAfterMs, lookupHomes.incomplete ? true : undefined);
    },
  };
  return { ok: true, typed, session };
}

export function makeReader(deps: AdapterDeps): CalendarReader {
  const open = (c: Connection, signal: AbortSignal) => caldavSession(deps, c, signal);
  const inventories = new WeakMap<object, { readonly collection: string; readonly cursor: string; readonly listing: Listing }>();
  const discoveryFailures = new WeakSet<Refused>();
  function readRefusal(fault: Refused): Refused {
    const answer = refuse(fault.reason, fault.retryAfterMs);
    if (fault.duringDiscovery) discoveryFailures.add(answer);
    return answer;
  }


  async function homesOf(c: Connection, signal: AbortSignal) {
    const opened = open(c, signal);
    if (!opened.ok) return opened;
    const found = await find(opened.session, opened.typed);
    if (!found.ok) return found;
    // Where the discovery had to turn to TLS, the rest of the call keeps to it.
    return { ...found, session: found.tlsOnly ? tlsAlone(opened.session) : opened.session };
  }

  return {
    provider: "caldav",
    isDiscoveryFailure: (answer) => !answer.ok && discoveryFailures.has(answer),

    async readWriteAccess(c, cal, principal, signal) {
      const collection = addressOf(cal.id);
      const opened = open(c, signal);
      return collection !== null && opened.ok ? collectionWriteAccess(opened.session, collection, principal) : null;
    },

    async checkSignIn(c, signal) {
      const found = await homesOf(c, signal);
      if (!found.ok) return found;
      return { ok: true, value: { principal: found.principal, addresses: found.addresses },
        ...(found.incomplete && { incomplete: found.incomplete }) };
    },

    async listCalendars(c, signal) {
      const found = await homesOf(c, signal);
      if (!found.ok) return found;
      const calendars = new Map<string, CalendarInfo>();
      let incomplete = found.incomplete !== undefined;
      let wait = found.retryAfterMs ?? 0;
      for (const home of found.homes) {
        const listed = await calendarsOf(found.session, home, found.principal);
        if (c.established) wait = Math.max(wait, listed.retryAfterMs ?? 0);
        if (!listed.ok) return refuse(listed.reason, listed.reason === "sign_in_refused" ? listed.retryAfterMs
          : wait || listed.retryAfterMs);
        if (!listed.complete) incomplete = true;
        for (const calendar of listed.calendars) {
          const first = calendars.get(calendar.id);
          if (first === undefined) calendars.set(calendar.id, calendar);
          // A server that lists the same collection twice: the name and the zone may come only with the later copy. Each fills what the first copy lacked.
          else calendars.set(calendar.id, { ...first, name: first.name ?? calendar.name, zone: first.zone ?? calendar.zone });
        }
      }
      return { ok: true, value: [...calendars.values()], ...(incomplete && { incomplete: { retryAfterMs: wait || null } }) };
    },

    async readChanges(c, cal, since, page, signal): Promise<Answer<ChangePage>> {
      const collection = addressOf(cal.id);
      const opened = open(c, signal);
      if (!opened.ok) return opened;
      const s = opened.session;
      const began = page.cursor === null ? standingOf(since) : readCursor(page.cursor);
      if (began === null) return refuse("token_gone");
      if (collection === null) return refuse("not_found");
      const scope = page.scope;
      const remembered = scope === undefined ? undefined : inventories.get(scope);
      const cached = remembered?.collection === collection && remembered.cursor === page.cursor ? remembered.listing : undefined;
      // A failed request will reread the listing before retrying the same part.
      if (scope !== undefined) inventories.delete(scope);

      // The listing: what changed since the token, or everything.
      let way = began.way;
      const from = way === "sync" ? began.from : "";
      let tagBefore: string | null = null;
      if (way === "tags" && page.cursor === null) {
        // A round from a tag: while the collection's tag is the one the last reading ended with, nothing in it changed.
        const now = await tagOf(s, collection);
        if (!now.ok) return readRefusal(now);
        if (now.tag !== null && now.tag === began.from) {
          return { ok: true, value: { mode: "whole", unchanged: true, items: [], left: [], cursor: { kind: "end", token: since }, expanded: null, refreshMs: null } };
        }
        tagBefore = now.tag;
        // Changed: it is read whole, as from no token. A server that has learnt the sync report since is then read by it.
        way = "sync";
      }
      let listing: Listing;
      if (cached !== undefined) listing = cached;
      else if (way === "sync") {
        const listed = await listBySync(s, collection, from);
        if (listed.ok) listing = listed.listing;
        else if (listed.status === null || !REFUSES_THE_REPORT.has(listed.status)) return readRefusal(listed);
        else if (from !== "" || page.cursor !== null) return refuse("token_gone");
        else {
          // No token was named, so it is the report this collection does not take: it is read by its members' tags.
          const byTags = await listByTags(s, collection);
          if (!byTags.ok) return readRefusal(byTags);
          way = "tags";
          listing = byTags.listing;
        }
      } else {
        const listed = await listByTags(s, collection);
        if (!listed.ok) return readRefusal(listed);
        listing = listed.listing;
      }

      const after = began.after;
      let first = began.first;
      if (listing.cut && !listing.token) return refuse("unreadable");
      if (after !== null && (listing.cut || began.told !== null)) {
        const prefix = toldOf(listing.members, countUpTo(listing.members, after));
        const matches = prefix !== null && prefix === began.told;
        const sameUnprovableCut = began.told === "" && listing.cut && first === listing.token;
        // A different cut requires a new whole-reading generation, including its seen set.
        if (!matches && !sameUnprovableCut) return refuse("token_gone");
        first = listing.token;
      }
      // What the reading will end with: the token of this listing as it was first asked. A listing by tags that does not carry the collection's own tag ends with the one read before it.
      first ??= way === "tags" ? (listing.token ?? tagBefore) : listing.token;
      const checkTag = scope !== undefined && way === "tags" && began.after !== null && first !== null;
      if (checkTag && listing.token !== null && listing.token !== first) return refuse("token_gone");

      const limit = pageSize(page.limit);
      const begins = after === null ? 0 : countUpTo(listing.members, after);
      const rest = listing.members.slice(begins);
      const wanted = rest.slice(0, limit);
      // A wait the page itself names ends it whole: no object is asked for after the server said to wait.
      const wait = wanted.find((m) => m.retry !== undefined)?.retry;
      if (wait !== undefined) return wait;

      const items: ChangeItem[] = [];
      const left: Left[] = [];
      let done = 0;
      let size = wanted.length;
      for (let fetches = 0; done < wanted.length && fetches < MAX_FETCHES_PER_PAGE; ) {
        const batch = wanted.slice(done, done + size);
        const changed = batch.filter((m) => m.kind === "changed");
        let found: FoundMembers = () => undefined;
        if (changed.length > 0) {
          fetches++;
          const fetched = await fetchMembers(s, listing.url, changed, collection);
          if (fetched.ok) found = fetched.found;
          else if (fetched.reason !== "too_large") return readRefusal(fetched);
          else if (batch.length > 1) {
            // The answer was past a ceiling: half as many are asked for.
            size = Math.ceil(batch.length / 2);
            continue;
          } else {
            // One object alone is past it: it is left out by that word, and the calendar reads on.
            left.push({ id: batch[0]!.id, reason: "too_large" });
            done += 1;
            continue;
          }
        }
        let absent = false;
        for (const member of batch) {
          const taken = take(member, found, items, left, deps.zones);
          if (taken === undefined) absent = true;
          else if (taken !== null) return taken;
        }
        // An incomplete response is replayed from the same cursor after backoff; a partial page never advances it.
        if (absent) return refuse("unavailable");
        done += batch.length;
        // What fitted may fit twice over: the heavy object is behind.
        size *= 2;
      }

      let cursor: ChangePage["cursor"];
      if (done < rest.length) {
        const told = listing.cut ? (toldOf(listing.members, begins + done) ?? "") : null;
        const more = writeCursor({ way, whole: began.whole, from, after: wanted[done - 1]!.id, first, told });
        if (more === null) return refuse("too_large");
        cursor = { kind: "more", value: more };
        if (scope !== undefined && !listing.cut && first !== null && first !== "")
          inventories.set(scope, { collection, cursor: more, listing });
      } else if (listing.cut) {
        // More is to come from the token the server handed back. One that is the token it was asked with would be asked for ever.
        if (listing.token === from) return refuse("page_link_refused");
        const more = writeCursor({ way, whole: began.whole, from: listing.token!, after: null, first: null, told: null });
        if (more === null) return refuse("too_large");
        cursor = { kind: "more", value: more };
      } else {
        if (checkTag) {
          const current = await tagOf(s, collection);
          if (!current.ok) return readRefusal(current);
          if (current.tag !== first) return refuse("token_gone");
        }
        // A token longer than a caller keeps is none: the calendar is then read whole each round, which is slow and never wrong.
        const value = first === null || first === "" ? null : `${way === "sync" ? SYNC : TAG}${first}`;
        cursor = { kind: "end", token: value === null || value.length > TOKEN_MAX_CHARS ? null : { provider: "caldav", value } };
      }
      return { ok: true, value: { mode: began.whole ? "whole" : "delta", unchanged: false, items, left, cursor, expanded: null, refreshMs: null } };
    },
  };
}
