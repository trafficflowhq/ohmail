import type { StoredPartIdentity } from "./mime-sections.js";
import type { AuthVerdict, EmailAddress } from "@ohmail/wire";
import type { MailboxMustBeLive, SearchSource, SpendOutcome, SpendPort } from "@trafficflow/db";
import type { NormalizedMessage, Destination, AttachmentMeta, MimeStructure } from "./types.js";
import type { KnownSenders, Rule } from "./rules.js";
import type { IdentityFact } from "./sender-check.js";
import type { ClassifierPort } from "./classifier-port.js";
import type { CorrespondentEvidence } from "./correspondent.js";
import type { ThreadAdmissionEvidence, ThreadReplyQuestion } from "./correspondent.js";
import type { MessageSearchInput } from "./message-search.js";
import type { WriteDoor } from "./adapters/imap-types.js";
import type { PlannedInvitation } from "./invitation-mail.js";
import type { MessageFailureCode } from "./statement-fault.js";

/** What a letter's invitation write came to, inside the letter's transaction. */
export interface InvitationWritten {
  /** The OTHER letters whose row the write changed, each owed a message change. */
  touched: string[];
  /**
   * Set when the store refused the row for the value it carried (the closed word): the letter is
   * kept without the row, and the caller says so. Any other fault is thrown, never set here.
   */
  refused?: MessageFailureCode;
}

/** `contacts.source`: who made the row. NULL (a row older than the column) reads as `person`. */
export type ContactSource = "person" | "inferred" | "thread_admission";

/** An older letter offered for silent correspondence learning. */
export interface HistoricLetter {
  author: string;
  recipients: readonly string[];
  /** Set only for a create the adapter observed in the mailbox's resolved Sent folder. */
  observedInSent?: true;
}

export interface NativeLocator { folder: string; ref: string; rfc822Size?: number; } // IMAP ref = `${uidvalidity}:${uid}`

export type ChangeType = "create" | "move" | "flag" | "delete";
export interface Change {
  type: ChangeType;
  locator: NativeLocator;   // where the change was observed
  raw?: Buffer;             // present on 'create' (RFC822 source)
  seen?: boolean;           // read-state for 'flag'
  /**
   * This mail was written by the user — observed in the mailbox's own Sent folder. Absent means
   * inbound, what every adapter and fake without the flag produces. The ADAPTER sets it, and only
   * the adapter can: the Sent folder's path is server-specific, resolved at login — deriving it
   * in the pipeline would put provider folder-naming inside the routing decision, and routing is
   * exactly what this flag turns off: `planChange` returns before the rules, the Screener and the
   * money gate, because none has a correct answer for mail whose sender is the account owner. Set
   * ONLY on pure creates, never on a correlated `move`: a message correlated as moving INTO Sent
   * is the user filing mail, and `adopt_external` is the right outcome.
   */
  ownAuthored?: boolean;
  /**
   * This mail is in a folder the customer made — passive presence. Absent means one of the
   * folders ohmail organizes. The ADAPTER sets it, for {@link ownAuthored}'s reason: it is a fact
   * about the server's folder inventory, and a pipeline deriving it from the NAME would get Sent
   * wrong on every no-SPECIAL-USE server. What it turns off is ORGANIZING and nothing else:
   * `planChange` returns with `desired` equal to the arrival folder — stored, threaded,
   * searchable, and no rule, Screener decision, AI proposal or IMAP move is ever computed. Their
   * filing is theirs. Set ONLY on pure creates: a correlated move INTO one of these folders is
   * the customer filing mail we hold, and `adopt_external` already follows their hand.
   */
  passive?: boolean;
  /** Fetched from the Exchange history range, separate from the live arrival batch. */
  exchangeHistory?: true;
  /** This is the provider's own Junk/Spam folder. It is mirrored into ohmail's Spam place. */
  junk?: boolean;
  /**
   * When the server received this message — IMAP `INTERNALDATE`, absent for adapters that carry
   * none. The `Date:` header is sender-written; this is the one date a sender cannot choose,
   * which is why the field exists: the screening cutoff decides whether a message keeps its
   * arrival folder, and a stranger who could pick that date could put `Date: 2019` on a fresh
   * delivery and reach the Ohbox. ABSENT means the cutoff does not apply — the gate, like fresh
   * mail; the header-date fallback was a security-review finding and is gone rather than bounded.
   * NOT combined with the header date the way `arrivalKey` combines them for ordering: a forged
   * early header would win the minimum. INTERNALDATE alone, never a mix.
   */
  internalDate?: Date;
  /**
   * This message's RFC822.SIZE is over `MAX_RAW_MESSAGE_BYTES`, so `raw` is its HEADER BLOCK alone
   * and its body is never fetched. The adapter sets it; the pipeline routes the headers as usual
   * and stores the body as the `too_large` husk, so the message is listed and says why it is empty.
   */
  oversizeBytes?: number;
  /**
   * The server's BODYSTRUCTURE for this message, asked in the same FETCH that brought `raw`.
   * Ingest derives each attachment's section from it (`mime-sections.ts`), so the stored
   * `part_id` is the server's numbering. Absent: the server answered none, a header-only
   * create, or an adapter that carries none — every attachment keeps mailparser's id.
   */
  structure?: MimeStructure;
  /** fp2 for a slim body, computed from one canonical input set by the adapter. */
  fingerprintV2?: string;
  /** The source was intentionally slimmed and must be stored under fp2. */
  useFingerprintV2?: boolean;
  /** Attachment metadata from BODYSTRUCTURE when file bytes were not fetched. */
  attachments?: AttachmentMeta[];
}

export interface AdapterPort {
  /** `door` is the writer's lease, asked at the write; an adapter handed none refuses (`WriteDoor`). */
  move(locator: NativeLocator, toFolder: Destination | string, door?: WriteDoor): Promise<NativeLocator>;
}

