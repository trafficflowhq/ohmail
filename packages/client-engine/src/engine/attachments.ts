import type { ComposeAttachment, EngineMessage } from "@ohmail/wire";
import { GATE_FOLDER } from "@trafficflow/core/destinations";
import { calendarPartRank } from "@trafficflow/core/ics";
import type { ScheduleFilesAnswer } from "../adapters/adapter.js";
import { askFaultOf } from "../attachment-reask.js";
import { retypedBlob } from "../bytes-blob.js";
import { LANE_DROPPED } from "../part-lane.js";
import { MutationRejectedError } from "../types.js";
import {
  type AheadPass, type AttachmentItem, type AttachmentsOutcome, CALENDAR_TEXT_MAX_BYTES,
  inlineImageBytesAdmitted, isCalendarItem, isRasterMime, isRenderableMime, mayFetchUnasked, mayWarmFiles, mimeEssence,
  mintInlineDataUrl, NO_CALENDAR_TEXTS, NO_INLINE_IMAGES, PARTS_KEPT_MAX_BYTES, partKey, type PartKept,
  type PartRead, STAGED_PREVIEWS_KEPT, type StagedPreview, toAttachmentItem, type Unasked, UNASKED_LIMITS, type UnaskedPart,
} from "./attachment-items.js";
import { EngineHydration } from "./hydration.js";

/** A part larger than what may be fetched with nobody pressing. */
const OVER_ALLOWANCE = "over_allowance";

/** A shell's own fetch of a part, held outside this document: the part's id, its declared type, and the read's end. */
export type StagePart = (attachmentId: string, mimeType: string, signal?: AbortSignal) => Promise<StagedPreview>;

/** An item no failure stands on. */
const NO_FAULT: Partial<AttachmentItem> = {
  error: undefined, code: undefined, retryable: undefined, status: undefined, reasking: undefined,
};

/**
 * How a part is asked for: `retry`, a person's press over a failure; `view`, the look shows it; `ahead`, nobody asked
 * yet ({@link OhmailEngine.readAhead}).
 */
interface PartAsk { retry?: boolean | undefined; view?: boolean | undefined; ahead?: boolean | undefined }

export abstract class EngineAttachments extends EngineHydration {
  /** {@link stagePartsWith} */
  private stagePart: StagePart | null = null;

  // ── attachments ──────────────────────────────────────────────────────────

  /**
   * Can this client open attachments at all?
   *
   * `false` for the demo (`?demo=1` is fixtures and zero network), where the
   * paperclip must not offer a control that cannot work. Resolved from the adapter's own optional
   * capability, so it cannot disagree with what the methods below will do.
   */
  /** Does the sending server honour a forward's kept files? `null`: no answer, or an adapter that cannot ask. */
  async forwardPartsAnnounced(): Promise<boolean | null> {
    const ask = this.adapter.forwardPartsAnnounced;
    if (typeof ask !== "function") return null;
    try {
      return await ask.call(this.adapter);
    } catch {
      return null;
    }
  }

  /** Does the scheduling server keep a letter's files for a later send, and how far ahead? `null`: no answer, or an adapter that cannot ask. */
  async scheduleFilesAnnounced(): Promise<ScheduleFilesAnswer | null> {
    const ask = this.adapter.scheduleFilesAnnounced;
    if (typeof ask !== "function") return null;
    try {
      return await ask.call(this.adapter);
    } catch {
      return null;
    }
  }

  fetchForwardSource(messageId: string, maxBytes: number): Promise<Blob> {
    return this.adapter.fetchForwardSource?.(messageId, maxBytes)
      ?? Promise.reject(new Error("Message source unavailable"));
  }

  /** The files a scheduled letter keeps; rejects when the server keeps none here or one does not come back whole. */
  fetchScheduledFiles(draftId: string): Promise<ComposeAttachment[]> {
    return this.adapter.fetchScheduledFiles?.(draftId)
      ?? Promise.reject(new Error("Scheduled files unavailable"));
  }

  attachmentsAvailable(): boolean {
    return typeof this.adapter.listAttachments === "function"
      && typeof this.adapter.fetchAttachment === "function";
  }

  /**
   * What the surface renders RIGHT NOW for one message. Synchronous, no side effects — separate from {@link
   * OhmailEngine.loadAttachments} because React renders far more often than it should fetch: the render path reads
   * state, the effect path asks. `includeInlineParts`: the default is FILES ONLY, what a caller asking "does this
   * message carry an attachment" has always got. A reader's strip asks WITH the flag and gets EVERY part — inline
   * pictures the body paints, and the residue a `cid:` promotion can hide (a PDF the html references is `inline`
   * and would otherwise be listed nowhere, which is the data-loss direction `mime.ts` refuses). Same fetch, size
   * ceiling, preview gate and download; the flag widens what is LISTED and nothing else.
   */

  /**
   * Filtering here rather than at ingest keeps both answers available at once.
   */
  attachmentsOf(messageId: string, opts: { includeInlineParts?: boolean } = {}): AttachmentsOutcome {
    if (!this.attachmentsAvailable()) return { state: "unavailable" };
    const held = this.attachmentLists.get(messageId) ?? { state: "loading" as const };
    if (held.state !== "ready") return held;
    const shown = held.items.filter((item) => !item.inline || opts.includeInlineParts === true);
    // Identity preserved when nothing is withheld — the common case is a message with no inline
    // parts at all, and a fresh object per render for it would be churn with no reader.
    return shown.length === held.items.length ? held : { state: "ready", items: shown };
  }

  /**
   * The FETCHED BYTES of one ready attachment — the type-downgraded Blob the object URL was
   * minted from — or `undefined` when it has not been fetched yet.
   *
   * A preview surface reads this to parse a PDF (`blob.arrayBuffer()`) or a text part
   * (`blob.text()`) WITHOUT re-fetching the object URL. See {@link AttachmentItem.blob} for why
   * a re-fetch is not an option and why this is the post-downgrade blob, not the wire one.
   */
  attachmentBlobOf(messageId: string, attachmentId: string): Blob | undefined {
    return this.itemOf(messageId, attachmentId)?.blob;
  }

  /**
   * Read one message's attachment METADATA — filenames, types, sizes; no bytes, no IMAP (`cost: "read"`, an indexed
   * row read, which is what makes it acceptable on open). Inline parts are kept here and withheld at the read: `cid:`
   * images the html references used to be dropped in this method — right about what a FILE is, wrong about what a
   * picture is, because the frameless rendering draws no images at all and the drop made a sent picture unreachable
   * from anywhere in the product. The list keeps every part and {@link OhmailEngine.attachmentsOf} decides. The
   * paperclip agrees: `hasAttachments` derives from REAL FILES at ingest (`mime.ts` `isRealFile`), the backfill
   * corrected old rows, and the residual is a pre-signal row whose signature logo sits under `multipart/mixed` — a
   * fact about stored rows, not this method.
   */

