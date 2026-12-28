import { cleanDisplayName } from "@trafficflow/core/mailbox-address";
import { requireActiveThread } from "./active-thread.js";
import type { ContactDTO, NoteDTO, Page } from "@ohmail/wire";
import { and, asc, eq, gt } from "drizzle-orm";
import { contacts, contactNotes, threadNotes, threads } from "@trafficflow/db";
import { containsPattern, dialect } from "@trafficflow/db/dialect";
import { claimOrLose, withAccountTx, type IdempotencyClaim, type ServiceContext } from "./context.js";
import { ServiceError } from "./errors.js";
import { clampLimit, decodeListCursor, encodeListCursor } from "./pagination.js";

/**
 * The longest `?q=` the contact list accepts. `q` becomes the ILIKE pattern `'%' || q || '%'`, its
 * `_`, `%` and `\` taken as typed —
 * an unanchored substring match against every contact row, its length a per-row cost the caller
 * chose. 320 is a deliberate over-cap: pasting a complete address into the search is the obvious
 * use, so the ceiling must clear the longest address a row can hold — RFC 5321 §4.5.3.1 makes a
 * usable mailbox 254 octets, but `contacts.address` is `text` written from whatever arrived.
 * Deliberately NOT `SEARCH_QUERY_MAX_CHARS` (200), which bounds prose against a trigram index. A
 * 400, never a truncation: a shortened pattern silently matches MORE rows than asked.
 */
export const CONTACTS_QUERY_MAX_CHARS = 320;

export interface ListContactsOptions {
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface ListNotesOptions {
  cursor?: string;
  limit?: number;
}

/** A `contact_notes` / `thread_notes` row shape (both share these columns). */
interface NoteRow {
  id: string;
  body: string;
  updatedAt: Date;
}

function contactToDTO(row: typeof contacts.$inferSelect): ContactDTO {
  return {
    id: row.id,
    name: cleanDisplayName(row.name) || null,
    addresses: [row.address],
    // Screener-outcome derivation is out of scope for this slice; default "unknown".
    screened: "unknown",
    lastSeenAt: null,
    updatedAt: row.createdAt.toISOString(),   // contacts has no updatedAt column (0010 added only `name`)
  };
}

/**
 * ContactsService (contract §5.12) — the reference/contacts surface plus the free-text notes
 * pinned to a contact card OR a thread. REST-only (no change_log): clients refetch. Every query
 * is scoped to `ctx.accountId` — a cross-account id is indistinguishable from a missing one, a
 * 404. Adding a note verifies the parent contact/thread belongs to the account FIRST (the IDOR
 * guard). `/notes/:id` (PATCH/DELETE) resolves an id that may live in EITHER note table: the
 * account-scoped UPDATE/DELETE tries `contact_notes` first, then `thread_notes`; only when
 * neither matches is it a 404.
 */
/** ONE shape for a note, so the answer a retry replays and the first answer are the same text. */
function noteDTO(
  row: { id: string; body: string; updatedAt: Date },
  target: NoteDTO["target"],
): NoteDTO {
  return { id: row.id, target, body: row.body, updatedAt: row.updatedAt.toISOString() };
}

export class ContactsService {
  async list(ctx: ServiceContext, opts: ListContactsOptions = {}): Promise<Page<ContactDTO>> {
    const limit = clampLimit(opts.limit);
    const filters = [eq(contacts.accountId, ctx.accountId)];
    // `q` matches the ADDRESS, case-insensitively — not the display name, which this used to
    // claim. Adding `or ilike(contacts.name, …)` is a behaviour change with its own product
    // question (a name match on a list keyed by address changes what "no results" means), so the
    // comment is corrected to what the predicate does rather than the predicate widened inside a
    // slice about bounds. Bounded BEFORE it becomes the pattern — see
    // {@link CONTACTS_QUERY_MAX_CHARS}.
    if (opts.q) {
      if (opts.q.length > CONTACTS_QUERY_MAX_CHARS) {
        throw new ServiceError(
          "validation_failed", 400,
          `q is ${opts.q.length} characters; the limit is ${CONTACTS_QUERY_MAX_CHARS}`,
        );
      }
      filters.push(dialect(ctx.db).ilike(contacts.address, containsPattern(opts.q.trim() || opts.q)));
    }
    if (opts.cursor) filters.push(gt(contacts.id, decodeListCursor(opts.cursor)));

    // scoped-by: `filters` above leads with eq(contacts.accountId, ctx.accountId)
    const rows = await ctx.db.select().from(contacts)
      .where(and(...filters)).orderBy(asc(contacts.id)).limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    const items = pageRows.map(contactToDTO);
    const nextCursor = rows.length > limit ? encodeListCursor(pageRows[pageRows.length - 1]!.id) : null;
    return { items, nextCursor };
  }