/**
 * Narrow READ-ONLY port over a mailbox's folder layout. `ImapAdapter` implements it beside
 * {@link AdapterPort}, which is why it is declared here with the other ports rather than beside
 * its first consumer: a port is a statement about what an adapter offers, and grouping it with
 * the algorithm that happens to consume it made the adapter name that algorithm's module in a
 * type position on every build.
 *
 * Two methods, and neither writes anything — the seam is deliberately too narrow to file, move or
 * delete a message through.
 */
export interface FolderScanner {
  /** Canonical paths of every folder on the server (INBOX + user folders + our own). */
  listFolders(): Promise<string[]>;
  /** Up to `limit` DISTINCT sender addresses (lowercased) sampled from `folder`. */
  sampleSenders(folder: string, limit: number): Promise<string[]>;
}

/**
 * The move-evidence discriminant. The consent rule in one sentence: a sender can only cause a
 * locator to APPEAR; only the user can cause a stored locator to DISAPPEAR; adoption requires a
 * disappearance. Before this type, any observation of a known identity in an unrecorded folder
 * was adopted — a second delivery forged a placement. "Which folder" is not a substitute: sieve
 * rules can deliver into `ohmail/*`. Three facts: `correlated_move`, `verified_absence`,
 * `appearance_only` (not evidence — why `external_copy` exists). Two false friends: CONDSTORE
 * modseq proves nothing; our own pending record says nothing about COMPLETION — completion is
 * source absence. On a UIDVALIDITY change all evidence is void.
 */
export type MoveEvidence =
  | { kind: "correlated_move" }
  | { kind: "verified_absence" }
  | { kind: "appearance_only" };

/** The two members that permit adoption. Exhaustive, so a fourth member is a compile error. */
export function permitsAdoption(evidence: MoveEvidence): boolean {
  switch (evidence.kind) {
    case "correlated_move":
    case "verified_absence":
      return true;
    case "appearance_only":
      return false;
    default: {
      const exhaustive: never = evidence;
      void exhaustive;
      return false;
    }
  }
}

export interface StoredMessage {
  id: string;
  dedupKey: string;
  nativeLocator: NativeLocator;
  /**
   * The four verification columns — `message_id_header`, `body_hash`, `subject`, `from_address`
   * as STORED. Carried on every lookup result because step 2 of the dual-key lookup must compare
   * them: a row found under a legacy `mid:`/`body:` key may not be collapsed onto the incoming
   * message on the strength of that key, since that key IS the defect
   * (`identity.ts#verifiesLegacyIdentity`). Free: `findByDedupKey` already selects the row and
   * threw these away.
   */
  messageIdHeader: string | null;
  bodyHash: string;
  subject: string;
  fromAddress: string;
  arrivedAt?: Date | null;
  /**
   * The conversation this row already belongs to, or null (mail 0026).
   *
   * Carried out of `insertMessage` because that method is an UPSERT: on a dedup conflict it
   * returns the row that was already there. Without this field `commitChange` could not tell a
   * genuine insert from a re-entry and would resolve threading a second time for a message that
   * already has a thread — which for the one message shape that anchors nothing (no Message-ID
   * header at all, so a NULL anchor that `ON CONFLICT` cannot dedup) means a second `threads`
   * row. Free: the returning clause already reads the whole row.
   */
  threadId: string | null;
  /** A tombstoned row stays deleted when a provider re-presents its old bytes. */
  deletedAt?: Date;
  /**
   * The row carries mail 0164's missing-on-the-server mark. Optional and absent when unmarked, so
   * every fake keeps compiling; an arrival of the letter clears the mark (`commitChange`).
   */
  serverMissing?: true;
}

