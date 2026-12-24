/**
 * WHAT A PHONE FROM BEFORE THE SHARED SCREENS ASKS ITS SERVER, word for word as its app composed it: the seed's date, the
 * sent-mail review and its answer, and the question about settings found in a mailbox. No app builds these requests any
 * more, but phones in use do, so the tests of the server's answers keep them.
 */
import { requestBase } from "../../src/net/request-base";
import type { SeedCandidate, SeedExclusion, SeedReview } from "../../src/state/seed-offer";

/** The one field of `GET /consent` these tests read. `null`: could not ask. */
export async function readFoldersEnabled(session: SeedSession): Promise<{ seed: { confirmedAt: string | null } | null } | null> {
  const res = await session.fetch(`${requestBase(session)}/consent`, { method: "GET" });
  if (res.status !== 200) return null;
  const body = (await res.json()) as Record<string, unknown>;
  const at = body.seedConfirmedAt;
  return { seed: "seedConfirmedAt" in body ? { confirmedAt: typeof at === "string" && at !== "" ? at : null } : null };
}

/** The two members of a session the seed calls use — structural, like `profile-import.ts`'s. */
export interface SeedSession {
  readonly profile: { readonly origin: string; readonly apiBase: string | null };
  fetch(url: string, init?: unknown): Promise<Response>;
}

const EXCLUSIONS: ReadonlySet<string> = new Set(["robot-recipient", "machine-sent", "own-address"]);

function candidateOf(raw: unknown): SeedCandidate | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  if (typeof c.address !== "string" || c.address === "") return null;
  if (typeof c.messages !== "number" || typeof c.alreadyDecided !== "boolean") return null;
  return {
    address: c.address,
    name: typeof c.name === "string" && c.name !== "" ? c.name : null,
    messages: c.messages,
    lastWrittenAt: typeof c.lastWrittenAt === "string" ? c.lastWrittenAt : null,
    alreadyDecided: c.alreadyDecided,
    ...(c.fresh === true ? { fresh: true } : {}),
  };
}

/** The wire's review, malformed entries dropped; `null` when the answer is not a review at all. */
export function seedReviewOf(raw: unknown): SeedReview | null {
  if (typeof raw !== "object" || raw === null) return null;
  const b = raw as Record<string, unknown>;
  if (!Array.isArray(b.candidates)) return null;
  const candidates = b.candidates.map(candidateOf).filter((c): c is SeedCandidate => c !== null);
  const excluded = (Array.isArray(b.excluded) ? b.excluded : []).flatMap((e: unknown) => {
    const x = e as Record<string, unknown> | null;
    return x !== null && typeof x === "object" && typeof x.address === "string" && typeof x.reason === "string"
      && EXCLUSIONS.has(x.reason) ? [{ address: x.address, reason: x.reason as SeedExclusion }] : [];
  });
  return {
    candidates,
    excluded,
    scannedMessages: typeof b.scannedMessages === "number" ? b.scannedMessages : 0,
    truncated: b.truncated === true,
    ...(typeof b.readAt === "string" && b.readAt !== "" ? { readAt: b.readAt } : {}),
  };
}

/** Ask for the review list. Reads, writes nothing. `null` is "could not ask". */
export async function readSeedReview(session: SeedSession): Promise<SeedReview | null> {
  try {
    const res = await session.fetch(`${requestBase(session)}/consent/seed`, { method: "GET" });
    if (res.status !== 200) return null;
    return seedReviewOf(await res.json());
  } catch {
    return null;
  }
}

/** A refused confirm, carrying the door's own sentence when it wrote one. */
export class SeedRefused extends Error {
  constructor(readonly status: number | null, readonly said: string | null) {
    super("seed_refused");
  }
}

/**
 * THE CONSENT EVENT — the ticked addresses, one key per press. Resolves to what the door wrote;
 * throws {@link SeedRefused} on anything but 200.
 */
