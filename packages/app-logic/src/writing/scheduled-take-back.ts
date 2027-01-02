/**
 * A SCHEDULED LETTER TAKEN BACK. Its files stand with its appointment, and the cancel removes them there. EDIT fetches
 * them first and keeps them with the draft on this device; files that cannot be had are said while the letter still
 * goes out, and it stays scheduled until the person decides. CANCEL SEND, and an Edit in the last minute, take the
 * appointment off at once: what still comes back of the files is kept, and files that did not are said.
 */
import type { ComposeAttachment, EngineDraft } from "@ohmail/wire";
import { MutationRejectedError, type OhmailEngine } from "@ohmail/client-engine";
import { useEffect, useMemo, useRef } from "react";
import { useStableCallback } from "../press/stable-callback.js";
import { showIfPending, type UndoToastFn } from "../press/undo-door.js";
import type { StorageScope } from "../storage/scope.js";
import { scheduleLabel } from "../text/format.js";
import type { Translator } from "../text/translator.js";
import { readReplyMeta, writeReplyMeta } from "./mail-send.js";

/** This close to its time the appointment goes first, and the files are what still comes back. */
const CANCEL_FIRST_MS = 60_000;
/** The longest a timer holds. */
const TIMER_MOST_MS = 2 ** 31 - 1;

/** The picked files; `unread`: they cannot be had now. `ended`: the appointment is over, and they went with it. */
type Fetched = ComposeAttachment[] | "unread" | "ended";

/** A forwarded original loads by its own reference and is not among them. */
const filesOf = (engine: OhmailEngine, d: EngineDraft): Promise<Fetched> =>
  engine.fetchScheduledFiles(d.id).then(
    (files) => files.slice(d.forwardSources?.length ?? 0),
    (error: unknown) =>
      error instanceof MutationRejectedError && error.code === "conflict" ? "ended" : "unread",
  );

/** One letter being taken back. Cancel send pressed meanwhile ends an Edit's wait for the files, and its opening. */
interface Work {
  revision: string | undefined;
  retired?: boolean;
  edit: boolean;
  hurry(): void;
  /** Says again what it is at. */
  say(): void;
}

interface Around {
  engine: OhmailEngine;
  scope: StorageScope;
  toast: UndoToastFn;
  t: Translator;
  holdFiles(draftId: string, files: ComposeAttachment[] | null): void;
  open(d: EngineDraft): void;
  /** The editor shows this letter already. */
  shows(draftId: string): boolean;
  editWithout(d: EngineDraft, opening: () => void): void;
  answered(): void;
}

/** Waits for the files with the notice up for as long as it takes, after what was said already. */
async function waitFor<T>({ toast, t }: Around, work: Work, files: Promise<T>, said = ""): Promise<T> {
  const done = new AbortController();
  work.say = () =>
    toast(`${said} ${t("drafts.scheduledFilesFetching")}`.trim(), {
      multiline: true,
      signal: done.signal,
      untilSignal: true,
    });
  showIfPending(done.signal, work.say);
  const got = await files;
  done.abort();
  work.say = () => undefined;
  return got;
}

// Sync may supply the first revision for a booking the person already sees.
const different = (a?: string, b?: string): boolean => a !== undefined && b !== undefined && a !== b;

function stillPlanned({ toast, t }: Around, at: unknown): void {
  if (typeof at === "string" && Number.isFinite(Date.parse(at))) {
    toast(t("compose.toastScheduled", { when: scheduleLabel(at, new Date()) }));
  }
}

function replaced(around: Around, work: Work, id: string): boolean {
  if (work.retired) return true;
  const current = around.engine.read().get<EngineDraft>("draft", id);
  if (current?.status !== "scheduled") return false;
  work.revision ??= current.scheduleRevision;
  if (!different(work.revision, current.scheduleRevision)) return false;
  stillPlanned(around, current.sendAt);
  return true;
}