export interface InsertMessageInput {
  /** Ordered, distinct parent ids for a single new letter. Longer chains use the paged indexer. */
  threadCitations?: string[];
  accountId: string; mailboxId: string;
  canonical: NormalizedMessage["canonical"];
  dedupKey: string; subject: string; fromAddress: string; date: Date | null;
  /**
   * The From header's display name — `messages.from_name` (mail 0057).
   *
   * OPTIONAL, defaulting to NULL, which is the column's own default — the same compatibility
   * shape as `to`/`cc` below, so every fake repo and every earlier caller keeps its behaviour.
   * The parser has carried this on `NormalizedMessage.from.name` for its whole life; ingest
   * persisted only `.address`, the projection hardcoded `name: null`, and every message reached
   * the reader as a bare address. This field is what carries the name the last step.
   */
  fromName?: string | null;
  /**
   * `To:` and `Cc:`, parsed — `messages.to_addresses`/`cc_addresses`. OPTIONAL, defaulting to
   * `[]`, exactly the columns' own default — so every fake repo keeps its behaviour and an
   * omission is indistinguishable from what the database would have written. The columns existed
   * and the DTO always projected them, but nothing on the Cloud ingest path ever wrote them —
   * every Cloud message reached the reader as `to: []`, and no test could see it: a defaulted
   * column and a message addressed to nobody are the same value on the wire. The shape is
   * `EmailAddress[]` because that is what the projection reads and what the sidecar's mirror
   * writes into the same two columns — one on-disk shape, written from two directions.
   */
  to?: EmailAddress[];
  cc?: EmailAddress[];
  /**
   * The honest arrival — the IMAP server's INTERNALDATE (`messages.arrived_at`, mail 0119).
   * OPTIONAL, defaulting to NULL, the column's own default: an adapter that cannot say writes
   * "not recorded", never a manufactured instant, and every fake repo keeps compiling. NOT the
   * ingest clock — `created_at` already records that, and for a backfilled mailbox the two
   * differ by months, which is why the sort clamp (`materialize.ts#sortAt`) keys on THIS.
   */
  arrivedAt?: Date | null;
  nativeLocator: NativeLocator;
  flags: { no_ai: boolean; no_forward: boolean; no_kb: boolean; priority: boolean };
  snippet?: string;                          // sensitivity-redacted preview (never an OTP)
  sensitivityCategory?: string | null;       // SensitivityResult.category surfaced in the DTO
  // BOTH count DOWNLOADABLE parts only — `mime.ts#isRealFile`, i.e. `inline = false`, the same
  // predicate `attachments-service.ts` selects the Files list and download-all with. NOT
  // `normalized.attachments.length`, which counts cid: logos and pixels as files.
  hasAttachments?: boolean;                  // normalized.attachments.some(isRealFile)
  attachmentCount?: number;                  // countRealFiles(normalized.attachments)
  /**
   * The server's OWN read-state at ingest — `!seen` from the adapter's `\Seen` flag.
   *
   * Optional, defaulting to the column default `true`, so every earlier caller and every fake
   * repo keeps compiling. It is not cosmetic: the pipeline used to drop `Change.seen` entirely,
   * so the first sync of a real mailbox filed mail the user read years ago under "New" — the
   * `new_for_you` view is literally `messages.unread = true`. The truth is on the server and
   * we were throwing it away one line before writing the row.
   */
  unread?: boolean;
  /**
   * `messages.auth_verdict` (mail 0028) — what this message's own provider reported about its
   * claimed author, as `rules.ts#authVerdictFromHeaders` read it at ingest.
   *
   * OPTIONAL, and its absence is NOT the same shape of default as `unread` above. A caller that
   * omits it leaves the column NULL, and NULL resolves to `"unauthenticated"` — "nobody looked"
   * — which is the permissive member of the union (`rules.ts#AuthVerdict`). So an omission can
   * never demote a message, and every fake repo and every earlier caller keeps its exact
   * behaviour. `planChange` always states it; nothing else inserts messages.
   */
  authVerdict?: AuthVerdict;
  /**
   * `messages.sender_check` / `sender_check_brand` — the identity fact `planChange` computed once
   * for this message (`sender-check.ts#claimedIdentity`), `null` for "checked, nothing found".
   * REQUIRED: a NULL column means "never checked" and is the backfill's question, so no insert
   * may leave it NULL by omission.
   */
  senderCheck: IdentityFact | null;
  /** `messages.unconfirmed_hold` (mail 0176): the gate placed it for want of confirmation. Absent writes NULL. */
  unconfirmedHold?: true;
  /**
   * The sender's signatures as read at intake for Needs action (`NewPlan.needsActionSignature`), kept on the
   * letter's pending `needs_action_letters` row for that pass alone. Absent writes nothing.
   */
  needsActionSignature?: string;
  /**
   * The fence this commit is already sending — {@link MailboxMustBeLive}, handed to the erasure
   * fence at the write door. Present, the door asks nothing of its own: the caller's allocation
   * reads the same row at the same strength in the same transaction and refuses the same stamp,
   * so a read here would be one round trip per message of every first sync. Absent — every caller
   * outside the hosted ingest commit — the door reads the stamp itself. The supplier owes the
   * question whatever this insert does: `sync.ts#commitFenced` sends the standing read when its
   * allocation never happened, which is what keeps the hand-over from being a way past the fence.
   */
  mailboxMustBeLive?: MailboxMustBeLive | undefined;
}

/**
 * WHO put this message where it is — the value every pass that could move it again consults.
 * `"us"` — THIS install decided; required by every unpressed mover, and the durable record of
 * which install organized. `"external"` — the USER placed it by hand; the reconciler and all four
 * retro passes leave it alone, permanently. `"peer"` — ANOTHER install of this account placed it,
 * in a folder ohmail organizes, observed by a READER; reachable only on a person's press:
 * `rule-retro`'s, and the gap offer's (`gap-catchup.ts`), which shows the count first.
 * No migration and no CHECK: the column is `text NOT NULL`, so an unrecognised value must never
 * map onto `"us"`: the fail-safe direction is to leave a row alone, not hand it to a mover.
 */
export type FolderAttribution = "us" | "external" | "peer";

export interface FolderStateRow {
  desiredFolder: string;
  observedFolder: string;
  lastSetBy: FolderAttribution;
  admissionThreadId?: string;
  admissionRuleId?: string | null;
  /**
   * The physical folder that SATISFIES `desiredFolder` when the two legitimately differ — the
   * spam verdict's shape: the verdict names the pile (`ohmail/Quarantine`) and the reconciler
   * files into the provider's native `\Junk`. The completion carries `observedFolder = <junk
   * path>` — the server's truth, never rewritten — and this field says that truth is the desire
   * FULFILLED, not a divergence owed a move. `reconcileStatusFor` answers `reconciled` only when
   * `observedFolder` EQUALS this value; any later write omitting the field recomputes from the
   * plain pair — a user's re-file goes `pending` as before. Optional; omitted means the
   * historical derivation.
   */
  satisfiedBy?: string | null;
  /**
   * The stored `reconcile_status`, when the producer answers it: `"reconciled"` — the place is
   * settled; `"pending"` — a move is owed, was deferred or refused. Whether a place is settled is
   * asked of THIS, never re-derived from the pair: the Spam shape settles with the pair apart.
   * Optional: a producer that answers no state leaves the caller its own derivation.
   */
  reconcileStatus?: "pending" | "reconciled";
  /**
   * `folder_state.decided_at` (mail 0145) — written only where stated, never cleared by an omission.
   * The ingest states it when the gate admits a letter as an answer to the person's own writing
   * (the reply or the bounce arm): that letter's place is decided for that letter alone. It states
   * a lower bound of the filing for a new letter somebody filed into a pile on arrival.
   */
  decidedAt?: Date;
}

