"use client";

/**
 * A press becomes a file. Pressing an attachment saves it, whatever it is
 * ({@link AttachmentsChrome.open}); looking first is a separate control offered only on drawable
 * types, wired in the shared Reader (`packages/app/src/reader`) to `openAttachmentPreview`. The engine holds every attachment's
 * state, mints the Blob URL and retains the typed bytes; this seam is where saving happens.
 * `<a download>` and never `window.open`: a `blob:` URL inherits the app's origin — an
 * `image/svg+xml` attachment executes script as `ohmail.app` with the session cookie in scope, and
 * the route's response headers do not survive into a Blob. The engine already types an SVG
 * `application/octet-stream` (`RENDERABLE_MIME`); `download` is the second ring — save, not render.
 */

/**
 * A separate subscription rather than `useEngineVersion`, because attachment state is in-memory only —
 * ohmail stores no attachment bytes, so nothing is written to the mirror and neither `store.version()`
 * nor the overlay revision moves. `notify()` fires, `useSyncExternalStore` compares an identical
 * snapshot and bails out: the strip would sit on `idle` for ever while the bytes arrived behind it. So
 * the subscription counts notifications rather than reading a version that cannot change.
 */

import type { EngineMessage } from "@ohmail/wire";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  calendarEventsOf, isCalendarMime, withoutCalendarBodies, type DistinctCalendarEvent,
  type OhmailEngine, type StagedPreview,
} from "@ohmail/client-engine";
import type { AttachmentItem, AttachmentsChrome, DoorAttachmentsView } from "./doors.js";
import { fileRetryIsOffered, isAuthListFailure, listRetryIsOffered } from "./file-retry.js";
import { fileLookOf, smallPictureOf } from "./files-model.js";
import { useReadAhead } from "./read-ahead.js";
import { probeSessionNow, subscribeSessionRevival } from "../session/session-truth.js";

/**
 * Why a shell would not save, as the one fact the press can say: this computer names no Downloads folder, or the
 * file was not saved. The shell's own words are a diagnostic and never reach the screen.
 */
export type SaveRefusal = "no-downloads-folder" | "not-saved";

/**
 * A HOST'S SHELL THAT FETCHES AND SAVES A FILE BY ITS ID: the phone's, and the desktop's, whose window has no download
 * handler (an anchor's `download` is cancelled there, silently). `stage` fetches one part and holds it outside the window, for the
 * look and for the save; `save` puts the held part into the person's Downloads folder and answers `true` when it
 * landed, `false` when there was no shell to ask, or why it would not save. A refusal of the part itself is thrown,
 * for the engine to put on the tile.
 *
 * The door takes it from its host, REQUIRED and with no default, and reads no build flag of its own. `"none"` is a
 * browser: it saves from the object address it fetched and previews from the bytes it holds.
 */
export interface FileShell {
  save: (attachmentId: string, filename: string) => Promise<true | false | SaveRefusal>;
  /** `signal`: nobody waits for the file any more. A shell that cannot stop lets go of what it fetched. */
  stage: (attachmentId: string, mimeType: string, signal?: AbortSignal) => Promise<StagedPreview>;
}

export type { AttachmentsChrome, DoorAttachmentsView };

/** The shell a caller handed, or `"none"` for everything that is not one. */
const shellOf = (handed: FileShell | "none" | null | undefined): FileShell | "none" =>
  typeof handed === "object" && handed !== null ? handed : "none";

/**
 * Hand a URL the app already holds to the browser as a download.
 *
 * `rel="noopener"` and an anchor that never enters the layout: this is a synthetic click, not
 * a link somebody can focus, and it is removed in the same tick.
 */