async function takeBack(
  around: Around,
  d: EngineDraft,
  work: Work,
  withoutFiles: boolean,
  opening: () => void,
): Promise<void> {
  const { engine, scope, toast, t, holdFiles } = around;
  const left = (Date.parse(d.sendAt ?? "") || Infinity) - Date.now();
  const asked = !withoutFiles && Boolean(d.sendFiles);
  const fetched: Promise<Fetched> = asked ? filesOf(engine, d) : Promise.resolve([]);
  const keep = async (files: Fetched | undefined): Promise<boolean> => {
    if (!Array.isArray(files)) return false;
    if (files.length === 0) return true;
    holdFiles(d.id, files);
    // Memory still holds them when the disk refuses.
    await engine.updateRecoveredDraftFiles(d.id, files).catch(() => undefined);
    return true;
  };

  /* EDIT WITH TIME LEFT has the files in hand first. CANCEL SEND WAITS FOR NOTHING: that the letter does not go is
     what was asked for, so the cancel is kept and sent at once, and the files are what still comes back. */
  let kept: Promise<boolean> | null = null;
  if (work.edit && asked && left > CANCEL_FIRST_MS) {
    const hurried = new Promise<undefined>((end) => {
      work.hurry = () => end(undefined);
    });
    const soon = setTimeout(work.hurry, Math.min(left - CANCEL_FIRST_MS, TIMER_MOST_MS));
    const files = await waitFor(around, work, Promise.race([fetched, hurried]));
    clearTimeout(soon);
    if (replaced(around, work, d.id)) return;
    if (files === "unread" && work.edit) {
      toast(t("drafts.scheduledFilesUnread", { count: d.sendFiles ?? 0 }), {
        multiline: true,
        duration: 12_000,
        action: t("drafts.scheduledEditWithout"),
        onAction: () => around.editWithout(d, opening),
      });
      return;
    }
    if (Array.isArray(files)) kept = Promise.resolve(await keep(files));
  }

  /** `late`: the answer to a cancel that waited for a connection; the person may be anywhere by now. */
  const ended = async (status: string, late: boolean): Promise<void> => {
    // A newer press about this row owns the sentence.
    if (work.retired || status === "superseded") return;
    /* ONLY `confirmed` IS A CANCELLATION. `queued`: the appointment still stands at the server and its clock runs, so
       the sentence says that, and nothing opens over it. `rolled_back`: the send got there first. */
    if (status !== "confirmed" && status !== "queued") {
      if (await kept) {
        holdFiles(d.id, null);
        await engine.updateRecoveredDraftFiles(d.id, []).catch(() => undefined);
      }
      toast(t("drafts.scheduleCancelTooLate"));
      return;
    }
    kept ??= fetched.then(keep);
    if (status === "queued") {
      toast(t("drafts.scheduleCancelQueued"));
      return;
    }
    const { plannedTold: _told, ...meta } = readReplyMeta(`draft:${d.id}`, scope);
    writeReplyMeta(
      `draft:${d.id}`,
      // Its words already carry the signature they were scheduled with.
      {
        ...meta,
        sig: { kind: "removed" },
        ...(d.sendAt ? { plannedFor: d.sendAt } : {}),
        ...(late ? { plannedTold: true as const } : {}),
      },
      scope,
    );
    // A letter taken back before the server named its row stands in Drafts under that name.
    const edit = work.edit && !late && engine.read().get("draft", d.id) !== undefined;
    const line = t(
      late ? "drafts.scheduledNowDraft" : edit ? "drafts.scheduledTakenBack" : "drafts.scheduleCancelled",
    );
    toast(line);
    if (asked && !(await waitFor(around, work, kept, line))) {
      toast(`${line} ${t("drafts.filesNotKeptNote", { count: d.sendFiles ?? 0 })}`, {
        multiline: true,
        duration: 12_000,
      });
    }
    // The row is a plain draft now; the same reading makes the composer adopt it.
    if (!edit || around.shows(d.id)) return;
    opening();
    around.open({ ...d, status: "draft", sendAt: null });
  };
  if (replaced(around, work, d.id)) return;
  let waits = false;
  const { status } = await engine.mutate(
    { kind: "draft_schedule_cancel", draftId: d.id },
    {
      onSettled: (result) => {
        const details = result.error?.details;
        if (
          !work.retired &&
          result.error?.code === "stale_press" &&
          details &&
          typeof details === "object" &&
          "sendAt" in details
        ) {
          stillPlanned(around, details.sendAt);
        }
        if (waits) void ended(result.status, true);
      },
    },
  );
  // Answered: scheduled again, the letter can be taken back again, files still on their way or not.
  around.answered();
  waits = status === "queued";
  await ended(status, false);
}