/**
 * The `\Seen` analogue of {@link FolderStateRow} — the read-state desired state (mail 0024).
 *
 * Same three fields for the same reason: the API may never open IMAP, so a
 * read/unread click records intent and the worker performs the network write. `lastSetBy`
 * carries the user-wins rule — `reconcileMailbox` refuses to push a row it did not author, so a
 * message marked unread again in Apple Mail is never silently re-read by us.
 */
export interface FlagStateRow { desiredSeen: boolean; observedSeen: boolean; lastSetBy: "us" | "external"; }

/** The stored, sensitivity-safe body persisted to `message_bodies` (redacted when sensitive). */
export interface MessageBodyInput {
  text: string;
  html: string | null;
  headers: Record<string, string[]>;
  /** Store the husk under this marker instead of the content, and count no bytes for it. */
  withheld?: "too_large";
}

/**
 * What the account's managed storage cap means for THIS body write — resolved by the caller
 * (`commitChange`, from the required `CommitDeps.storageCap`) and enforced by the adapter in the
 * SAME transaction as the insert. `capBytes: null` is UNMETERED, and it is a value somebody TYPED
 * (`UNMETERED_STORAGE_CAP` at a composition root), never an absent-config default — the
 * declaration-not-inference rule. A number is the cap in bytes; at or over it the adapter stores
 * a WITHHELD row (empty text, no html, the real headers, `withheld_reason = 'storage_cap'`) and
 * everything else about ingest proceeds unchanged.
 */
export interface BodyStorageContext {
  accountId: string;
  capBytes: number | null;
  preserveStoredBodies?: boolean | undefined;
}

/** What the adapter did with the body's CONTENT. Organizing is identical either way. */
export type BodyStorageOutcome = "stored" | "withheld";

/**
 * A client-visible mutation to append to the delta `change_log`. The
 * pipeline emits ONE of these per mutation via `repo.recordChange`, which — on the
 * DrizzleRepo — allocates the gap-free per-account seq and inserts the row inside
 * the AMBIENT transaction. `entityType` mirrors the db-layer
 * `EntityType`; kept as a string here so `ports.ts` stays free of a db import.
 */
export interface RepoChangeInput {
  accountId: string;
  entityType: string;                        // message | routing_decision | approval | message_state | folder | …
  entityId: string;
  op: "create" | "update" | "move" | "delete";
  meta?: { from: string | null; to: string } | null;
}

/** An already-ingested ancestor named by a header candidate. */
export interface ThreadParent {
  /** A conflicting header cannot be used as a fallback root either. */
  disputed?: boolean;
  messageId: string;
  /**
   * Null for mail ingested before threading existed and not yet backfilled. The resolver does NOT write to it —
   * it falls through to the anchor, which the parent will derive identically when the backfill
   * reaches it. See `resolveThread`'s "why outcome 2 does not reach over" note: that write would
   * be ingest's only lock on a pre-existing `messages` row, and it deadlocks against the
   * backfill's `FOR UPDATE` page.
   */
  threadId: string | null;
}

/** The find-or-create input for one conversation, keyed on its root Message-ID. */
export interface ThreadUpsertInput {
  accountId: string;
  /** Null anchors nothing: NULLs are distinct in the unique index, so each is a singleton. */
  rootMessageIdHeader: string | null;
  subject: string;
  participants: EmailAddress[];
  lastMessageAt: Date | null;
}

/** `created` is the DATABASE's answer (`xmax = 0`), not this process's guess. */
export interface ThreadUpsertResult { id: string; created: boolean; }

/** What one joining message contributes to a thread it did not create. */
export interface ThreadMergeInput {
  participants: EmailAddress[];
  lastMessageAt: Date | null;
}

/**
 * What `insertMessage` DID, not just what row came back. An UPSERT on `UNIQUE (mailbox_id,
 * dedup_key)`; `created: false` means a concurrent or earlier ingest owns this row and every
 * child row, and the caller must write NOTHING. The race, measured on real Postgres: two ingests
 * both plan `new`, the loser's re-read holds the WINNER'S row — the `messages` row converges, and
 * everything afterwards did not: two `attachments` rows for one attachment, two `create` deltas
 * for one id, the loser's `upsertFolderState` erasing the winner's `conflict`. The information
 * was computed and thrown away at the return type. Not an `xmax` question: for `DO NOTHING`, an
 * empty `RETURNING` IS the answer.
 */
export type InsertedMessage = StoredMessage & { created: boolean };

/** A row under one Message-ID: its stored Date and whether it has an instance in the mailbox's Sent set. */
export interface MessageIdCandidate { row: StoredMessage; date: Date | null; inSent: boolean }

