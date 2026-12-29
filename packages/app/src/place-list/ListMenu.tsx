/**
 * A LIST PLACE'S MENU: the list's own verbs behind one quiet button at the head's end, as every place's head has it,
 * the same items in the same order in every list: Pull new mail where the frame holds one (the rail's one pull, as the
 * host hands it); Mark all read where the list shows unread mail; the place's own verbs (Rename and Delete on a tag);
 * Keyboard shortcuts last, on a window. With nothing to offer, no button stands.
 */
import { useRef, type ReactNode, type RefObject } from "react";
import { Button, guardRepeatPress, Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import type { ListMenuItem } from "../frame/ContextMenu.js";
import { useShortcutsMenu } from "../keys/ShortcutsMenuItem.js";
import { useLocale, useText } from "../text/index.js";
import { useLastMailCheckLabel, useListPull } from "./list-pull.js";
import { useMarkAllRead } from "./mark-all-read.js";
import { useMenuPress } from "./use-menu-press.js";

export type { ListMenuItem } from "../frame/ContextMenu.js";

export function ListMenu({
  label,
  items = [],
  mail = false,
  unread,
  anchorRef,
  size,
}: {
  label: string;
  size?: "s";
  items?: readonly ListMenuItem[];
  /** Use the mail ground's pull in registered places that offer it. */
  mail?: boolean;
  /** The list shows unread mail: these are its unread letters, and Mark all read turns them read. */
  unread?: readonly string[];
  /** The button, handed out: a question one of its verbs asks stands where the menu stood. */
  anchorRef?: RefObject<HTMLButtonElement | null>;
}) {
  const pull = useListPull(mail);
  const { open, keyboard, close, toggle } = useMenuPress();
  const checked = useLastMailCheckLabel(open && pull !== null);
  const own = useRef<HTMLButtonElement>(null);
  const anchor = anchorRef ?? own;
  const markAll = useMarkAllItem(unread);
  const shortcuts = useShortcutsMenu(close);
  const all: ListMenuItem[] = [
    ...(pull
      ? [
          {
            label: pull.label,
            icon: "pull" as const,
            disabled: pull.busy,
            onPress: pull.onPress,
          },
        ]
      : []),
    ...(markAll ? [markAll] : []),
    ...items,
  ];
  // Nothing stands: the menu is gone, so it must not come back open.
  if (all.length === 0 && !shortcuts.item) {
    if (open) close();
    return null;
  }
  return (
    <>
      <Button
        ref={anchor}
        kind="quiet"
        size={size}
        icon="more"
        label={label}
        opens="menu"
        expanded={open}
        onPress={toggle}
      />
      <Menu
        open={open}
        onClose={close}
        anchor={anchor}
        anchored={mail}
        right
        initialFocusOnTouch={keyboard}
        label={label}
        title={checked}
        onKey={shortcuts.onKey}
      >
        {all.map((item, index) => (
          <MenuGroup key={index} rule={index > 0 && item.apart === true}>
            <MenuItem
              label={item.spoken}
              icon={item.icon}
              note={item.note}
              keyHint={item.keyHint}
              shortcut={item.shortcut}
              disabled={item.disabled}
              onPress={(event) => {
                if ((pull && index === 0) || item === markAll) guardRepeatPress(event);
                close();
                item.onPress();
              }}
            >
              {item.label}
            </MenuItem>
          </MenuGroup>
        ))}
        {shortcuts.item}
      </Menu>
    </>
  );
}

/** Mark all read, for a list that shows unread mail: its count beside it, and nothing to do at none. */
function useMarkAllItem(unread: readonly string[] | undefined): ListMenuItem | null {
  const markAll = useMarkAllRead();
  const t = useText("markAll");
  const locale = useLocale();
  if (unread === undefined || markAll === null) return null;
  return {
    label: t("label"),
    icon: "read",
    note: unread.length > 0 ? unread.length.toLocaleString(locale) : undefined,
    disabled: unread.length === 0,
    onPress: () => markAll(unread),
  };
}

function MenuGroup({ rule, children }: { rule: boolean; children: ReactNode }) {
  return (
    <>
      {rule ? <MenuRule /> : null}
      {children}
    </>
  );
}
