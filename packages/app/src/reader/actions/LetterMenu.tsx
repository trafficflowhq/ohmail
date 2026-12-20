/**
 * ONE LETTER'S OWN MENU, at its head: answer this letter (not the conversation's newest), forward it, or mark it
 * unread. Answers open `write`'s reply where the shell handed one, else a draft for `write`; nothing is sent here. Mark unread goes through the room's seam.
 * Reply all stands only where its audience differs from Reply's, as on the panel; Mark unread only on a letter that
 * is read and is not the account's own.
 */
import { useEffect, useState, type MouseEvent } from "react";
import type { MenuTarget } from "../../frame/ContextMenu.js";
import type { EngineMessage } from "@ohmail/wire";
import {
  contextTrigger,
  keepsNativeMenuOnPress,
  Menu,
  MenuItem,
  MenuRule,
  noteContextPress,
  type Point,
} from "@ohmail/ui/base";
import { markSeenOver, mayMarkUnread } from "@ohmail/app-logic/reader";
import { useMessageWindow, useWindowHost } from "../../frame/windows.js";
import { useFrame } from "../../frame/commands.js";
import { useOwnAddresses, usePressWhereOn } from "../../frame/room.js";
import { useText } from "../../text/index.js";
import { draftFor, hasReplyAll, useAnswer } from "./use-verbs.js";

export function LetterMenu({
  message,
  anchor,
  returnFocus,
  onClose,
  markUnread,
}: {
  message: EngineMessage;
  anchor: Element | Point | null;
  returnFocus?: HTMLElement;
  onClose: () => void;
  markUnread?: (id: string) => void;
}) {
  const t = useText("reader");
  const tm = useText("message");
  const { commands } = useFrame();
  const press = usePressWhereOn();
  const windows = useMessageWindow(message.id);
  const answer = useAnswer();
  const replyAll = hasReplyAll(message, useOwnAddresses());
  const then = (run: () => void) => () => {
    onClose();
    run();
  };
  const answers = (how: "reply" | "reply_all" | "forward") =>
    then(() => {
      if (answer === null) commands.write(draftFor(how, message));
      else
        answer(message.id, how, "menu", returnFocus ?? (anchor instanceof HTMLElement ? anchor : undefined));
    });
  return (
    <Menu
      open={anchor !== null}
      onClose={onClose}
      anchor={anchor ?? undefined}
      returnFocus={returnFocus}
      kind={returnFocus ? "context" : undefined}
      label={t("head.menu")}
      right={!returnFocus}
    >
      {windows ? (
        <>
          <MenuItem
            icon="expand"
            keyHint={windows.keyHint}
            shortcut={windows.shortcut}
            onPress={then(windows.onPress)}
          >
            {windows.label}
          </MenuItem>
          <MenuRule />
        </>
      ) : null}
      <MenuItem icon="reply" onPress={answers("reply")}>
        {tm("menuReply")}
      </MenuItem>
      {replyAll ? (
        <MenuItem icon="replyall" onPress={answers("reply_all")}>
          {tm("menuReplyAll")}
        </MenuItem>
      ) : null}
      <MenuItem icon="forward" onPress={answers("forward")}>
        {tm("menuForward")}
      </MenuItem>
      {press !== null && mayMarkUnread(message) ? (
        <MenuItem
          icon="unread"
          onPress={then(() => {
            if (markUnread) markUnread(message.id);
            else void markSeenOver(press)([message.id], true);
          })}
        >
          {tm("menuMarkUnread")}
        </MenuItem>
      ) : null}
    </Menu>
  );
}

/** The reader's column accepts the same menu as an individual letter's head. */
export function useReaderWindow(message: EngineMessage | null) {
  const host = useWindowHost();
  const words = useText("message");
  const windowItem = useMessageWindow(message?.id);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const subject = message?.subject;
  useEffect(() => {
    if (host?.current?.kind === "reader" && subject !== undefined) {
      host.title(subject || words("noSubject"));
      return () => host.title("ohmail");
    }
  }, [host, subject, words]);
  return {
    onMouseDownCapture: windowItem ? noteContextPress : undefined,
    onContextMenu: windowItem
      ? (event: MouseEvent<HTMLDivElement>) => {
          const target = event.target;
          if (target instanceof Element && target.closest("a[href], img")) return;
          const keep = keepsNativeMenuOnPress(event);
          if (event.defaultPrevented || keep) return;
          contextTrigger((at) => setMenu({ at, anchor: event.currentTarget })).onContextMenu(event);
        }
      : undefined,
    menu:
      windowItem && message && menu ? (
        <LetterMenu
          message={message}
          anchor={menu.at}
          returnFocus={menu.anchor}
          onClose={() => setMenu(null)}
        />
      ) : null,
  };
}
