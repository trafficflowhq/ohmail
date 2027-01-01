/**
 * MOVE A LETTER INTO ANY OF THE PERSON'S FOLDERS: which folders it may go to, the one act a press sends, and what
 * each answer says. Nothing here decides a folder's fitness: the engine's `movableInto` does (a folder of the letter's
 * own mailbox, named exactly as the mirror lists it, with no folder command on it), and the server decides the rest.
 *
 * The act is the move every place already sends (`{ kind: "move", messageId, folder }`), with the folder entity's own
 * `name` as its path: never a typed name, no `pressRule`, no `from`. It goes through the shell's one press seam and its
 * one filing door (`fileAndRefresh`: the facts the filing strip states are read again after the answer): the engine
 * paints it at once, an organizer elsewhere is waited for, a refusal rolls the paint back and is said, and Undo is the
 * engine's own way back (`inverseMutations`, read before the press), offered only where the server takes one.
 */
import type { EngineMessage, EngineMutation, FolderEntity } from "@ohmail/wire";
import {
  inverseMutations,
  movableInto,
  type EntityReader,
  type MutationRejectedError,
  type PressVerdict,
} from "@ohmail/client-engine";
import { folderLeafOf, folderTree } from "../lists/folders.js";
import { isNothingOrganizes, organizerRefusalOf } from "../press/organizer-refusal.js";

/** A folder the Move menu offers: disabled while a create, rename or delete stands on it. */
export interface FolderToMoveInto {
  readonly folder: FolderEntity;
  readonly disabled: boolean;
}

/** The mailbox record's word for its Junk folder: Junk and what lies under it are never offered. */
export interface MoveMailbox {
  readonly junkFolder: string | null | undefined;
}

/**
 * Where a folder stands for a move into it: `ready` takes it now; `making` is a folder the person just made, whose
 * create the mail server has not carried out yet (a move waits for it); `busy` has a rename or delete standing, or a
 * command the server refused; `gone` is no folder of that mailbox by that path.
 */
export type FolderStanding = "ready" | "making" | "busy" | "gone";

export function folderStanding(reader: EntityReader, mailboxId: string, name: string): FolderStanding {
  const folder = reader
    .list<FolderEntity>("folder")
    .find((f) => f.mailboxId === mailboxId && f.name === name);
  /* No folder of the person's by that path: one of ohmail's own places takes it, anything else is gone. */
  if (folder === undefined) return movableInto(reader, mailboxId, name) ? "ready" : "gone";
  if (folder.op == null) return movableInto(reader, mailboxId, name) ? "ready" : "busy";
  return folder.op.kind === "create" && folder.op.error === undefined ? "making" : "busy";
}

/** How long a move waits for the folder it goes to to be made on the mail server. */
export const MOVE_WAITS_FOR_CREATE_MS = 60_000;

/** The mirror's changes, to wait on: called after each, it answers a way to stop listening. */
export type MirrorWatch = (changed: () => void) => () => void;

/**
 * Waits until a folder the person just made is made on the mail server: true once it takes a move, false when it
 * left, a command stands on it or {@link MOVE_WAITS_FOR_CREATE_MS} passed.
 */
export function untilFolderMade(
  reader: EntityReader,
  watch: MirrorWatch,
  folder: Pick<FolderEntity, "mailboxId" | "name">,
  ms = MOVE_WAITS_FOR_CREATE_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const end = (made: boolean) => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      stop?.();
      stop = null;
      resolve(made);
    };
    const check = () => {
      const standing = folderStanding(reader, folder.mailboxId, folder.name);
      if (standing !== "making") end(standing === "ready");
    };
    stop = watch(check);
    timer = setTimeout(() => end(false), ms);
    check();
  });
}

/**
 * The folders of the letter's own mailbox it may be moved into, in the order the folder list shows them (`folderTree`,
 * asked before any is left out): the one it is in left out, Junk and everything under it left out by the mailbox's
 * `junkFolder`, a folder a rename or delete stands on shown disabled. A folder still being made is offered: the move
 * waits for it.
 * Trash is the server's to refuse (422): the mailbox record names no Trash folder.
 */
export function foldersToMoveInto(
  reader: EntityReader,
  message: Pick<EngineMessage, "mailboxId" | "folder">,
  mailbox: MoveMailbox,
): FolderToMoveInto[] {
  const junk = mailbox.junkFolder ?? null;
  const folders = reader.list<FolderEntity>("folder");
  /* One pass: the first row per name of this mailbox carries the op; a null op already proves movableInto. */
  const byName = new Map<string, FolderEntity>();
  const own = folders.filter((f) => f.mailboxId === message.mailboxId);
  for (const f of own) if (!byName.has(f.name)) byName.set(f.name, f);
  // A name held twice for a moment walks its branch twice: each folder counts once.
  return [...new Set(folderTree(own).map((row) => row.folder))]
    .filter(
      (f) =>
        f.name !== message.folder && (junk === null || (f.name !== junk && !f.name.startsWith(`${junk}/`))),
    )
    .map((folder) => {
      const op = byName.get(folder.name)?.op;
      const disabled = op != null && (op.kind !== "create" || op.error !== undefined);
      return { folder, disabled };
    });
}