export function saveObjectUrl(url: string, filename: string, doc: Document): void {
  const a = doc.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  doc.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * How one file reached the person: into their Downloads folder, into the browser's, or not at all —
 * `refused` when there was no shell to ask, `failed` when the part itself was refused (its tile
 * carries why), a {@link SaveRefusal} when the shell would not save, or when a part already on
 * screen was refused (`not-saved`: its tile stays as it was). `already`: another press is saving it now.
 */
export type Delivery = "saved" | "downloaded" | "refused" | "failed" | "already" | SaveRefusal;

/** One file to deliver: the desktop saves it by id, a browser tab from the bytes the engine fetched. */
export interface DeliverableFile {
  messageId: string;
  attachmentId: string;
  filename: string;
  /** A press over a failed tile, which may ask again (`OhmailEngine.deliverAttachment`). */
  retry?: boolean;
}

/**
 * Deliver one file, by whichever route this window actually has — and the same act on both.
 *
 * A browser tab saves the bytes the engine holds. In the desktop window the `download` attribute is
 * cancelled silently by a webview with no download handler, so the desktop arm asks the shell to
 * SAVE, and never falls back to the anchor — there it is nothing at all. It names the part, not its
 * bytes: the shell fetched it to disk once, so a 40 MiB file costs this window nothing, and the tile
 * reads busy meanwhile. A part already on screen stays as it is through the save, as it does in a
 * browser, so the part's own refusal of that save is the press's to say: "not saved". `set`: the file is one of several and
 * is theirs from now on until `end`, waiting for the end of the one before it.
 */
export async function deliverFile(
  engine: Pick<OhmailEngine, "deliverAttachment">,
  shell: FileShell | "none",
  file: DeliverableFile,
  doc: Document,
  set?: { after: Promise<unknown> | undefined; until: Promise<unknown> },
): Promise<Delivery> {
  const { messageId, attachmentId, filename } = file;
  const how = { retry: file.retry === true, already: "already" as const, ...set };
  if (shell === "none") {
    return (await engine.deliverAttachment<Delivery>(messageId, attachmentId, (item) => saveHere(item, filename, doc), how)) ?? "failed";
  }
  const answer = await engine.deliverAttachment<Delivery>(messageId, attachmentId, async () => {
    const saved = await shell.save(attachmentId, filename);
    return saved === true ? "saved" : saved === false ? "refused" : saved;
  }, { ...how, refused: () => "not-saved" });
  return answer ?? "failed";
}

/**
 * A browser's save, from the bytes: under an address of its own, which outlives the letter and the engine's hold for as
 * long as the browser takes to begin. A file known by its address alone is saved from that.
 */
function saveHere(item: Pick<AttachmentItem, "blob" | "objectUrl">, filename: string, doc: Document): Delivery {
  if (item.blob) saveBlob(item.blob, filename, doc);
  else if (item.objectUrl) saveObjectUrl(item.objectUrl, filename, doc);
  else return "failed";
  return "downloaded";
}

/**
 * Bring one item to `ready` for the preview overlay. A browser fetches the bytes (`openAttachment`).
 * The desktop asks the shell to stage the part by id instead: an image is loaded from the shell's preview
 * scheme and text arrives only under the shell's cap. What this window parses, a PDF, and a text its shell
 * did not hand over, is read out of the shell's hold.
 */
export async function ensurePreview(
  engine: Pick<OhmailEngine, "openAttachment" | "stageAttachment" | "attachmentsOf">,
  shell: FileShell | "none",
  messageId: string,
  attachmentId: string,
  opts: { retry?: boolean; view?: boolean; ahead?: boolean } = {},
): Promise<void> {
  if (shell === "none") return engine.openAttachment(messageId, attachmentId, opts);
  const held = engine.attachmentsOf(messageId, { includeInlineParts: true });
  const find = (view: ReturnType<typeof engine.attachmentsOf>) => view.state === "ready" ? view.items.find((i) => i.id === attachmentId) : undefined;
  const item = find(held);
  if (!item) return;
  const look = fileLookOf(item.mimeType);
  if ((look === "pdf" || look === "text") && !opts.ahead) return engine.openAttachment(messageId, attachmentId, opts);
  await engine.stageAttachment(messageId, attachmentId, (id, mimeType, signal) => shell.stage(id, mimeType, signal), opts);
  // The phone's shell gives no address for a picture: where this window looks at it, it is drawn from its bytes.
  const now = look === "image" && opts.view ? find(engine.attachmentsOf(messageId, { includeInlineParts: true })) : undefined;
  if (now?.state === "ready" && !now.objectUrl) return engine.openAttachment(messageId, attachmentId, { view: true });
}

/**
 * Deliver a whole strip, and answer how many landed in the person's Downloads folder: the count the notice may claim,
 * files the shell said it wrote. `each` hears how every file ended.
 *
 * ONE AFTER THE OTHER, EACH AS IT COMES, on every route: a file is fetched, saved and let go before the next one, so a
 * set of large files is never held whole, and two files called `Invoice.pdf` are never being written together (the
 * filesystem numbers them at the moment of the write). All of them are taken at once and until the last one
 * has ended, so a press on one of them meanwhile is no second copy.
 */
export async function deliverAll(
  engine: Pick<OhmailEngine, "deliverAttachment">,
  shell: FileShell | "none",
  files: ReadonlyArray<DeliverableFile>,
  doc: Document,
  /** Each file the shell would not save, with why — the press says it (see {@link deliverFile}). */
  onRefused?: (why: SaveRefusal) => void,
  each?: (how: Delivery, file: DeliverableFile) => void,
): Promise<number> {
  let end: () => void = () => {};
  const until = new Promise<void>((resolve) => { end = resolve; });
  let after: Promise<Delivery> | undefined;
  const runs = files.map((file) => (after = deliverFile(engine, shell, file, doc, { after, until })));
  let saved = 0;
  for (const [index, run] of runs.entries()) {
    const how = await run;
    each?.(how, files[index]!);
    if (how === "saved") saved += 1;
    else if (how === "no-downloads-folder" || how === "not-saved") onRefused?.(how);
  }
  end();
  return saved;
}

/**
 * Save a Blob the caller owns, minting and releasing its URL around the click.
 *
 * The revoke is DEFERRED rather than immediate. Chrome starts the download asynchronously
 * from the synthetic click, and revoking in the same task cancels a large one — the failure
 * is silent and size-dependent, which is the worst way to find it. A zip of somebody's
 * attachments is exactly the large case.
 */
export function saveBlob(blob: Blob, filename: string, doc: Document): void {
  const U = (globalThis as { URL?: typeof URL }).URL;
  if (typeof U?.createObjectURL !== "function") return;
  const url = U.createObjectURL(blob);
  saveObjectUrl(url, filename, doc);
  setTimeout(() => U.revokeObjectURL?.(url), 30_000);
}

/**
 * One item out of the engine's per-message list, or `undefined`.
 *
 * `includeInlineParts` unconditionally, and that is not the same decision the LIST makes. This
 * resolves an id the caller already holds — it came from a tile the strip drew — so the question
 * is "which part is this", not "what should be shown". Asking the filtered way would make a press
 * on an inline picture's tile find nothing and silently do nothing.
 */
function itemOf(engine: OhmailEngine, messageId: string, attachmentId: string): AttachmentItem | undefined {
  const held = engine.attachmentsOf(messageId, { includeInlineParts: true });
  if (held.state !== "ready") return undefined;
  return held.items.find((i) => i.id === attachmentId);
}

/** A map's identity as a number, so a fingerprint string can say "this map was replaced". */
const MAP_SERIALS = new WeakMap<object, number>();
let lastSerial = 0;
function serialOf(map: object): number {
  let n = MAP_SERIALS.get(map);
  if (n === undefined) MAP_SERIALS.set(map, (n = ++lastSerial));
  return n;
}

/**
 * WHAT THIS HOOK CAN SHOW, AS ONE COMPARABLE VALUE.
 *
 * Every field a strip or a body draws that can still MOVE after the list has landed: the outcome's
 * state, the failure's code, each item's byte state, and the embedded-image and calendar maps,
 * whose identity the engine replaces when a picture or an invitation arrives — their bytes land
 * AFTER the item already reads `ready`, so without them the picture waited for an unrelated render.
 * A string because `useSyncExternalStore` compares snapshots with `Object.is`.
 */
function attachmentsFingerprint(engine: OhmailEngine, ids: Iterable<string>): string {
  const parts: string[] = [];
  for (const id of ids) {
    const held = engine.attachmentsOf(id, { includeInlineParts: true });
    if (held.state === "ready") {
      const maps = `img${serialOf(engine.inlineImagesOf(id))}:cal${serialOf(engine.calendarTextsOf(id))}`;
      // A failed item's code and status too: the sentence names the side, and a re-ask can fail on another.
      // A desktop save of a part on screen moves `saving` alone; an armed re-ask `reasking` alone. A ready picture's
      // address too: its tile and its look are drawn from it.
      parts.push(`${id}:ready:${held.items.map((i) => `${i.id}=${i.state}${i.state === "ready" ? `:${smallPictureOf(i) ?? ""}` : ""}${i.saving === true ? "+saving" : ""}${i.state === "failed" ? `:${i.code ?? ""}:${i.status ?? ""}${i.reasking === true ? "+reasking" : ""}` : ""}`).join(",")}:${maps}`);
    } else if (held.state === "failed") {
      parts.push(`${id}:failed:${held.code ?? ""}`);
    } else if (held.state === "loading") {
      parts.push(`${id}:loading${held.retrying === true ? `:retrying:${held.code ?? ""}` : ""}`);
    } else {
      parts.push(`${id}:${held.state}`);
    }
  }
  return parts.join("|");
}

/**
 * Re-render this component when the attachment state IT CAN SHOW moves — version bump or not.
 *
 * See the header for why a version cannot see it. This answered a COUNTER bumped on every engine
 * notification, and its consumer is `ShellInner`: the whole window redrew on every publish for the
 * length of a first import, with nothing selected and nothing to show. The fingerprint is over
 * `held` — the release set, exactly the ids `itemsOf` can be asked about — so it cannot miss a
 * change this hook could render; `watching` is the condition its own effects open with.
 * `shell-rerender-per-publish.test.tsx` holds both halves.
 */
function useEngineNotice(
  engine: OhmailEngine,
  watching: boolean,
  held: () => Iterable<string>,
): string {
  const subscribe = useCallback(
    (onChange: () => void) => (watching ? engine.subscribe(onChange) : () => {}),
    [engine, watching],
  );
  return useSyncExternalStore(
    subscribe,
    () => (watching ? attachmentsFingerprint(engine, held()) : ""),
    () => "",
  );
}

/**
 * Let one message's list go. A failure the strip ANSWERED is kept, so a re-open renders the same
 * answer instead of polling a refusal that cannot change; a failure with a Try again goes, so a
 * fresh open asks once more. One predicate decides both, the same one the row's press reads.
 */
function releaseList(engine: OhmailEngine, id: string): void {
  const held = engine.attachmentsOf(id);
  const answered = held.state === "failed" && !listRetryIsOffered(held.code, held.retryable);
  engine.releaseAttachments(id, answered ? { keepFailure: true } : {});
}

/**
 * `useLayoutEffect` in a browser; `useEffect` where there is nothing to lay out — the same
 * module-scope choice `older-mail.ts` makes, for the same two reasons: hooks must be the same
 * hook on every render, and a bare `useLayoutEffect` in a server render is a `console.error`
 * (Next pre-renders client components). On the server there is no commit and no microtask
 * racing a completion, so the passive fallback loses nothing there; in the browser the layout
 * phase is the point — see the ref publication in `useMessageAttachments`.
 */
const useCommitEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * How many sibling LIST reads may be in the air at once, beside the open letter's own. A browser keeps six lines to
 * one host over the older protocol: with four siblings five were taken, and what the person pressed next waited behind
 * the lists of a long conversation, an Undo for over a second. Half the lines stay free now. One indexed read each, so
 * a crew of two still drains a long thread in a moment.
 */
const SIBLING_LIST_CONCURRENCY = 2;

/**
 * HOW MANY PANES SHOW A LETTER'S FILES, per engine and not per mount of the hook. The frame is mounted again
 * over the same engine while an ask is still on its way (a reload opens the letter first and the rest of the
 * app a moment later), and the ask belongs to the mount that is gone: counted in that mount alone, its answer
 * found nobody waiting and let the list go under the pane that shows it now, which had joined the same ask
 * and never asked again. The letter then ended at its signature, its files and its invitation missing.
 */
const HOLDS = new WeakMap<OhmailEngine, Map<string, number>>();
function holdsOn(engine: OhmailEngine): Map<string, number> {
  let holds = HOLDS.get(engine);
  if (holds === undefined) HOLDS.set(engine, (holds = new Map()));
  return holds;
}

/** The at-rest value for the download-all set — one frozen instance, so idle renders share it. */
const EMPTY_IDS: ReadonlySet<string> = new Set();

/**
 * Wire the selected message's attachments — and its whole conversation's — to the shell. Returns
 * `undefined` when this client cannot open attachments at all (the demo, an adapter without the
 * capability); the pane reads that as a real answer — no strip, rather than a "Download all" button
 * over an archive nothing can build. The cleanup is not optional: `releaseAttachments` revokes every
 * object URL held for a message, and a `blob:` URL pins its bytes until revoked or the document dies —
 * without it a long-lived tab accumulates every opened PDF, the exact cost "ohmail stores no
 * attachment bytes" exists to avoid. The release set is the selection's whole ask.
 */
export function useMessageAttachments(
  engine: OhmailEngine,
  messageId: string | null,
  opts: {
    /**
     * The conversation the panels SHOW (`conversation-on-screen.ts` in the shell) — required, so a
     * caller cannot ask lists over the raw mirror for members no panel draws.
     */
    conversationOf: (messageId: string) => EngineMessage[];
    onDownloadAllFailed: () => void;
    /**
     * N FILES REACHED THE PERSON'S DOWNLOADS FOLDER — the desktop's one sentence, and it is only
     * ever spoken about files the shell said it wrote. Absent on the web, where the browser
     * announces its own downloads and a second sentence from us would be a claim about a folder
     * this app cannot see.
     */
    onSavedToDownloads?: (count: number) => void;
    /** The last pane showing this message let it go; a preview over its bytes must close. */
    onUnshown?: (messageId: string) => void;
    /** N files the desktop shell would not save, and why — said where the press was. */
    onSaveRefused?: (why: SaveRefusal, count: number) => void;
    /** Whether this window may read for its account now; left out, no file is loaded before a person asks. */
    mayReadAhead?: () => boolean;
    /** The host's shell that saves and stages by id, or `"none"` (a browser). See {@link FileShell}. */
    shell: FileShell | "none";
  },
): AttachmentsChrome | undefined {
  const available = engine.attachmentsAvailable();
  /**
   * Which messages have a download-all IN FLIGHT — a SET, because sibling panels each carry
   * the group verb now. The scalar this replaces held only the LAST press: starting B while A
   * still ran re-labelled A idle mid-flight, and a second press of A then saved its files
   * twice (review finding).
   */
  /** The files whose save ended in a failure, by letter: a Try again on the tile saves, one in the look does not. */
  const [unsaved] = useState(() => new Map<string, Set<string>>());
  const [downloadingAll, setDownloadingAll] = useState<ReadonlySet<string>>(EMPTY_IDS);
  /** The same set, read at the press: a second press before the redraw is not a second set of files. */
  const savingAll = useRef(new Set<string>());

  /**
   * The failure callback through a ref: `AppShell` supplies it inline (it closes over
   * `toast` and `t`), so a dependency on it would rebuild every callback below on every
   * render — and `open`/`downloadAll` are handed to a memoized context.
   */
  const onFailed = useRef(opts.onDownloadAllFailed);
  onFailed.current = opts.onDownloadAllFailed;
  const onSaved = useRef(opts.onSavedToDownloads);
  onSaved.current = opts.onSavedToDownloads;
  const onUnshown = useRef(opts.onUnshown);
  onUnshown.current = opts.onUnshown;
  const onRefused = useRef(opts.onSaveRefused);
  onRefused.current = opts.onSaveRefused;
  /** The host's shell, read at the press: the callbacks below keep their identity over it. */
  const shellRef = useRef(shellOf(opts.shell));
  shellRef.current = shellOf(opts.shell);
  const stage = opts.shell === "none" ? undefined : opts.shell.stage;

  /**
   * Every id whose list THIS selection asked for — the RELEASE SET. The selected message and
   * its conversation siblings all land here, and the selected-id effect's cleanup releases the
   * whole set: one owner for the lifecycle, however many panels asked. A ref rather than state
   * because it is bookkeeping the render must never see — reading it in render would make the
   * release set a render input, which it is not.
   */
  const loaded = useRef<Set<string>>(new Set());
  /** Per-id hold counts from the panes on screen ({@link AttachmentsChrome.hold}). */
  const holds = holdsOn(engine);
  const wantedIds = useCallback(function* (): Iterable<string> {
    yield* loaded.current;
    for (const id of holds.keys()) if (!loaded.current.has(id)) yield id;
  }, [holds]);

  /* THE SUBSCRIPTION, over every id something on screen wants: the selection's release set and
     every pane's hold. Open whenever the capability exists, because a pane can hold a message
     with nothing selected (the reader over History); an empty set fingerprints to "" and so
     re-renders nothing. */
  const shown = useEngineNotice(engine, available, wantedIds);

  /**
   * The engine THIS COMMIT serves — read by completions and by the standing crew, because both
   * can outlive the commit (and the engine) they were minted under. See `ask` and `pump`.
   * Published in an effect below, never during render: a concurrent render can be abandoned
   * after running, and a render-time assignment would point live workers at an engine no
   * commit ever produced — or let an abandoned render's completion release state the
   * committed tree still renders (review finding).
   */
  const engineRef = useRef(engine);

  /**
   * The one ask, with everything an ask entails — the probe escalation and the calendar pass.
   * `fresh` is the re-ask of a list a session refused, once it lives again: `reaskAttachments`; `retry` a
   * person's own press on a failed one, which owes the invitation's details as every ask does.
   */
  const ask = useCallback(
    (id: string, how?: "fresh" | "retry"): Promise<void> => {
      // Metadata only: `cost: "read"`, one indexed row read, nothing reaches IMAP. The bytes are a separate act:
      // a person's press, or the letter they rest on (`readAhead`); never a hold, never per row.
      //
      // An AUTH-shaped failure is escalated to the session probe: the reader is looking at this
      // message right now, and "unauthorized" from our own envelope is exactly the evidence the
      // probe exists to settle — one single-flight `POST /auth/refresh` whose answer either heals
      // the session silently (and the revival below re-asks this list) or confirms the death that
      // puts the real re-auth prompt on screen. A no-op wherever no probe is registered.
      const answer = how === "fresh" ? engine.reaskAttachments(id) : engine.loadAttachments(id, { retry: how === "retry" });
      return answer.then((outcome) => {
        /*
         * A completion that outlived its selection is re-released, not acted on: the engine does not
         * cancel a list read on release, so a reader who left the thread before a slow response
         * landed would keep that list (and the calendar pass would fetch bytes) with no cleanup left
         * to sweep it. The release set is the truth about what the current selection wants; an id no
         * longer in it answers to nobody. The within-thread move survives: its cleanup clears the set
         * and the re-run re-adds the id before any completion can land (review finding).
         */
        /*
         * TWO ways a completion can be stale, and both answer with a release against the
         * engine THAT WAS ASKED: the selection moved on (the id left the release set), or the
         * whole ENGINE was replaced under the hook (desktop mailbox switch, live→demo) — in
         * which case even a matching id belongs to a different mirror and acting on it would
         * write the old world's answer into the new one's bookkeeping (review finding). A pane
         * that holds the id on this engine wants it, whichever mount of the hook asked.
         */
        if (!holds.has(id) && (engineRef.current !== engine || !loaded.current.has(id))) {
          engine.releaseAttachments(id);
          return;
        }
        if (outcome.state === "failed" && isAuthListFailure(outcome.code)) probeSessionNow();
        // A meeting invitation should be readable, not merely saveable: fetch the message's
        // calendar parts (tiny, budgeted, single-flight — the engine owns all three bounds) so
        // the strip can draw the event card. Fire-and-forget for the reason needCidImages is.
        // Ready with no file still asks: an embedded calendar part is listed inline only. So does a list the
        // engine is asking for again: the invitation is read when it comes.
        if (outcome.state === "ready" || outcome.state === "loading") void engine.loadCalendarTexts(id);
      });
    },
    [engine, holds],
  );

  useEffect(() => {
    if (!available || !messageId) return;
    loaded.current.add(messageId);
    void ask(messageId);
    return () => {
      // The whole selection's worth — the focused message AND every sibling the effect below
      // asked for. `releaseAttachments` itself declines to drop a live sent-copy seed, so
      // sweeping the set is safe against the optimistic-copy lifecycle. A pane still showing an
      // id keeps it, and that pane's last release lets it go (`releaseList` keeps an answered
      // failure either way).
      for (const id of loaded.current) {
        if (holds.has(id)) continue;
        unsaved.delete(id);
        releaseList(engine, id);
      }
      loaded.current.clear();
    };
  }, [engine, holds, messageId, available, ask, unsaved]);

  /**
   * The siblings' lists — a thread's panels all show their files, not only the focused one
   * (`MessageCard`; the found case was a reader's own sent reply rendered with no strip). The strip
   * reads `itemsOf(id)`, engine state, so somebody has to ask — and the asker is here, not the card,
   * because the card is mounted twice while the reader is open and an unmount-time release from one
   * mount would revoke URLs the other is showing. One owner, this hook, mounted once in `AppShell`.
   * Keyed on `messageId` AND the conversation's id list: the list alone skips the re-ask after a
   * within-thread move, `messageId` alone misses a sibling arriving mid-read; the `loaded` guard and
   * the engine's single-flight make the overlap one request. The conversation joins to a primitive.
   */
  const conversationKey =
    available && messageId
      ? opts.conversationOf(messageId)
          .map((m) => m.id)
          .join(",")
      : "";
  /**
   * THE ONE QUEUE AND THE ONE CREW — shared across effect generations, and that sharing IS
   * the concurrency bound. A crew spawned per effect run kept its budget only within its own
   * generation: a drain re-keying the sweep mid-load spawned a replacement crew BESIDE the
   * four workers still awaiting their reads, so the exact scenario the requeue exists for ran
   * nine lists at once, and repeated re-keys could stack a whole long thread (review finding).
   * Workers here outlive the effect run that pumped them: they take from whatever array the
   * ref CURRENTLY holds, so replacing the queue retargets the standing crew instead of
   * spawning a second one, and `listWorkers` never exceeds the cap for the hook's lifetime.
   */
  const pendingLists = useRef<string[]>([]);
  /** Held ids waiting for a worker, taken before the sweep's; the sweep never replaces this queue. */
  const pendingHolds = useRef<string[]>([]);
  const listWorkers = useRef(0);
  /**
   * A worker asks through THIS ref, never through a captured `ask`: the crew outlives effect
   * generations by design (that is the concurrency bound), so it also outlives the render —
   * and the ENGINE — its pump ran under. A captured closure kept asking the discarded engine
   * after a mailbox switch or a live→demo swap: the new queue's ids were dequeued, marked
   * owned, and sent to a world that no longer backs any strip — stranded loading forever, and
   * on live→demo an off-limits network request from inside the demo (review finding).
   */
  const askRef = useRef(ask);
  /*
   * THE COMMIT-SCOPE PUBLICATION — a LAYOUT effect, not a passive one, and that is the whole
   * point: passive effects flush after paint, and an already-queued promise continuation can
   * run in the gap between the commit and that flush. A completion landing in the gap under a
   * passive publication read the OLD refs — an obsolete result accepted, a calendar pass
   * started, the crew's next take sent to a live engine from inside the demo (review finding,
   * the round after render-time assignment was ruled out for abandoned-render reasons). The
   * layout phase runs synchronously inside the commit, before any microtask, so by the time
   * ANY continuation or worker can observe these refs they name the committed engine.
   */
  useCommitEffect(() => {
    engineRef.current = engine;
    askRef.current = ask;
    // The old world's QUEUE retires with its engine, in the same synchronous phase: a worker
    // resuming in the commit-to-passive gap must find nothing stale to take. The passive sweep
    // refills it with the committed conversation when the flush arrives.
    pendingLists.current = [];
    pendingHolds.current = [];
  }, [engine, ask]);
  // In the same phase: no read of this window's may go past the shell that fetches for it.
  useCommitEffect(() => {
    if (!stage) return;
    engine.stagePartsWith(stage);
    return () => engine.stagePartsWith(null);
  }, [engine, stage]);
  const pump = useCallback((): void => {
    while (
      listWorkers.current < SIBLING_LIST_CONCURRENCY
      && (pendingLists.current.length > 0 || pendingHolds.current.length > 0)
    ) {
      listWorkers.current += 1;
      void (async () => {
        try {
          for (;;) {
            // A PANE ON SCREEN FIRST: a held list is asked before any of the conversation sweep's,
            // so a reader never waits out a long thread. Asked only while still held and unasked.
            const heldId = pendingHolds.current.shift();
            if (heldId !== undefined) {
              if (holdsOn(engineRef.current).has(heldId) && !loaded.current.has(heldId)) await askRef.current(heldId);
              continue;
            }
            const id = pendingLists.current.shift();
            if (id === undefined) return;
            /*
             * The release set is joined at DEQUEUE, not at enqueue. An unstarted id holds no
             * engine state to release, and membership is also the replacement run's skip test
             * — so an id enqueued-but-never-asked when the conversation changed mid-drain
             * must NOT look already-owned: it would never be asked again and its strip would
             * sit on the silent loading default until the selection moved (review finding).
             * The recheck here keeps overlapping pumps idempotent.
             */
            if (loaded.current.has(id)) continue;
            loaded.current.add(id);
            await askRef.current(id);
          }
        } finally {
          listWorkers.current -= 1;
        }
      })();
    }
  }, []);

  useEffect(() => {
    if (!available || !messageId || conversationKey === "") return;
    /*
     * BOUNDED, NOT A BURST. The engine's single-flight is per message, so a naive loop here
     * would put one deadline-bound GET in the air per thread member at once — a long thread
     * as one volley, repeated on every within-thread selection move, with the queued tail
     * able to age out against `ATTACHMENT_LIST_TIMEOUT_MS` behind browser connection limits
     * (review finding). The queue is REPLACED, never appended: whatever an earlier generation
     * still had waiting either reappears in this conversation's own list or has stopped
     * mattering, and the standing crew drains the new array from its next take.
     */
    const wanted = conversationKey.split(",").filter((id) => !loaded.current.has(id));
    if (wanted.length === 0) return;
    pendingLists.current = wanted;
    pump();
    return () => {
      pendingLists.current = [];
    };
  }, [engine, messageId, available, conversationKey, pump]);

  /**
   * A session failure must not outlive the session it failed in. The engine holds a `failed` list for
   * the engine's life and refuses the automatic re-ask (`loadAttachments`, the render-loop argument) —
   * right for a server that refused the content, wrong for one that refused the session: one 401'd
   * metadata read during an auth outage kept "Couldn't load this message's files." on the message for
   * the whole session while the endpoint answered 200 beside it. So the seam listens for revivals —
   * each a real 204 from `/auth/refresh` — and re-asks then. Bounded twice: at most one revival per
   * successful refresh, and only while the held failure's `code` names the session. The release first
   * makes the re-ask a fresh question rather than the refused answer served from memory.
   */
  useEffect(() => {
    // Open with nothing selected, as the subscription above is: a News card holds its own list.
    if (!available) return;
    return subscribeSessionRevival(() => {
      // The whole release set, not the focused id alone: a sibling panel's list 401s the same
      // way the focused one does, and a revival that healed one strip while its neighbour kept
      // "Your session ended" would be the original defect kept on the panels added since.
      for (const id of [...wantedIds()]) {
        const held = engine.attachmentsOf(id);
        if (held.state !== "failed" || !isAuthListFailure(held.code)) continue;
        void askRef.current(id, "fresh");
      }
    });
  }, [engine, messageId, available, wantedIds]);

  /**
   * The engine's outcome, carried across unchanged but for one addition: the failed variant
   * gets the callback that acts on it.
   *
   * `retry: true` is not optional decoration. `loadAttachments` returns the HELD failure for an
   * ordinary call — deliberately, so a React effect whose identity changes per render cannot
   * hammer a server that already refused — so a "Try again" that omitted the flag would redraw
   * the same failure without asking anybody, which is the same lie the failed TILE's own copy
   * was written to avoid.
   */
  const itemsOf = useCallback(
    (id: string, opts: { includeInlineParts?: boolean } = {}): DoorAttachmentsView => {
      const held = engine.attachmentsOf(id, opts);
      switch (held.state) {
        case "unavailable":
          return { state: "unavailable" };
        case "loading":
          return held;
        case "ready": {
          // FILES FIRST, the body's own pictures after — a stable partition, wire order kept
          // inside each half. The strip marks inline rows; grouping them behind the real files
          // keeps the invoice ahead of fifteen template logos. Download-all enumerates through
          // the ENGINE with the same opts and the same filter, so the saved set matches this list.
          // An invitation's calendar alternative is its body, read by the event card: no tile
          // while a listed calendar file carries the same event (Google), its one tile otherwise.
          const parts = withoutCalendarBodies(engine, id, held.items);
          return {
            state: "ready",
            items: opts.includeInlineParts === true
              ? [...parts.filter((i) => !i.inline), ...parts.filter((i) => i.inline)]
              : parts,
          };
        }
        case "failed":
          return {
            state: "failed",
            error: held.error,
            code: held.code,
            retryable: held.retryable,
            onRetry: () => void askRef.current(id, "retry"),
          };
        default: {
          /* Exhaustive: a state the engine grows must be given an answer here, never dropped
             into a catch-all — dropping states into one answer is what this prevents. */
          const unhandled: never = held;
          return unhandled;
        }
      }
    },
    [engine],
  );

  /** A save is over: remember it where the file did not come. */
  const noteSave = useCallback((id: string, attachmentId: string): void => {
    const failed = unsaved.get(id) ?? new Set<string>();
    if (itemOf(engine, id, attachmentId)?.state === "failed") failed.add(attachmentId);
    else failed.delete(attachmentId);
    unsaved.set(id, failed);
  }, [engine, unsaved]);

  const open = useCallback(
    (id: string, attachmentId: string): void => {
      void (async () => {
        const before = itemOf(engine, id, attachmentId);
        // `too_large` is permanent, and so is a failure asking again cannot help — the strip renders
        // both as a div rather than a button for exactly this reason, and a programmatic call must
        // agree with the pixels.
        if (!before || before.state === "too_large") return;
        if (before.state === "failed" && !fileRetryIsOffered(before)) return;

        // `retry` ONLY on a press over a failed tile. The engine deliberately refuses an automatic re-ask (a
        // React effect whose identity changes per render would loop against a server that already refused, at
        // `cost: "connection"` a time) — and the failed tile's own words end "try again", so a press that did
        // not re-ask would make that sentence a lie. Nothing to save on `failed` or `too_large`: the tile
        // carries the reason. A browser announces its own downloads, so nothing is said here.
        const how = await deliverFile(engine, shellRef.current, {
          messageId: id, attachmentId, filename: before.filename, retry: before.state === "failed",
        }, document);
        noteSave(id, attachmentId);
        if (how === "saved") onSaved.current?.(1);
        else if (how === "no-downloads-folder" || how === "not-saved") onRefused.current?.(how, 1);
      })();
    },
    [engine, noteSave],
  );

  const ensure = useCallback(
    (id: string, attachmentId: string, opts: { retry?: boolean; view?: boolean } = {}): void => {
      // FETCH, NEVER SAVE. `openAttachment` is single-flight and returns early when the item is
      // already `ready`, so calling this from the overlay's render effect cannot issue a second
      // `cost:"connection"` fetch — and it refuses to re-ask a `failed` item unless `retry` is
      // set, which the overlay passes only from a human press of its own retry.
      if (opts.retry && !opts.view && unsaved.get(id)?.has(attachmentId)) open(id, attachmentId);
      else void ensurePreview(engine, shellRef.current, id, attachmentId, opts);
    },
    [engine, open, unsaved],
  );

  const show = useCallback(
    async (id: string, attachmentId: string, viewer: () => Promise<boolean>): Promise<boolean> => {
      const retry = itemOf(engine, id, attachmentId)?.state === "failed";
      // The file that did not come says so on its tile; only a viewer that did not open is this press's to say.
      return (await engine.deliverAttachment(id, attachmentId, viewer, { retry, refused: () => false })) !== false;
    },
    [engine],
  );

  const releasePreviews = useCallback((id: string): void => engine.releasePreviews(id), [engine]);

  const blobOf = useCallback(
    (id: string, attachmentId: string): Blob | undefined => engine.attachmentBlobOf(id, attachmentId),
    [engine],
  );

  const cidImagesOf = useCallback(
    (id: string): ReadonlyMap<string, string> => engine.inlineImagesOf(id),
    [engine],
  );

  const eventsOf = useCallback(
    (id: string, opts?: { attachmentTiles?: boolean }): readonly DistinctCalendarEvent[] =>
      calendarEventsOf(engine, id, opts?.attachmentTiles),
    [engine],
  );

  const eventsPending = useCallback((id: string): boolean => {
    if (engine.calendarTextsOf(id).size > 0) return false;
    const list = engine.attachmentsOf(id, { includeInlineParts: true });
    if (list.state !== "ready") return list.state === "loading";
    return list.items.some((item) => isCalendarMime(item.mimeType) && item.state !== "failed" && item.state !== "too_large");
  }, [engine]);

  const needCidImages = useCallback(
    (id: string, contentIds: string[], opts?: { first?: boolean }): Promise<void> => engine.loadInlineImages(id, contentIds, opts),
    [engine],
  );

  /**
   * Download all — N files, not one archive. The server-assembled zip route still exists
   * (`engine.downloadAllAttachments`); the webapp no longer uses it. A zip is a container somebody now
   * has to deal with, named after a message id, and it hid the archive's one dishonesty: parts the
   * server could not fetch were named in an `_errors.txt` inside it, so the saved file looked complete
   * — per file, a failed part is a `failed` tile in the strip with the server's own sentence. The cost
   * is one IMAP fetch per file, affordable because the prefetch is sequential and an already-`ready`
   * item is not fetched again. Each file is saved as it comes ({@link deliverAll}).
   */
  const downloadAll = useCallback(
    (id: string, opts: { includeInlineParts?: boolean; omit?: string } = {}): void => {
      if (savingAll.current.has(id)) return;
      savingAll.current.add(id);
      void (async () => {
        setDownloadingAll((prev) => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
        try {
          const held = engine.attachmentsOf(id, opts);
          const listed = held.state === "ready"
            ? withoutCalendarBodies(engine, id, held.items).filter((item) => item.id !== opts.omit)
            : [];
          if (held.state !== "ready" || listed.length === 0) {
            // No metadata means nothing to enumerate. The strip is already saying why — the
            // list carries its own failure state — so this is the one case the toast would only
            // repeat. It is still reported, because the press did nothing, and a press that
            // does nothing without saying so is the failure this callback exists for.
            onFailed.current();
            return;
          }

          // `too_large` is permanent — the server refused at its ceiling — so it is not asked
          // for, nor is a failure the server said asking again cannot help. Any other `failed` IS
          // re-asked: a press of the group verb is a human act, which is the only thing that may
          // re-drive a `cost:"connection"` fetch the server already refused.
          const wanted = listed.filter((i) => i.state !== "too_large" && (i.state !== "failed" || fileRetryIsOffered(i)));
          const files: DeliverableFile[] = wanted.map((item) => ({
            messageId: id, attachmentId: item.id, filename: item.filename, retry: item.state === "failed",
          }));
          const refusals: SaveRefusal[] = [];
          const ends: Delivery[] = [];
          const intoDownloads = await deliverAll(engine, shellRef.current, files, document,
            (why) => refusals.push(why), (how, file) => { ends.push(how); noteSave(id, file.attachmentId); });
          if (intoDownloads > 0) onSaved.current?.(intoDownloads);
          // A file the shell would not save has no tile to carry it, so the press says it.
          if (refusals.length > 0) {
            onRefused.current?.(refusals.includes("no-downloads-folder") ? "no-downloads-folder" : "not-saved", refusals.length);
          }

          // Reported only when NOTHING could be saved. A partial result needs no toast: every
          // file that could not be fetched is a `failed` tile carrying the server's own sentence,
          // which is more than a toast could say and is attached to the file it is about. A
          // cancelled save is the person's own act — the picker put away — so when every listed
          // part was cancelled, the failure sentence would be a lie about the mailbox; and so it
          // would be over a file another press is saving.
          const allCancelled = listed.length > 0 && ends.filter((how) => how === "refused").length === listed.length;
          const some = ends.some((how) => how !== "failed" && how !== "refused");
          if (!some && !allCancelled) {
            onFailed.current();
          }
        } finally {
          savingAll.current.delete(id);
          // Remove THIS id alone: another panel's download-all may still be in flight, and its
          // membership — its spinner — is its own.
          setDownloadingAll((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
      })();
    },
    [engine, noteSave],
  );

  const downloadingAllOf = useCallback((id: string): boolean => downloadingAll.has(id), [downloadingAll]);

  /*
   * The release goes to the engine that was HELD, and runs once however often it is called. It is decided AT THE
   * END OF THE TURN: a redraw gives a hold back and takes it again in one commit, and a list let go in between is
   * asked for again by the redraw its own answer started, without end. Nobody holds it by then: it goes.
   */
  const hold = useCallback(
    (id: string): (() => void) => {
      const count = holds.get(id) ?? 0;
      holds.set(id, count + 1);
      if (count === 0 && !loaded.current.has(id)) {
        pendingHolds.current.push(id);
        pump();
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const left = (holds.get(id) ?? 1) - 1;
        if (left > 0) {
          holds.set(id, left);
          return;
        }
        holds.delete(id);
        queueMicrotask(() => {
          if (holds.has(id)) return;
          unsaved.delete(id);
          if (engineRef.current !== engine || !loaded.current.has(id)) releaseList(engine, id);
          onUnshown.current?.(id);
        });
      };
    },
    [engine, holds, pump, unsaved],
  );

  const readFile = useCallback<Parameters<typeof useReadAhead>[2]>(
    (id, file) => ensurePreview(engine, shellRef.current, id, file.id, { ahead: true }),
    [engine],
  );
  const readAhead = useReadAhead(engine, available ? opts.mayReadAhead : undefined, readFile);

  /**
   * ONE OBJECT, not a fresh literal per render.
   *
   * `AppShell` puts this straight into the `chrome` memo, and a value that changed identity on
   * every render would defeat that memo entirely — every consumer of `MessageChromeContext`
   * re-rendering on every keystroke in the reply editor. It changes exactly when something a
   * consumer can see changes: the engine, whether a zip is in flight, or what the door can show (`shown`).
   */
  const chrome = useMemo(
    (): AttachmentsChrome => ({
      itemsOf, open, ensure, show, releasePreviews, blobOf, downloadAll, downloadingAll: downloadingAllOf,
      cidImagesOf, needCidImages, eventsOf, eventsPending, hold, readAhead, shown,
    }),
    // What the door can show moved: a reader under a context renders again only when its value does.
    [itemsOf, open, ensure, show, releasePreviews, blobOf, downloadAll, downloadingAllOf, cidImagesOf, needCidImages, eventsOf, eventsPending, hold, readAhead, shown],
  );

  return available ? chrome : undefined;
}