  /**
   * Every return goes through `attachmentsOf` with no options, so an untaught caller gets exactly the old list. Never
   * rejects: single-flight per message, the failure a value the UI renders.
   */
  async loadAttachments(messageId: string, opts: { retry?: boolean } = {}): Promise<AttachmentsOutcome> {
    if (!this.attachmentsAvailable()) return { state: "unavailable" };

    /*
     * A FORWARD'S SENT COPY DELEGATES TO ITS PARENT. The copy's id was minted client-side and
     * exists on no server — a wire read against it can only 404 — while the parent's id is real
     * and its list names the exact parts the forward streamed. So the copy's read (the pane's
     * mount effect, and its strip's own Retry) is answered by reading the PARENT and composing:
     * a held-ready copy answers directly, a retry re-asks the parent under the same human-press
     * rule every retry obeys, and the composed outcome — including a carried failure — is what
     * the copy's surface renders. See {@link recomposeForwardSeed}.
     */
    const seed = this.sentAttachmentSeeds.get(messageId);
    if (seed?.forwardOf) {
      const held = this.attachmentLists.get(messageId);
      if (held?.state !== "ready") {
        await this.loadAttachments(seed.forwardOf, opts);
        if (this.recomposeForwardSeed(messageId)) this.notify();
      }
      return this.attachmentsOf(messageId);
    }

    this.noteOpened(messageId);
    const inFlight = this.attachmentListRequests.get(messageId);
    if (inFlight) return inFlight.then(() => this.attachmentsOf(messageId));

    const held = this.attachmentLists.get(messageId);
    // Already answered. Re-reading would discard the per-item byte state (`ready` object URLs and
    // all) for a list that cannot have changed — attachments are immutable parts of a stored message.
    if (held && held.state === "ready") return this.attachmentsOf(messageId);
    // See `hydrateBody`'s `retry` note: an automatic trigger must not re-ask a server that refused,
    // or a React effect whose identity changes per render loops against it for as long as the view
    // is open. A human pressing Retry passes `retry`.
    if (held && held.state === "failed" && !opts.retry) return held;
    // It waits for its next ask by itself: only a person's press asks sooner, and no sooner than the server wants one.
    if (this.reasks.waits(messageId) && !opts.retry) return this.attachmentsOf(messageId);
    // `retrying` marks an ask over a failure, and nothing else: the first ask of a
    // message must stay `{ state: "loading" }` with the field absent, because that is the state
    // the surface renders as silence.
    // The RECORD keeps every part (`askList` resolves to it); what this returns is the files view.
    let asked: Promise<AttachmentsOutcome> | undefined;
    const again = opts.retry === true && held !== undefined;
    this.reasks.press(messageId, () => { asked = this.askList(messageId, again); });
    if (!asked) {
      this.attachmentLists.set(messageId, { state: "loading", retrying: true });
      this.notify();
    }
    await asked;
    return this.attachmentsOf(messageId);
  }

  /** One ask for a letter's list. A failure that can pass is asked again by itself and is not said as one before. */
  private askList(messageId: string, retrying: boolean): Promise<AttachmentsOutcome> {
    this.attachmentLists.set(messageId, retrying ? { state: "loading", retrying: true } : { state: "loading" });
    this.notify();
    const request: Promise<AttachmentsOutcome> = this.adapter.listAttachments!(messageId)
      .then((wire): AttachmentsOutcome => ({ state: "ready", items: wire.map(toAttachmentItem) }))
      // The adapter's own classification, kept. `MutationRejectedError` is the one thing `HttpAdapter` throws, and it
      // throws it for THREE reasons: a non-2xx (`rejectionOf`: the server's code, and `retryable` defaulted from the
      // status), a fetch that rejected outright (`code: "network"`), and a request that answered nothing at all inside
      // `ATTACHMENT_LIST_TIMEOUT_MS` (`code: "timeout"`, `retryable: true`, raised by `HttpAdapter.withDeadline`, which
      // aborts the request as it throws). Anything else reaching here is unclassified, and unclassified means we never
      // established that the server refused, so asking again is honest. See {@link AttachmentsOutcome}.
      .catch((err: unknown): AttachmentsOutcome => {
        if (this.attachmentListRequests.get(messageId) !== request) return { state: "loading" };
        const { error, code, retryable, ...rest } = askFaultOf(err);
        return this.reasks.failed(messageId, { error, code, retryable, ...rest }, () => void this.askList(messageId, true))
          ? { state: "loading", retrying: true, code }
          : { state: "failed", error, code, retryable };
      })
      .then((outcome) => {
        // The letter was let go meanwhile: a reopened one has an ask of its own.
        if (this.attachmentListRequests.get(messageId) !== request) return outcome;
        // OVER BEFORE ITS ANSWER IS TOLD: the redraw this notify starts may let the list go and ask for it
        // again in the same turn, and an ask that joined a request already answered would wait for ever.
        this.attachmentListRequests.delete(messageId);
        this.attachmentLists.set(messageId, outcome);
        if (outcome.state !== "loading") this.recomposeForwardsOf(messageId);
        this.notify();
        // A list that answers after the letter's pictures or its invitation were asked for draws them.
        if (outcome.state === "ready") {
          this.reasks.forget(messageId);
          this.healInlineImages(messageId, true);
          this.healCalendarTexts(messageId);
        }
        return outcome;
      });
    this.attachmentListRequests.set(messageId, request);
    return request;
  }

  /** A forward's sent copy that waits on this letter's list has its own now. */
  private recomposeForwardsOf(messageId: string): void {
    for (const [copy, seed] of this.sentAttachmentSeeds) {
      if (seed.forwardOf === messageId && this.attachmentLists.get(copy)?.state !== "ready") this.recomposeForwardSeed(copy);
    }
  }

  /**
   * FETCH ONE ATTACHMENT'S BYTES from the user's IMAP mailbox and mint a Blob URL for it. `cost: "connection"` — this
   * opens a real IMAP connection to somebody's mail server, which is the most expensive read in the product. So it
   * fires on a human act, a click on that file, and never on render; what is fetched before anybody asks is the letter
   * being read alone, within its own bounds ({@link readAhead}). Never rejects (the caller is a click handler). The
   * outcome is the item's `state`:
   * · `too_large` — the server refused at its size ceiling (`payload_too_large`). A distinct state, not a failure,
   *   because the answer is permanent and a Retry button would be a lie.
   * · `failed`    — anything else, carrying the server's own sentence.
   * Single-flight per message and attachment: a double-click is one fetch, not two IMAP connections.
   */

  /**
   * (Per MESSAGE, because a forward's copy lists its parent's parts under the same ids: {@link partKey}.) `view`: the
   * look shows this part, so it is not let go for room until the look closes or shows another.
   */
  async openAttachment(messageId: string, attachmentId: string, opts: PartAsk = {}): Promise<void> {
    return this.fetchPartBytes(messageId, attachmentId, opts);
  }

  /** The mailbox a letter's byte asks wait in line for. */
  protected laneKeyOf(messageId: string): string {
    return this.store.get<EngineMessage>("message", messageId)?.mailboxId ?? "*";
  }

  /**
   * THIS WINDOW'S SHELL FETCHES THE FILES, AND HOLDS THEM: every read goes through it from now on, the pictures in the
   * text and the invitation included, so a file seen anywhere is the file that is saved. Null: this document fetches.
   */
  stagePartsWith(stage: StagePart | null): void {
    this.stagePart = stage;
  }

  /** {@link openAttachment}'s work; `unasked` for an embedded picture or an invitation nobody pressed. */
  protected async fetchPartBytes(
    messageId: string, attachmentId: string, opts: PartAsk & { unasked?: Unasked },
  ): Promise<void> {
    return this.getPart(messageId, attachmentId, { ...opts, bytes: true });
  }