export async function confirmSeed(
  session: SeedSession, addresses: readonly string[], key: string, reviewedAt?: string,
): Promise<{ rulesCreated: number; contactsCreated: number }> {
  let res: Response;
  try {
    res = await session.fetch(`${requestBase(session)}/consent/seed`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": key },
      /* The answer covers the list that was shown: its own read instant goes back with it. */
      body: JSON.stringify({ addresses, ...(reviewedAt ? { reviewedAt } : {}) }),
    });
  } catch {
    throw new SeedRefused(null, null);
  }
  if (res.status !== 200) {
    let said: string | null = null;
    try {
      const m = ((await res.json()) as { error?: { message?: unknown } }).error?.message;
      if (typeof m === "string" && m.trim() !== "") said = m;
    } catch { /* not JSON: the status is all there is */ }
    throw new SeedRefused(res.status, said);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    rulesCreated: typeof body.rulesCreated === "number" ? body.rulesCreated : 0,
    contactsCreated: typeof body.contactsCreated === "number" ? body.contactsCreated : 0,
  };
}

/**
 * The two members of a `ConnectedSession` these calls use — its door and where its API is.
 * Structural, so the seam imports nothing from the pairing layer.
 */
export interface ProfileImportSession {
  readonly profile: { readonly origin: string; readonly apiBase: string | null };
  fetch(url: string, init?: unknown): Promise<Response>;
}

export interface ProfileImportCounts {
  screener: number;
  rules: number;
  notifyRules: number;
  tags: number;
  awayResponder: boolean;
  /** The copy carries a signature; absent from an older door. On a result: it is this mailbox's now. */
  signature?: boolean;
  /** An offer's: the copy's signature replaces this mailbox's, named by this receipt (Import sends it back). */
  signatureReplaces?: string;
  /** A result's: the copy carried a signature, and the different one on this mailbox stayed. */
  signatureKept?: boolean;
  /** An offer's: the rule removals the copy records, absent when none (or from an older door). */
  removedRules?: number;
}

/** What the door answered, narrowed to the three shapes a person is asked about. */
export type ProfileImportQuestion =
  | { state: "none" }
  | {
    /** `found` is the open question; `declined` is a "Not now" whose document still stands. */
    state: "found" | "declined";
    fingerprint: string;
    updatedAt: string;
    producer: { kind: string; version: string };
    counts: ProfileImportCounts;
  }
  | { state: "newer"; v: number };

/**
 * What a press settled. `message` is the door's own sentence for a refusal, when it wrote one.
 * `importing`: the door answered 202 — the read did not fit the request and the mailbox's
 * organizer finishes the import; {@link readImportStatus} says when.
 */
export type ProfileImportAnswer =
  | { kind: "done"; imported: ProfileImportCounts | null; skippedRules: number; retiredRules: number }
  | { kind: "importing"; fingerprint: string; reason: "slow" | "unreachable" | null }
  | { kind: "refused"; status: number | null; message: string | null };

function countsOf(raw: unknown): ProfileImportCounts | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Record<string, unknown>;
  for (const k of ["screener", "rules", "notifyRules", "tags"] as const) {
    if (typeof c[k] !== "number") return null;
  }
  if (typeof c.awayResponder !== "boolean") return null;
  return {
    screener: c.screener as number, rules: c.rules as number, notifyRules: c.notifyRules as number,
    tags: c.tags as number, awayResponder: c.awayResponder, signature: c.signature === true,
    ...(typeof c.signatureReplaces === "string" && c.signatureReplaces.length > 0 ? { signatureReplaces: c.signatureReplaces } : {}),
    ...(c.signatureKept === true ? { signatureKept: true } : {}),
    ...(countOf(c.removedRules) > 0 ? { removedRules: countOf(c.removedRules) } : {}),
  };
}

/** A count read leniently: a whole number above 0, else 0. */
const countOf = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0);

/**
 * THE TOLERANT READER, the web card's `asOffer` rule: only a fully formed answer asks anything.
 * `too_large` and every shape this build does not know read as `none` — nothing is offered that
 * the door did not fully describe.
 */