export interface ScheduledTakeBack {
  cancelSchedule(draftId: string): void;
  /** `opening` is said right before the editor opens; a letter that stays scheduled never says it. */
  editScheduled(d: EngineDraft, opening?: () => void): void;
  /** The time the open draft was to go at before it was taken back. */
  plannedBefore(): string | null;
  /** The open letter leaves by a press that says so itself: sent, scheduled again or discarded. */
  leaves(draftId: string | null): void;
}

export function useScheduledTakeBack({
  engine,
  scope,
  toast,
  t,
  editing,
  detaching,
  blocked,
  holdFiles,
  open,
}: {
  engine: OhmailEngine;
  scope: StorageScope;
  toast: UndoToastFn;
  t: Translator;
  /** The row the composer shows; `null` while it is not on screen. */
  editing: string | null;
  /** The letter moves to its own window. */
  detaching(): boolean;
  /** Another reply stands where this letter would open, and nothing else holds it. */
  blocked(d: EngineDraft): boolean;
  holdFiles(draftId: string, files: ComposeAttachment[] | null): void;
  open(d: EngineDraft): void;
}): ScheduledTakeBack {
  const busy = useRef(new Map<string, Work>());
  const shown = useRef<string | null>(null);

  const run = useStableCallback(
    (d: EngineDraft | undefined, edit: boolean, withoutFiles: boolean, opening: () => void): void => {
      if (d === undefined) {
        toast(t("drafts.scheduleCancelTooLate"));
        return;
      }
      const at = busy.current.get(d.id);
      const revision = d.scheduleRevision ?? engine.read().get<EngineDraft>("draft", d.id)?.scheduleRevision;
      if (at && !different(at.revision, revision)) {
        at.revision ??= revision;
        if (edit) at.say();
        else {
          at.edit = false;
          at.hurry();
        }
        return;
      }
      if (at) {
        // Stop the old file wait even if the new press has already painted this row as a draft.
        at.retired = true;
        at.hurry();
      }
      const work: Work = { revision, edit, hurry: () => undefined, say: () => undefined };
      busy.current.set(d.id, work);
      const answered = () => void (busy.current.get(d.id) === work && busy.current.delete(d.id));
      const around: Around = {
        engine,
        scope,
        toast,
        t,
        holdFiles,
        open,
        shows: (id) => shown.current === id,
        editWithout: (letter, opens) => run(letter, true, true, opens),
        answered,
      };
      void takeBack(around, d, work, withoutFiles, opening).finally(answered);
    },
  );

  /* LEFT UNSENT: a letter that was to go by itself is said, once, to be waiting for the person now. */
  const leaving = useRef<string | null>(null);
  useEffect(() => {
    const left = shown.current;
    shown.current = editing;
    if (left === null || left === editing) return;
    const said = leaving.current === left || detaching();
    leaving.current = null;
    const meta = readReplyMeta(`draft:${left}`, scope);
    if (said || meta.plannedFor === undefined || meta.plannedTold) return;
    const row = engine.read().get<EngineDraft>("draft", left);
    if (row?.status !== "draft" || row.sendAt) return;
    writeReplyMeta(`draft:${left}`, { ...meta, plannedTold: true }, scope);
    toast(t("drafts.scheduledNowDraft"));
  }, [editing, detaching, engine, scope, t, toast]);

  /* The four are made stable, and the record is one object for the hook's life, so a redraw that changes nothing
     here hands the composition the same members. `plannedBefore` answers for the draft edited NOW when it is called:
     the stable callback reads the latest render. */
  const cancelSchedule = useStableCallback((id: string): void => {
    run(engine.read().get<EngineDraft>("draft", id), false, false, () => undefined);
  });
  const editScheduled = useStableCallback((d: EngineDraft, opening: () => void = () => undefined): void => {
    // Asked before the cancel: a letter that could not open stays scheduled.
    if (blocked(d)) toast(t("drafts.heldReopenBlocked"));
    else run(d, true, false, opening);
  });
  const plannedBefore = useStableCallback((): string | null =>
    editing === null ? null : (readReplyMeta(`draft:${editing}`, scope).plannedFor ?? null),
  );
  const leaves = useStableCallback((draftId: string | null): void => {
    leaving.current = draftId;
  });

  return useMemo(
    () => ({ cancelSchedule, editScheduled, plannedBefore, leaves }),
    [cancelSchedule, editScheduled, plannedBefore, leaves],
  );
}