export interface RepoPort {
  lockAccountThreadStructure?(accountId: string, incoming?: string | null): Promise<void>;
  assertThreadStructure?(accountId: string): void;
  probeThreadAnchors?(accountId: string, messageId: string, restored?: boolean): Promise<import("./threading.js").ThreadChange[]>;
  admissionThreadForRule?(accountId: string, ruleId: string): Promise<string | null>;
  findByDedupKey(mailboxId: string, dedupKey: string): Promise<StoredMessage | null>;
  /** A post-consent Sent copy addressed to this exact recipient. Without this proof a share waits. */
  hasWrittenTo?(accountId: string, recipient: string): Promise<boolean>;
  /** Whether there is prior reading or writing for this candidate bulk appeal. */
  hasCampaignSenderHistory?(accountId: string, sender: string): Promise<boolean>;
  /**
   * {@link findByDedupKey} for several keys in one statement: the rows found, by key. Optional;
   * without it the dedup lookup asks one key at a time.
   */
  findByDedupKeys?(mailboxId: string, dedupKeys: readonly string[]): Promise<Map<string, StoredMessage>>;
  /**
   * The rows of THIS mailbox carrying this Message-ID (bracket-stripped, case preserved), those
   * with an instance in the mailbox's Sent set first, then oldest first (`created_at, id`), at most
   * a handful. A candidate list, never an answer: the Message-ID is a string a stranger types. One
   * caller, `resolveExisting`'s step 3, which adopts only (a) for a `Change.ownAuthored` create, a
   * row with a Sent instance (Exchange Online re-renders the copy it files beside the one the send
   * path APPENDs), or (b) a copy whose fingerprint agrees but for the Date, where the arrival or
   * the row is from the Sent folder. Widen either gate and the forgery pin goes red.
   */
  findByMessageIdHeader(accountId: string, mailboxId: string, messageIdHeader: string): Promise<MessageIdCandidate[]>;
  /**
   * The mailbox's recorded special folders (mail 0065/0132). OPTIONAL: a repo that cannot say reads
   * as nothing recorded, and the ingest then knows Sent by its name alone.
   */
  getMailboxSpecialFolders?(mailboxId: string): Promise<{
    junkFolder: string | null; trashFolder: string | null; sentFolder?: string | null;
  }>;
  /**
   * Insert a message, or return the row a concurrent/earlier ingest already wrote.
   *
   * **Check {@link InsertedMessage.created} before writing anything else.** The winner owns the
   * whole tail; a loser that proceeds duplicates every child row it touches.
   */
  insertMessage(input: InsertMessageInput): Promise<InsertedMessage>;
  /**
   * Persist the body — or, at the storage cap, the honest husk of one. The adapter reserves
   * `bodyBytesOf(body)` against `storage.capBytes` and the body insert in ONE transaction;
   * a decline writes the withheld row (headers kept, content empty,
   * `withheld_reason='storage_cap'`) so organizing and the mirror keep working. The IMAP
   * original is untouched either way.
   */
  insertMessageBody(
    messageId: string, body: MessageBodyInput, storage: BodyStorageContext,
    /**
     * The message's search document (mail 0125), written by the SAME statement as the body where
     * the store can, from the parsed message, whatever the storage cap decided: a withheld body's
     * message is still found. Unmetered. See `message-search.ts`.
     */
    search?: MessageSearchInput,
  ): Promise<BodyStorageOutcome>;
  /**
   * Persist attachment METADATA (never bytes) for a message. Called by the pipeline
   * in the SAME transaction as `insertMessage` (atomic ingest — no orphan
   * attachment without its message). No-op when `rows` is empty.
   */
  insertAttachments(messageId: string, accountId: string, rows: AttachmentMeta[]): Promise<void>;
  listStoredPartIdentity?(accountId: string, messageId: string): Promise<StoredPartIdentity[]>;
  /**
   * THE INVITATION A NEW LETTER CARRIES (mail 0204), written in the letter's transaction by the
   * winner of its insert, through the table's one door. Names the OTHER letters whose row the
   * write changed (the person's own reply records its answer on the invitation it answers), each
   * owed a message change in the same transaction, and the word when the store refused the row
   * for its value. Any other fault of the store is THROWN, so the letter's transaction fails and
   * the next cycle reads the letter again. REQUIRED, and called without `?.`: a repo without it
   * would store the letter and drop its card's identity without a word.
   */
  writeInvitation(messageId: string, accountId: string, mailboxId: string, planned: PlannedInvitation): Promise<InvitationWritten>;
  getFolderState(messageId: string): Promise<FolderStateRow | null>;
  upsertFolderState(messageId: string, s: FolderStateRow): Promise<void>;
  /**
   * Repoint the message at `locator` — `messages.native_locator` AND its PRIMARY
   * `message_instances` row, in one call. Both writes here and not at the call sites, because
   * `native_locator` is a MIRROR of the primary instance and every existing caller already goes
   * through this method. Splitting them would mean three places to remember, and forgetting one
   * is silent: the instance table is what `listKnownLocators` reads, so a stale primary makes the
   * adapter treat a dead UID as known and never fetch the one that replaced it.
   */
  /**
   * Repoint a message's PRIMARY instance at `locator`.
   *
   * `from` is where it was, and it is for the READER of this call rather than for the write:
   * the known-set memo holds the projection this moves a row of, and it is handed a row id the
   * projection does not carry, so without `from` it cannot find the entry and must throw the
   * whole mailbox away — once a cycle, for every cycle of an import. Optional so no implementor
   * breaks; ABSENT is the old behaviour (drop), and `test/update-locator-passes-from.test.ts`
   * refuses a call site in `src` that omits it.
   */
  updateLocator(messageId: string, locator: NativeLocator, from?: NativeLocator): Promise<void>;
  /**
   * Clear `messages.deleted_at` because the message RE-APPEARED in a watched folder (mail 0065) —
   * a restore from Trash or Junk in the user's own client, a second delivery, or our own
   * completed move whose bookkeeping crashed. Called for EVERY existing-message arrival shape,
   * not only the adopt arm: the own-move case adopts nothing, and gating the clear on adoption
   * left that message deleted for ever while it sat in its destination. The caller owes the
   * resurrection delta for arms whose switch emits none. Returns whether anything was cleared.
   * Optional so every fake repo keeps compiling.
   */
  clearDeletedOnAdopt?(messageId: string): Promise<boolean>;
  /**
   * Was this letter marked deleted because no place on the server was left, and not because the person
   * deleted it? Such a mark ends when the letter is met again, in Sent and in Junk too.
   */
  goneWithoutPress?(messageId: string): Promise<boolean>;
  /**
   * A copy of a letter marked missing on the server (mail 0164) was seen again: clear the mark, so
   * the reaper's ordinary rule applies to it once more. Every existing-message arrival shape that
   * found a marked row calls it (`ChangePlan.clearsServerMissing`). Returns whether a mark was
   * cleared. Optional so every fake repo keeps compiling.
   */
  clearServerMissing?(accountId: string, messageId: string): Promise<boolean>;
  /**
   * Refill a `junk_filed`/`expunged` husk from an arrival that carries the bytes (mail 0065) —
   * the message re-appeared in a watched folder, so the mirror owes it its content back. Runs
   * under the normal storage-cap accounting (the rolling-window reserve; at the pathological
   * ceiling the husk stands, honestly). A `storage_cap` husk is standing POLICY and is refused
   * here — the cap's restore is a ratified pass of its own, not a side effect of a duplicate
   * delivery. Returns whether content was written. OPTIONAL so every fake keeps compiling.
   */
  restoreWithheldBody?(
    messageId: string, body: MessageBodyInput, storage: BodyStorageContext,
  ): Promise<boolean>;
  /**
   * A letter gone from the server lost its preview, search document and most header lines with its
   * text (the `'expunged'` husk); one that came back gets them from the arrival. Fills only what is
   * empty: an empty preview, no document (built from the stored identity and file names with these
   * body words); the header block is written whole when the stored one differs, its Screener floor
   * mark withdrawn with it (`restoreLetterHeaders`). Called once `clearDeletedOnAdopt` un-deleted the
   * row, before any change row. OPTIONAL so every fake keeps compiling.
   */
  refillGone?(
    messageId: string,
    arrival: { snippet: string; searchBody: { bodyText: string; source: SearchSource }; headers: Record<string, string[]> },
    accountId: string,
  ): Promise<void>;

