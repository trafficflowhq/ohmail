import { useBinding } from "@ohmail/app-logic/keys";
import { Menu, MenuItem } from "@ohmail/ui/base";
import type { RefObject } from "react";
import type { ActionWords, OpenPanel } from "./panel-verbs.js";
import type { Verbs } from "./use-verbs.js";

/** Later ▴: Later, Park and Resurface, upward from the pill; a e b keep working without it. */
export function LaterMenu({
  open,
  anchor,
  close,
  words,
  verbs,
  setMenu,
}: {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  close: () => void;
  words: ActionWords;
  verbs: Verbs;
  setMenu: (menu: OpenPanel) => void;
}) {
  const later = useBinding("a");
  const aside = useBinding("e");
  const resurface = useBinding("b");
  const item = (binding: ReturnType<typeof useBinding>) =>
    binding ? { keyHint: binding.chord.toUpperCase(), shortcut: binding.chord } : {};
  return (
    <Menu
      open={open}
      onClose={close}
      anchor={anchor}
      label={words.later}
      up
      toolbarMenu
      initialFocusOnTouch
      anchored
      fit="beside"
      upFrom={anchor.current?.closest(".oh-actionpanel-bar") ?? undefined}
      avoidReport
    >
      <MenuItem
        disabled={verbs.pendingReplyCopy}
        icon="later"
        checked={verbs.filed === "reply_later"}
        {...item(later)}
        onPress={() => {
          close();
          verbs.act("later");
        }}
      >
        {words.later}
      </MenuItem>
      <MenuItem
        disabled={verbs.pendingReplyCopy}
        icon="parked"
        checked={verbs.filed === "set_aside"}
        {...item(aside)}
        onPress={() => {
          close();
          verbs.act("aside");
        }}
      >
        {words.aside}
      </MenuItem>
      <MenuItem
        icon="resurface"
        checked={verbs.filed === "bubbled_up"}
        opens="menu"
        {...item(resurface)}
        onPress={() => setMenu("resurface")}
      >
        {words.resurface}
      </MenuItem>
    </Menu>
  );
}
