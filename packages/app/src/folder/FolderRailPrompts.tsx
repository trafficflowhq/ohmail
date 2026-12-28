import { folderCommandWord } from "./command-words.js";
import { shelfKeyOf } from "@ohmail/app-logic/folder";
import type { FolderAct, FolderEntity } from "@ohmail/wire";
import { folderCommands } from "@ohmail/app-logic/folder";
import { folderLeafOf, folderParentOf } from "@ohmail/app-logic/lists/folders";
import { Button, cssRect, Dialog, Menu, MenuItem, MenuRule, RefusalLine } from "@ohmail/ui/base";
import { RailField } from "@ohmail/ui/mail";
import type { FolderSummaryWire } from "../host/index.js";
import { useText, type Text } from "../text/index.js";
import type { FolderRailShelf, FolderRailEdits, NameEdit } from "./FolderRail.js";

export interface FolderCommands {
  readonly mailboxes: readonly { id: string; label: string }[];
  readonly summary: FolderSummaryWire;
  readonly run: (act: FolderAct, target?: FolderEntity) => void;
}

export interface FolderMenu {
  key: string;
  at: { x: number; y: number };
  fromShelf?: true;
  opener?: HTMLElement;
}

/** The name a folder menu goes by: the folder's whole path, and its mailbox so identical paths stand apart. */
function folderMenuName(t: Text, folder: FolderEntity | undefined): string {
  if (folder === undefined) return t("rail.menu", { name: "" });
  return t("rail.menu", { name: folder.mailbox ? `${folder.name}, ${folder.mailbox}` : folder.name });
}

interface FolderRailPromptsProps {
  menu: FolderMenu | null;
  target: FolderEntity | undefined;
  pinned: boolean;
  shelf: FolderRailShelf;
  t: Text;
  rail: Text;
  dismiss: () => void;
  edits: FolderRailEdits;
  writable?: FolderCommands;
  onOpen: (key: string) => void;
}

export function FolderRailPrompts({
  menu,
  target,
  pinned,
  shelf,
  t,
  rail,
  dismiss,
  edits,
  writable,
  onOpen,
}: FolderRailPromptsProps) {
  const open = useText("ohbox")("row.open");
  const { mayEdit, beginName, askDelete, closeAsk, asking, isCurrent } = edits;
  return (
    <>
      <Menu
        open={menu !== null}
        onClose={() => dismiss()}
        anchor={menu?.at}
        returnFocus={menu?.opener}
        kind="context"
        label={menu === null ? "" : folderMenuName(t, target)}
      >
        {menu && target ? (
          <>
            <MenuItem
              icon="folder"
              onPress={() => {
                dismiss();
                onOpen(menu.key);
              }}
            >
              {open}
            </MenuItem>
            <MenuRule />
          </>
        ) : null}
        <MenuItem
          icon="pin"
          onPress={() => {
            if (menu === null) return;
            dismiss();
            if (pinned) shelf.unpin(menu.key);
            else shelf.pin(menu.key);
          }}
        >
          {pinned ? t("rail.unpin") : t("rail.pin")}
        </MenuItem>
        {target && mayEdit(target.mailboxId) && target.op === undefined ? (
          <>
            <MenuItem
              icon="plus"
              onPress={() =>
                beginName({
                  mailbox: target.mailboxId,
                  parent: target.name,
                  value: "",
                })
              }
            >
              {rail("folderNewSub")}
            </MenuItem>
            <MenuItem
              icon="write"
              onPress={() =>
                beginName({
                  mailbox: target.mailboxId,
                  parent: folderParentOf(target.name),
                  folder: target,
                  value: folderLeafOf(target.name),
                })
              }
            >
              {rail("folderRename")}
            </MenuItem>
            <MenuItem icon="trash" onPress={() => askDelete(target)}>
              {rail("folderDelete")}
            </MenuItem>
          </>
        ) : null}
      </Menu>
      {asking !== null && writable && mayEdit(asking.folder.mailboxId) ? (
        <Dialog
          open
          alert
          keysOn="cancel"
          announceLine
          title={rail("folderDeleteGo")}
          line={
            asking.counts === undefined
              ? rail("folderDeleteCounting")
              : asking.counts === null
                ? rail("folderDeleteConfirmUncounted")
                : rail("folderDeleteConfirm", asking.counts)
          }
          onClose={closeAsk}
          cancel={{ label: rail("folderDeleteCancel") }}
          confirm={{
            label: rail("folderDeleteGo"),
            disabled: asking.counts === undefined,
            onPress: () => {
              if (asking.counts === undefined || !isCurrent(asking)) return;
              closeAsk();
              writable.run(folderCommands.remove(asking.folder.id), asking.folder);
            },
          }}
        />
      ) : null}
    </>
  );
}

/** The rail's line a folder's name is typed into: where New folder stood, with the folder's sign before it. */
export function folderNameForm({
  edit,
  rail,
  problem,
  commit,
  close,
}: {
  edit: NameEdit;
  rail: Text;
  problem: (name: string) => string | undefined;
  commit: (name: string) => void;
  close: () => void;
}) {
  const words = rail(edit.folder ? "folderRenamePlaceholder" : "folderNamePlaceholder");
  return (
    <RailField
      key={edit.folder?.id ?? `${edit.mailbox}|${edit.parent ?? ""}`}
      label={words}
      placeholder={words}
      icon="folder"
      value={edit.value}
      problem={problem}
      onCommit={commit}
      onCancel={close}
    />
  );
}

export function folderRowCommands({
  tapMenus,
  menu,
  t,
  rail,
  writable,
  mayEdit,
  openMenu,
}: {
  tapMenus?: boolean;
  menu: FolderMenu | null;
  t: Text;
  rail: Text;
  writable?: FolderCommands;
  mayEdit: (id: string) => boolean;
  openMenu: (key: string, at: FolderMenu["at"], fromShelf?: true, opener?: HTMLElement) => void;
}) {
  return (folder: FolderEntity, fromShelf?: true) => {
    const busy = folder.op !== undefined && folder.op.error === undefined;
    const word = folderCommandWord(rail, folder);
    const key = shelfKeyOf(folder);
    return {
      busy,
      title: word ?? folder.name,
      name: folderLeafOf(busy && folder.op?.kind === "rename" ? (folder.op.to ?? folder.name) : folder.name),
      menu: !busy,
      menuButton:
        tapMenus && !busy ? (
          <Button
            kind="quiet"
            size="s"
            icon="more"
            opens="menu"
            label={folderMenuName(t, folder)}
            tip={t("rail.menu", { name: folderLeafOf(folder.name) })}
            expanded={menu?.key === key && menu.fromShelf === fromShelf}
            onPress={({ currentTarget }) => {
              const { right, bottom } = cssRect(currentTarget);
              openMenu(key, { x: right, y: bottom }, fromShelf, currentTarget);
            }}
          />
        ) : undefined,
      after:
        word !== undefined && folder.op?.error !== undefined && writable && mayEdit(folder.mailboxId) ? (
          <RefusalLine
            way={{
              label: rail("folderDismiss"),
              onPress: () => writable.run(folderCommands.dismiss(folder.id), folder),
            }}
          >
            {word}
          </RefusalLine>
        ) : undefined,
    };
  };
}
