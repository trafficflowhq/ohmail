import type { ProfileChangeWire } from "@ohmail/wire";
import { and, eq, ne } from "drizzle-orm";
import {
  accountWritesHere, listProfileRequestsNaming, mailboxes, REFUSAL_VISIBLE_FOR_MS, type OrganizerRequestRow, type Tx,
} from "@trafficflow/db";

export type { ProfileChangeWire } from "@ohmail/wire";

/** The refusals that mean the holder's build could not read the record, and an unnamed one. */
const UNREADABLE: ReadonlySet<string | null> = new Set([null, "invalid_payload", "unhandled_kind", "malformed"]);

export interface ProfileChangeReading {
  change: ProfileChangeWire | null;
  /**
   * The sub-keys of `field` the holders last APPLIED, newest per key — the values a reader shows,
   * because its own row is never written. Empty on an install that organizes a mailbox.
   */
  applied: Record<string, unknown>;
  /** The mailboxes read here, each with who organizes it; none on an install that organizes a mailbox. */
  readers: ReadonlyMap<string, ProfileHolder>;
  /** The requests naming `field`, newest first, over those mailboxes. */
  requests: readonly OrganizerRequestRow[];
  /**
   * When {@link change} last moved: the newest request's own instant until every holder applied it, then the last
   * acknowledgment. An app that does not read `change` takes a moved instant for the answer to its request.
   */
  movedAt: Date | null;
  /** When this install was told to take over from the organizer: a save since then is written here. */
  takesOverSince: Date | null;
}

/** Who organizes a mailbox read here: one word per install, and since when. */
export interface ProfileHolder {
  key: string;
  since: Date | null;
}

/** A payload member as an object of sub-keys; the legacy posture string reads as `{ ohboxPolicy }`. */
function membersOf(field: string, row: OrganizerRequestRow): Record<string, unknown> | null {
  const v = (row.payload as Record<string, unknown>)[field];
  if (field === "screeningPreference" && (v === null || typeof v === "string")) return { ohboxPolicy: v };
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** The answer the newest request per mailbox gives, or `null` when there is nothing to say. */
function stateOf(
  latest: readonly OrganizerRequestRow[], nameOf: ReadonlyMap<string, string | null>, now: Date,
): ProfileChangeWire | null {
  if (latest.length === 0) return null;
  if (latest.some((r) => r.state === "pending" || r.state === "sent")) {
    return { state: "asked", holder: null, refusal: null };
  }
  const since = now.getTime() - REFUSAL_VISIBLE_FOR_MS;
  const refused = latest.find((r) => r.state === "refused" && (r.resolvedAt?.getTime() ?? 0) > since);
  if (refused) {
    return {
      state: "refused",
      holder: nameOf.get(refused.mailboxId) ?? null,
      refusal: UNREADABLE.has(refused.refusedReason) ? "unreadable" : "other",
    };
  }
  if (latest.every((r) => r.state === "applied")) return { state: "applied", holder: null, refusal: null };
  return null;
}

async function liveMailboxes(db: Tx, accountId: string) {
  return db.select({
    id: mailboxes.id, role: mailboxes.organizerRole, name: mailboxes.organizedByName,
    kind: mailboxes.organizedByKind, install: mailboxes.organizedByInstallId, since: mailboxes.organizedSince,
    takeoverAt: mailboxes.takeoverAuthorizedAt,
  }).from(mailboxes).where(and(eq(mailboxes.accountId, accountId), ne(mailboxes.status, "disabled")));
}

/** Newest first per mailbox, over the rows naming any of `fields`. */
function newestPerMailbox(rows: readonly OrganizerRequestRow[]): Map<string, OrganizerRequestRow> {
  const newest = new Map<string, OrganizerRequestRow>();
  for (const r of rows) if (!newest.has(r.mailboxId)) newest.set(r.mailboxId, r);
  return newest;
}

/**
 * An ACCOUNT-scoped setting — the Screening preference, the away responder, the dormancy window.
 * `applied` is filled for the first field only, from the requests holders acknowledged.
 */
export async function readProfileChange(
  db: Tx, accountId: string, field: string | readonly string[], now: Date,
): Promise<ProfileChangeReading> {
  const fields = typeof field === "string" ? [field] : field;
  const live = await liveMailboxes(db, accountId);
  if (live.length === 0 || live.some((m) => m.role === "organizer")) {
    return { change: null, applied: {}, readers: new Map(), requests: [], movedAt: null, takesOverSince: null };
  }
  const nameOf = new Map(live.map((m) => [m.id, m.name ?? null]));

  const rows = (await listProfileRequestsNaming(db, accountId, fields)).filter((r) => nameOf.has(r.mailboxId));

  const applied: Record<string, unknown> = {};
  for (const r of rows) {
    if (r.state !== "applied") continue;
    for (const [k, v] of Object.entries(membersOf(fields[0]!, r) ?? {})) if (!(k in applied)) applied[k] = v;
  }
  // Each organizer's own newest answer; one that takes no change has a refused row from the save itself.
  // A refusal nobody was ever asked about goes with the organizer it was written for.
  const latest = [...newestPerMailbox(rows).values()].filter((r) => {
    const since = r.state === "refused" && r.sentAt === null ? live.find((m) => m.id === r.mailboxId)?.since : null;
    return !since || since <= r.decidedAt;
  });
  const change = stateOf(latest, nameOf, now);
  const takeovers = live.flatMap((m) => m.takeoverAt === null ? [] : [m.takeoverAt.getTime()]);
  const answered = latest.map((r) => (r.resolvedAt ?? r.decidedAt).getTime());
  return {
    change, applied, requests: rows,
    // Two installs can carry one name: the install's own id tells them apart where it is known.
    readers: new Map(live.map((m) => [m.id, { key: m.install ?? (m.name === null ? m.id : JSON.stringify([m.kind, m.name])), since: m.since }])),
    movedAt: change?.state === "applied" ? new Date(Math.max(...answered)) : rows[0]?.decidedAt ?? null,
    takesOverSince: takeovers.length > 0 && await accountWritesHere(db, accountId) ? new Date(Math.min(...takeovers)) : null,
  };
}

/**
 * A PER-MAILBOX setting — the signature. Each mailbox this install does not organize answers
 * on its own: a mixed account still sends a signature to that mailbox's holder alone.
 */
export async function readMailboxProfileChanges(
  db: Tx, accountId: string, fields: readonly string[], now: Date,
): Promise<Record<string, ProfileChangeWire>> {
  const live = (await liveMailboxes(db, accountId)).filter((m) => m.role !== "organizer");
  if (live.length === 0) return {};
  const nameOf = new Map(live.map((m) => [m.id, m.name ?? null]));
  const rows = (await listProfileRequestsNaming(db, accountId, fields)).filter((r) => nameOf.has(r.mailboxId));
  const out: Record<string, ProfileChangeWire> = {};
  for (const [mailboxId, row] of newestPerMailbox(rows)) {
    const change = stateOf([row], nameOf, now);
    if (change) out[mailboxId] = change;
  }
  return out;
}
