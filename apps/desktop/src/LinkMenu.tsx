/**
 * A LINK'S OR A PICTURE'S OWN MENU in the desktop window, where the engine's menu stays shut (`engine-menu.ts`):
 * Copy link address and Open link on a link, Copy image address on a picture with a web address. Open link clicks the
 * link, so it goes where a click goes, through the same checks (`open-external.ts`, the shell's link gate). Over a
 * letter's own frame that no surface of the page answered for, Copy (with text selected) and Select all for the letter.
 */
import { useEffect, useRef, useState } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { useWindowReport } from "@ohmail/app/frame";
import { browserClipboard, copyOnce } from "@ohmail/app/host/browser";
import { copyLetterSelection, letterHoldsSelection, selectWholeLetter } from "@ohmail/app/reader";
import { DOOR_COPY } from "./door-copy.js";
import { onLinkMenu, type LinkMenuAsk } from "./engine-menu.js";

export function LinkMenu() {
  const [menu, setMenu] = useState<LinkMenuAsk | null>(null);
  const report = useWindowReport();
  const holder = useRef<{ text: string } | null>(null);
  useEffect(() => onLinkMenu(setMenu), []);
  if (menu === null) return null;
  const close = () => setMenu(null);
  const copy = (text: string): void => {
    copyOnce(holder, text, browserClipboard(window), (ok) => {
      if (!ok) report?.(DOOR_COPY.linkAddressNotCopied);
    });
  };
  const then = (run: () => void) => () => {
    close();
    run();
  };
  const { link, image, letter } = menu;
  const label = letter ? DOOR_COPY.letterMenu : link ? DOOR_COPY.linkMenu : DOOR_COPY.linkMenuImage;
  return (
    <Menu open anchor={menu.at} onClose={close} kind="context" label={label}>
      {link ? (
        <>
          <MenuItem icon="copy" onPress={then(() => copy(link.address))}>
            {DOOR_COPY.linkMenuCopy}
          </MenuItem>
          <MenuItem icon="link" onPress={then(() => link.anchor.click())}>
            {DOOR_COPY.linkMenuOpen}
          </MenuItem>
        </>
      ) : null}
      {image ? (
        <MenuItem icon="image" onPress={then(() => copy(image))}>
          {DOOR_COPY.linkMenuImage}
        </MenuItem>
      ) : null}
      {letter ? (
        <>
          {letterHoldsSelection(letter) ? (
            <MenuItem
              icon="copy"
              onPress={then(() => {
                // A letter copy that took stands in for a pending link write: its late refusal stays quiet.
                if (copyLetterSelection(letter)) holder.current = null;
              })}
            >
              {DOOR_COPY.letterMenuCopy}
            </MenuItem>
          ) : null}
          <MenuItem icon="pick" onPress={then(() => selectWholeLetter(letter))}>
            {DOOR_COPY.letterMenuSelectAll}
          </MenuItem>
        </>
      ) : null}
    </Menu>
  );
}
