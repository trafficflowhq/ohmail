/**
 * A FOLDER'S MODEL: one of the mailbox's own folders, read in place. Its letters newest first in two groups, what is
 * new for the person and what came before; an empty folder is an answer (it exists and holds nothing), and a folder
 * that left the mail server while it was open is said by name, never shown as an empty list.
 */
import { countWhen, listSurface, saysEmpty, storeInstantOf } from "@ohmail/client-engine";
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { createContext, useContext, useMemo, useRef } from "react";
import type { OlderMail } from "../lists/older-mail.js";
import { folderLeafOf } from "../lists/folders.js";
import { usePlaceList, type PlaceList, type PlaceListInput } from "../place-list/place-list.js";
import type { FolderToMoveInto } from "./move.js";

/**
 * A letter's Move into another of the mailbox's folders: the folders it may go to (`foldersToMoveInto`), and the one
 * act a press sends (`moveIntoFolder`), each through the seat's path. Absent: no Move is offered.
 */
export interface FolderMove {
  readonly into: (m: EngineMessage) => readonly FolderToMoveInto[];
  readonly send: (source: string, m: EngineMessage, folder: FolderEntity) => void;
}

/** Under the list's own words: whether the server is still being asked, and how to ask for more of what they find. */
export interface FolderFind {
  readonly filtering: boolean;
  /** Nothing found yet and the server has not said there is no more: no "nothing matches" yet. */
  readonly pending: boolean;
  readonly loading: boolean;
  readonly more: (() => void) | null;
}

const NOT_FINDING: FolderFind = { filtering: false, pending: false, loading: false, more: null };

/** One letter with its arrival instant, parsed once; the pair the folder's order sorts by. */
function stamp(m: EngineMessage): { m: EngineMessage; t: number } {
  return { m, t: storeInstantOf(m) };
}

type Stamped = ReturnType<typeof stamp>;

/** The folder's total order: newest arrival first, equal arrivals by the newer id. */
function compareByArrival(x: Stamped, y: Stamped): number {
  return y.t - x.t || (x.m.id < y.m.id ? 1 : x.m.id > y.m.id ? -1 : 0);
}

export interface FolderInput extends Omit<PlaceListInput, "rows"> {
  /** The folder the route names, as the mirror holds it; null where the mirror holds no such folder. */
  readonly folder: FolderEntity | null;
  /** The folder's id the route names. */
  readonly folderId: string | null;
  /** The mailbox's folders as the mirror holds them: each part of the way finds its own there. */
  readonly folders: readonly FolderEntity[];
  /** Opens another folder of the mailbox (a part of the way), the seat's way. */
  readonly openFolder: (id: string) => void;
  /** The letters in it. */
  readonly messages: readonly EngineMessage[];
  readonly older?: OlderMail;
  readonly tail?: readonly EngineMessage[];
  readonly settled: boolean;
  readonly owed: boolean;
  readonly stamp: (iso: string) => string;
  readonly move?: FolderMove;
  readonly find?: FolderFind;
  /** The mailbox's own Junk by its facts, never by a name: its letters are not kept here. */
  readonly junk?: boolean;
  /** Under words: how many letters the folder is known to hold, the extra hits and the nonmatches alike. */
  readonly wholeCount?: number;
}

export interface FolderModel {
  readonly list: PlaceList;
  readonly folder: FolderEntity | null;
  /** The folder's path, part by part. */
  readonly path: readonly string[];
  /** Each folder above it, from the root: its name, and how to open it where the mirror holds it. */
  readonly way: readonly { readonly label: string; readonly open: (() => void) | null }[];
  readonly fresh: readonly EngineMessage[];
  readonly earlier: readonly EngineMessage[];
  readonly older: OlderMail | null;
  readonly count: number | undefined;
  readonly loading: boolean;
  readonly empty: boolean;
  /** The mailbox's own Junk, whose letters are not kept here: its list says nothing about the server. */
  readonly junk: boolean;
  /** Empty here because it is that Junk. */
  readonly junkElsewhere: boolean;
  /** The name of the folder that was open here and left the mail server; null otherwise. */
  readonly goneName: string | null;
  readonly stamp: (iso: string) => string;
  /** A letter's Move into another folder, where the seat hands one. */
  readonly move: FolderMove | null;
  /** Under the list's own words: the rows are every letter they find in the folder, asked of the server too. */
  readonly find: FolderFind;
}