/** The sentences of a move into a folder, in the folder place's own words. */
export interface FolderMoveWords {
  moved(name: string): string;
  /** The organizer runs an ohmail that cannot take a move into a folder: the machine to update, by name. */
  outdated(by: string): string;
  outdatedUnknown(): string;
  /** Nothing organizes the mailbox. */
  nobody(): string;
  /** Another install organizes the mailbox. */
  elsewhere(by: string): string;
  elsewhereUnknown?(): string;
  /** The mailbox no longer lists the folder (renamed, deleted, never there). */
  gone(name: string): string;
  /** A folder command stands on it, above it or below it. */
  busy(name: string): string;
  /** The folder was just made here and the mail server has not made it yet: the move waits for it. */
  making(name: string): string;
  /** The folder the move waited for was not made on the mail server. */
  notMade(name: string): string;
  /** Not a folder the letter can go to, or the letter is gone. */
  cannot(name: string): string;
  refused(): string;
  /** Of several letters moved at once, how many did not go. */
  stayed(count: number): string;
  queued(holder: string | null): string;
  /** A move the organizer took up and refused, as the waiting list says it: the mailbox no longer lists the folder. */
  waitingGone(name: string): string;
  /** The letter is no longer there. */
  waitingLetterGone(): string;
  /** The organizer could not read the move. */
  waitingUnreadable(): string;
}

/** What a refused move says, from the refusal's own code. */
export function folderMoveRefusal(
  err: Pick<MutationRejectedError, "code" | "details"> | undefined,
  path: string,
  words: FolderMoveWords,
): string {
  const name = folderLeafOf(path);
  if (err?.code === "organized_elsewhere") {
    const r = organizerRefusalOf(err);
    if (isNothingOrganizes(r)) return words.nobody();
    if (r?.kind === "outdated") return r.name ? words.outdated(r.name) : words.outdatedUnknown();
    if (r?.kind === "elsewhere" && r.name) return words.elsewhere(r.name);
    return words.elsewhereUnknown?.() ?? words.refused();
  }
  if (err?.code === "no_such_folder") return words.gone(name);
  if (err?.code === "conflict") return words.busy(name);
  if (err?.code === "not_found") return words.cannot(name);
  return words.refused();
}

/**
 * What the waiting list says of a move the organizer refused, from the waiting row's own reason (`refusedReason`):
 * the three a move can meet there, anything else the generic sentence.
 */
export function folderWaitingRefusal(reason: string | null, path: string, words: FolderMoveWords): string {
  if (reason === "no_such_folder") return words.waitingGone(folderLeafOf(path));
  if (reason === "no_such_message") return words.waitingLetterGone();
  if (reason === "invalid_payload") return words.waitingUnreadable();
  return words.refused();
}

/** The newest move that waits for a folder with each letter. */
const waitingWith = new Map<string, object>();

/**
 * The letters a move takes into the folder now; null where the folder takes none, said in plain words: one a rename or
 * delete stands on, or no folder by that path. A folder still being made is waited for (said once, where the mirror's
 * changes can be watched). A letter that leaves its place during the wait, or that a later press sends to another
 * folder still being made, is that press's: this move leaves it alone, and with none left it ends without a word.
 */
async function lettersTaken(
  reader: EntityReader,
  toast: (sentence: string) => void,
  ids: readonly string[],
  folder: Pick<FolderEntity, "mailboxId" | "name">,
  words: FolderMoveWords,
  watch: MirrorWatch | undefined,
): Promise<ReadonlySet<string> | null> {
  const name = folderLeafOf(folder.name);
  const standing = folderStanding(reader, folder.mailboxId, folder.name);
  if (standing === "ready") return new Set(ids);
  if (standing !== "making" || watch === undefined) {
    toast(
      standing === "gone" ? words.gone(name) : standing === "busy" ? words.busy(name) : words.notMade(name),
    );
    return null;
  }
  toast(words.making(name));
  const move = {};
  const placeOf = (id: string) => reader.get<EngineMessage>("message", id)?.folder;
  const own = new Map(ids.map((id) => [id, placeOf(id)]));
  for (const id of ids) waitingWith.set(id, move);
  const letGo = () => {
    for (const [id, place] of own) if (waitingWith.get(id) !== move || placeOf(id) !== place) own.delete(id);
  };
  const made = await untilFolderMade(
    reader,
    (changed) =>
      watch(() => {
        letGo();
        changed();
      }),
    folder,
  );
  letGo();
  for (const id of ids) if (waitingWith.get(id) === move) waitingWith.delete(id);
  if (made || own.size === 0) return new Set(own.keys());
  toast(words.notMade(name));
  return null;
}

/** The press seam's doors a move goes through (`ShellDispatch`): the press, the one filing door, the Undo offer. */
export interface MovePressSeam {
  dispatchPress(mutation: EngineMutation): Promise<PressVerdict>;
  fileAndRefresh<T>(dispatch: Promise<T>): Promise<T>;
  toastWithUndo(sentence: string, inverses: readonly EngineMutation[]): void;
}

