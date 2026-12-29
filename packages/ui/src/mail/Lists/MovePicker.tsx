import type { KeyboardEvent } from "react";
import { Menu, MenuItem, MenuNote, MenuRule, type MenuProps } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import { folderFindEnter } from "../../base/row-open-key.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import "./move-picker.css";

export interface MovePickerProps {
  open: boolean;
  onClose: () => void;
  anchor?: MenuProps["anchor"];
  avoidReport?: MenuProps["avoidReport"];
  /** Opened by key: the first place takes the keys even where a finger would leave them. */
  initialFocusOnTouch?: MenuProps["initialFocusOnTouch"];
  /** Open upwards; end at the anchor's right edge. As the menu takes them. */
  up?: boolean;
  right?: boolean;
  /** The menu's name, and the title over its list. */
  label: string;
  title: string;
  /** The app's own places, first. */
  places: readonly { id: string; label: string }[];
  /** The line that looks for a folder, once there are more folders than the menu lists. */
  find?: {
    label: string;
    placeholder?: string;
    value: string;
    onChange?: (value: string) => void;
    none?: string;
  };
  /** The mailbox whose folders these are, where it has to be said. */
  mailbox?: string;
  /**
   * The folders offered: the name, and the way to it where two could be meant. The best match first. One that is
   * `disabled` cannot take mail now (it is being renamed or moved): it is listed, said so, and takes no press.
   */
  folders: readonly { id: string; name: string; path?: string; disabled?: boolean }[];
  /** A place or a folder was taken. */
  onMove?: (id: string) => void;
}

/** The button's name is the full path only where the path already says the leaf (equal, or after a slash); otherwise the leaf and the way stand as they show. */
function pathLabel(folder: { name: string; path?: string }): string | undefined {
  if (folder.path === undefined) return undefined;
  return folder.path === folder.name || folder.path.endsWith(`/${folder.name}`) ? folder.path : undefined;
}

/** The folder half of a Move menu: a line to find a folder, the mailbox where it has to be said, the folders. */
export function MovePickerFolders({
  find,
  mailbox,
  folders,
  onMove,
}: Pick<MovePickerProps, "find" | "mailbox" | "folders" | "onMove">) {
  /* The folder Enter will take: the first that can take mail now, and the one the description names. */
  const first = find && onMove ? folders.find((folder) => !folder.disabled) : undefined;
  const words = useDescriptionWords(
    first === undefined
      ? undefined
      : (pathLabel(first) ?? [first.name, first.path].filter(Boolean).join(" ")),
  );
  const enter = (event: KeyboardEvent<HTMLInputElement>) => {
    // Only one unmodified press moves: a repeat, a chord and a composing key must not take a folder.
    if (!folderFindEnter(event)) return;
    if (first) onMove?.(first.id);
  };
  return (
    <>
      {find ? (
        <label className="oh-movepicker-find">
          <input
            className="oh-control oh-movepicker-line"
            type="text"
            autoComplete="off"
            spellCheck={false}
            aria-label={find.label}
            placeholder={find.placeholder}
            value={find.value}
            onChange={(event) => find.onChange?.(event.target.value)}
            onKeyDown={enter}
            {...words.attrs}
          />
          {words.words}
        </label>
      ) : null}
      {mailbox ? <p className="oh-text oh-movepicker-mailbox">{mailbox}</p> : null}
      <div className="oh-movepicker-folders">
        {folders.map((folder) => (
          <button
            key={folder.id}
            type="button"
            className="oh-control oh-menu-item oh-movepicker-folder"
            role="menuitem"
            aria-label={pathLabel(folder)}
            disabled={folder.disabled}
            onClick={() => onMove?.(folder.id)}
          >
            <Icon name="folder" size={18} />
            <span className="oh-movepicker-name">{folder.name}</span>
            {folder.path ? <small className="oh-movepicker-path">{folder.path}</small> : null}
          </button>
        ))}
      </div>
      {/* A standing region so the note is announced when the filter runs out of folders. */}
      {find?.none ? (
        <div role="status">{!folders.length ? <MenuNote>{find.none}</MenuNote> : null}</div>
      ) : null}
    </>
  );
}

/** The Move menu once a person has folders: the app's places first, then the folders of the letter's own mailbox. */
export function MovePicker(props: MovePickerProps) {
  const { open, onClose, anchor, label, title, places, find, mailbox, folders, onMove } = props;
  // A plain Tab steps onto the find line instead of closing; every other key stays with the menu.
  const findKey = (event: KeyboardEvent<HTMLDivElement>): boolean => {
    if (
      event.key !== "Tab" ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.defaultPrevented
    )
      return false;
    const line = event.currentTarget.querySelector<HTMLInputElement>("input.oh-movepicker-line");
    if (!line || event.target === line) return false;
    event.preventDefault();
    line.focus();
    return true;
  };
  return (
    <Menu
      open={open}
      onClose={onClose}
      anchor={anchor}
      avoidReport={props.avoidReport}
      initialFocusOnTouch={props.initialFocusOnTouch}
      up={props.up}
      right={props.right}
      label={label}
      title={title}
      onKey={find ? findKey : undefined}
    >
      {places.map((place) => (
        <MenuItem key={place.id} onPress={() => onMove?.(place.id)}>
          {place.label}
        </MenuItem>
      ))}
      {find || folders.length ? <MenuRule /> : null}
      <MovePickerFolders find={find} mailbox={mailbox} folders={folders} onMove={onMove} />
    </Menu>
  );
}