export function useFolderList(input: FolderInput): FolderModel {
  const { folder, folderId, messages, settled, owed } = input;
  /* The folder's own order: the store's arrival order, the newest arrival first, equal arrivals by the
     newer id — the order the server pages a folder in, whatever the header date says. */
  const tail = input.tail;
  /* One order over the mirror and the held pages together: an older letter returning to the mirror must
     land where its arrival says, not above the page its neighbours still rest on. Each arrival instant
     is parsed once here, not once per comparison: a large folder sorts in one pass. A new page parses
     only its own letters; the mirror's stamped order is kept until the mirror itself changes. */
  const mirror = useMemo(() => {
    const stamped = messages.map(stamp);
    stamped.sort(compareByArrival);
    return stamped;
  }, [messages]);
  const combined = useMemo(() => {
    const stamped =
      tail === undefined || tail.length === 0
        ? mirror
        : mirror.concat(tail.map(stamp)).sort(compareByArrival);
    return stamped.map((s) => s.m);
  }, [mirror, tail]);
  /* The open letter keeps the group it stood in while it stays open: read in place, it files under what came
     before once it is left, and the row under the cursor never moves while it is read. */
  const keptNew = useRef<string | null>(null);
  const { openId } = input;
  if (openId === null) keptNew.current = null;
  else if (keptNew.current !== openId)
    keptNew.current = combined.some((m) => m.id === openId && m.unread) ? openId : null;
  const kept = keptNew.current;
  const fresh = useMemo(() => combined.filter((m) => m.unread || m.id === kept), [combined, kept]);
  const earlier = useMemo(() => combined.filter((m) => !m.unread && m.id !== kept), [combined, kept]);
  const rows = useMemo(() => [...fresh, ...earlier], [fresh, earlier]);
  const list = usePlaceList({ ...input, rows: folder === null ? [] : rows });
  /* The folder seen under this route: its name stays to say it left. */
  const seen = useRef<{ id: string; name: string } | null>(null);
  if (folder !== null) seen.current = { id: folder.id, name: folderLeafOf(folder.name) };
  else if (seen.current !== null && seen.current.id !== folderId) seen.current = null;
  const goneName =
    folder === null && seen.current !== null && seen.current.id === folderId ? seen.current.name : null;
  /* The mail server read this folder to its end and it holds nothing: the rest of the mailbox may still be coming,
     this folder's answer is in. */
  const readEmpty = list.rows.length === 0 && input.older?.available === true && input.older.readToEnd;
  const facts = { settled: settled || readEmpty, count: list.rows.length, pending: owed && !readEmpty };
  const surface = listSurface(facts);
  /* One pass over the name gives both arrays: each segment's label plus its exact ancestor
     name (slice at the match end), so a leading slash or a doubled one opens that spelling,
     never a sibling rejoined from the labels. */
  const { folders, openFolder } = input;
  const { path, way } = useMemo(() => {
    if (folder === null) return { path: [] as string[], way: [] as FolderModel["way"] };
    const segments = [...folder.name.matchAll(/[^/]+/g)].map((m) => ({
      label: m[0],
      above: folder.name.slice(0, m.index! + m[0].length),
    }));
    const way: FolderModel["way"] = segments.slice(0, -1).map((s) => {
      const held = folders.find((f) => f.mailboxId === folder.mailboxId && f.name === s.above);
      return { label: s.label, open: held ? () => openFolder(held.id) : null };
    });
    return { path: segments.map((s) => s.label), way };
  }, [folder, folders, openFolder]);
  const empty = folder !== null && saysEmpty(surface) && (!input.older?.available || input.older.exhausted);
  return {
    list,
    folder,
    path,
    way,
    fresh: folder === null ? [] : fresh,
    earlier: folder === null ? [] : earlier,
    older: input.older ?? null,
    count: countWhen(facts, input.wholeCount ?? facts.count),
    loading: goneName === null && (surface === "skeleton" || surface === "pending"),
    empty,
    junk: input.junk === true,
    junkElsewhere: empty && input.junk === true,
    goneName,
    stamp: input.stamp,
    move: input.move ?? null,
    find: input.find ?? NOT_FINDING,
  };
}

export const FolderModelContext = createContext<FolderModel | null>(null);

export function useFolderModel(): FolderModel {
  const model = useContext(FolderModelContext);
  if (model === null) throw new Error("Folder was drawn with no model above it (FolderModelContext)");
  return model;
}