  async get(ctx: ServiceContext, id: string): Promise<ContactDTO> {
    const [row] = await ctx.db.select().from(contacts)
      .where(and(eq(contacts.id, id), eq(contacts.accountId, ctx.accountId))).limit(1);
    if (!row) throw new ServiceError("not_found", 404, "contact not found");
    return contactToDTO(row);
  }

  /** PATCH /contacts/:id { name } — the only editable field (0010). */
  async updateName(ctx: ServiceContext, id: string, name: string | null): Promise<ContactDTO> {
    if (name !== null && typeof name !== "string") {
      throw new ServiceError("validation_failed", 400, "name must be a string or null");
    }
    // Through the one door. A statement issued straight on the handle is outside the device
    // store's transaction queue: it lands inside whatever transaction is open and is rolled back
    // with it, after this method has already answered with the new row.
    const updated = await withAccountTx(ctx, async (tx) => tx.update(contacts).set({ name })
      .where(and(eq(contacts.id, id), eq(contacts.accountId, ctx.accountId)))
      .returning());
    if (updated.length === 0) throw new ServiceError("not_found", 404, "contact not found");
    return contactToDTO(updated[0]!);
  }

  // ── Notes ────────────────────────────────────────────────────────────────

  async listContactNotes(ctx: ServiceContext, contactId: string, opts: ListNotesOptions = {}): Promise<Page<NoteDTO>> {
    await this.assertContact(ctx, contactId);
    const limit = clampLimit(opts.limit);
    const filters = [eq(contactNotes.accountId, ctx.accountId), eq(contactNotes.contactId, contactId)];
    if (opts.cursor) filters.push(gt(contactNotes.id, decodeListCursor(opts.cursor)));
    // scoped-by: `filters` above leads with eq(contactNotes.accountId, ctx.accountId)
    const rows = await ctx.db.select({ id: contactNotes.id, body: contactNotes.body, updatedAt: contactNotes.updatedAt })
      .from(contactNotes).where(and(...filters)).orderBy(asc(contactNotes.id)).limit(limit + 1);
    return this.notePage(rows, limit, () => ({ kind: "contact", contactId }));
  }

  async addContactNote(
    ctx: ServiceContext, contactId: string, body: string,
    opts: { idempotency?: IdempotencyClaim | null } = {},
  ): Promise<NoteDTO> {
    await this.assertContact(ctx, contactId);   // IDOR: the parent must belong to the account
    const validBody = this.validBody(body);
    const now = ctx.now();
    const row = await withAccountTx(ctx, async (tx) => {
      const [created] = await tx.insert(contactNotes).values({
        accountId: ctx.accountId, contactId, body: validBody, createdAt: now, updatedAt: now,
      }).returning();
      // The key commits WITH the note. Nothing about a note is unique — the same sentence twice
      // on one contact is a legitimate thing to write — so only the key can tell a retry.
      await claimOrLose(tx, ctx, opts.idempotency, {
        status: 201, json: noteDTO(created!, { kind: "contact", contactId }),
      });
      return created;
    });
    return noteDTO(row!, { kind: "contact", contactId });
  }

  async listThreadNotes(ctx: ServiceContext, threadId: string, opts: ListNotesOptions = {}): Promise<Page<NoteDTO>> {
    await this.assertThread(ctx, threadId);
    const limit = clampLimit(opts.limit);
    const filters = [eq(threadNotes.accountId, ctx.accountId), eq(threadNotes.threadId, threadId)];
    if (opts.cursor) filters.push(gt(threadNotes.id, decodeListCursor(opts.cursor)));
    // scoped-by: `filters` above leads with eq(threadNotes.accountId, ctx.accountId)
    const rows = await ctx.db.select({ id: threadNotes.id, body: threadNotes.body, updatedAt: threadNotes.updatedAt })
      .from(threadNotes).where(and(...filters)).orderBy(asc(threadNotes.id)).limit(limit + 1);
    return this.notePage(rows, limit, () => ({ kind: "thread", threadId }));
  }

