/**
 * A LETTER'S FILES ON THE ACCOUNT'S SERVER, for the new letter and the open reply. Where the server keeps the files of drafts, a
 * picked file goes up by itself once the draft has its row, one attached on another device joins the letter by its name and size
 * alone, and one taken off there leaves it. Where the server keeps none, nothing here does anything.
 *
 * HOW A LETTER LEAVES ({@link withFilesAsPressed}). Nobody waits for an upload: a file the server has whole is named, one it has not
 * yet rides the press itself, as every file did before. Only one whose bytes this window has not, and the server has not whole,
 * holds the letter. The server compares the whole: a file added or taken off on another device since ends the press.
 */
import { useEffect, useMemo, useRef } from "react";
import type {
  ComposeAttachment,
  DraftFileDTO,
  DraftFileRef,
  EngineDraft,
  EngineMutation,
} from "@ohmail/wire";
import { bytesOfBase64, type DraftFilesUp, type OhmailEngine, type PickedFile } from "@ohmail/client-engine";
import { isOnServer, serverFileOf } from "../write/server-file.js";
import { useStableCallback } from "../press/stable-callback.js";
import { forwardSourceOf } from "./forward-selection.js";

type MailSend = Extract<EngineMutation, { kind: "mail_send" }>;

const bytesOf = (file: ComposeAttachment): Uint8Array => bytesOfBase64(file.contentBase64);

function joined(
  slot: string,
  file: Pick<PickedFile, "id" | "filename" | "contentType" | "sizeBytes">,
): ComposeAttachment {
  const attachment: ComposeAttachment = {
    filename: file.filename,
    contentType: file.contentType,
    contentBase64: "",
  };
  isOnServer(attachment, { slot, id: file.id, sizeBytes: file.sizeBytes, here: false });
  return attachment;
}

/** The files a draft's row names, for an editor that opens it: by name and size, their bytes stay on the server. */
export const filesOfRow = (draft: EngineDraft): ComposeAttachment[] | undefined =>
  draft.files?.map((file) => joined("", file));

/** `now` and what joins it. A file the letter already shows, read back from its row at the same moment, joins it once. */
export const withJoined = (
  now: readonly ComposeAttachment[],
  come: readonly ComposeAttachment[],
): ComposeAttachment[] => {
  const shown = new Set(now.map((file) => serverFileOf(file)?.id));
  return [...now, ...come.filter((file) => !shown.has(serverFileOf(file)?.id))];
};

const own = (files: readonly ComposeAttachment[] | undefined): ComposeAttachment[] =>
  (files ?? []).filter((file) => forwardSourceOf(file) === undefined);

/**
 * The press with its files, or `null`: one of them is on another device alone, or one taken off is not off on the server yet.
 * `up` null, a server that keeps none, or a letter that has no row yet: the press as it is.
 */
export function withFilesAsPressed(up: DraftFilesUp | null, slot: string, m: MailSend): MailSend | null {
  const files = own(m.attachments);
  // One without its bytes never rides a request, whatever is known about the server just now.
  if (up === null || up.keptNow() !== true || !m.draftId)
    return files.every((file) => serverFileOf(file)?.here !== false) ? m : null;
  const held = up.files(slot);
  const shown = new Set(files.map((file) => serverFileOf(file)?.id));
  if (held.some((file) => file.state === "removing" || (file.told && !shown.has(file.id)))) return null;
  const draftFiles: DraftFileRef[] = [];
  const draftFilesCarried: string[] = [];
  const riding = new Set<ComposeAttachment>();
  for (const file of files) {
    const it = serverFileOf(file);
    const f = held.find((other) => other.id === it?.id);
    if (f?.state === "ready" && f.contentSha256 !== null) {
      draftFiles.push({ id: f.id, contentSha256: f.contentSha256 });
      continue;
    }
    if (it?.here === false) return null;
    riding.add(file);
    // The server took it already, or said that it ended: one taken off on another device since must not leave with this press.
    if (f !== undefined && (f.pieces !== null || f.refusal === "draft_file_gone"))
      draftFilesCarried.push(f.id);
  }
  const { attachments: all = [], ...rest } = m;
  const attachments = all.filter((file) => riding.has(file) || forwardSourceOf(file) !== undefined);
  return {
    ...rest,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(m.sendAt ? { attachmentNames: files.map(({ filename }) => filename) } : {}),
    draftFiles,
    ...(draftFilesCarried.length > 0 ? { draftFilesCarried } : {}),
  };
}

export interface DraftFilesHere {
  /** The press as it may leave now, or `null`: it has to wait for a file. */
  press(m: MailSend): MailSend | null;
  /** The person changed the letter's files: what they took off comes off on the server too. */
  changed(
    before: readonly ComposeAttachment[] | undefined,
    after: readonly ComposeAttachment[] | undefined,
  ): void;
  /** The letter moved into a window of its own, which takes over what is not whole on the server yet: here it comes off. */
  moved(): void;
  /** Every file of this letter is on the server: closing the window loses none. */
  readonly safe: boolean;
  /** One whole file, for a look at it. */
  read(file: ComposeAttachment, signal?: AbortSignal): Promise<Uint8Array>;
  /** Files this window cannot send alone and the server does not have whole: named while the letter waits. */
  readonly waiting: readonly string[];
}

