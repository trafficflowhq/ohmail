/**
 * THE RAIL'S FOLDERS. Up to `LISTED_WHOLE` folders at the first level the rail lists every folder as its tree, and
 * nothing else. With more, the shelf (the pinned ones, the open one, the ones used last, then the tree's first; seven
 * at most) stands with one line under it, "Show all N folders", which opens every folder as its tree in the shelf's
 * place and is then "Show fewer folders": never a place, never a folder listed twice. A folder's own menu pins it to
 * the shelf or takes the pin off; while a row is dragged, each folder that takes it says so, and
 * the one under the pointer most. The frame mounts it as the Folders group's body; the device's record of the pins
 * and the recent ones is the seat's, handed in.
 */
import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { useMemo, useState, type ReactNode } from "react";
import {
  foldOf,
  hasManyFolderRoots,
  listsEveryFolder,
  shelfInPlace,
  shelfKeyOf,
} from "@ohmail/app-logic/folder";
import { useRailDisclosure } from "../mail-state/account-display.js";
import { folderLeafOf, folderParentOf, folderUnreadCounts } from "@ohmail/app-logic/lists/folders";
import { displayNameKey } from "@ohmail/app-logic/text";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";
import { FolderFold, FolderShelf } from "@ohmail/ui/mail";
import {
  FolderRailPrompts,
  folderRowCommands,
  type FolderCommands,
  type FolderMenu,
} from "./FolderRailPrompts.js";
import { useLocale, useText } from "../text/index.js";
import { ALL_FOLDERS_KEY, useFolderBranches } from "./use-folder-branches.js";
import { useFolderEdits } from "./use-folder-edits.js";

export type { FolderRailEdits, NameEdit } from "./use-folder-edits.js";

export interface FolderRailShelf {
  /** The pinned folders by their key (`mailboxId|path`), as they were pinned. */
  readonly pinned: readonly string[];
  /** The folders used last by their key, newest first. */
  readonly recent: readonly string[];
  readonly pin: (key: string) => void;
  readonly unpin: (key: string) => void;
}

export interface FolderRailProps {
  readonly narrow?: boolean;
  readonly writable?: FolderCommands;
  readonly tapMenus?: boolean;
  /** The frame owner's branch preferences. Without a scope the branches live for the mount alone. */
  readonly scope?: StorageScope;
  /** The mirror's folders, every mailbox's. */
  readonly folders: readonly FolderEntity[];
  readonly mailboxCount?: number;
  readonly children?: ReactNode;
  /** The mirror's letters: each folder's unread count is read off them. */
  readonly messages: readonly EngineMessage[];
  readonly shelf: FolderRailShelf;
  /** The key of the folder that is open, if a folder place stands. */
  readonly open: string | null;
  /** The addressed folder id, even before its entity arrives in the mirror. */
  readonly visitId?: string | null;
  readonly go: (folder: FolderEntity) => void;
  /** A row is being dragged: which folders take it, and the one under the pointer. */
  readonly drag: { readonly over: string | null; readonly takes: (folder: FolderEntity) => boolean } | null;
}

/**
 * Ancestors' badges in one upward pass: each folder's own unread joins every CONNECTED parent's,
 * once — a folder whose parent row is missing stands as its own root, so its mail joins nothing
 * above the gap. The honesty rule the per-branch scan enforced, kept exactly.
 */
function branchTotals(
  folders: readonly FolderEntity[],
  counts: ReadonlyMap<string, number>,
  byKey: ReadonlyMap<string, FolderEntity>,
): Map<string, number> {
  const out = new Map(counts);
  for (const f of folders) {
    const own = counts.get(shelfKeyOf(f)) ?? 0;
    if (own === 0) continue;
    let parent = folderParentOf(f.name);
    while (parent !== null) {
      const key = shelfKeyOf({ mailboxId: f.mailboxId, name: parent });
      if (!byKey.has(key)) break;
      out.set(key, (out.get(key) ?? 0) + own);
      parent = folderParentOf(parent);
    }
  }
  return out;
}