  /**
   * Bring one part here: from the shell where one fetches for this window, else from the server. `bytes`: this document
   * must have them (it parses the file, or draws it in the letter), out of the shell's hold where the file is there.
   */
  private async getPart(
    messageId: string, attachmentId: string, opts: PartAsk & { unasked?: Unasked; bytes: boolean }, stage = this.stagePart,
  ): Promise<void> {
    const fetchOne = this.adapter.fetchAttachment;
    if (!fetchOne && !stage) return;
    const key = partKey(messageId, attachmentId);
    // The blob is the carrier; the URL alone also satisfies (the compose seed holds a URL wherever it holds
    // bytes) unless it is a shell's staged URL, which carries no bytes into this document.
    // A text over the shell's cap is not read here either.
    const held = (item: AttachmentItem): boolean => item.blob !== undefined || item.previewTooLarge === true || (opts.bytes
      ? !!item.objectUrl && !this.objectUrls.isAdopted(item.objectUrl)
      : !!item.objectUrl || this.partsKept.has(key));
    const joined = this.partReads.has(key);
    await this.readPart<{ staged?: StagedPreview; blob?: Blob }>(messageId, attachmentId, {
      ...opts,
      held,
      ask: async (signal, arrived, item) => {
        const kept = this.partsKept.get(key);
        if (kept?.read) return { blob: await kept.read().catch((err: unknown) => this.lostHold(key, err)) };
        if (!stage) return { blob: await fetchOne!.call(this.adapter, attachmentId, signal, arrived) };
        const staged = await stage(attachmentId, item.mimeType, signal);
        // One past what it may have is let go as it is: its bytes do not come here first.
        if (!opts.bytes || !staged.read || staged.kind === "text" || staged.kind === "too_large" || !arrived(0, staged.size)) return { staged };
        try {
          return { staged, blob: await staged.read() };
        } catch (err) {
          staged.release?.();
          throw err;
        }
      },
      weight: ({ staged, blob }) => staged?.size ?? blob?.size ?? 0,
      discard: ({ staged }) => staged?.release?.(),
      land: ({ staged, blob }, item) => {
        const was = this.partsKept.get(key);
        // REVOKE BEFORE RE-MINTING: a second pass would leak the old URL for the life of the document. A file the
        // shell holds stays held: only its picture's address gives way to one of the same bytes here.
        if (staged || !was?.read) this.revokeItem(messageId, attachmentId);
        const handle = staged ? this.holdStaged(messageId, key, staged) : was?.read ? was.handle : undefined;
        const text = staged?.kind === "text" ? staged.text : undefined;
        const minted = blob && this.mintObjectUrl(messageId, blob, item.mimeType);
        // The typed Blob is stored UNCONDITIONALLY — it is the byte carrier a preview parses and a phone shares;
        // the URL is the browser convenience, present only where the runtime can mint one.
        this.patchAttachment(messageId, attachmentId, {
          ...NO_FAULT,
          state: "ready",
          ...(minted || text ? { blob: minted?.blob ?? text } : {}),
          ...(minted?.url !== undefined ? { objectUrl: minted.url } : staged?.kind === "url" ? { objectUrl: staged.url } : {}),
          ...(staged?.kind === "too_large" ? { previewTooLarge: true } : {}),
          ...(staged?.small !== undefined ? { small: staged.small } : {}),
        });
        this.keepPart({
          messageId, attachmentId, handle,
          bytes: staged?.size ?? (was?.read ? was.bytes : blob?.size ?? 0),
          read: staged ? staged.read : was?.read,
        });
        // A picture the open letter's document asked for: bytes a press fetched draw in the
        // text too, not on the card alone.
        const asked = item.contentId !== null ? this.inlineImageAsks.get(messageId) : undefined;
        if (asked?.cids.includes(item.contentId!) && !this.inlinePassParts.has(key)) this.healInlineImages(messageId, false);
        if (isCalendarItem(item)) this.healCalendarTexts(messageId);
      },
    });
    // The read it joined was begun for less than this ask needs: the file is here now, and its bytes come out of the hold.
    const item = joined ? this.itemOf(messageId, attachmentId) : undefined;
    if (item?.state === "ready" && !held(item) && this.partsKept.get(key)?.read) return this.getPart(messageId, attachmentId, opts, stage);
  }

  /** The shell does not have the file any more: the next ask fetches it. */
  private lostHold(key: string, err: unknown): never {
    this.revokeUrl(this.partsKept.get(key)?.handle);
    this.partsKept.delete(key);
    throw err;
  }

  /** A file the shell holds is the ledger's like any address, so every release path lets it go, once. */
  private holdStaged(messageId: string, key: string, staged: StagedPreview): string | undefined {
    if (!staged.release) return undefined;
    const handle = staged.kind === "url" ? staged.url : `held:${key}`;
    this.objectUrls.adopt(messageId, handle, staged.release);
    return handle;
  }

  /**
   * THE ONE READ OF A PART. Whoever wants a file (its tile, the look, a save, the letter's own pictures, the
   * invitation) comes through here and joins the read on its way, so no file is asked for twice; a person's ask
   * moves a waiting automatic one up. The read is reserved before anybody is told of it, and it lasts until the file
   * is here or cannot come: what fails and can pass is asked again by itself ({@link Reasks}) while whoever pressed
   * still waits, and between two asks it holds no place in the mailbox's line. Automatic work waits for the first
   * answer only. A release takes the reservation back and ends the transport: what still comes is let go (`discard`)
   * and touches no later read. `ahead`: the item says nothing of the read, neither that it goes nor that it failed, until a person asks for the file.
   *
   * WHAT NOBODY PRESSED FOR ({@link Unasked}) IS HELD TO ONE RULE HERE, where every request leaves: the first one, one
   * made again and one that waited in the mailbox's line ask as they go out whether they may ({@link mayGo}), and what
   * they bring counts as it comes. Past its bound a part is let go, and its item is as it was.
   */
  private readPart<A>(messageId: string, attachmentId: string, how: PartAsk & {
    unasked?: Unasked | undefined;
    /** Whether a ready item already has what this ask is for. */
    held: (item: AttachmentItem) => boolean;
    /** `arrived` hears how many bytes came, and how many are said to come; false ends the read there. */
    ask: (signal: AbortSignal, arrived: (came: number, stated?: number) => boolean, item: AttachmentItem) => Promise<A>;
    /** What came weighs this much, for a transport that said nothing on the way. */
    weight?: (got: A) => number;
    land: (got: A, item: AttachmentItem) => void;
    discard?: (got: A) => void;
  }): Promise<void> {
    const key = partKey(messageId, attachmentId);
    if (how.view) this.partInView = key;
    const unasked = how.unasked ?? (how.ahead ? "ahead" : null);
    const running = this.partReads.get(key);
    if (running) {
      if (how.ahead) return running.tried;
      const was = running.unasked;
      if (was === "ahead" || !unasked) running.unasked = unasked;
      if (was === "ahead") this.patchAttachment(messageId, attachmentId, { ...NO_FAULT, state: "loading" });
      if (unasked) return running.tried;
      if (was) {
        this.partLane.promote(key);
        if (this.reasks.waits(key)) this.reasks.press(key, running.ask);
      }
      return running.done;
    }
    const item = this.itemOf(messageId, attachmentId);
    // A refusal at the ceiling cannot become a success by asking again.
    if (!item || item.state === "too_large" || (item.state === "failed" && !how.retry)) return Promise.resolve();
    if (item.state === "ready" && how.held(item)) {
      this.usePart(key);
      return Promise.resolve();
    }

    let over!: () => void;
    let answered!: () => void;
    const done = new Promise<void>((resolve) => { over = resolve; });
    const tried = new Promise<void>((resolve) => { answered = resolve; });
    const read: PartRead = {
      messageId, attachmentId, stop: new AbortController(), unasked, done, tried, ask: () => ask(),
    };
    const live = (): boolean => this.partReads.get(key) === read;
    const end = (): void => { answered(); over(); };
    // Ended with its letter: whoever waits is told now, not when the transport lets go.
    read.stop.signal.addEventListener("abort", end);
    this.partReads.set(key, read);
    const request = async (): Promise<A | typeof LANE_DROPPED> => {
      if (!live() || !this.mayGo(read, item)) return LANE_DROPPED;
      // The file is here, in the shell's hold: nothing leaves, and no room is taken.
      if (this.partsKept.get(key)?.read) return how.ask(read.stop.signal, () => true, item);
      let counted = 0;
      const arrived = (came: number, stated = came): boolean => {
        if (!read.unasked) return true;
        const { each, all } = UNASKED_LIMITS[read.unasked];
        const part = this.unaskedPart(read, item);
        part.came += Math.max(0, came - counted);
        counted = Math.max(counted, came);
        const toCome = Math.max(0, stated - counted);
        return counted + toCome <= each && this.unaskedBytes(read, item.id) + part.came + toCome <= all;
      };
      const got = await how.ask(read.stop.signal, arrived, item);
      if (arrived(how.weight?.(got) ?? 0)) return got;
      how.discard?.(got);
      throw new MutationRejectedError("the file is larger than what is fetched unasked", { code: OVER_ALLOWANCE, retryable: false });
    };
    // A picture the letter draws from a file already here asks for its bytes alone: its tile stays as it is.
    const silent = (): boolean => read.unasked === "ahead" || (read.unasked !== null && item.state === "ready");
    // An ask made again goes on saying what the wait before it said.
    const ask = (fresh: Partial<AttachmentItem> = {}): void => {
      if (!silent()) this.patchAttachment(messageId, attachmentId, { ...fresh, state: "loading" });
      const task = {
        key: this.laneKeyOf(messageId), messageId, flight: key,
        kind: read.unasked === null ? "press" as const : read.unasked === "ahead" ? "ahead" as const : "auto" as const,
      };
      void this.partLane.run(task, request)
        .then((got) => {
          if (got === LANE_DROPPED) {
            // It may not go: nobody fetches it, and a press may.
            if (live() && !silent()) this.patchAttachment(messageId, attachmentId, { ...NO_FAULT, state: "idle" });
            return false;
          }
          // The good answer gives the asks back: the next failure has them all before it.
          if (live()) this.reasks.forget(key);
          if (live() && this.mayGo(read)) {
            // Loaded ahead once is enough: let go for room, it is not begun again.
            if (read.unasked === "ahead") this.unaskedPart(read, item).over = true;
            how.land(got, item);
          } else {
            how.discard?.(got);
            if (live() && !silent()) this.patchAttachment(messageId, attachmentId, { ...NO_FAULT, state: "idle" });
          }
          return false;
        })
        .catch((err: unknown) => {
          if (!live()) return false;
          const again = this.reasks.failed(key, askFaultOf(err), () => ask());
          if (read.unasked && !again) this.unaskedPart(read, item).over = true;
          if (read.unasked && askFaultOf(err).code === OVER_ALLOWANCE) this.patchAttachment(messageId, attachmentId, { ...NO_FAULT, state: "idle" });
          else if (read.unasked !== "ahead") this.refuseAttachment(messageId, attachmentId, err, again);
          return again;
        })
        .then((again) => {
          if (again) { answered(); return; }
          if (live()) this.partReads.delete(key);
          end();
        });
    };
    if (unasked) {
      ask(NO_FAULT);
      return tried;
    }
    this.reasks.press(key, () => ask(NO_FAULT));
    // The server wants no ask yet: the item goes on saying what stands, and that it is asked again.
    if (this.reasks.waits(key)) {
      this.patchAttachment(messageId, attachmentId, { reasking: true });
      answered();
    }
    return done;
  }