  // ── Physical identity: `message_instances` ──
  //
  // ONE logical message can legitimately occupy SEVERAL physical locators at once — the Sent twin
  // of a self-CC, a mailing list echo, a user's own IMAP copy, and (the case instances exist for)
  // a second delivery of the same bytes. `messages.native_locator` can only name one of them, so
  // every other one used to be invisible to the known-set and its body was re-fetched on every
  // cycle for ever. `own_copy` escaped that only because the Sent folder has a UID WATERMARK —
  // and INBOX has none.

  /**
   * Record a NON-PRIMARY physical instance: a locator this logical message also occupies.
   * Idempotent on `(mailbox_id, folder, uidvalidity, uid)`; a re-observation only advances
   * `last_seen_at`. It never re-attributes a locator another message claims — a UID is not reused
   * inside an epoch, so a conflict with a different `message_id` is an anomaly, and silently
   * repointing it would be a write an attacker could aim. This is what terminates the re-fetch
   * loop: the locator joins `listKnownLocators`, so the next `changesSince` does not present it
   * as unknown and does not pull its body again.
   */
  recordInstance(messageId: string, locator: NativeLocator): Promise<void>;
  /**
   * Is this message's stored PRIMARY instance known to be gone — the `verified_absence` half of
   * {@link MoveEvidence}? True only when the row names a native locator AND no
   * `message_instances` row claims it as primary. Both halves are load-bearing: a row with
   * `native_locator IS NULL` has no instance to be missing, so answering `true` for it would
   * manufacture adoption evidence out of an incomplete row — and such rows exist (seeds, backlog
   * fixtures). The absence itself is created by `sync.ts` consuming the adapter's `deletes`, the
   * only place a disappearance is ever observed.
   */
  primaryInstanceVanished(messageId: string): Promise<boolean>;
  /**
   * Upgrade a verified legacy `mid:`/`body:` key to `fp1:` — step 2 of the dual-key lookup, in the
   * SAME transaction as the rest of the commit.
   *
   * Guarded on the OLD value, so a concurrent upgrade is a no-op rather than a second write, and
   * guarded against an existing `fp1:` row for the same mailbox, so it cannot raise 23505 and take
   * the whole ingest transaction with it. Returns whether the row moved.
   */
  upgradeDedupKey(messageId: string, from: string, to: string): Promise<boolean>;
  /**
   * Flag `folder_state.conflict` WITHOUT touching desired/observed/last_set_by — the whole
   * observable effect of an `external_copy`.
   *
   * A separate method and not a field on {@link FolderStateRow}, because `upsertFolderState`
   * writes `conflict: false` on every call: routing the conflict through it would mean every
   * later reconcile silently cleared the record. `s` seeds the row only when there is none.
   */
  setFolderConflict(messageId: string, s: FolderStateRow): Promise<void>;
  listRules(accountId: string): Promise<Rule[]>;
  /**
   * `contacts`, lower-cased, with the subset an automatic writer taught, and the account's list
   * addresses with their consented brands — see {@link KnownSenders}.
   */
  knownSenders(accountId: string): Promise<KnownSenders>;
  /** The account's own mailbox addresses, lower-cased — `@trafficflow/db#readOwnAddresses`. */
  ownAddresses(accountId: string): Promise<Set<string>>;
  /**
   * The host this mailbox's outgoing mail leaves through (`adapters/imap-auth.ts#outgoingHostOf`, from its
   * credential rows' non-secret `meta`) and its own address, each `null` where none is stored. The bounce
   * arm asks it only for a report the gate would hold for want of confirmation.
   */
  mailboxOutgoing(mailboxId: string): Promise<{ smtpHost: string | null; address: string | null }>;
  /**
   * Does `sender` answer this account's writing — `correspondent.ts#correspondentsAmong`, its REPLY
   * arm: `references` (bracket-free, as `threadKeyOf` parses them) name a letter the person wrote,
   * whenever written; `named` when that letter's To or Cc names `sender`. The `wrote` arm reaches
   * ingest as {@link knownSenders}, taught when the Sent copy was ingested. With `conversation`
   * (the caller's word that the reply's provider confirmed it and it is no list, bulk or automatic
   * mail), a reply that names no such letter is asked about the conversation its references join
   * (`correspondent.ts#conversationTakenPartIn`): a letter the person wrote there naming `sender`.
   */
  isCorrespondent(
    accountId: string, sender: string, references: readonly string[], opts?: { conversation?: boolean },
  ): Promise<CorrespondentEvidence | null>;
  /**
   * Does this reply join a conversation the person accepted into the Ohbox, and is its author tied to
   * it — `correspondent.ts#acceptedConversationOf`, account-scoped. Optional: a store without it
   * admits nobody this way, and the gate holds as it always did.
   */
  acceptedConversation?(accountId: string, question: ThreadReplyQuestion): Promise<ThreadAdmissionEvidence | null>;