function useFolderRail(props: FolderRailProps) {
  const { folders, messages, shelf, open, visitId = open, go, drag, scope = null, writable } = props;
  const t = useText("folder");
  const rail = useText("rail");
  const [shown, setShown] = useRailDisclosure("foldersOpen");
  const byKey = useMemo(() => new Map(folders.map((f) => [shelfKeyOf(f), f] as const)), [folders]);
  const branches = useFolderBranches(scope, open, visitId, byKey);
  /* Few folders: every one stands as its tree, with no shelf and no line to show the rest. */
  const whole = useMemo(() => listsEveryFolder(folders), [folders]);
  const all = whole || branches.has(ALL_FOLDERS_KEY);
  const setAll = (next: boolean) => {
    if (!whole) branches.set(ALL_FOLDERS_KEY, next);
  };
  const [find, setFind] = useState("");
  const [menu, setMenu] = useState<FolderMenu | null>(null);
  const edits = useFolderEdits({
    folders,
    writable,
    branches,
    rail,
    fromShelf: menu?.fromShelf,
    setFind,
    setAll,
    setMenu,
  });
  const { mayEdit } = edits;
  const counts = useMemo(() => folderUnreadCounts(messages), [messages]);
  const shelfed = all ? [] : shelfInPlace(folders, { pinned: shelf.pinned, recent: shelf.recent, open });
  const canFind = useMemo(() => hasManyFolderRoots(folders), [folders]);
  const query = canFind ? find.trim() : "";
  /* Ancestors' badges in one pass, so a shut branch never walks the whole mirror for its count. */
  const totals = useMemo(
    () => (all && query === "" ? branchTotals(folders, counts, byKey) : counts),
    [all, query, folders, counts, byKey],
  );
  const groups = all ? foldOf(folders, branches, query) : [];
  if (all && query === "" && writable) {
    for (const mailbox of writable.mailboxes) {
      if (!groups.some((group) => group.mailboxId === mailbox.id))
        groups.push({ mailboxId: mailbox.id, mailbox: mailbox.label, rows: [] });
    }
  }
  const many = (props.mailboxCount ?? groups.length) > 1;

  const unread = (f: FolderEntity, deep: boolean): number =>
    deep ? (totals.get(shelfKeyOf(f)) ?? 0) : (counts.get(shelfKeyOf(f)) ?? 0);
  const locale = useLocale();
  const said = (name: string, n: number) => {
    const count = n.toLocaleString(locale);
    return n > 0 ? { count, label: t("rail.unread", { name, count }) } : {};
  };
  const targetOf = (f: FolderEntity) => ({ id: f.id, mailbox: f.mailboxId, name: f.name });
  const dropOf = (f: FolderEntity): "ready" | "over" | undefined =>
    drag === null || !drag.takes(f) ? undefined : drag.over === shelfKeyOf(f) ? "over" : "ready";
  const goTo = (key: string): void => {
    const folder = byKey.get(key);
    if (folder !== undefined) go(folder);
  };
  const hidden = all ? [] : folders.filter((f) => !shelfed.includes(f));
  const hiddenUnread = hidden.reduce((n, f) => n + unread(f, false), 0).toLocaleString(locale);
  const pinned = menu !== null && shelf.pinned.includes(menu.key);
  const target = menu === null ? undefined : byKey.get(menu.key);
  const openMenu = (key: string, at: { x: number; y: number }, fromShelf?: true, opener?: HTMLElement) =>
    setMenu({ key, at, fromShelf, opener });
  /* The line under the folders: every folder, with the unread mail the shelf leaves out, then fewer again. */
  const showAll = t("rail.showAll", { count: folders.length });
  const allLine = whole
    ? undefined
    : {
        name: all ? t("rail.showFewer") : showAll,
        label: all
          ? t("rail.showFewer")
          : hiddenUnread === "0"
            ? showAll
            : t("rail.showAllUnread", { count: folders.length, unread: hiddenUnread }),
        count: !all && hiddenUnread !== "0" ? hiddenUnread : undefined,
        expanded: all,
        onToggle: () => setAll(!all),
      };
  const rowCommand = folderRowCommands({
    tapMenus: props.tapMenus,
    menu,
    t,
    rail,
    writable,
    mayEdit,
    openMenu,
  });
  return {
    t,
    rail,
    whole,
    shown,
    setShown,
    all,
    setAll,
    find,
    setFind,
    menu,
    setMenu,
    edits,
    shelfed,
    canFind,
    query,
    groups,
    many,
    unread,
    said,
    dropOf,
    targetOf,
    goTo,
    pinned,
    target,
    branches,
    openMenu,
    rowCommand,
    allLine,
  };
}

/**
 * What tells a shelf's folder from another of the same name on it ("test" and "Travel › test"): the folders above
 * it, else its mailbox where the other is another mailbox's; nothing for a name the shelf holds once.
 */
function shelfHintOf(folder: FolderEntity, shelf: readonly FolderEntity[]): string | undefined {
  const leaf = folderLeafOf(folder.name);
  const twins = shelf.filter((f) => f !== folder && folderLeafOf(f.name) === leaf);
  if (twins.length === 0) return undefined;
  const parent = folderParentOf(folder.name);
  if (parent !== null) return parent.split("/").join(" › ");
  return twins.some((f) => f.mailboxId !== folder.mailboxId && f.name === folder.name)
    ? folder.mailbox
    : undefined;
}