  /**
   * READ THE FILES OF THE LETTER A PERSON READS BEFORE ANYBODY ASKS: photos first, for the small pictures in their
   * tiles, then the others in the letter's order. One at a time, behind everything somebody waits for, within
   * {@link AHEAD_MAX_BYTES} and {@link AHEAD_MAX_PARTS} for as long as the letter's list is held, and only where there
   * is room without letting another file go. Only an ordinary letter ({@link mayWarmFiles}), asked as each request goes
   * out and before what came is kept. Null ends the pass: what has not begun does not begin, and the read on its way
   * stops unless a person asked for that file meanwhile. What came stays with the letter's list.
   */
  readAhead(pass: AheadPass | null): void {
    const was = this.aheadPass;
    this.aheadPass = pass && { ...pass, busy: false };
    if (was) this.endAhead(was.messageId);
    this.stepAhead();
  }

  /** The line, the account, the window or the mail changed: go on where it may, stop where it may not. */
  recheckAhead(): void {
    const pass = this.aheadPass;
    if (!pass) return;
    if (this.mayFetchNow("ahead", pass.messageId)) this.stepAhead();
    else this.endAhead(pass.messageId);
  }

  private endAhead(messageId: string): void {
    this.endReads(messageId, (read) => read.unasked === "ahead");
  }

  /** Does the letter lie, and its text say, where this may be fetched now? A page's ask that may not is kept for later. */
  private mayFetchNow(unasked: Unasked, messageId: string): boolean {
    const letter = this.store.get<EngineMessage>("message", messageId);
    const body = this.store.get<{ state?: string; withheld?: string | null }>("message_body", messageId);
    if (unasked === "ahead") return this.aheadPass?.messageId === messageId && this.aheadPass.may() && mayWarmFiles(letter, body);
    const may = mayFetchUnasked(letter, body, this.openedWaiting.get(messageId) ?? false);
    if (!may) this.unaskedHeld.add(messageId);
    return may;
  }

  /** May this read's next request go out, or what it brought stay? A person's always; `item`: is there room for it too? */
  private mayGo(read: PartRead, item?: AttachmentItem): boolean {
    return !read.unasked || (this.mayFetchNow(read.unasked, read.messageId) && (!item || this.takeUnasked(read.unasked, read.messageId, item)));
  }

  /** The letter's room taken for one part, once however often it is asked for; false where there is none. */
  private takeUnasked(unasked: Unasked, messageId: string, item: AttachmentItem): boolean {
    const { parts, each, all } = UNASKED_LIMITS[unasked];
    // The file is here already: it need not be fetched, only be small enough.
    const kept = this.partsKept.get(partKey(messageId, item.id));
    if (item.blob || kept?.read) return (kept?.bytes ?? 0) <= each;
    const part = this.unaskedParts.get(messageId)?.get(`${unasked}:${item.id}`);
    const others = [...(this.unaskedParts.get(messageId)?.values() ?? [])].filter((one) => one.unasked === unasked && one !== part);
    if (part ? part.over : others.length >= parts) return false;
    if (item.sizeBytes > each || this.unaskedBytes({ unasked, messageId }, item.id) + (part?.came ?? 0) + item.sizeBytes > all) return false;
    this.unaskedPart({ unasked, messageId }, item);
    return true;
  }

  private unaskedPart({ unasked, messageId }: Pick<PartRead, "unasked" | "messageId">, item: AttachmentItem): UnaskedPart {
    let parts = this.unaskedParts.get(messageId);
    if (!parts) this.unaskedParts.set(messageId, (parts = new Map()));
    const key = `${unasked}:${item.id}`;
    let part = parts.get(key);
    if (!part) parts.set(key, (part = { unasked: unasked!, size: item.sizeBytes, came: 0, over: false }));
    return part;
  }

  /** What the letter's other parts of that kind took: each what it is said to be, or what came where that is more. */
  private unaskedBytes({ unasked, messageId }: Pick<PartRead, "unasked" | "messageId">, but: string): number {
    let bytes = 0;
    for (const [key, part] of this.unaskedParts.get(messageId) ?? []) {
      if (part.unasked === unasked && key !== `${unasked}:${but}`) bytes += Math.max(part.size, part.came);
    }
    return bytes;
  }

  /** The first ask of a letter's visit says where it lay when it was opened. */
  private noteOpened(messageId: string): void {
    if (this.openedWaiting.has(messageId)) return;
    const letter = this.store.get<EngineMessage & { physicalFolder?: string }>("message", messageId);
    this.openedWaiting.set(messageId, !letter || letter.folder === GATE_FOLDER || letter.physicalFolder === GATE_FOLDER);
  }

  private stepAhead(): void {
    const pass = this.aheadPass;
    if (!pass || pass.busy || this.disposed || !this.mayFetchNow("ahead", pass.messageId)) return;
    const { messageId } = pass;
    const held = this.attachmentLists.get(messageId);
    if (held?.state !== "ready" || this.partsKept.size >= STAGED_PREVIEWS_KEPT) return;
    const room = PARTS_KEPT_MAX_BYTES - this.keptBytes();
    const photo = (item: AttachmentItem): number => (isRasterMime(item.mimeType) ? 0 : 1);
    // A size nobody knows is not tried: it says nothing of the room it needs.
    const next = held.items
      .filter((item) => item.state === "idle" && !item.inline && !isCalendarItem(item) && item.sizeBytes > 0 && item.sizeBytes <= room
        && !this.partReads.has(partKey(messageId, item.id)))
      .sort((a, b) => photo(a) - photo(b))
      .find((item) => this.takeUnasked("ahead", messageId, item));
    if (!next) return;
    pass.busy = true;
    void pass.read(next).then(() => {
      pass.busy = false;
      if (this.aheadPass === pass) this.stepAhead();
    });
  }

  /** What is told to the surfaces is told here too: a letter that moved, a text that came, a list that is here. */
  protected override notify(): void {
    super.notify();
    this.recheckAhead();
    for (const messageId of [...this.unaskedHeld]) {
      if (!this.mayFetchNow("picture", messageId)) continue;
      this.unaskedHeld.delete(messageId);
      this.healInlineImages(messageId, false);
      this.healCalendarTexts(messageId);
    }
  }

  private keptBytes(): number {
    return [...this.partsKept.values()].reduce((sum, kept) => sum + kept.bytes, 0);
  }