  /**
   * The first of `ids`, in their order, that is one of the account's own PRIVATE Sent copies written
   * after its consent point (`correspondent.ts#ownSentCopies`), or null. The bounce arm's evidence:
   * a delivery report quoting it is a report about the account's own writing. A copy written to a
   * list address is public — every member holds its id — and any other row carries an id its
   * author chose, a stranger's held message among them.
   */
  citesOwnWriting(accountId: string, ids: readonly string[]): Promise<string | null>;
  /**
   * Record the addresses a stored inbound message's `List-Post` names (mail 0150): a new address
   * becomes a list address, a known one is seen again. Never a contact, never a consent. Past the
   * account's ceiling a new address is recorded only when a person consented to it. Returns how
   * many addresses the statement carried.
   */
  recordListAddresses(accountId: string, addresses: readonly string[]): Promise<number>;
  /**
   * Upsert known correspondents. Returns how many rows were genuinely NEW, which is what makes
   * "a second connect does not re-import" observable rather than merely asserted. `source` is
   * `contacts.source` records whether a person, thread admission, or another automatic action
   * taught the contact. A person's decision upgrades an automatically taught contact.
   */
  upsertContacts(accountId: string, addresses: readonly string[], source: ContactSource): Promise<number>;
  /**
   * Accept recipients of older letters silently when the account organizes mail or has answered its
   * Sent review. The account's connected addresses or the adapter's resolved Sent folder establish
   * authorship. Existing rules, rule removals, and candidates a prior review could have shown retain
   * their decisions. Returns the number of new contacts.
   */
  learnHistoricCorrespondents?(
    accountId: string, mailboxId: string, letters: readonly HistoricLetter[],
  ): Promise<number>;
  recordAudit(accountId: string, action: string, payload: unknown, inverse: unknown): Promise<void>;
  /** Append a client-visible change to the delta log in the ambient transaction. */
  recordChange(input: RepoChangeInput): Promise<bigint>;
  /**
   * The same append for MANY changes at once, in the order given — one counter allocation, one
   * INSERT and one wake for the whole list instead of four statements per change. Seqs come back
   * positionally, so the k-th change keeps the k-th seq and the order the singular calls produced
   * is the order here. An empty list writes nothing and takes no lock.
   *
   * `mustBeLive` rides INTO the allocating statement — see {@link MailboxMustBeLive}: the ingest's
   * removal fence asked for free rather than as a round trip of its own. An empty list asks
   * nothing, so a caller that passes one settles the fence itself.
   */
  recordChanges(inputs: readonly RepoChangeInput[], mustBeLive?: MailboxMustBeLive): Promise<bigint[]>;

  // ── Threading. All three run inside the caller's transaction. ──

  /**
   * The closest already-ingested ancestor named by `candidates`, in CANDIDATE ORDER, or null.
   *
   * **Account-scoped, and that is a security boundary rather than a filter.** A Message-ID is
   * chosen by whoever sent the mail, so an unscoped lookup would let a stranger name another
   * account's header and have their message adopt that account's thread — the account-isolation boundary.
   */
  findThreadParent(accountId: string, candidates: readonly string[], copyOf?: string): Promise<ThreadParent | null>;
  /**
   * Is one of `candidates` the Message-ID this account's AWAY RESPONDER minted for a reply it
   * sent? Account-scoped, for {@link findThreadParent}'s reason. The answer must be a fact a
   * stranger cannot manufacture: a report quotes the failed message's headers, so
   * `Auto-Submitted: auto-replied` is readable out of anything anybody writes — the minted
   * `<uuid@domain>` is a value THIS account generated. `candidates` arrive bracket-free and IN
   * THEIR OWN CASE: this said "lower-cased" and the reader believed it, which is how a mixed-case
   * mailbox domain made every away-reply bounce read as a stranger's mail. The implementation
   * folds the domain (`foldMessageIdDomain`); a caller must not.
   */
  isOwnAwayReply(accountId: string, candidates: readonly string[]): Promise<boolean>;
  /**
   * THE CORRESPONDENTS A DELIVERY REPORT JUST PROVED UNREACHABLE — stamp
   * `away_sender_state.undeliverable_at` for the replies `candidates` names; answer how many rows
   * this call moved. The ONE writer on the ingest path, and why that column held nothing: its
   * only producer was the away pass's scan of `In-Reply-To`/`References`, while RFC 3462 puts the
   * failed message's headers in a `message/rfc822-headers` PART reaching neither — the scan
   * looked where the evidence is not. IDEMPOTENT BY THE COLUMN: only a row still `NULL` is
   * written, so a re-observed report never moves the instant. Same candidate normalisation as
   * {@link isOwnAwayReply}.
   */
  markAwayReplyUndeliverable(
    accountId: string, candidates: readonly string[], at: Date,
  ): Promise<number>;
  /**
   * Find-or-create the conversation anchored at `rootMessageIdHeader`.
   *
   * Must be a single `INSERT … ON CONFLICT (account_id, root_message_id_header)` and not a
   * SELECT-then-INSERT: two mailboxes of one account draining in parallel both miss the SELECT
   * and both insert, which splits one conversation in two with nothing to say so.
   */
  upsertThread(input: ThreadUpsertInput): Promise<ThreadUpsertResult>;
  /** Fold a joining message into an existing thread. False ⇒ nothing moved, so no change row. */
  mergeThreadMessage(threadId: string, input: ThreadMergeInput): Promise<boolean>;
  /**
   * Attach a message to a thread. False ⇒ it already had one and nothing was written — the
   * `WHERE thread_id IS NULL` guard is what makes a re-run and a concurrent second writer
   * no-ops rather than reassignments.
   */
  setMessageThread(messageId: string, threadId: string): Promise<boolean>;
}