const NONE: readonly string[] = [];

/**
 * What was picked here goes up. One that comes from another letter of this editor (an Undo after Discard, a moved draft)
 * is a new file for this one, unless this draft's own row still names it. One from another window keeps its number: the
 * server refuses the press for a file taken off since, instead of a second file coming back.
 */
function usePickedGoUp(
  up: DraftFilesUp | null,
  slot: string | null,
  open: boolean,
  files: readonly ComposeAttachment[],
  named: readonly DraftFileDTO[] | undefined,
  restoring: boolean,
): void {
  useEffect(() => {
    if (up === null || slot === null || !open) return;
    for (const file of files) {
      const marker = serverFileOf(file);
      if (marker?.slot === slot) continue;
      const match = marker && named?.find((other) => other.id === marker.id);
      if (marker && match) {
        if (restoring && match.ready) up.take(slot, match);
        isOnServer(file, { ...marker, slot });
      } else if (!restoring && marker?.slot === "" && marker.contentSha256 !== undefined) {
        // A file from another window keeps its number: the server refuses the press if it ended.
        up.take(slot, {
          id: marker.id,
          filename: file.filename,
          contentType: file.contentType,
          sizeBytes: marker.sizeBytes,
          contentSha256: marker.contentSha256,
        });
        isOnServer(file, { ...marker, slot });
      } else if (marker === undefined || marker.here) {
        const bytes = bytesOf(file);
        const id = up.pick(slot, { filename: file.filename, contentType: file.contentType, bytes });
        isOnServer(file, { slot, id, sizeBytes: bytes.length, here: true });
      }
    }
  }, [up, slot, open, files, named, restoring]);
}

function filesNoLongerHeld(held: ReturnType<DraftFilesUp["files"]>, files: readonly ComposeAttachment[]) {
  const ids = new Set(held.map((file) => file.id));
  return files.filter((file) => {
    const id = serverFileOf(file)?.id;
    return id !== undefined && !ids.has(id);
  });
}

/** Files this window cannot send alone and the server does not have whole, by name. */
function waitingFor(
  held: ReturnType<DraftFilesUp["files"]>,
  files: readonly ComposeAttachment[],
): readonly string[] {
  const names = held
    .filter(
      (file) =>
        file.state !== "ready" &&
        file.state !== "removing" &&
        (files.find((shown) => serverFileOf(shown)?.id === file.id)
          ? files.some((shown) => serverFileOf(shown)?.id === file.id && !serverFileOf(shown)!.here)
          : file.told),
    )
    .map((file) => file.filename);
  return names.length > 0 ? names : NONE;
}

/**
 * One letter is one slot. A letter that gets another row (an Undo after Discard, words kept as a new draft), or that is
 * opened again, is another one: its files there are its own.
 */
function useSlot(letter: string | null, draftId: string | null): string | null {
  const at = useRef<{ letter: string | null; row: string | null; n: number }>({
    letter: null,
    row: null,
    n: 0,
  });
  if (at.current.letter !== letter) at.current = { letter: letter, row: draftId, n: at.current.n + 1 };
  else if (draftId !== null && at.current.row !== draftId)
    at.current = { ...at.current, row: draftId, n: at.current.n + (at.current.row === null ? 0 : 1) };
  return letter === null ? null : `${letter}#${at.current.n}`;
}

/** Asked with the letter's first file, or by a draft that has some: a letter without files asks nothing. */
function useAsked(up: DraftFilesUp | null, some: boolean): void {
  const ask = up !== null && up.keptNow() === null && some;
  useEffect(() => {
    if (ask) void up?.kept();
  }, [ask, up]);
}

interface DraftLetter {
  /** The editor's own key for the letter on screen; another key is another letter. `null`: no letter. */
  readonly slot: string | null;
  /** Its row on the server, once it has one. */
  readonly draftId: string | null;
  readonly attachments: readonly ComposeAttachment[] | undefined;
  /** On screen, and no send carries it: files may join and leave. */
  readonly open: boolean;
  readonly restoring?: boolean;
  add(files: ComposeAttachment[]): void;
  /** Taken off on another device. */
  drop(files: readonly ComposeAttachment[], missing: boolean): void;
  /** The server did not take a file off: it stands on the letter again. */
  keptAfterAll(file: ComposeAttachment): void;
}

