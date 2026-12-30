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
  /** The folders every one of these letters may go to, in the path's order. */
  readonly into: (ids: readonly string[]) => readonly FolderToMoveInto[];
  /** One act: the letters of the folder's mailbox move there, with one sentence and one Undo. Answers whether the move stands. */
  readonly move: (
    ids: readonly string[],
    folder: Pick<FolderEntity, "mailboxId" | "name">,
  ) => Promise<boolean>;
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
      /* Until the mailbox facts answer, the mailbox's word for its Junk is unknown: no folder is offered. */
      if (facts === null) return [];
      const read = engine.verbRead();
      const letters = ids.flatMap((id) => read.get<EngineMessage>("message", id) ?? []);
      const first = letters[0];
      if (first === undefined || letters.some((m) => m.mailboxId !== first.mailboxId)) return [];
      const junkFolder = facts.find((f) => f.id === first.mailboxId)?.junkFolder ?? null;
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
    return { into, move };
  }, [frame, press, facts, words]);
}

/**
 * The folder half of a Move menu (the kit's `MovePicker`): the folders these letters may go to, a line to find one
 * once there are many, and the move a choice sends. Undefined where no folder can be offered.
 */
export function useFolderMovePicker(ids: readonly string[], done?: () => void) {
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
    /** A folder was chosen: true where the id was one of these folders. */
    choose: (id: string): boolean => {
      const to = all.find(({ folder }) => folder.id === id);
      if (to === undefined) return false;
      done?.();
      if (!to.disabled) void offer.move(ids, to.folder);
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
  { picked, clearPicked }: { readonly picked: ReadonlySet<string>; readonly clearPicked: () => void },
): (target: RailDropTarget, source: DragSource) => void {
  const folders = useFolderMoveOffer();
  const letGo = useStableCallback((source: DragSource) => {
    if (source.selection && [...picked].every((id) => source.ids.includes(id))) clearPicked();
  });
  return (target, source) => {
    if (target.kind !== "folder") return onDrop(target, source);
    void folders
      ?.move(source.ids, { mailboxId: target.mailboxId, name: target.name })
      .then((stands) => {
        if (stands) letGo(source);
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