/**
 * Moves `message` into `folder`: one act, its answer said. Answers whether the move stands (painted, or replaced by a
 * newer press for the same letter); a refusal and a wait for the organizer answer false and offer no Undo. A letter
 * the mirror already holds in that folder (the same folder pressed again while the first press stands) is no second
 * act: nothing is sent and nothing more is said.
 */
export async function moveIntoFolder(
  seam: MovePressSeam,
  reader: EntityReader,
  toast: (sentence: string) => void,
  message: Pick<EngineMessage, "id">,
  folder: Pick<FolderEntity, "name">,
  words: FolderMoveWords,
  watch?: MirrorWatch,
): Promise<boolean> {
  const letter = reader.get<EngineMessage>("message", message.id);
  if (letter?.folder === folder.name) return true;
  if (letter !== undefined) {
    const into = { mailboxId: letter.mailboxId, name: folder.name };
    const taken = await lettersTaken(reader, toast, [letter.id], into, words, watch);
    if (taken === null || taken.size === 0) return false;
  }
  if (reader.get<EngineMessage>("message", message.id)?.folder === folder.name) return true;
  const mutation: EngineMutation = { kind: "move", messageId: message.id, folder: folder.name };
  /* Read before the press: the way back names the place this press is about to leave. */
  const inverses = inverseMutations(reader, mutation);
  const out = await seam.fileAndRefresh(seam.dispatchPress(mutation));
  if (out.kind === "silent") return true;
  if (out.kind === "refused") {
    toast(folderMoveRefusal(out.refusal, folder.name, words));
    return false;
  }
  if (out.kind === "queued" && out.wait === "organizer") {
    toast(words.queued(out.holder));
    return false;
  }
  seam.toastWithUndo(words.moved(folderLeafOf(folder.name)), inverses);
  return true;
}

/**
 * Moves several letters into `folder` as one act a person made (a selection dropped on a folder, a Move of the
 * selection): the letters of the folder's own mailbox that stand elsewhere each get the move every place sends, and
 * one sentence says where they went, with one Undo for all of them. A refusal is said once; letters a refusal or a
 * wait for the organizer held back offer no Undo. Where only some were held back, the ones that went say so and keep
 * theirs, and the answer is false: what stayed stays picked. So it is where a letter was left to a later press: whether
 * that one stands is its own answer.
 */
export async function moveLettersIntoFolder(
  seam: MovePressSeam,
  reader: EntityReader,
  toast: (sentence: string) => void,
  ids: readonly string[],
  folder: Pick<FolderEntity, "mailboxId" | "name">,
  words: FolderMoveWords,
  watch?: MirrorWatch,
): Promise<boolean> {
  const elsewhere = () =>
    ids.flatMap((id) => {
      const m = reader.get<EngineMessage>("message", id);
      return m !== undefined && m.mailboxId === folder.mailboxId && m.folder !== folder.name ? [m] : [];
    });
  const asked = elsewhere();
  if (asked.length === 0) return false;
  const taken = await lettersTaken(
    reader,
    toast,
    asked.map((m) => m.id),
    folder,
    words,
    watch,
  );
  if (taken === null) return false;
  const letters = elsewhere().filter((m) => taken.has(m.id));
  if (letters.length === 0) return false;
  const all = taken.size === asked.length;
  if (letters.length === 1)
    return (await moveIntoFolder(seam, reader, toast, letters[0]!, folder, words)) && all;
  const mutations: EngineMutation[] = letters.map((m) => ({
    kind: "move",
    messageId: m.id,
    folder: folder.name,
  }));
  /* Read before the presses: the way back names the places these presses are about to leave. */
  const inverses = mutations.map((mutation) => inverseMutations(reader, mutation));
  const outs = await seam.fileAndRefresh(
    Promise.all(mutations.map((mutation) => seam.dispatchPress(mutation))),
  );
  const refused = outs.flatMap((out) => (out.kind === "refused" ? [out] : []));
  const waiting = outs.flatMap((out) => (out.kind === "queued" && out.wait === "organizer" ? [out] : []));
  const held: readonly PressVerdict[] = [...refused, ...waiting];
  // A press a newer one for the same letter replaced is that one's to say, and to take back.
  const went = outs.flatMap((out, i) => (out.kind === "silent" || held.includes(out) ? [] : [inverses[i]!]));
  const waits = waiting[0] === undefined ? [] : [words.queued(waiting[0].holder)];
  if (went.length > 0) {
    const stayed = refused.length > 0 ? [words.stayed(refused.length)] : [];
    seam.toastWithUndo([words.moved(folderLeafOf(folder.name)), ...stayed, ...waits].join(" "), went.flat());
  } else if (refused[0] !== undefined) toast(folderMoveRefusal(refused[0].refusal, folder.name, words));
  else waits.forEach(toast);
  return held.length === 0 && all;
}
