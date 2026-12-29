/**
 * THE RAIL'S FOLDER SHELF: the few folders the rail has room for. The pinned ones first, as they were pinned; then the
 * open one; then the ones used last; then the tree's first level, to {@link SHELF_SIZE} at most. All folders is a fold
 * in the rail under them, never a place. A folder is named `mailboxId|path`, as the device keeps it; the device's own
 * record of the pins and the recent ones is the seat's to keep (one row each in the stored keys), handed in here.
 */
import type { FolderEntity } from "@ohmail/wire";
import {
  FOLDER_FILTER_AT,
  folderParentOf,
  folderLeafOf,
  folderMatches,
  folderTree,
  type FolderTreeRow,
} from "../lists/folders.js";
import { nameSearchKey as compareKey } from "../text/name-search-key.js";

/** The folders the shelf shows at most. */
export const SHELF_SIZE = 7;
/** The folders used last that the device keeps, newest first. */
export const RECENT_SIZE = 12;

/** A folder's name on the device: its mailbox and its path. */
export function shelfKeyOf(folder: Pick<FolderEntity, "mailboxId" | "name">): string {
  return `${folder.mailboxId}|${folder.name}`;
}

export interface ShelfFacts {
  /** The pinned folders, in the order they were pinned. */
  readonly pinned: readonly string[];
  /** The folders used last (opened or moved into), newest first. */
  readonly recent: readonly string[];
  /** The folder that is open, if a folder is. */
  readonly open: string | null;
}

/** Every mailbox's tree rows, the mailboxes in the order the mirror lists them. */
function treeRows(folders: readonly FolderEntity[]): FolderTreeRow[] {
  const mailboxes: string[] = [];
  for (const f of folders) if (!mailboxes.includes(f.mailboxId)) mailboxes.push(f.mailboxId);
  return mailboxes.flatMap((id) => folderTree(folders.filter((f) => f.mailboxId === id)));
}

/** Every mailbox's folders as their tree, the mailboxes in the order the mirror lists them. */
export function treeOrder(folders: readonly FolderEntity[]): FolderEntity[] {
  return treeRows(folders).map((row) => row.folder);
}

/**
 * The shelf: pinned, the open one, the recent ones, then each mailbox's first level, each once, {@link SHELF_SIZE} at
 * most. The open folder always stands: while one is open the pins take one place less, unless it is one of them.
 */
function shelfFrom(
  folders: readonly FolderEntity[],
  facts: ShelfFacts,
  rows: FolderTreeRow[],
): FolderEntity[] {
  const byKey = new Map(folders.map((f) => [shelfKeyOf(f), f] as const));
  const open = facts.open === null ? undefined : byKey.get(facts.open);
  const out: FolderEntity[] = [];
  const take = (key: string | null): void => {
    if (key === null || out.length >= SHELF_SIZE) return;
    const folder = byKey.get(key);
    if (folder !== undefined && !out.includes(folder)) out.push(folder);
  };
  const pinRoom = (): number => (open === undefined || out.includes(open) ? SHELF_SIZE : SHELF_SIZE - 1);
  for (const key of facts.pinned) if (out.length < pinRoom() || key === facts.open) take(key);
  take(facts.open);
  for (const key of facts.recent) take(key);
  for (const row of rows) if (row.depth === 0) take(shelfKeyOf(row.folder));
  return out;
}

export function shelfOf(folders: readonly FolderEntity[], facts: ShelfFacts): FolderEntity[] {
  return shelfFrom(folders, facts, treeRows(folders));
}

/**
 * The shelf as the rail draws it: the pinned ones first, as they were pinned, then every other folder of
 * {@link shelfOf} in the tree's order. A folder keeps its place when it is opened or used: it never jumps to the top.
 */
export function shelfInPlace(folders: readonly FolderEntity[], facts: ShelfFacts): FolderEntity[] {
  const rows = treeRows(folders);
  const shelf = shelfFrom(folders, facts, rows);
  const pinned = facts.pinned.flatMap((key) => shelf.filter((f) => shelfKeyOf(f) === key));
  const rest = new Set(shelf.filter((f) => !pinned.includes(f)));
  return [...pinned, ...rows.map((row) => row.folder).filter((f) => rest.has(f))];
}

/**
 * The recent folders after one was used: it comes first, once, and the list keeps {@link RECENT_SIZE}; a pinned folder,
 * or one already among the first four, leaves the list as it stands (a row that stands does not jump). Taking a pin
 * off is the seat's store's: the folder then goes first of the recent ones.
 */
export function usedNow(recent: readonly string[], key: string, pinned: readonly string[]): string[] {
  if (pinned.includes(key)) return [...recent];
  const at = recent.indexOf(key);
  if (at >= 0 && at < 4) return [...recent];
  return [key, ...recent.filter((k) => k !== key)].slice(0, RECENT_SIZE);
}

/** A row of All folders: the folder, how deep it lies, and whether folders lie in it. */
export interface FoldRow {
  readonly folder: FolderEntity;
  readonly depth: number;
  readonly branch: boolean;
}

/** One mailbox's part of All folders. */
export interface FoldGroup {
  /** The first mailbox id represented under this address. */
  readonly mailboxId: string;
  /** The mailbox's address, as the folder records it. */
  readonly mailbox: string;
  readonly rows: readonly FoldRow[];
}

/** All folders asks for a line that looks for a folder once there are more than this many. */
export const FIND_FROM = FOLDER_FILTER_AT;

