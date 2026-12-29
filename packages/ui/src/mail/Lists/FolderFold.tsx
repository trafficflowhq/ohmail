import { Fragment, useId, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../../icons/Icon.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { useSaidOnArrival } from "../../base/said-on-arrival.js";
import { isComposingKey, preventRepeatedEnter } from "../../base/Overlays/composing-key.js";
import { folderFindEnter } from "../../base/row-open-key.js";
import { RailEntry } from "../Shell/RailEntry.js";
import "./folder-fold.css";
import { folderTargetOf, hintedName, type FolderTarget } from "./FolderShelf.js";

export interface FoldFolder {
  id: string;
  name: string;
  busy?: boolean;
  title?: string;
  after?: ReactNode;
  menu?: boolean;
  menuButton?: ReactNode;
  /**
   * What tells it from another folder of the same name, small after the name: the folder above it, else its
   * mailbox; for a hit of the find line, its way. Without a `label` it is said with the name, and with the count
   * the entry shows.
   */
  hint?: string;
  /** How deep it lies: 0 for a mailbox's own folders. */
  depth?: number;
  /** Its unread mail (a shut branch adds its children's), and its name with that count for a screen reader. */
  count?: string;
  label?: string;
  current?: boolean;
  /** A row is being dragged and this folder takes it; `over` while the pointer is on it. */
  drop?: "ready" | "over";
  /** It has folders in it: whether they stand, and the name of the control that opens and shuts them. */
  branch?: { expanded: boolean; label: string };
  /** What a dragged letter dropped on it is filed into. */
  target?: FolderTarget;
}

export interface FolderFoldProps {
  /** The tree's name: "All folders". */
  label: string;
  narrow?: boolean;
  /** The line that looks for a folder, once there are more than a few. */
  find?: { label: string; value: string; onChange?: (value: string) => void };
  /** Each mailbox's folders as they stand now, branches opened or shut, the best match first while a name is typed. */
  groups: readonly {
    mailbox?: string;
    form?: ReactNode;
    folders: readonly FoldFolder[];
    /** The last line of a mailbox: New folder. */
    add?: { label: string; onPress?: () => void };
  }[];
  /** What it says where no folder has the typed name. */
  none?: string;
  onOpen?: (id: string) => void;
  onBranch?: (id: string) => void;
  /** A folder's own menu was asked for (a right click, the menu key): which folder, and where the pointer is. */
  onMenu?: (id: string, at: { x: number; y: number }, opener: HTMLElement) => void;
}

/** The mailbox a folder belongs to, spoken with the entry; a kept title detail follows it. */
function mailboxStatus(
  mailbox: string | undefined,
  folder: FoldFolder,
): { mark: null; description: string } | undefined {
  if (!mailbox) return undefined;
  const keeps =
    folder.title &&
    folder.title !== folder.name &&
    folder.title !== folder.label &&
    folder.title !== folder.hint &&
    folder.title !== mailbox
      ? `, ${folder.title}`
      : "";
  return { mark: null, description: `${mailbox}${keeps}` };
}

/** The find line's keys: a chord and a composition's confirmation (keyCode 229) belong elsewhere; only a plain press opens. */
function foldKey(
  event: KeyboardEvent<HTMLInputElement>,
  first: FoldFolder | undefined,
  { find, onOpen }: Pick<FolderFoldProps, "find" | "onOpen">,
) {
  if (event.key === "Enter") {
    if (folderFindEnter(event) && first) onOpen?.(first.id);
  } else if (event.key === "Escape" && find?.value) {
    /* Esc empties the line first; with an empty line it is the rail's again. */
    if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
    event.preventDefault();
    event.stopPropagation();
    find.onChange?.("");
  }
}

/** All the folders the shelf does not show, opened and shut in place in the sidebar. */
export function FolderFold({ label, narrow, find, groups, none, onOpen, onBranch, onMenu }: FolderFoldProps) {
  const uid = useId();
  const found = groups.find((group) => group.folders.length > 0);
  const first = found?.folders[0];
  const held = useSaidOnArrival(Boolean(none && !first));
  const nameOf = (folder: FoldFolder) => folder.label ?? hintedName(folder) ?? folder.name;
  // The find line says what Enter would open: the folder's name and the mailbox it lies in.
  const words = useDescriptionWords(
    find && first && onOpen ? [nameOf(first), found?.mailbox].filter(Boolean).join(", ") : undefined,
  );
  return (
    <div className="oh-folderfold" data-narrow={narrow || undefined} role="tree" aria-label={label}>
      {find ? (
        <label className="oh-folderfold-find">
          <Icon name="search" size={16} />
          <input
            {...words.attrs}
            className="oh-control oh-folderfold-line"
            type="text"
            autoComplete="off"
            spellCheck={false}
            aria-label={find.label}
            placeholder={find.label}
            value={find.value}
            onChange={(event) => find.onChange?.(event.target.value)}
            onKeyDown={(event) => foldKey(event, first, { find, onOpen })}
          />
          {words.words}
        </label>
      ) : null}
      <div className="oh-folderfold-scroll">
        {groups.map((group, g) => (
          <div key={group.mailbox ?? g} className="oh-folderfold-group">
            {group.mailbox ? (
              <p className="oh-text oh-folderfold-mailbox" id={`${uid}-mailbox-${g}`}>
                {group.mailbox}
              </p>
            ) : null}
            {group.folders.map((folder) => (
              <Fragment key={folder.id}>
                <div
                  className="oh-folderfold-row"
                  role="treeitem"
                  aria-level={(folder.depth ?? 0) + 1}
                  aria-expanded={folder.branch ? folder.branch.expanded : undefined}
                  aria-label={nameOf(folder)}
                  {...folderTargetOf(folder.target)}
                  style={
                    folder.depth
                      ? ({ "--oh-folderfold-depth": Math.min(folder.depth, 5) } as CSSProperties)
                      : undefined
                  }
                >
                  {folder.branch ? (
                    <button
                      type="button"
                      className="oh-control oh-folderfold-branch"
                      aria-expanded={folder.branch.expanded}
                      aria-label={folder.branch.label}
                      aria-describedby={group.mailbox ? `${uid}-mailbox-${g}` : undefined}
                      onClick={() => onBranch?.(folder.id)}
                      onKeyDown={preventRepeatedEnter}
                    >
                      <Icon name="down" size={16} />
                    </button>
                  ) : null}
                  <RailEntry
                    kind="sub"
                    icon="folder"
                    count={folder.count}
                    hint={folder.hint}
                    status={mailboxStatus(group.mailbox, folder)}
                    label={folder.label ?? hintedName(folder)}
                    title={folder.title ?? folder.name}
                    busy={folder.busy}
                    current={folder.current}
                    drop={folder.drop}
                    onPress={() => onOpen?.(folder.id)}
                    onMenu={
                      onMenu && folder.menu !== false
                        ? (at, opener) => onMenu(folder.id, at, opener)
                        : undefined
                    }
                  >
                    {folder.name}
                  </RailEntry>
                  {folder.menuButton}
                </div>
                {folder.after}
              </Fragment>
            ))}
            {group.form ??
              (group.add ? (
                <RailEntry
                  kind="sub"
                  icon="plus"
                  quiet
                  status={group.mailbox ? { mark: null, description: group.mailbox } : undefined}
                  onPress={group.add.onPress}
                >
                  {group.add.label}
                </RailEntry>
              ) : null)}
          </div>
        ))}
        {none && !first ? (
          <p className="oh-text oh-folderfold-none" role="status">
            <span aria-hidden={held || undefined}>{none}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}
