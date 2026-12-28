import { Fragment } from "react";
import { Menu, MenuItem, MenuRule, type IconName, type Point } from "@ohmail/ui/base";
import { useText } from "../text/index.js";

export interface ListMenuItem {
  readonly label: string;
  readonly spoken?: string;
  readonly icon?: IconName;
  /** A note at the right: how many. */
  readonly note?: string;
  readonly description?: string;
  readonly keyHint?: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  /** A rule stands above it: a group of its own (a tag's verbs under the pull). */
  readonly apart?: boolean;
  readonly onPress: () => void;
}

export interface MenuTarget {
  at: Point | Element;
  anchor: HTMLElement;
}

export type ContextItem = ListMenuItem & { keepOpen?: boolean; actionId?: string };

export function MailRowMenu({
  target,
  items,
  onClose,
  label,
  portal,
}: {
  target: MenuTarget;
  items: readonly ContextItem[];
  onClose: () => void;
  label?: string;
  portal?: boolean;
}) {
  const t = useText("ohbox");
  return (
    <Menu
      open
      portal={portal}
      onClose={onClose}
      anchor={target.at}
      returnFocus={target.anchor}
      /* The opener is the place: a keyboard invocation, so the arrows walk the menu. */
      initialFocusOnTouch={target.at === target.anchor}
      kind="context"
      label={label ?? t("row.menu")}
    >
      {items.map(({ apart, keepOpen, actionId, onPress, spoken, label, ...item }, index) => (
        <Fragment key={actionId ?? index}>
          {index > 0 && apart ? <MenuRule /> : null}
          <MenuItem
            {...item}
            label={spoken}
            onPress={() => {
              if (!keepOpen) onClose();
              onPress();
            }}
          >
            {label}
          </MenuItem>
        </Fragment>
      ))}
    </Menu>
  );
}