  /** End a letter's reads: nothing of theirs is kept, and a later read of the same parts is its own. */
  private endReads(messageId: string, which: (read: PartRead) => boolean = () => true): void {
    for (const [key, read] of [...this.partReads]) {
      if (read.messageId !== messageId || !which(read)) continue;
      this.partReads.delete(key);
      this.reasks.forget(key);
      read.stop.abort();
    }
  }

  /** A fetched part is held from now on, and what was used longest ago goes where there is no room. */
  private keepPart(part: PartKept): void {
    const key = partKey(part.messageId, part.attachmentId);
    this.partsKept.delete(key);
    this.partsKept.set(key, part);
    this.makeRoom(key);
  }

  private usePart(key: string): void {
    const kept = this.partsKept.get(key);
    if (!kept) return;
    this.partsKept.delete(key);
    this.partsKept.set(key, kept);
  }

  /**
   * ONE BOUND ON EVERY FETCHED FILE HELD, over all letters: {@link PARTS_KEPT_MAX_BYTES} in memory and
   * {@link STAGED_PREVIEWS_KEPT} files. The least lately used goes first and its item reads `idle` again, so a press
   * fetches it anew. Never one in use: the one that just `landed`, the one the look shows, one being saved. A file
   * larger than the bound by itself is here for its use alone, so no other goes for it and it goes when that is over.
   * A picture drawn in the letter has its own bounds and is not counted.
   */
  private makeRoom(landed?: string): void {
    const free = (key: string): boolean => key !== landed && key !== this.partInView && this.partSaves.get(key) !== true;
    const counted = [...this.partsKept].filter(([key, kept]) => {
      if (kept.bytes <= PARTS_KEPT_MAX_BYTES) return !this.drawnInLetter(kept);
      if (free(key)) this.dropPart(kept.messageId, kept.attachmentId);
      return false;
    });
    let bytes = counted.reduce((sum, [, kept]) => sum + kept.bytes, 0);
    let files = counted.length;
    for (const [key, kept] of counted) {
      if (files <= STAGED_PREVIEWS_KEPT && bytes <= PARTS_KEPT_MAX_BYTES) return;
      if (!free(key)) continue;
      bytes -= kept.bytes;
      files -= 1;
      this.dropPart(kept.messageId, kept.attachmentId);
    }
  }

  private drawnInLetter({ messageId, attachmentId }: PartKept): boolean {
    const url = this.itemOf(messageId, attachmentId)?.objectUrl;
    return url !== undefined && [...this.inlineImagesOf(messageId).values()].includes(url);
  }

  /** Let one held part go; its item can be fetched again. */
  private dropPart(messageId: string, attachmentId: string): void {
    const key = partKey(messageId, attachmentId);
    this.revokeUrl(this.partsKept.get(key)?.handle);
    this.partsKept.delete(key);
    this.revokeItem(messageId, attachmentId);
    this.patchAttachment(messageId, attachmentId, {
      state: "idle", objectUrl: undefined, blob: undefined, previewTooLarge: undefined, small: undefined,
    });
  }

  /** A fetch's refusal onto its item: `too_large` at the ceiling, else `failed` with the adapter's facts. */
  private refuseAttachment(messageId: string, attachmentId: string, err: unknown, again: boolean): void {
    const { error, code, retryable, status } = askFaultOf(err);
    if ((err as { code?: unknown } | null)?.code === "payload_too_large") {
      this.patchAttachment(messageId, attachmentId, { ...NO_FAULT, state: "too_large", error });
      return;
    }
    this.patchAttachment(messageId, attachmentId, {
      state: "failed", error, code, retryable, status, reasking: again ? true : undefined,
    });
  }

  /**
   * DO ONE THING WITH A FILE, once however often it is pressed: save it, or hand it to the system's own viewer. The part
   * comes through the one read first (a shell's hold, or the bytes here in a browser), whoever else waits for it and
   * however often it has to be asked for, and `deliver` gets the ready item, once: nothing it does is ever done again
   * by itself. The item stays as it is meanwhile, as a browser's download leaves the page, and is marked `saving`; a
   * throw answers `opts.refused`, for the press to say. Answers `deliver`'s value, or `undefined` when the file did not
   * come (its item says why), its letter was left, or it threw.
   *
   * ONE GUARD FOR A PRESS AND FOR A SET: the part is taken when this is called, so of a set called together, each
   * waiting for the one before it (`after`), no file is saved a second time by a press before the set has ended
   * (`until`); that answers `opts.already`. One that did not come is free again at once. The end of a save makes room:
   * a file nobody else uses is not kept past the bound for it.
   */
  async deliverAttachment<T>(
    messageId: string, attachmentId: string, deliver: (item: AttachmentItem) => Promise<T> | T,
    opts: { retry?: boolean; after?: Promise<unknown> | undefined; until?: Promise<unknown>; already?: T; refused?: (err: unknown) => T } = {},
  ): Promise<T | undefined> {
    const key = partKey(messageId, attachmentId);
    if (this.partSaves.has(key)) return opts.already;
    this.partSaves.set(key, true);
    let came = false;
    try {
      await opts.after?.catch(() => {});
      // Where a shell holds the files it acts on its own hold: no byte need come here for that.
      await this.getPart(messageId, attachmentId, { retry: opts.retry, bytes: this.stagePart === null });
      const item = this.itemOf(messageId, attachmentId);
      came = item?.state === "ready";
      if (item?.state !== "ready") return undefined;
      this.patchAttachment(messageId, attachmentId, { saving: true });
      return await deliver(item);
    } catch (err) {
      return opts.refused?.(err);
    } finally {
      this.partSaves.delete(key);
      if (came && opts.until) {
        this.partSaves.set(key, false);
        void opts.until.finally(() => this.partSaves.delete(key));
      }
      if (this.itemOf(messageId, attachmentId)?.saving) this.patchAttachment(messageId, attachmentId, { saving: undefined });
      this.makeRoom();
    }
  }

  /**
   * THE DESKTOP'S FILE, WITH NO IMAGE BYTE IN THIS DOCUMENT: `stage` has the shell stream the part to disk and hold it,
   * and answers a {@link StagedPreview}. The same one read as {@link openAttachment}. An image item becomes `ready` with
   * the shell's URL as its `objectUrl`; a text item with the capped text as its `blob`; an over-cap text with
   * `previewTooLarge`; any other file is only `ready`. Never rejects.
   */
  async stageAttachment(
    messageId: string, attachmentId: string, stage: StagePart, opts: PartAsk = {},
  ): Promise<void> {
    return this.getPart(messageId, attachmentId, { ...opts, bytes: false }, stage);
  }

  /** The look closed: the file it showed stays with its letter, and may go for room like any other now. */
  releasePreviews(messageId: string): void {
    if (!this.partInView?.startsWith(`${messageId}:`)) return;
    this.partInView = null;
    this.makeRoom();
  }

  /**
   * Fetch every non-inline attachment on a message as ONE zip, assembled server-side: one request and one IMAP
   * connection for the whole set — N `openAttachment` calls would be N logins, the pattern providers throttle.
   * Returns the Blob for the caller to save, or `null`. The failure is the CALLER's to report and the list is left
   * alone: a failed zip says nothing about the metadata — a list-level failure row here would claim the files are
   * unknown while they are on screen (an earlier shape wrote `{state: "failed"}` over the list, blanking a strip the
   * user was looking at). The zip may legitimately be missing files — the server skips a part it cannot fetch and
   * names it in `_errors.txt` inside the archive — so a non-null answer is not a promise that every file is present.
   */
  async downloadAllAttachments(messageId: string): Promise<Blob | null> {
    const fetchAll = this.adapter.fetchAllAttachments;
    if (!fetchAll) return null;
    try {
      const got = await this.partLane.run(this.pressOn(messageId, `${messageId}:*`), () => fetchAll.call(this.adapter, messageId));
      return got === LANE_DROPPED ? null : got;
    } catch {
      return null;
    }
  }

  /**
   * The embedded images ready for one message: `contentId → URL` ({@link inlineImages}), the map a
   * renderer resolves the html body's `cid:` references against. Synchronous, no side effects —
   * the render path reads, {@link OhmailEngine.loadInlineImages} is what asks.
   *
   * The identity is stable between mints and changes exactly when an image arrives, so it is
   * safe to use as a memo dependency around an expensive sanitize pass.
   */
  inlineImagesOf(messageId: string): ReadonlyMap<string, string> {
    return this.inlineImages.get(messageId) ?? NO_INLINE_IMAGES;
  }