// ── Routing persistence for the AI branch ──

export interface RoutingDecisionInput {
  accountId: string;
  messageId: string;
  inputProvenance: "rule" | "header" | "screener" | "ai" | "screener_suggestion";
  matchedRuleId?: string | null;
  destination: string;
  confidence?: number | null;
  rationale?: string | null;
  spam?: boolean;
  status: "auto_applied" | "suggestion_review";
}

/**
 * Persistence for the AI `unclear` branch. Implemented by DrizzleRepo.
 * `isGraduated` reads the `graduations` table written by
 * LearningService — a table-level seam, no code cycle. The write methods run
 * inside the same transaction the pipeline commits under; the pipeline records the
 * corresponding `change_log` rows via `repo.recordChange` (one delta sink).
 */
export interface RoutingPort {
  recordRoutingDecision(d: RoutingDecisionInput): Promise<{ id: string }>;
  /** Account-scoped: the `graduations` unique key is (accountId, patternKey, action),
   *  so a pattern that graduated for one account must NOT read as graduated for another. */
  isGraduated(accountId: string, patternKey: string, action: "route"): Promise<boolean>;
  /**
   * A person moved a message AWAY from where a learned route filed it: record the override. Once
   * enough stand inside the window the outcome says `demoted`, and the switch-off is OWED to the
   * caller's commit (`WorkerRepo.demoteRoute`), never run inside this transaction.
   *
   * `null` ⇒ nothing to contradict (no graduated route filed it there — every ordinary
   * adoption) or the move is a replay. OPTIONAL because a shell with no routing port never
   * auto-applies and so can never produce an override: absent means "this install has no such
   * thing", never "refuse".
   */
  recordExternalOverride?(input: ExternalOverrideInput): Promise<ExternalOverrideOutcome | null>;
}

/** One externally observed move, as the override seam sees it. */
export interface ExternalOverrideInput {
  accountId: string;
  messageId: string;
  /** The folder the message was filed INTO by the route now being contradicted. */
  filedTo: string;
  previous?: FolderStateRow | undefined;
  /** Where the person put it. Carried for the log line; never part of the pattern. */
  movedTo: string;
  /** The adoption's `change_log` seq — what makes a replay of THIS move count once. */
  seq: bigint;
}

export interface ExternalOverrideOutcome {
  patternKey: string;
  /** Overrides standing inside the window, this one included. */
  overrides: number;
  /** The window reached the threshold: the route's switch-off is owed after the commit. */
  demoted: boolean;
}

/**
 * The MONEY half of the AI gate — the narrow port the pipeline sees. A PORT and not a decorator
 * around {@link ClassifierPort}: the pipeline has no try/catch around `classify`, so a
 * refusal-as-throw would abort the whole message's routing instead of degrading to rules-only.
 * Two properties: `tryDebit` never throws — `false` is the only no; absent `credits` means
 * UNMETERED, not refused. ONE method, and the missing `refund` is the point: a classifier fault
 * RETHROWS, so the retry is free against the recorded attempt — refunding as well handed the work
 * over for nothing. `SpendPort` and not a boolean: six verdicts, read once and exhaustively in
 * {@link aiSpendPermitted}, so a new verdict is a compile error rather than a silent `false`.
 */
export type CreditGate = Pick<SpendPort, "spend"> & Partial<Pick<SpendPort, "release">>;

/**
 * May the AI branch run — the INGEST path's reading of a spend verdict, and only its. The other
 * call sites read the same six words differently and must: the Screener waits out an `inflight`,
 * the drafting path answers 402/409/503. Here there is exactly one thing to do with a no — file
 * the message on the deterministic rules — so the reading is a boolean. `ok` and `duplicate`
 * proceed: the first charged this attempt, the second found the work already paid for — refusing
 * a duplicate would charge twice or drop routing already bought. `inflight` does NOT proceed:
 * another caller is running the model for this exact mail, and proceeding buys a second paid call
 * for one credit.
 */
export function aiSpendPermitted(outcome: SpendOutcome): boolean {
  switch (outcome.verdict) {
    case "ok":
    case "duplicate":
      return true;
    case "insufficient":
    case "refused":
    case "inflight":
    case "fault":
      return false;
    default: {
      // A verdict nobody here has read. Unreachable while the port has six, and a compile error
      // the day it has seven — which is why every arm above is spelled out.
      const unread: never = outcome;
      return unread;
    }
  }
}

/**
 * Pipeline dependencies. `classifier`/`routing` are optional — when BOTH are absent
 * the pipeline behaves exactly as the pre-AI baseline (byte-identical routing), which is the gate
 * that keeps the prior tests green. The AI branch fires only on the rules `unclear`
 * residue AND when the message is not sensitive (`!flags.no_ai`) AND when `credits`
 * permits the spend — see {@link CreditGate}.
 */
export interface PipelineDeps {
  repo: RepoPort;
  adapter: AdapterPort;
  accountId: string;
  mailboxId: string;
  classifier?: ClassifierPort;
  routing?: RoutingPort;
  /** The AI spend gate. Absent ⇒ unmetered (desktop tier, and every test that predates it). */
  credits?: CreditGate;
  clock?: () => Date;
}
