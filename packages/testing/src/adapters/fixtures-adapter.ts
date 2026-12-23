import type {
  AttachmentWire,
  ComposeAttachment,
  EngineDraft,
  EngineMessage,
  EngineMutation,
  FeedSinceMeta,
  Folder,
  MessageStateDTO,
  MutationOutcome,
  ScreenerSenderDTO,
  TriageItemDTO,
} from "@ohmail/wire";
import {
  getFixtures,
  tagsOf,
  type Fixtures,
  type MessageFixture,
  type TriageItemFixture,
} from "../index.js";
import { applyToRecords, recordKey, type MirrorRecord } from "@ohmail/client-engine";
import type { EntityReader } from "@ohmail/client-engine";
import { mutationEffects, type MutationEffect } from "@ohmail/client-engine";
import {
  CursorExpiredError,
  FEED_SINCE_ID,
  MutationRejectedError,
  decodeSeqCursor,
  encodeSeqCursor,
  type SyncChange,
  type SyncResponse,
} from "@ohmail/client-engine";
import type { EngineAdapter, ListTrashWire, RestoreFromTrashWire, SyncParams, TrashRowWire, WithdrawSendAnswer } from "@ohmail/client-engine";
import { OUTBOX_WITHDRAWN_CODE } from "@ohmail/client-engine";

/** The demo world's fixed "now" — a Wednesday; "Tue" fixtures land the day before. */
export const DEMO_NOW = new Date("2026-07-29T12:00:00.000Z");

const FIXTURE_FOLDER: Record<MessageFixture["folder"], Folder> = {
  ohbox: "INBOX",
  reads: "ohmail/News",
  receipts: "ohmail/Receipts",
};

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MS = 86_400_000;
/** The kinds only this world sends, which no server has: kept whatever kinds a client names. */
const DEMO_WORLD_KINDS = ["screener_sender", "triage_item", "view_meta"];

/**
 * Turn a prototype display time ("09:12", "yesterday", "Mon") into a real
 * instant relative to `base`, strictly descending along the fixture array
 * (`index`) so mirror ordering (date desc) reproduces the prototype exactly.
 */