  /**
   * Fetch the embedded images a message's html actually references, for the mail frame: each part's own object URL
   * (`inlineImageUrls: "object"`) or its bytes as a `data:` URI. `contentIds` comes from the renderer's own pass over
   * the sanitized document — parts nothing references are never fetched. What this spends: one `cost: "connection"`
   * fetch per part through {@link
   * OhmailEngine.openAttachment} (single-flight, never re-asked after a refusal); the reader OPENED this message and
   * the document names these parts — a signature logo as a grey box in every mail from a colleague is the defect, not
   * thrift. Bounds: only `Content-ID`-referenced parts; only declared raster images within {@link
   * INLINE_IMAGE_MAX_BYTES}, at most {@link INLINE_IMAGE_MAX_PARTS} parts / {@link INLINE_IMAGE_MAX_TOTAL_BYTES} per
   * message; a failed part stays failed, so a re-render cannot loop a connection-cost fetch.
   *
   * HOW FAST: the parts are put in line together. `first` says the person is looking at this letter:
   * its automatic asks go ahead of every other letter's and may use both of the mailbox's slots
   * ({@link PartLane.show}); a letter not on screen fetches one part at a time. Where pictures are drawn
   * from object URLs each is drawn the moment its bytes land; `data:` pictures (the phone) are drawn
   * together when the pass ends, because every drawing rebuilds a document carrying all of them.
   */

  /**
   * Never rejects; single-flight per message — the pane is mounted twice and both mounts ask for the same document.
   */
  async loadInlineImages(messageId: string, contentIds: readonly string[], opts: { first?: boolean } = {}): Promise<void> {
    if (!this.attachmentsAvailable() || contentIds.length === 0) return;
    const asked = this.inlineImageAsks.get(messageId);
    // A pass in flight fetches only the list it started with: a cid the new ask names for the
    // first time must owe another pass, or the picture is fetched by nobody. Repeats and shrink
    // owe nothing.
    let unfolds = false;
    if (this.inlineImageRequests.has(messageId)) {
      const seen = new Set(asked?.cids ?? []);
      unfolds = contentIds.some((cid) => !seen.has(cid));
    }
    this.inlineImageAsks.set(messageId, { cids: [...contentIds], again: unfolds || (asked?.again ?? false) });
    if (opts.first === true) this.partLane.show(messageId);
    return this.runInlineImages(messageId, contentIds);
  }

  /** The single-flight gate; a pass owed meanwhile runs after. */
  protected runInlineImages(messageId: string, contentIds: readonly string[]): Promise<void> {
    const inFlight = this.inlineImageRequests.get(messageId);
    if (inFlight) return inFlight;

    const request = this.fetchInlineImages(messageId, contentIds)
      .catch(() => {})
      .finally(() => {
        this.inlineImageRequests.delete(messageId);
        const asked = this.inlineImageAsks.get(messageId);
        if (asked?.again) {
          asked.again = false;
          void this.runInlineImages(messageId, asked.cids);
        }
      });
    this.inlineImageRequests.set(messageId, request);
    return request;
  }

  /**
   * A LIST OR A PART ANSWERED AFTER THE PASS GAVE UP ON IT — a surface's re-ask, a press on the
   * card: draw what the open letter's document asked for, in place. A pass in flight is either
   * waiting on this very answer (`waiting`, its own list) or owes one more pass when it ends.
   */
  protected healInlineImages(messageId: string, waiting: boolean): void {
    const asked = this.inlineImageAsks.get(messageId);
    if (!asked) return;
    if (!this.inlineImageRequests.has(messageId)) void this.runInlineImages(messageId, asked.cids);
    else if (!waiting) asked.again = true;
  }

  /**
   * THE SURFACE'S CADENCE ASKS the lists and files whose next ask is due ({@link Reasks}): the web scheduler's tick
   * and the phone's drain round call this after their sync, beside {@link OhmailEngine.pollWaitingOnOrganizer}.
   */
  reaskDueParts(): void {
    if (!this.disposed) this.reasks.due();
  }

  /** When the next of them is due, or null; `armed` hears of each new one, so a slow cadence can come sooner. */
  reaskDueAt(): number | null {
    return this.reasks.nextAt();
  }

  onReaskArmed(armed: (() => void) | null): void {
    this.reasks.armed = armed;
  }

  /** A letter's asks go with the letter: on their way, still in line, or waiting to be made again. */
  protected stopPartAsks(messageId: string): void {
    this.reasks.forget(messageId);
    this.unaskedParts.delete(messageId);
    this.openedWaiting.delete(messageId);
    this.unaskedHeld.delete(messageId);
    this.attachmentListRequests.delete(messageId);
    this.calendarAsks.delete(messageId);
    this.partLane.drop(messageId);
    this.endReads(messageId);
    for (const [key, kept] of [...this.partsKept]) if (kept.messageId === messageId) this.partsKept.delete(key);
  }

  protected pressOn(messageId: string, flight: string) {
    return { key: this.laneKeyOf(messageId), messageId, flight, kind: "press" as const };
  }

  /** The working half of {@link OhmailEngine.loadInlineImages}, behind its single-flight gate. */
  protected async fetchInlineImages(messageId: string, contentIds: readonly string[]): Promise<void> {
    await this.loadAttachments(messageId);
    // Closing the letter clears its request. A late list can still answer, but it must not start fetching pictures.
    if (!this.inlineImageAsks.has(messageId)) return;
    const held = this.attachmentLists.get(messageId);
    if (held?.state !== "ready") return;

    const have = this.inlineImages.get(messageId);
    const wanted: AttachmentItem[] = [];
    const seen = new Set<string>();
    // Reference order — the order the reader meets the images — so the letter's room goes to what
    // is nearest the top of the document, not to whatever sorts first.
    for (const cid of contentIds) {
      if (seen.has(cid) || have?.has(cid)) continue;
      seen.add(cid);
      // EXACT match, FIRST wins: `contentId` is stored bracket-stripped and case-preserved
      // (RFC 5322 id-left is case-significant), so the comparison is `===` and two parts
      // sharing one Content-ID resolve to the earlier part in wire order — stated, tested,
      // and the same answer on every open.
      const item = held.items.find((i) => i.contentId === cid);
      if (!item) continue;
      // The declared-type/size gate: don't pay a connection for a part the mint below would
      // refuse anyway. The declaration is the sender's claim; the REAL gates are post-fetch.
      if (!isRasterMime(item.mimeType)) continue;
      if (this.takeUnasked("picture", messageId, item)) wanted.push(item);
    }

    const late: Array<[string, string]> = [];
    // ALL IN LINE AT ONCE: the lane decides how many run side by side.
    await Promise.allSettled(wanted.map(async (item) => {
      const part = partKey(messageId, item.id);
      this.inlinePassParts.add(part);
      try {
        await this.fetchPartBytes(messageId, item.id, { unasked: "picture" });
      } finally {
        this.inlinePassParts.delete(part);
      }
      const now = this.itemOf(messageId, item.id);
      if (!now?.blob) return;
      if (this.inlineImageUrls === "object") {
        // THE PART'S OWN URL, over these very bytes: no second carrier, the frame loads it by
        // reference. Drawn now.
        if (now.objectUrl !== undefined && inlineImageBytesAdmitted(now.blob)) this.drawInlineImages(messageId, [[item.contentId!, now.objectUrl]]);
        return;
      }
      // PER PART: a byte read that throws (a device FileReader refusal) costs that image its
      // blank box and nothing else — unguarded, one bad part killed the whole pass and every
      // image already minted in this walk was lost with it.
      try {
        const url = await mintInlineDataUrl(now.blob);
        if (url) late.push([item.contentId!, url]);
      } catch {
        /* this part stays the blank box it already was; the others still land */
      }
    }));
    this.drawInlineImages(messageId, late);
  }