export function questionOf(dto: unknown): ProfileImportQuestion {
  if (typeof dto !== "object" || dto === null) return { state: "none" };
  const d = dto as Record<string, unknown>;
  if (d.state === "newer" && typeof d.v === "number" && Number.isInteger(d.v)) return { state: "newer", v: d.v };
  if (d.state !== "found" && d.state !== "declined") return { state: "none" };
  if (typeof d.fingerprint !== "string" || d.fingerprint.length === 0) return { state: "none" };
  if (typeof d.updatedAt !== "string") return { state: "none" };
  const producer = d.producer as Record<string, unknown> | null | undefined;
  if (typeof producer !== "object" || producer === null) return { state: "none" };
  const counts = countsOf(d.counts);
  if (counts === null) return { state: "none" };
  return {
    state: d.state,
    fingerprint: d.fingerprint,
    updatedAt: d.updatedAt,
    producer: {
      kind: typeof producer.kind === "string" ? producer.kind : "unknown",
      version: typeof producer.version === "string" ? producer.version : "",
    },
    counts,
  };
}

const pathOf = (mailboxId: string): string => `/mailboxes/${encodeURIComponent(mailboxId)}/profile-import`;

/** Ask the door about one mailbox. `null` is "could not ask". */
export async function readProfileImport(session: ProfileImportSession, mailboxId: string): Promise<ProfileImportQuestion | null> {
  try {
    const res = await session.fetch(`${requestBase(session)}${pathOf(mailboxId)}`, { method: "GET" });
    if (res.status !== 200) return null;
    return questionOf(await res.json());
  } catch {
    return null;
  }
}

/** The door's own sentence, when its refusal carried one. */
async function refusalOf(res: Response): Promise<ProfileImportAnswer> {
  let message: string | null = null;
  try {
    const said = ((await res.json()) as { error?: { message?: unknown } }).error?.message;
    if (typeof said === "string" && said.trim().length > 0) message = said;
  } catch {
    /* Not JSON, or an empty body: the status is all there is. */
  }
  return { kind: "refused", status: res.status, message };
}

/**
 * ANSWER THE QUESTION — `import` applies the exact document shown (the fingerprint is the
 * consent; `signatureReplaces`, the receipt the card said the copy's signature replaces), `notNow`
 * records the decline durably for that document or that newer format, `save` puts this ohmail's
 * settings in the mailbox in place of the declined document.
 */
export async function answerProfileImport(
  session: ProfileImportSession,
  mailboxId: string,
  verb: "import" | "notNow" | "save",
  subject: { fingerprint: string; signatureReplaces?: string } | { v: number },
): Promise<ProfileImportAnswer> {
  const tail = verb === "import" ? "" : verb === "notNow" ? "/decline" : "/replace";
  let res: Response;
  try {
    res = await session.fetch(`${requestBase(session)}${pathOf(mailboxId)}${tail}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subject),
    });
  } catch {
    return { kind: "refused", status: null, message: null };
  }
  if (verb === "import" && res.status === 202) {
    try {
      const body = (await res.json()) as Record<string, unknown>;
      if (body.state === "importing" && typeof body.fingerprint === "string") {
        const reason = body.reason === "slow" || body.reason === "unreachable" ? body.reason : null;
        return { kind: "importing", fingerprint: body.fingerprint, reason };
      }
    } catch {
      /* Not the pending shape: read as the refusal it is not, below. */
    }
    return { kind: "refused", status: 202, message: null };
  }
  if (res.status !== 200) return refusalOf(res);
  if (verb !== "import") return { kind: "done", imported: null, skippedRules: 0, retiredRules: 0 };
  try {
    const body = (await res.json()) as Record<string, unknown>;
    return {
      kind: "done",
      imported: countsOf(body.imported),
      skippedRules: typeof body.skippedRules === "number" ? body.skippedRules : 0,
      retiredRules: countOf(body.retiredRules),
    };
  } catch {
    return { kind: "done", imported: null, skippedRules: 0, retiredRules: 0 };
  }
}
