/**
 * MOVE LETTERS INTO ONE OF THE PERSON'S FOLDERS, from any list: the folders the Move menu offers (those of the
 * letters' own mailbox, never Junk, never where they all already are), and the one act a press or a drop sends
 * (`moveLettersIntoFolder`: the move every place sends, through the frame's one press seam, one sentence and one
 * Undo). Null where nothing can be moved into a folder here: no folders in the mirror, no press seam, no frame.
 */
import { useContext, useMemo, useState } from "react";
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import type { EntityReader } from "@ohmail/client-engine";
import type { DragSource, RailDropTarget } from "@ohmail/app-logic/lists/drag-source";
import {
  foldersToMoveInto,
  matchingFolders,
  moveLettersIntoFolder,
  type FolderToMoveInto,
} from "@ohmail/app-logic/folder";
import { folderLeafOf } from "@ohmail/app-logic/lists/folders";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import type { MovePickerProps } from "@ohmail/ui/mail";
import { FrameContext } from "../frame/commands.js";
import { usePressWhereOn } from "../frame/room.js";
import { useText } from "../text/index.js";
import { useFolderMoveWords } from "./move-words.js";

/** A row's letters where the row stands for its conversation: those of its thread in the same mailbox and place. */
export function threadLettersOf(read: EntityReader, letter: EngineMessage): string[] {
  if (!letter.threadId) return [letter.id];
  const ids = read
    .list<EngineMessage>("message")
    .filter(
      (m) => m.threadId === letter.threadId && m.mailboxId === letter.mailboxId && m.folder === letter.folder,
    )
    .map((m) => m.id);
  return ids.includes(letter.id) ? ids : [letter.id, ...ids];
}

/** With more folders than this the Move menu has a line to find one, and lists this many until a name is typed. */
const FIND_AT = 8;

export interface FolderMoveOffer {
  /**
   * The folders these letters may go to, in the path's order. Letters of several mailboxes: those of the first one's
   * mailbox, as a drop moves only the letters of the folder's own mailbox; `of` says which it is and what stays.
   */
  readonly into: (ids: readonly string[]) => readonly FolderToMoveInto[];
  /** Where the letters stand in several mailboxes: the address of the one the folders are of, and the others' letters. */
  readonly of: (
    ids: readonly string[],
  ) => { readonly mailbox: string; readonly stay: readonly string[] } | null;
  /** Those of these letters that stand in another mailbox than this one, or cannot be read here: no move takes them. */
  readonly outside: (ids: readonly string[], mailboxId: string) => readonly string[];
  /** One act: the letters of the folder's mailbox move there, with one sentence and one Undo. Answers whether the move stands. */
  readonly move: (
    ids: readonly string[],
    folder: Pick<FolderEntity, "mailboxId" | "name">,
  ) => Promise<boolean>;
}

/** The letters that stand in the first one's mailbox, and the ids of those that stand in another or cannot be read here. */
function ofFirstMailbox(read: EntityReader, ids: readonly string[]) {
  const letters = ids.flatMap((id) => read.get<EngineMessage>("message", id) ?? []);
  const first = letters[0];
  const own = letters.filter((m) => m.mailboxId === first?.mailboxId);
  const taken = new Set(own.map((m) => m.id));
  return { first, own, stay: ids.filter((id) => !taken.has(id)) };
}

export function useFolderMoveOffer(): FolderMoveOffer | null {
  const frame = useContext(FrameContext)?.api ?? null;
  const press = usePressWhereOn();
  const facts = useMailboxFacts();
  const words = useFolderMoveWords();
  return useMemo(() => {
    if (frame === null || press === null) return null;
    const { engine } = frame.host;
    const into = (ids: readonly string[]): FolderToMoveInto[] => {
      const read = engine.verbRead();
      const { first, own: letters } = ofFirstMailbox(read, ids);
      /* Until the facts name this mailbox, its address and its word for its Junk are unknown: no folder is offered. */
      const told = facts?.find((f) => f.id === first?.mailboxId);
      if (first === undefined || told === undefined) return [];
      const junkFolder = told.junkFolder ?? null;
      /* No folder is left out for being where one letter is: one some of them stand in still takes the others. */
      const anywhere = { mailboxId: first.mailboxId, folder: "" as EngineMessage["folder"] };
      return foldersToMoveInto(read, anywhere, { junkFolder }).filter(({ folder }) =>
        letters.some((m) => m.folder !== folder.name),
      );
    };
    const move = (ids: readonly string[], folder: Pick<FolderEntity, "mailboxId" | "name">) =>
      moveLettersIntoFolder(press, engine.verbRead(), frame.report, ids, folder, words, (changed) =>
        engine.subscribe(changed),
      );
    const of = (ids: readonly string[]) => {
      const { first, stay } = ofFirstMailbox(engine.verbRead(), ids);
      const mailbox = facts?.find((f) => f.id === first?.mailboxId)?.address;
      return stay.length === 0 || mailbox === undefined ? null : { mailbox, stay };
    };
    const outside = (ids: readonly string[], mailboxId: string) =>
      ids.filter((id) => engine.verbRead().get<EngineMessage>("message", id)?.mailboxId !== mailboxId);
    return { into, of, outside, move };
  }, [frame, press, facts, words]);
}