/**
 * What a shelf row is said by. Two spellings of one leaf ("Café" composed, "Café" separate) are twins, so the
 * folders above them tell them apart; the mailbox follows only where a second mailbox holds the same path.
 */
function shelfLabelOf(
  folder: FolderEntity,
  name: string | undefined,
  shelf: readonly FolderEntity[],
  spoken: string,
): string | undefined {
  const leaf = displayNameKey(folderLeafOf(folder.name));
  const twins = shelf.filter((f) => f !== folder && displayNameKey(folderLeafOf(f.name)) === leaf);
  if (twins.length === 0) return name;
  const parent = folderParentOf(folder.name);
  const path = displayNameKey(folder.name);
  const mailbox =
    folder.mailbox.trim() !== "" &&
    twins.some((g) => g.mailboxId !== folder.mailboxId && displayNameKey(g.name) === path)
      ? folder.mailbox
      : undefined;
  return [name || spoken, parent === null ? undefined : parent.split("/").join(" › "), mailbox]
    .filter(Boolean)
    .join(", ");
}

export function FolderRail(props: FolderRailProps) {
  const { shelf, open, writable } = props;
  const {
    t,
    rail,
    whole,
    shown,
    setShown,
    all,
    find,
    setFind,
    menu,
    setMenu,
    edits,
    shelfed,
    canFind,
    query,
    groups,
    many,
    unread,
    said,
    dropOf,
    targetOf,
    goTo,
    pinned,
    target,
    branches,
    openMenu,
    rowCommand,
    allLine,
  } = useFolderRail(props);
  const { beginName, mayEdit, nameEdit, form } = edits;
  const nameForm = writable && nameEdit !== null ? form(nameEdit) : undefined;
  return (
    <>
      <FolderShelf
        label={t("rail.label")}
        expanded={shown}
        onToggle={() => setShown(!shown)}
        /* Every folder as its tree stands in the shelf's place: none is listed twice. */
        folders={shelfed.map((f) => {
          const command = rowCommand(f, true);
          const words = said(command.name, unread(f, false));
          return {
            id: shelfKeyOf(f),
            ...command,
            ...words,
            hint: shelfHintOf(f, shelfed),
            label: shelfLabelOf(f, words.label, shelfed, command.name),
            current: shelfKeyOf(f) === open,
            drop: dropOf(f),
            target: targetOf(f),
          };
        })}
        onOpen={goTo}
        onMenu={(key, at, opener) => openMenu(key, at, true, opener)}
        all={allLine}
      >
        {all ? (
          <FolderFold
            narrow={props.narrow}
            label={whole ? t("rail.label") : t("rail.all")}
            find={canFind ? { label: t("rail.find"), value: find, onChange: setFind } : undefined}
            none={query === "" ? undefined : t("rail.none")}
            groups={groups.map((g) => ({
              mailbox: many ? g.mailbox : undefined,
              add:
                mayEdit(g.mailboxId) && !query
                  ? {
                      label: rail("folderNew"),
                      onPress: () => beginName({ mailbox: g.mailboxId, parent: null, value: "" }),
                    }
                  : undefined,
              form: nameEdit?.mailbox === g.mailboxId ? nameForm : undefined,
              folders: g.rows.map((row) => {
                const key = shelfKeyOf(row.folder);
                const command = rowCommand(row.folder);
                const name = command.name;
                const isOpen = branches.has(key);
                const parent = query ? folderParentOf(row.folder.name) : null;
                const hint = parent?.split("/").join(" › ");
                const unreadWords = said(name, unread(row.folder, row.branch && !isOpen));
                return {
                  id: key,
                  ...command,
                  depth: row.depth,
                  ...unreadWords,
                  hint,
                  label: hint && unreadWords.label ? `${unreadWords.label}, ${hint}` : unreadWords.label,
                  current: key === open,
                  drop: dropOf(row.folder),
                  target: targetOf(row.folder),
                  branch: row.branch
                    ? { expanded: isOpen, label: t(isOpen ? "rail.collapse" : "rail.expand", { name }) }
                    : undefined,
                };
              }),
            }))}
            onOpen={goTo}
            onBranch={branches.toggle}
            onMenu={(key, at, opener) => openMenu(key, at, undefined, opener)}
          />
        ) : null}
        {props.children}
      </FolderShelf>
      <FolderRailPrompts
        menu={menu}
        target={target}
        pinned={pinned}
        shelf={shelf}
        t={t}
        rail={rail}
        dismiss={() => setMenu(null)}
        edits={edits}
        writable={writable}
        onOpen={goTo}
      />
    </>
  );
}