  async addThreadNote(
    ctx: ServiceContext, threadId: string, body: string,
    opts: { idempotency?: IdempotencyClaim | null } = {},
  ): Promise<NoteDTO> {
    await this.assertThread(ctx, threadId);
    const validBody = this.validBody(body);
    const now = ctx.now();
    const row = await withAccountTx(ctx, async (tx) => {
      const [created] = await tx.insert(threadNotes).values({
        accountId: ctx.accountId, threadId, body: validBody, createdAt: now, updatedAt: now,
      }).returning();
      await requireActiveThread(tx, ctx.accountId, threadId);
      await claimOrLose(tx, ctx, opts.idempotency, {
        status: 201, json: noteDTO(created!, { kind: "thread", threadId }),
      });
      return created;
    });
    return noteDTO(row!, { kind: "thread", threadId });
  }

  /**
   * PATCH /notes/:id — the note may be a contact_note OR a thread_note. Try the
   * account-scoped UPDATE against each table; the one that matches a row wins.
   */
  async updateNote(ctx: ServiceContext, noteId: string, body: string): Promise<NoteDTO> {
    const validBody = this.validBody(body);
    const now = ctx.now();

    // ONE transaction over both attempts, through the one door: the note is a single row in one
    // of the two tables, and two separate statements on the handle can be split by somebody
    // else's transaction and rolled back after this method has answered.
    const edited = await withAccountTx(ctx, async (tx) => {
      const c = await tx.update(contactNotes).set({ body: validBody, updatedAt: now })
        .where(and(eq(contactNotes.id, noteId), eq(contactNotes.accountId, ctx.accountId)))
        .returning();
      if (c[0]) {
        return { id: c[0].id, target: { kind: "contact" as const, contactId: c[0].contactId }, body: c[0].body, updatedAt: c[0].updatedAt.toISOString() };
      }
      const t = await tx.update(threadNotes).set({ body: validBody, updatedAt: now })
        .where(and(eq(threadNotes.id, noteId), eq(threadNotes.accountId, ctx.accountId)))
        .returning();
      if (t[0]) {
        return { id: t[0].id, target: { kind: "thread" as const, threadId: t[0].threadId }, body: t[0].body, updatedAt: t[0].updatedAt.toISOString() };
      }
      return null;
    });
    if (edited) return edited;

    throw new ServiceError("not_found", 404, "note not found");
  }

  /** DELETE /notes/:id — same dual-table, account-scoped resolution. */
  async deleteNote(ctx: ServiceContext, noteId: string): Promise<void> {
    // ONE transaction over both attempts — see `updateNote` for why.
    const removed = await withAccountTx(ctx, async (tx) => {
      const contact = await tx.delete(contactNotes)
        .where(and(eq(contactNotes.id, noteId), eq(contactNotes.accountId, ctx.accountId)))
        .returning();
      if (contact.length > 0) return true;
      const thread = await tx.delete(threadNotes)
        .where(and(eq(threadNotes.id, noteId), eq(threadNotes.accountId, ctx.accountId)))
        .returning();
      return thread.length > 0;
    });
    if (removed) return;

    throw new ServiceError("not_found", 404, "note not found");
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private async assertContact(ctx: ServiceContext, contactId: string): Promise<void> {
    const [row] = await ctx.db.select({ id: contacts.id }).from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.accountId, ctx.accountId))).limit(1);
    if (!row) throw new ServiceError("not_found", 404, "contact not found");
  }

  private async assertThread(ctx: ServiceContext, threadId: string): Promise<void> {
    const [row] = await ctx.db.select({ id: threads.id }).from(threads)
      .where(and(eq(threads.id, threadId), eq(threads.accountId, ctx.accountId))).limit(1);
    if (!row) throw new ServiceError("not_found", 404, "thread not found");
  }

  private notePage(rows: NoteRow[], limit: number | undefined, target: (r: NoteRow) => NoteDTO["target"]): Page<NoteDTO> {
    const cap = clampLimit(limit);
    const pageRows = rows.slice(0, cap);
    const items: NoteDTO[] = pageRows.map((r) => ({ id: r.id, target: target(r), body: r.body, updatedAt: r.updatedAt.toISOString() }));
    const nextCursor = rows.length > cap ? encodeListCursor(pageRows[pageRows.length - 1]!.id) : null;
    return { items, nextCursor };
  }

  private validBody(v: unknown): string {
    if (typeof v !== "string" || v.trim().length === 0) {
      throw new ServiceError("validation_failed", 400, "body is required");
    }
    return v;
  }
}

export const contactsService = new ContactsService();