/**
 * The folder half of a Move menu (the kit's `MovePicker`): the folders these letters may go to, a line to find one
 * once there are many, and the move a choice sends. Undefined where no folder can be offered. Letters of several
 * mailboxes: the folders of one, its address over them; `done` is told which letters the move leaves where they are,
 * and what it answers runs when the letters did not move after all.
 */
export function useFolderMovePicker(
  ids: readonly string[],
  done?: (stay: readonly string[]) => (() => void) | void,
) {
  const offer = useFolderMoveOffer();
  const t = useText("folder");
  const [find, setFind] = useState<{ letters: string; value: string } | null>(null);
  /* The folders and whether a find line exists depend only on the selection: compute them before any return.
     Words typed in the find line belong to the letters they were typed for: another selection, or the menu opened
     again for empty letters, starts with an empty line, and so does a selection too short for the line to show. */
  const all = offer === null ? [] : offer.into(ids);
  const many = all.length > FIND_AT;
  const scope = many && ids.length > 0 ? all[0]!.folder.mailboxId : null;
  const typedFor = [...ids].sort().join(",");
  if (find !== null && find.letters !== typedFor) setFind(null);
  const typed = find !== null && find.letters === typedFor ? find.value : "";
  if (offer === null) return undefined;
  if (all.length === 0) return undefined;
  const looked = many ? typed.trim().toLowerCase() : "";
  const of = offer.of(ids);
  const shown = looked === "" ? all.slice(0, many ? FIND_AT : all.length) : matchingFolders(all, looked);
  return {
    folders: shown.map(({ folder, disabled }) => ({
      id: folder.id,
      name: folderLeafOf(folder.name),
      path: folder.name.includes("/") ? folder.name : undefined,
      disabled,
    })),
    find: many
      ? {
          label: t("rail.find"),
          placeholder: t("rail.find"),
          value: typed,
          onChange: (value: string) => {
            if (scope !== null) setFind({ letters: typedFor, value });
          },
          none: t("rail.none"),
        }
      : undefined,
    mailbox: of?.mailbox,
    /** A folder was chosen: true where the id was one of these folders. */
    choose: (id: string): boolean => {
      const to = all.find(({ folder }) => folder.id === id);
      if (to === undefined) return false;
      const refused = done?.(of?.stay ?? []) ?? (() => undefined);
      if (to.disabled) refused();
      else void offer.move(ids, to.folder).then((stands) => (stands ? undefined : refused()), refused);
      return true;
    },
  };
}

/**
 * {@link useFolderMovePicker} for one letter's whole conversation in its place (the reader's Move, a row's Move): the
 * letter by its id, read from the mirror where a frame stands; nothing where none does.
 */
export function useConversationMovePicker(id: string | null, done: () => void) {
  const mirror = useContext(FrameContext)?.api.host.engine.verbRead();
  const letter = id === null ? undefined : mirror?.get<EngineMessage>("message", id);
  return useFolderMovePicker(mirror && letter ? threadLettersOf(mirror, letter) : [], done);
}

/**
 * A list's drop on the rail where a folder takes it too: a letter, or the selection, dropped on a folder moves there
 * (one act, one Undo), and the picks are cleared once the move's answer is yes: a refusal or a thrown move keeps
 * them, and so do letters picked while the answer was on its way. Every other drop is the list's own.
 */
export function useFolderDrop(
  onDrop: (target: RailDropTarget, source: DragSource) => void,
  {
    picked,
    clearPicked,
    restorePicked,
  }: {
    readonly picked: ReadonlySet<string>;
    readonly clearPicked: () => void;
    readonly restorePicked: (ids: readonly string[]) => void;
  },
): (target: RailDropTarget, source: DragSource) => void {
  const folders = useFolderMoveOffer();
  /* What a drop left in another mailbox stays picked, as after the Move menu. */
  const letGo = useStableCallback((source: DragSource, stay: readonly string[]) => {
    if (!source.selection || ![...picked].every((id) => source.ids.includes(id))) return;
    const left = stay.filter((id) => picked.has(id));
    if (left.length > 0) restorePicked(left);
    else clearPicked();
  });
  return (target, source) => {
    if (target.kind !== "folder") return onDrop(target, source);
    if (folders === null) return;
    const stay = folders.outside(source.ids, target.mailboxId);
    void folders
      .move(source.ids, { mailboxId: target.mailboxId, name: target.name })
      .then((stands) => {
        if (stands) letGo(source, stay);
      })
      .catch(() => undefined);
  };
}

/** A Move menu's folders, its find line and its choice: a folder goes through the folder's move, a place through `place`. */
export function movePickerFolders(
  picker: ReturnType<typeof useFolderMovePicker>,
  place: (id: string) => void,
): Pick<MovePickerProps, "folders" | "find" | "onMove"> {
  return {
    folders: picker?.folders ?? [],
    find: picker?.find,
    onMove: (id) => {
      if (!picker?.choose(id)) place(id);
    },
  };
}