/** Up to this many folders of the first level, the rail lists every folder as its tree, with no shelf and no fold. */
export const LISTED_WHOLE = 10;

/** Does the rail list every folder as it stands: few enough at the first level that no shelf picks among them? */
export function listsEveryFolder(folders: readonly FolderEntity[]): boolean {
  /* Roots by path, no tree: a folder whose immediate parent is missing stands at the first level. */
  const paths = new Set(folders.map(shelfKeyOf));
  let roots = 0;
  for (const { mailboxId, name } of folders) {
    const parent = folderParentOf(name);
    if (parent !== null && paths.has(shelfKeyOf({ mailboxId, name: parent }))) continue;
    roots += 1;
    if (roots > LISTED_WHOLE) return false;
  }
  return true;
}

export function hasManyFolderRoots(folders: readonly FolderEntity[]): boolean {
  const paths = new Set(folders.map(shelfKeyOf));
  const roots = new Map<string, number>();
  for (const { mailboxId, name } of folders) {
    const parent = folderParentOf(name);
    if (parent !== null && paths.has(shelfKeyOf({ mailboxId, name: parent }))) continue;
    const count = (roots.get(mailboxId) ?? 0) + 1;
    if (count > FIND_FROM) return true;
    roots.set(mailboxId, count);
  }
  return false;
}

/** The rows whose whole path matches, whole-path gate as {@link folderMatches}. */
function matchingPaths<T extends { folder: FolderEntity }>(rows: readonly T[], looked: string): T[] {
  /* A name may hide a lookalike character; the cleaned query still finds those letters on screen. */
  const cleaned = compareKey(looked);
  return rows.filter(
    (row) =>
      folderMatches(row.folder.name, looked) ||
      (cleaned !== "" && compareKey(row.folder.name).includes(cleaned)),
  );
}

/**
 * Matching rows in three ranks: the whole path equal to the typed one first, then the ones whose own name starts with
 * the typed one, then the rest, each rank in its order. The start reads the leaf as it stands or composed, so a typed
 * and a stored umlaut of different spellings still meet. The cleaned leaf starting with the cleaned query also counts
 * as a start.
 */
function prefixFirst<T extends { folder: FolderEntity }>(rows: readonly T[], looked: string): T[] {
  const typed = looked.normalize("NFC");
  const cleaned = compareKey(looked);
  const exact: T[] = [];
  const prefix: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    const whole = row.folder.name.toLowerCase().normalize("NFC");
    if (whole === typed) {
      exact.push(row);
      continue;
    }
    const leaf = folderLeafOf(row.folder.name).toLowerCase();
    const starts =
      leaf.startsWith(looked) ||
      leaf.normalize("NFC").startsWith(typed) ||
      (cleaned !== "" && compareKey(leaf).startsWith(cleaned));
    (starts ? prefix : rest).push(row);
  }
  return [...exact, ...prefix, ...rest];
}

export function matchingFolders<T extends { folder: FolderEntity }>(rows: readonly T[], looked: string): T[] {
  return prefixFirst(matchingPaths(rows, looked), looked);
}

/**
 * All folders as it stands: each mailbox's tree, a branch's folders only while it is opened (`opened` holds their
 * keys). While a name is typed, every folder whose path holds it, flat, the ones whose own name starts with it first.
 */
export function foldOf(
  folders: readonly FolderEntity[],
  opened: Pick<ReadonlySet<string>, "has">,
  find: string,
): FoldGroup[] {
  const looked = find.trim().toLowerCase();
  const mailboxes: string[] = [];
  for (const f of folders) if (!mailboxes.includes(f.mailboxId)) mailboxes.push(f.mailboxId);
  const groups = new Map<string, FoldGroup>();
  for (const id of mailboxes) {
    const own = folders.filter((f) => f.mailboxId === id);
    const tree = folderTree(own);
    let rows: FoldRow[];
    if (looked === "") {
      // The tree is ordered, so a closed folder's rows are the run deeper than it, up to the
      // next row back at its depth; a row whose next tree row is deeper is the branch.
      rows = [];
      let hideAtDepth: number | null = null;
      for (const [at, row] of tree.entries()) {
        if (hideAtDepth !== null) {
          if (row.depth > hideAtDepth) continue;
          hideAtDepth = null;
        }
        const branch = (tree[at + 1]?.depth ?? -1) > row.depth;
        rows.push({ folder: row.folder, depth: row.depth, branch });
        if (branch && !opened.has(shelfKeyOf(row.folder))) hideAtDepth = row.depth;
      }
    } else {
      rows = matchingPaths(tree, looked).map((row) => ({ folder: row.folder, depth: 0, branch: false }));
    }
    if (rows.length === 0) continue;
    /* A folder that reached the mirror without its mailbox's address still stands, under the mailbox's id. */
    const mailbox = (own[0]!.mailbox as string | undefined) ?? "";
    const address = mailbox.trim().toLowerCase() || id;
    const previous = groups.get(address);
    // A removed copy can have its own folder tree under the same address.
    groups.set(
      address,
      previous ? { ...previous, rows: [...previous.rows, ...rows] } : { mailboxId: id, mailbox, rows },
    );
  }
  if (looked === "") return [...groups.values()];
  /* The merge mixes trees; put the prefix matches of the whole group first, once. */
  return [...groups.values()].map((group) => ({
    ...group,
    rows: prefixFirst(group.rows, looked),
  }));
}