  /**
   * PICTURES INTO THE LETTER'S MAP: ONE replacement and ONE notification, because every map identity
   * change re-sanitizes and re-measures the letter downstream.
   */
  protected drawInlineImages(messageId: string, pictures: ReadonlyArray<readonly [string, string]>): void {
    // ONLY A URL THE LEDGER MINTED FOR THIS MESSAGE AND STILL HOLDS: never an adopted preview, and
    // never one revoked while the pass walked on (a fetch over its part).
    const live = pictures.filter(
      ([, url]) => this.inlineImageUrls === "data" || this.objectUrls.mintedFor(messageId, url),
    );
    if (live.length === 0) return;
    // A message released mid-pass (the reader moved on) must not have its map re-created to outlive
    // the byte state it belongs with.
    if (this.attachmentLists.get(messageId)?.state !== "ready") return;
    const next = new Map(this.inlineImages.get(messageId) ?? NO_INLINE_IMAGES);
    for (const [cid, url] of live) next.set(cid, url);
    this.inlineImages.set(messageId, next);
    this.notify();
  }

  /**
   * The decoded text of a message's calendar parts already in hand: `attachmentId → ics text`,
   * what an event-preview surface parses ({@link import("@trafficflow/core/ics").parseIcsEvent})
   * and renders. Synchronous, no side effects — the render path reads,
   * {@link OhmailEngine.loadCalendarTexts} is what asks. Identity-stable between fills, so a
   * memoized parse can key on the map.
   */
  calendarTextsOf(messageId: string): ReadonlyMap<string, string> {
    return this.calendarTexts.get(messageId) ?? NO_CALENDAR_TEXTS;
  }

  /**
   * FETCH THE CALENDAR PARTS a message carries and hold their decoded text for the event preview. The third
   * legitimate automatic act on the `cost: "connection"` path, and it stands on {@link
   * OhmailEngine.loadInlineImages}'s argument verbatim: the reader OPENED this message, a meeting invitation drawn as
   * an opaque tile named `invite.ics` is the defect rather than thrift, and what keeps an automatic trigger bounded
   * where a press is bounded by the pressing:
   * · only parts DECLARED as calendar data ({@link isCalendarItem}) within {@link CALENDAR_TEXT_MAX_BYTES}, at most
   *   {@link CALENDAR_TEXT_MAX_PARTS} per message — real meeting mail carries exactly one, 1–4 KB;
   * · the real byte count is re-checked post-fetch — the declaration is the sender's claim;
   */

  /**
   * · SEQUENTIALLY, through {@link OhmailEngine.openAttachment} — single-flight per part, and a part that failed
   *   stays failed (no automatic re-ask against a server that refused);
   * · the bytes were being fetched for the tile anyway on the first press — this pass just spends them on a card
   *   the reader can read instead of a name they can only save.
   * Never rejects; the caller is a render effect. Single-flight per message (the pane is mounted twice while the
   * reader is open, and both mounts ask).
   */
  async loadCalendarTexts(messageId: string): Promise<void> {
    if (!this.attachmentsAvailable()) return;
    this.calendarAsks.add(messageId);

    const inFlight = this.calendarTextRequests.get(messageId);
    if (inFlight) return inFlight;

    const request = this.fetchCalendarTexts(messageId)
      .catch(() => {})
      .finally(() => {
        this.calendarTextRequests.delete(messageId);
      });
    this.calendarTextRequests.set(messageId, request);
    return request;
  }

  /** A list or an invitation that came after the pass gave up on it is read now; a pass on its way reads it itself. */
  private healCalendarTexts(messageId: string): void {
    if (this.calendarAsks.has(messageId) && !this.calendarTextRequests.has(messageId)) void this.loadCalendarTexts(messageId);
  }

  /** The working half of {@link OhmailEngine.loadCalendarTexts}, behind its single-flight gate. */
  protected async fetchCalendarTexts(messageId: string): Promise<void> {
    await this.loadAttachments(messageId);
    const held = this.attachmentLists.get(messageId);
    if (held?.state !== "ready") return;

    const have = this.calendarTexts.get(messageId);
    // The iTIP part first (stable sort), so a message over the budget still shows its invitation.
    const wanted = held.items
      .filter((i) => isCalendarItem(i) && !have?.has(i.id))
      .sort((a, b) => calendarPartRank(a.mimeType) - calendarPartRank(b.mimeType))
      .filter((i) => this.takeUnasked("invitation", messageId, i));
    if (wanted.length === 0) return;

    const decoded: Array<[string, string]> = [];
    for (const item of wanted) {
      await this.fetchPartBytes(messageId, item.id, { unasked: "invitation" });
      const blob = this.attachmentBlobOf(messageId, item.id);
      // The REAL byte gate — `sizeBytes` above was only the sender's claim.
      if (!blob || blob.size === 0 || blob.size > CALENDAR_TEXT_MAX_BYTES) continue;
      try {
        decoded.push([item.id, await readCalendarBlobText(blob)]);
      } catch {
        // Undecodable bytes: the tile stands, the card simply never appears.
      }
    }
    if (decoded.length === 0) return;

    // Re-checked AFTER the awaits: a message released mid-pass (the reader moved on) must not
    // have its map re-created to outlive the byte state it belongs with.
    if (this.attachmentLists.get(messageId)?.state !== "ready") return;
    const next = new Map(this.calendarTexts.get(messageId) ?? NO_CALENDAR_TEXTS);
    for (const [id, text] of decoded) next.set(id, text);
    // ONE replacement and ONE notification for the whole pass — a map identity change re-parses
    // and re-renders the card downstream.
    this.calendarTexts.set(messageId, next);
    this.notify();
  }

  /**
   * Revoke every object URL held for a message and forget its byte state. MUST be called when the surface stops
   * rendering the message (a pane unmount, a different message selected). A `blob:` URL pins its bytes in memory
   * until it is revoked or the document dies, so a session spent opening PDFs in a long-lived tab would otherwise
   * accumulate every one of them — the exact cost the "nothing is stored" design exists to avoid, reintroduced in the
   * browser instead of the database. The minted `data:` URIs go with it — they pin the same bytes as base64 in a
   * string instead of behind a URL. The calendar texts too: they are decodings of the same released bytes.
   */
  /**
   * `keepFailure` KEEPS A HELD FAILURE across the release, so the next open of this message reads
   * the refusal it already has instead of asking again.
   *
   * The ENGINE cannot tell an answered refusal from one that expires with whatever caused it —
   * that reading belongs to the surface deciding whether to offer a Retry at all. So the caller
   * passes its verdict, exactly as {@link OhmailEngine.loadAttachments}'s `retry` carries "a
   * person pressed it". Without the flag the failure goes with the byte state, which is what
   * makes a fresh open ask again.
   */
  releaseAttachments(messageId: string, opts: { keepFailure?: boolean } = {}): void {
    if (opts.keepFailure === true && this.attachmentLists.get(messageId)?.state === "failed") {
      this.keepListFailure(messageId);
      return;
    }
    this.keptListFailures.delete(messageId);
    // A LIVE sent-copy seed declines the release: the optimistic Sent copy is still standing in
    // the mirror, its id exists on no server, and dropping the seed would turn the next open of
    // that copy back into the 404 the seed exists to answer. The seed's own lifecycle frees it —
    // `reconcileOptimisticSent` clears `live` when the copy retires (after which this release
    // works normally) and sweeps it at the copy's TTL. See {@link sentAttachmentSeeds}.
    const seed = this.sentAttachmentSeeds.get(messageId);
    if (seed?.live) {
      // …but a CARRIED FAILURE must not survive the release. A release followed by a re-load is
      // the one gesture surfaces use to mean "the refusal's cause is gone — ask again" (the
      // session-revival seam re-asks an auth-failed list exactly this way), and a forward copy's
      // failure is the PARENT read's, which expires with whatever refused it there. So the
      // failed states are dropped on both ids — the seeded bytes stay, and the next delegated
      // read recomposes from the parent's fresh answer.
      const held = this.attachmentLists.get(messageId);
      if (held?.state === "failed") {
        this.attachmentLists.delete(messageId);
        if (seed.forwardOf && this.attachmentLists.get(seed.forwardOf)?.state === "failed") {
          this.attachmentLists.delete(seed.forwardOf);
        }
        this.notify();
      }
      return;
    }
    this.forceReleaseAttachments(messageId);
  }