export function parseFixtureTime(time: string, index: number, base: Date): string {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (hm) {
    const d = new Date(base);
    d.setUTCHours(Number(hm[1]), Number(hm[2]), 0, 0);
    return d.toISOString();
  }
  if (time === "yesterday") {
    const d = new Date(base.getTime() - DAY_MS);
    d.setUTCHours(18, 0, 0, 0);
    return new Date(d.getTime() - index * 60_000).toISOString();
  }
  const weekday = WEEKDAY_SHORT.indexOf(time);
  if (weekday >= 0) {
    let diff = (base.getUTCDay() - weekday + 7) % 7;
    if (diff === 0) diff = 7; // "Mon" always means a PAST Monday
    const d = new Date(base.getTime() - diff * DAY_MS);
    d.setUTCHours(12, 0, 0, 0);
    return new Date(d.getTime() - index * 60_000).toISOString();
  }
  return new Date(base.getTime() - (2 + index) * DAY_MS).toISOString();
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export interface FixturesAdapterOptions {
  fixtures?: Fixtures;
  now?: () => Date;
  /** Id generator for entities minted by mutations (deterministic by default). */
  uuid?: () => string;
}

/**
 * The demo backend: boots the mirror from @ohmail/testing and serves mutations
 * locally with realistic protocol semantics — a real change log with monotonic
 * seqs, paged bootstrap (`hasMore` drain), tail deltas after every mutation,
 * malformed-cursor 410s, and Idempotency-Key replay. Powers ?demo and UI tests;
 * the Engine cannot tell it from the real server.
 */
export class FixturesAdapter implements EngineAdapter {
  private readonly world = new Map<string, MirrorRecord>();
  private readonly log: SyncChange[] = [];
  private readonly trash = new Map<string, { row: TrashRowWire; seq: number }>();
  private readonly replays = new Map<string, MutationOutcome>();
  /** Send keys a Cancel tombstoned — the demo's half of the server's `withdrawn` row. */
  private readonly withdrawnKeys = new Set<string>();
  private readonly now: () => Date;
  private readonly uuid: () => string;
  private seq = 0;
  /**
   * The attachments the demo can actually SERVE — metadata per message and bytes per part, both
   * built from fixtures whose `attachment` carries `content`. Implementing the two optional
   * adapter methods flips `attachmentsAvailable()` on for the demo, which is what lets the
   * strip (and the calendar event card on an invite) render there with zero network: a fixture
   * attachment without `content` — the display-only kind — is simply not listed, so its message
   * keeps the old honest state, a paperclip over a silent strip.
   */
  private readonly attachmentWires = new Map<string, AttachmentWire[]>();
  private readonly attachmentBytes = new Map<string, { content: string; contentType: string }>();
  private readonly scheduledFiles = new Map<string, ComposeAttachment[]>();

  constructor(opts: FixturesAdapterOptions = {}) {
    this.now = opts.now ?? (() => DEMO_NOW);
    let n = 0;
    this.uuid = opts.uuid ?? (() => `demo-${++n}`);
    this.buildWorld(opts.fixtures ?? getFixtures());
  }

  // ── the demo change log ──────────────────────────────────────────────────

  private emit(type: string, id: string, entity: unknown | null, move?: { from: Folder | null; to: Folder }): SyncChange {
    const prev = this.world.get(recordKey(type, id));
    const op = entity === null ? "delete" : move ? "move" : prev && prev.entity !== null ? "update" : "create";
    const change: SyncChange = {
      type,
      op,
      id,
      seq: ++this.seq,
      updatedAt: this.now().toISOString(),
      ...(entity === null ? {} : { entity }),
      ...(move ? { move } : {}),
    };
    this.log.push(change);
    applyToRecords(this.world, [change]);
    return change;
  }

  private reader(): EntityReader {
    const world = this.world;
    return {
      get: <T,>(type: string, id: string) => {
        const rec = world.get(recordKey(type, id));
        return rec && rec.entity !== null ? (rec.entity as T) : undefined;
      },
      list: <T,>(type: string) => {
        const out: T[] = [];
        for (const rec of world.values()) if (rec.type === type && rec.entity !== null) out.push(rec.entity as T);
        return out;
      },
      entries: <T,>(type: string) => {
        const out: Array<{ id: string; entity: T; seq: number }> = [];
        for (const rec of world.values()) {
          if (rec.type === type && rec.entity !== null) {
            out.push({ id: rec.id, entity: rec.entity as T, seq: rec.seq });
          }
        }
        return out;
      },
      version: () => this.seq,
      /* The fixture world has one clock: nothing is written by type here, so every type moves
         when the world does. Right rather than lazy — the demo's mirror changes wholesale. */
      stampOf: () => this.seq,
      stampExcept: () => this.seq,
    };
  }

  // ── world construction from the fixture dataset ──────────────────────────

  private toMessage(f: MessageFixture, index: number, triage: MessageStateDTO | null): EngineMessage {
    const iso = this.now().toISOString();
    const isProtected = f.protected != null;
    return {
      id: f.id,
      accountId: "demo",
      mailboxId: "lichtgrat",
      threadId: null,
      messageIdHeader: null,
      subject: f.subject,
      from: f.from,
      /* Recipients where the fixture states them, and empty where it does not — the shape a
         surface reads to decide whether "all" is more people than "reply". */
      to: f.to ?? [],
      cc: f.cc ?? [],
      date: parseFixtureTime(f.time, index, this.now()),
      folder: FIXTURE_FOLDER[f.folder],
      snippet: f.snippet ?? (isProtected ? "" : (f.body ?? "").split("\n")[0] ?? ""),
      unread: f.unread,
      hasAttachments: f.attachment != null,
      attachmentCount: f.attachment ? 1 : 0,
      sensitivity: isProtected
        ? { sensitive: true, category: "verification", no_ai: true, no_forward: true, no_kb: true, priority: false }
        : { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
      triage,
      labels: tagsOf(f.id).map((t) => t.id),
      remoteContent: f.trackerNote ? "blocked" : "none",
      updatedAt: iso,
      /**
       * NO LITERAL STAMP. The row stamp is DERIVED from `date` above, like every server-fed message, and that is the
       * whole point: a fixture that carried its own display string shadowed the real rule (`messageStamp` returns
       * `m.time` and stops), so the demo showed a shape frozen at whatever the product rendered on the day somebody
       * typed it. Three rows said "yesterday" and twenty were a bare weekday — forms the product had stopped
       * producing — and nothing could see it, because no derivation ran over a fixture row anywhere. The strings in
       * `data.ts` are an INSTANT SPEC, not display copy: `parseFixtureTime` turns each one into a real date,
       * descending along the array so the mirror's order reproduces the demo's.
       */

      /**
       * Keeping them out of the message is what makes the demo render the product's current stamp on any day it is
       * opened, and what lets a render check see the real rule.
       */
      ...(f.body !== undefined ? { body: f.body } : {}),
      ...(f.threadCount !== undefined ? { threadCount: f.threadCount } : {}),
      ...(f.attachment
        ? { attachment: { filename: f.attachment.filename, size: f.attachment.size } }
        : {}),
      ...(f.protected ? { protected: f.protected } : {}),
      ...(f.rationale !== undefined ? { rationale: f.rationale } : {}),
      ...(f.trackerNote !== undefined ? { trackerNote: f.trackerNote } : {}),
      ...(f.amount !== undefined ? { amount: f.amount } : {}),
      ...(f.art ? { art: f.art } : {}),
    };
  }

  private buildWorld(fx: Fixtures): void {
    const iso = this.now().toISOString();

    for (const mb of fx.mailboxes) this.emit("mailbox", mb.id, mb);
    for (const tag of fx.tags) {
      this.emit("tag", tag.id, { id: tag.id, name: tag.name, hue: tag.hue, className: tag.className });
    }

    // Triage: message-backed entries become message_state; orphans triage_item.
    const states = new Map<string, MessageStateDTO>();
    const pilesOf: Array<[TriageItemFixture[], TriageItemDTO["pile"]]> = [
      [fx.triage.replyLater, "reply_later"],
      [fx.triage.setAside, "set_aside"],
      [fx.triage.resurface, "bubbled_up"],
    ];
    for (const [items, pile] of pilesOf) {
      for (const item of items) {
        if (item.messageId) {
          states.set(item.messageId, {
            messageId: item.messageId,
            state: pile,
            bubbleUpAt: item.resurfaceAt ?? null,
            setAt: iso,
            updatedAt: iso,
          });
        } else {
          const entity: TriageItemDTO = {
            id: `${pile}:${slug(item.title)}`,
            pile,
            title: item.title,
            ...(item.subtitle !== undefined ? { subtitle: item.subtitle } : {}),
            ...(item.preview !== undefined ? { preview: item.preview } : {}),
            ...(item.resurfaceAt !== undefined ? { resurfaceAt: item.resurfaceAt } : {}),
          };
          this.emit("triage_item", entity.id, entity);
        }
      }
    }

    for (const list of [fx.ohbox, fx.reads, fx.receipts]) {
      list.forEach((f, i) => {
        const msg = this.toMessage(f, i, states.get(f.id) ?? null);
        this.emit("message", msg.id, msg);
        // Servable attachments only — see the field's note. One part per fixture, its id
        // deterministic so UI tests can name it.
        if (f.attachment?.content !== undefined) {
          const id = `${f.id}-att-1`;
          this.attachmentWires.set(f.id, [
            {
              id,
              filename: f.attachment.filename.trim() || null,
              contentType: f.attachment.contentType ?? "application/octet-stream",
              sizeBytes: new TextEncoder().encode(f.attachment.content).length,
              inline: false,
              contentId: null,
              messageId: f.id,
            },
          ]);
          this.attachmentBytes.set(id, {
            content: f.attachment.content,
            contentType: f.attachment.contentType ?? "application/octet-stream",
          });
        }
      });
    }
    for (const st of states.values()) this.emit("message_state", st.messageId, st);

    for (const w of fx.screener.waiting) {
      const entity: ScreenerSenderDTO = {
        id: w.id,
        segment: "waiting",
        from: w.from,
        initial: w.initial,
        time: w.time,
        scope: w.scope,
        ...(w.dull !== undefined ? { dull: w.dull } : {}),
        ai: w.ai,
        held: w.held,
        updatedAt: iso,
      };
      this.emit("screener_sender", entity.id, entity);
    }
    for (const s of fx.screener.screenedOut) {
      const entity: ScreenerSenderDTO = {
        id: `screened:${s.address}`,
        segment: "screened_out",
        from: { name: null, address: s.address },
        initial: (s.address[0] ?? "?").toUpperCase(),
        time: s.screenedOn,
        scope: "sender",
        ai: null,
        // Every held message, in full — never a count plus a newest body.
        held: s.held,
        screenedOn: s.screenedOn,
        updatedAt: iso,
      };
      this.emit("screener_sender", entity.id, entity);
    }
    fx.screener.spam.forEach((s, i) => {
      const entity: ScreenerSenderDTO = {
        id: `spam:${i}:${s.from}`,
        segment: "spam",
        from: { name: null, address: s.from },
        initial: (s.from[0] ?? "?").toUpperCase(),
        time: s.held[s.held.length - 1]!.time,
        scope: "sender",
        dull: true,
        ai: null,
        held: s.held,
        detection: s.detection,
        updatedAt: iso,
      };
      this.emit("screener_sender", entity.id, entity);
    });

    const draft: EngineDraft = {
      id: "draft-compose",
      mailboxId: "lichtgrat",
      threadId: null,
      inReplyToMessageId: "giulia",
      subject: fx.composeDraft.subject,
      body: fx.composeDraft.body,
      to: [fx.composeDraft.to],
      cc: [],
      bcc: [],
      rationale: fx.composeDraft.grounding,
      status: "draft",
      accepted: false,
      createdAt: iso,
      updatedAt: iso,
    };
    this.emit("draft", draft.id, draft);

    this.emit("view_meta", "reads_waterline", fx.readsWaterline);
    // The demo's first sync predates all of its mail, so a pile it never visited (Receipts) reads all new.
    this.emit("view_meta", FEED_SINCE_ID, { at: "1970-01-01T00:00:00.000Z" } satisfies FeedSinceMeta);
    this.emit("view_meta", "account", fx.account);
    /**
     * The Notifications screen's VIP list and its learned suggestion. They used to be imported into `SettingsView`
     * straight from `@ohmail/testing` and rendered on every account, so a paying customer read a learned pattern
     * about Petra Wyss — a person invented for the demo. They travel through the MIRROR now, exactly as the Reads
     * waterline already does, which means the gate is structural: `/sync` has no `view_meta` entity
     * type at all, so a Cloud account can never receive this row and the block simply does not render there. It is a
     * stronger guarantee than a `demo` boolean a view has to remember to check, and it keeps Mila's people where they
     * belong — in the fixtures package, not in the app's copy file.
     */

    /**
     * The channel LABELS deliberately do not travel with it: they are ordinary product copy that a live account
     * legitimately sees, and they live in `messages/en.json`.
     */
    this.emit("view_meta", "notifications", fx.notificationSettings);
  }

  // ── EngineAdapter ────────────────────────────────────────────────────────

  async sync(params: SyncParams): Promise<SyncResponse> {
    const since = decodeSeqCursor(params.since);
    if (since === null) throw new CursorExpiredError();
    const limit = Math.min(Math.max(1, params.limit ?? 500), 2000);
    // A named list filters the kinds a server sends; the demo world's own kinds are no server's, so
    // no list a client names leaves them out (an engine names its kinds on every request).
    const types = params.types ? new Set([...params.types, ...DEMO_WORLD_KINDS]) : null;

    const pending = this.log.filter((c) => c.seq > since && (!types || types.has(c.type)));
    const page = pending.slice(0, limit);

    const buckets: SyncResponse["changes"] = { creates: [], updates: [], moves: [], deletes: [] };
    for (const c of page) {
      if (c.op === "create") buckets.creates.push(c);
      else if (c.op === "update") buckets.updates.push(c);
      else if (c.op === "move") buckets.moves.push(c);
      else buckets.deletes.push(c);
    }
    const last = page[page.length - 1];
    return {
      changes: buckets,
      cursor: encodeSeqCursor(last ? last.seq : since),
      hasMore: pending.length > page.length,
      serverTime: this.now().toISOString(),
    };
  }

  async listTrash({ cursor, limit = 50 }: { cursor?: string; limit?: number } = {}): Promise<ListTrashWire> {
    const before = cursor === undefined ? Infinity : decodeSeqCursor(cursor);
    if (before === null) throw new CursorExpiredError();
    const size = Math.max(1, limit);
    const rows = [...this.trash.values()].reverse().filter((entry) => entry.seq < before);
    const page = rows.slice(0, size);
    return {
      items: page.map(({ row }) => row),
      nextCursor: rows.length > page.length ? encodeSeqCursor(page[page.length - 1]!.seq) : null,
    };
  }

  async restoreFromTrash(messageId: string): Promise<RestoreFromTrashWire> {
    const entry = this.trash.get(messageId);
    if (!entry) throw new MutationRejectedError("Message is no longer in Trash", { status: 409, code: "not_in_trash" });
    const { trashedAt: _trashedAt, restoreTo, ...message } = entry.row;
    this.emit("message", messageId, { ...message, updatedAt: this.now().toISOString() });
    this.trash.delete(messageId);
    return { restoreTo: restoreTo ?? message.folder, pending: false };
  }

  /**
   * NO BODIES TO FETCH — and that is the demo's correct answer, not a missing feature. `toMessage` copies the
   * fixture's `body` straight onto the mirror row, so every message in Mila's world already holds its full text and
   * `bodyOf` answers `full` from the message itself, before the engine ever reaches an adapter. The one fixture
   * message with no body is the protected verification code, which has none by design — sensitive mail is stored
   * redacted — and whose surface renders `ProtectedBlock` rather than any text at all. `null` rather than `{text:
   * ""}`: an empty string is a claim about the mail ("this message is blank"), and the engine writes no record for a
   * `null`, so a demo tab holds no `message_body` rows and performs no requests at all, which is what a
   * self-contained surface has to mean.
   */
  async fetchBody(): Promise<null> {
    return null;
  }

  /**
   * The demo's attachment metadata — the rows the strip lists. Empty for a message whose
   * fixture attachment is display-only, which renders as the strip's silent `ready, []` state
   * (the same honest answer a live inline-only message gets).
   */
  async listAttachments(messageId: string): Promise<AttachmentWire[]> {
    return this.attachmentWires.get(messageId) ?? [];
  }

  /** The demo's attachment bytes — fixture text, minted as a typed Blob. Zero network. */
  async fetchAttachment(attachmentId: string): Promise<Blob> {
    const held = this.attachmentBytes.get(attachmentId);
    if (!held) {
      throw new MutationRejectedError("attachment not found", { status: 404, code: "not_found" });
    }
    return new Blob([held.content], { type: held.contentType });
  }

  /** The files of a letter scheduled in the demo, for the person taking it back to edit. */
  async fetchScheduledFiles(draftId: string): Promise<ComposeAttachment[]> {
    const files = this.scheduledFiles.get(draftId);
    const row = this.reader().get<EngineDraft>("draft", draftId);
    if (!files || row?.status !== "scheduled" || files.length !== (row.sendFiles ?? 0)) {
      throw new MutationRejectedError("the files are not here", { status: 404, code: "not_found" });
    }
    return files.map((file) => ({ ...file }));
  }

  /**
   * THE DEMO'S CANCEL, over the same ledger the send replays from: a key that already went answers
   * `already_sent`, any other is tombstoned and its send refused, as the server does. No network.
   */
  async withdrawSend(key: string, _draftId: string | null): Promise<WithdrawSendAnswer> {
    if (this.replays.has(key)) return { outcome: "already_sent", firstSend: { status: "sent", at: this.now().toISOString() } };
    this.withdrawnKeys.add(key);
    return { outcome: "withdrawn" };
  }

  async mutate(m: EngineMutation, opts: { idempotencyKey: string }): Promise<MutationOutcome> {
    // Contract §1.6: same key ⇒ the stored outcome is replayed verbatim, never
    // re-executed — a retry after a lost response cannot double-apply.
    const replay = this.replays.get(opts.idempotencyKey);
    if (replay) return replay;
    if (m.kind === "mail_send" && this.withdrawnKeys.has(opts.idempotencyKey)) {
      throw new MutationRejectedError("This send was cancelled before it left.", {
        status: 409, code: OUTBOX_WITHDRAWN_CODE, retryable: false,
      });
    }

    const reader = this.reader();
    const effects = mutationEffects(reader, m, { now: this.now, uuid: this.uuid });
    if (m.kind === "mail_send" && m.sendAt && effects[0]) {
      const scheduled = effects[0].entity as EngineDraft;
      const current = m.draftId ? reader.get<EngineDraft>("draft", m.draftId) : undefined;
      if (m.draftId && !current) {
        throw new MutationRejectedError("draft not found", { status: 404, code: "not_found" });
      }
      if (current && current.status !== "draft") {
        throw new MutationRejectedError("draft cannot be scheduled", { status: 409, code: "conflict" });
      }
      if (m.ifContentRevision && m.ifContentRevision !== current?.contentRevision) {
        throw new MutationRejectedError("draft has changed", { status: 409, code: "draft_changed" });
      }
      if (current?.html && m.html === undefined) {
        throw new MutationRejectedError("the draft holds formatted text", { status: 400, code: "validation_failed" });
      }
      // A saved draft keeps its creation, reply context and other account metadata.
      const row: EngineDraft = {
        ...(current ?? scheduled),
        mailboxId: scheduled.mailboxId, subject: scheduled.subject, body: m.body,
        to: scheduled.to, cc: scheduled.cc, bcc: scheduled.bcc, html: m.html ?? null,
        status: "scheduled", sendAt: m.sendAt, sendError: null, sendFiles: m.attachments?.length ?? 0,
        ...(scheduled.attachmentNames ? { attachmentNames: scheduled.attachmentNames } : {}),
        updatedAt: scheduled.updatedAt,
      };
      effects[0] = { type: "draft", id: row.id, entity: row };
      this.scheduledFiles.set(row.id, m.attachments ?? []);
    }
    if (effects.length === 0) {
      throw new MutationRejectedError(`mutation target not found (${m.kind})`, { status: 404, code: "not_found" });
    }
    const deleted = m.kind === "message_delete" ? reader.get<EngineMessage>("message", m.messageId) : undefined;
    const changes = effects.map((e: MutationEffect) => this.emit(e.type, e.id, e.entity, e.move));
    if (deleted) {
      this.trash.set(deleted.id, {
        row: { ...deleted, trashedAt: this.now().toISOString(), restoreTo: deleted.folder },
        seq: this.seq,
      });
    }
    const outcome: MutationOutcome = {
      changes,
      seq: changes[changes.length - 1]!.seq,
      /**
       * THE CREATED ROW'S ID, for the one mutation whose caller has to keep using it.
       *
       * In the demo there is no server, so the effect's own client-minted id IS the row's id —
       * `emit` writes it into the fixture store under exactly that id. Answering `undefined` here
       * would leave the compose surface adopting nothing, and it would then CREATE a fresh draft
       * every two seconds for as long as somebody was typing. The demo would look correct
       * throughout, because a fixture store shows whatever it was last told; the cost would land
       * only where there is a database to fill with abandoned rows.
       */
      ...(m.kind === "draft_save" && m.draftId === null && effects[0]
        ? { entityId: effects[0].id }
        : {}),
      ...(m.kind === "mail_send" && !m.sendAt && effects[0]?.type === "draft"
        ? { sentDraftId: effects[0].id } : {}),
      /**
       * THE MINTED Message-ID OF A SEND, because a demo that cannot show sent mail is not showing the product. `POST
       * /drafts/:id/send` answers `{status:"sent", providerMessageId}` and the engine turns that into the optimistic
       * Sent copy that puts the message at the top of "Earlier" the instant it is sent
       * (`OhmailEngine.materializeSentOverlay`). Answering nothing here meant the demo — and every UI test that runs
       * on it — took a branch the live client never takes: press Send and the message went nowhere visible at all.
       * The shape is the wire's, brackets included, so the reconcile in the demo exercises the same normalisation a
       * live one does ({@link messageIdKey}). Nothing ingests a real Sent row here, so the copy stands until its
       * ten-minute TTL, which is the honest demo of a mailbox whose Sent folder is never read back.
       */
      // …and NOT for a Send-later press (`sendAt`, mail 0077): nothing left even in fiction, so
      // minting a provider id would make the demo materialise a Sent copy for mail whose whole
      // point is that it has not gone. The `scheduled` draft effect above is the demo's truth.
      ...(m.kind === "mail_send" && !m.sendAt
        ? { providerMessageId: `<${this.uuid()}@demo.ohmail.app>` }
        : {}),
    };
    this.replays.set(opts.idempotencyKey, outcome);
    return outcome;
  }
}
