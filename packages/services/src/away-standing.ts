import type { AwayResponderEdit } from "@ohmail/wire";
import type { OrganizerRequestRow } from "@trafficflow/db";
import { PROFILE_APPLIED_MAX, readProfileApplied } from "@trafficflow/core/adapters/organizer-profile";
import {
  AWAY_ANSWERABLE_PILES, AWAY_AUDIENCES, AWAY_PILES_DEFAULT, AWAY_THROTTLES, awayEffectivePiles, canonicalDestination,
  isAwayPile, readAwayPiles, type AwayAudience, type AwayPile, type AwayThrottle,
} from "@trafficflow/core/mail";
import type { MailboxProfileRow } from "./dto/materialize.js";
import type { ProfileChangeReading } from "./profile-change.js";

/** How long an acknowledged change is shown over a copy that does not name it, as the rules are. */
const ACKNOWLEDGED_SHOWN_MS = 23 * 60 * 60 * 1000;

const OFF: AwayResponderEdit = {
  enabled: false, body: null, startsAt: null, endsAt: null,
  audience: "screened_in", throttle: "per_day", piles: [...AWAY_PILES_DEFAULT],
};

/** An instant or none; `undefined` for a value that is neither. */
function instant(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

/** The scope as the pass reads it: either spelling of the News pile, only what the audience admits, in one order. */
function scopeOf(stated: readonly string[], audience: AwayAudience): AwayPile[] {
  const scope: readonly string[] = awayEffectivePiles(stated.map(canonicalDestination).filter(isAwayPile), audience);
  return AWAY_ANSWERABLE_PILES.filter((pile) => scope.includes(pile));
}

/**
 * A responder as a published copy or a request states it, narrowed the way an import narrows it: a member this build
 * does not know reads as the narrow one. `null` where the whole cannot be read.
 */
export function statedAway(v: unknown): AwayResponderEdit | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const startsAt = instant(o.startsAt);
  const endsAt = instant(o.endsAt);
  if (startsAt === undefined || endsAt === undefined) return null;
  // A window that ends before it begins is refused by every install that reads it.
  if (startsAt !== null && endsAt !== null && startsAt > endsAt) return null;
  const audience = (AWAY_AUDIENCES as readonly unknown[]).includes(o.audience) ? o.audience as AwayAudience : "screened_in";
  const read = readAwayPiles(o.piles, "document");
  if (read.state === "unreadable") return null;
  return {
    enabled: o.enabled === true,
    body: typeof o.body === "string" ? o.body : null,
    startsAt, endsAt, audience,
    throttle: (AWAY_THROTTLES as readonly unknown[]).includes(o.throttle) ? o.throttle as AwayThrottle : "per_day",
    piles: read.state === "stated" ? scopeOf(read.piles, audience) : [...AWAY_PILES_DEFAULT],
  };
}

/** When the organizer answered a request. */
const answeredAt = (request: OrganizerRequestRow): number => (request.resolvedAt ?? request.decidedAt).getTime();

/** Whether the copy already carries what this request asked. One that names no requests is believed after a day. */
function inCopy(request: OrganizerRequestRow, copy: MailboxProfileRow, now: Date): boolean {
  if (request.decidedAt.getTime() <= now.getTime() - ACKNOWLEDGED_SHOWN_MS) return true;
  const ids = readProfileApplied((copy.doc as { applied?: unknown }).applied);
  return ids !== undefined && (ids.length >= PROFILE_APPLIED_MAX || ids.includes(request.id));
}

/**
 * THE RESPONDER IN FORCE ON AN ACCOUNT READ HERE: the one its organizer published, or the one the organizer
 * acknowledged from here while the copy does not carry it yet, or as long as there is no copy: then it is the last word
 * known. This install's own row is never written by its edits and says nothing about it. `null` where nobody said
 * anything readable, where one organizer was asked, has not said yes and published nothing, and where two of them differ:
 * one switch cannot say both.
 */
export function awayStanding(
  reading: Pick<ProfileChangeReading, "readers" | "requests">, copies: readonly MailboxProfileRow[], now: Date,
): AwayResponderEdit | null {
  const copyOf = new Map(copies.map((c) => [c.mailboxId, c]));
  const newest = new Map<string, { at: number; value: AwayResponderEdit }>();
  const silent = new Set<string>();
  for (const [mailboxId, holder] of reading.readers) {
    const held = copyOf.get(mailboxId);
    const copy = held !== undefined && held.doc !== null && typeof held.doc === "object" ? held : undefined;
    // An answer binds the organizer that gave it, not the one that took the mailbox over since.
    const request = reading.requests.find((r) => r.mailboxId === mailboxId && r.state === "applied"
      && (holder.since === null || holder.since.getTime() <= answeredAt(r)));
    const doc = copy?.doc as { awayResponder?: unknown; updatedAt?: unknown } | undefined;
    const acknowledged = request !== undefined && (copy === undefined || !inCopy(request, copy, now))
      ? statedAway((request.payload as { awayResponder?: unknown }).awayResponder) : null;
    const value = acknowledged
      ?? (doc === undefined ? null : doc.awayResponder === null || doc.awayResponder === undefined ? OFF : statedAway(doc.awayResponder));
    if (value === null) {
      const last = reading.requests.find((r) => r.mailboxId === mailboxId);
      if (last !== undefined && last.state !== "applied") silent.add(holder.key);
      continue;
    }
    const at = acknowledged !== null ? answeredAt(request!) : Date.parse(String(doc!.updatedAt)) || 0;
    // Mailboxes at one organizer have one responder: the newest word about it stands.
    if (at >= (newest.get(holder.key)?.at ?? -1)) newest.set(holder.key, { at, value });
  }
  if ([...silent].some((key) => !newest.has(key))) return null;
  const values = [...newest.values()].map((n) => n.value);
  return values.length > 0 && new Set(values.map((v) => JSON.stringify(v))).size === 1 ? values[0]! : null;
}