export function useDraftFiles(engine: OhmailEngine, letter: DraftLetter): DraftFilesHere {
  const { draftId, attachments, restoring = false } = letter;
  const slot = useSlot(letter.slot, draftId);
  const slotNow = useRef(slot);
  slotNow.current = slot;
  const up = engine.draftFilesUp ?? null;
  const add = useStableCallback(letter.add);
  const drop = useStableCallback(letter.drop);
  const keptAfterAll = useStableCallback(letter.keptAfterAll);
  const files = useMemo(() => own(attachments), [attachments]);
  const row = draftId === null ? undefined : engine.store.record("draft", draftId);
  const draft = row?.entity as EngineDraft | null | undefined;
  const named: readonly DraftFileDTO[] | undefined = draft?.files;
  const on = up?.keptNow() === true;
  // A create in the outbox says nothing about which files came back.
  const waitingForRow = restoring && (draft?.status !== "draft" || !!draft.pendingCreate);
  const open = letter.open && !waitingForRow;

  useAsked(up, files.length > 0 || (named?.length ?? 0) > 0);

  const removed = useRef(new Map<string, ComposeAttachment>());
  // Another letter in this editor: what is on its way for the last one still arrives.
  useEffect(() => {
    if (up === null || slot === null) return;
    const pending = removed.current;
    return () => {
      pending.clear();
      up.letGo(slot);
    };
  }, [up, slot]);

  useEffect(() => {
    if (up !== null && on && slot !== null && draftId !== null) up.bind(slot, draftId);
  }, [up, on, slot, draftId]);

  usePickedGoUp(up, on ? slot : null, open, files, named, restoring);

  /* ONLY THE PERSON'S OWN CHANGE takes a file off on the server: the editor says it, with the list before and after. An editor that
     is emptied (sent, closed, another draft) says nothing, and the files stay with their draft. */
  const remove = useStableCallback((file: ComposeAttachment, id: string) => {
    if (up === null || slot === null || !up.files(slot).some((held) => held.id === id)) return;
    void up.remove(slot, id).catch(() => {
      if (slotNow.current === slot) keptAfterAll(file);
    });
  });
  const changed = useStableCallback(
    (before: readonly ComposeAttachment[] | undefined, after: readonly ComposeAttachment[] | undefined) => {
      if (up === null || !on || slot === null) return;
      for (const file of own(before)) {
        const it = after?.includes(file) ? undefined : serverFileOf(file);
        if (!it) continue;
        if (waitingForRow) removed.current.set(it.id, file);
        else if (it.slot === slot) remove(file, it.id);
      }
    },
  );

  // Apply removals to the restored row before its files can join the editor again.
  const seq = row?.seq ?? null;
  useEffect(() => {
    if (up === null || !on || slot === null || draft?.status !== "draft" || waitingForRow) return;
    up.told(slot, named ?? [], seq);
    for (const [id, file] of removed.current) remove(file, id);
    removed.current.clear();
  }, [up, on, slot, draft?.status, named, seq, waitingForRow, remove]);
  const held = up === null || slot === null ? null : up.files(slot);
  useEffect(() => {
    if (up === null || slot === null || !on || !open) return;
    // As it stands now: a file picked a moment ago, by the effect above, is not in the list this render read.
    const current = up.files(slot);
    const here = new Set(files.map((file) => serverFileOf(file)?.id));
    const beside = current.filter((file) => file.state !== "removing" && !here.has(file.id));
    const come = beside.filter((file) => file.told);
    // One picked here that the letter shows no more, and nobody took off: its editor was emptied. It joins no other letter.
    for (const file of beside) if (!file.told) up.forget(slot, file.id);
    const gone = filesNoLongerHeld(current, files);
    /* One that stood on this letter under its row before, and whose bytes this window has not: nothing here can put it
       on the new row, so it is named like one an Undo did not bring back. One that only just joined has no slot yet. */
    const lost = gone.some((file) => {
      const it = serverFileOf(file);
      return it !== undefined && it.slot !== slot && (restoring || (it.slot !== "" && !it.here));
    });
    if (gone.length > 0) drop(gone, lost);
    if (come.length > 0) add(come.map((file) => joined(slot, file)));
  }, [up, slot, held, on, open, files, add, drop, restoring]);

  const waiting = useMemo(() => {
    if (waitingForRow)
      return files.filter((file) => serverFileOf(file)?.here === false).map((file) => file.filename);
    return !on || held === null ? NONE : waitingFor(held, files);
  }, [on, held, files, waitingForRow]);
  const moved = useStableCallback(() => {
    if (up === null || slot === null) return;
    for (const file of up.files(slot))
      if (file.state !== "ready" && !file.told) void up.remove(slot, file.id).catch(() => undefined);
  });
  const press = useStableCallback((m: MailSend): MailSend | null =>
    slot === null ? m : withFilesAsPressed(up, slot, m),
  );
  const read = useStableCallback(
    async (file: ComposeAttachment, signal?: AbortSignal): Promise<Uint8Array> => {
      const it = serverFileOf(file);
      if (it === undefined || it.here) return bytesOf(file);
      const dto = named?.find((other) => other.id === it.id);
      if (up === null || draftId === null || dto === undefined)
        throw new Error("this file is not on the server");
      return up.fetch(draftId, dto, signal);
    },
  );
  const safe =
    files.length > 0 &&
    on &&
    slot !== null &&
    up?.refs(slot) !== null &&
    files.every((file) => serverFileOf(file)?.slot === slot);
  return useMemo(
    () => ({ press, changed, moved, safe, read, waiting }),
    [press, changed, moved, safe, read, waiting],
  );
}