  /**
   * ASK A FAILED LIST AGAIN AS A FRESH QUESTION — the surfaces' bounded re-ask after a drop or a
   * revived session. The release a reader's leaving makes, but the reader is still here: what its
   * document asked to draw is kept, so the answer draws the pictures in place.
   */
  reaskAttachments(messageId: string): Promise<AttachmentsOutcome> {
    const asked = this.inlineImageAsks.get(messageId);
    const waited = this.openedWaiting.get(messageId);
    const parts = this.unaskedParts.get(messageId);
    this.releaseAttachments(messageId);
    if (asked) this.inlineImageAsks.set(messageId, asked);
    // The letter is open as before: what it was asked for with nobody pressing still counts.
    if (waited !== undefined) this.openedWaiting.set(messageId, waited);
    if (parts) this.unaskedParts.set(messageId, parts);
    return this.loadAttachments(messageId);
  }

  /** Revoke everything, for a teardown that is losing the whole engine. Live seeds included —
   *  and seeds whose copy list was never published (a forward still waiting on its parent hold
   *  minted compose URLs with no `attachmentLists` entry to find them under). */
  releaseAllAttachments(): void {
    this.keptListFailures.clear();
    const ids = new Set([...this.attachmentLists.keys(), ...this.sentAttachmentSeeds.keys()]);
    for (const messageId of ids) this.forceReleaseAttachments(messageId);
    this.reasks.forgetAll();
    this.attachmentListRequests.clear();
    this.partInView = null;
    this.partLane.dropAll();
    // Whatever the per-message passes could not name: a URL whose fetch is still in flight, and
    // one minted for a message whose entry and seed are both already gone.
    this.objectUrls.releaseAll();
  }

  /**
   * HOW MANY ANSWERED LIST REFUSALS ONE ENGINE REMEMBERS PAST A RELEASE.
   *
   * A kept failure is the only attachment state that outlives the message being closed, so it is
   * the only one that can grow with a long session — every other entry goes with the release. Two
   * hundred is a bound, not a measurement: a 404 or a "not yours" on an attachment list is rare
   * enough that a reader will not reach it, and the cost of the oldest being forgotten is one
   * extra request on one re-open.
   */
  protected static readonly ANSWERED_LIST_FAILURES_KEPT = 200;

  /**
   * Drop the message's byte state but LEAVE its failed list standing, under the bound above.
   * The object URLs, inline images and calendar texts still go — a failed list minted none of
   * them, and a live sent-copy seed may have, so the drain is unconditional.
   */
  protected keepListFailure(messageId: string): void {
    const held = this.attachmentLists.get(messageId);
    this.stopPartAsks(messageId);
    this.objectUrls.releaseOwner(messageId);
    this.inlineImages.delete(messageId);
    this.inlineImageAsks.delete(messageId);
    this.calendarTexts.delete(messageId);
    if (held) this.attachmentLists.set(messageId, held);
    this.keptListFailures.delete(messageId);
    this.keptListFailures.add(messageId);
    while (this.keptListFailures.size > OhmailEngine.ANSWERED_LIST_FAILURES_KEPT) {
      const oldest = this.keptListFailures.values().next();
      if (oldest.done) break;
      this.keptListFailures.delete(oldest.value);
      this.attachmentLists.delete(oldest.value);
    }
    this.notify();
  }

  /** The unconditional half of {@link OhmailEngine.releaseAttachments}. */
  protected forceReleaseAttachments(messageId: string): void {
    this.keptListFailures.delete(messageId);
    this.stopPartAsks(messageId);
    // ONE drain of the ledger, not a walk of the entries: it holds the seed's compose URLs (a
    // forward still waiting on its parent publishes no list to find them under), the ready items'
    // URLs, and any minted for this message while its entry was already gone. Each is revoked
    // exactly once — the two walks this replaces revoked a seeded item's URL twice.
    this.objectUrls.releaseOwner(messageId);
    this.sentAttachmentSeeds.delete(messageId);
    this.attachmentLists.delete(messageId);
    this.inlineImages.delete(messageId);
    this.inlineImageAsks.delete(messageId);
    this.calendarTexts.delete(messageId);
    this.notify();
  }

  protected itemOf(messageId: string, attachmentId: string): AttachmentItem | undefined {
    const held = this.attachmentLists.get(messageId);
    if (held?.state !== "ready") return undefined;
    return held.items.find((i) => i.id === attachmentId);
  }

  /** Replace one item in a message's list and re-render. */
  protected patchAttachment(messageId: string, attachmentId: string, patch: Partial<AttachmentItem>): void {
    const held = this.attachmentLists.get(messageId);
    if (held?.state !== "ready") return;
    this.attachmentLists.set(messageId, {
      state: "ready",
      items: held.items.map((i) => (i.id === attachmentId ? { ...i, ...patch } : i)),
    });
    this.notify();
  }

  protected revokeItem(messageId: string, attachmentId: string): void {
    this.revokeUrl(this.itemOf(messageId, attachmentId)?.objectUrl);
  }

  /**
   * Through the ledger, so a URL already revoked is not revoked a second time. An embedded picture
   * drawn from it leaves its message's map with it: the map never names a dead URL, and the
   * renderer asks for that part again.
   */
  protected revokeUrl(url: string | undefined): void {
    const owner = url === undefined ? undefined : this.objectUrls.heldFor(url);
    this.objectUrls.revoke(url);
    const held = owner === undefined ? undefined : this.inlineImages.get(owner);
    if (!held || ![...held.values()].includes(url!)) return;
    this.inlineImages.set(owner!, new Map([...held].filter(([, drawn]) => drawn !== url)));
    this.notify();
  }

  /**
   * Mint a Blob URL, DOWNGRADING the content type of anything a browser would render as a document. See {@link
   * isRenderableMime}. The re-typing happens at construction because that is the only point that governs every
   * consumer: a call site can forget to check a type, and the two the server sets (`Content-Disposition`, `nosniff`)
   * describe the RESPONSE and do not survive into a Blob made from its body. The TYPED BLOB is returned ALWAYS;
   * the URL only where `URL.createObjectURL` exists AND can answer (SSR and node lack it; a phone carries a
   * runtime-installed one that may throw, which the ledger reads as absence): the URL is a browser convenience,
   * never the byte carrier — dropping the blob with it left every phone's `ready` item byte-less while HTTP
   * answered 200, measured on a paired device. The typed Blob rides at the same downgraded type.
   */
  protected mintObjectUrl(owner: string, blob: Blob, declaredMime: string): { url: string | undefined; blob: Blob } {
    const safeType = isRenderableMime(declaredMime) ? mimeEssence(declaredMime) : "application/octet-stream";
    const typed = retypedBlob(blob, safeType);
    const url = this.objectUrls.mint(owner, typed);
    return { url, blob: typed };
  }

  // Written in a later file of the engine; named here because this one calls them.
  protected abstract recomposeForwardSeed(messageId: string): boolean;
}

/** The engine's class as this file's bodies name it: the statics they read are declared here. */
const OhmailEngine = EngineAttachments;

/**
 * The utf-8 read of a calendar part, kept — except where the bytes say UTF-16 and the utf-8 read could
 * only see replacement characters and NULs. Then the same bounded blob is re-read in the order the
 * leading mark names; anything unexpected (no mark, odd bytes, failing read or decode, or a decode
 * that is not a calendar) keeps the text the utf-8 read gave.
 */
async function readCalendarBlobText(blob: Blob): Promise<string> {
  const text = await blob.text();
  const misread =
    text.charCodeAt(0) === 0xfffd && text.charCodeAt(1) === 0xfffd && text.includes("\0") &&
    !/begin:(vcalendar|vevent)/i.test(text);
  if (!misread) return text;
  let bytes: ArrayBuffer;
  try {
    bytes = await blob.arrayBuffer();
  } catch {
    return text;
  }
  const view = new Uint8Array(bytes);
  const encoding =
    view[0] === 0xff && view[1] === 0xfe ? "utf-16le"
    : view[0] === 0xfe && view[1] === 0xff ? "utf-16be"
    : null;
  if (!encoding) return text;
  try {
    const decoded = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return /^begin:vcalendar/i.test(decoded.trimStart()) ? decoded : text;
  } catch {
    return text;
  }
}
