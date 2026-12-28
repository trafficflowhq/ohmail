/**
 * ONE LETTER'S OWN MENU, at its head: answer this letter (not the conversation's newest), forward it, or mark it
 * unread. Answers open `write`'s reply where the shell handed one, else a draft for `write`; nothing is sent here. Mark unread goes through the room's seam.
 * Reply all stands only where its audience differs from Reply's, as on the panel; Mark unread only on a letter that
 * is read and is not the account's own. Opened over a letter's own frame (the desktop asks for it where the engine's
 * menu would have opened, `engine-menu.ts`), it also copies the letter's selected text and selects the whole letter.
 */
import { useEffect, type MouseEvent } from "react";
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
import { drawsNoWords, markSeenOver, mayMarkUnread, useMirror } from "@ohmail/app-logic/reader";
import {
  copyLetterSelection,
  LETTER_FRAME,
  letterHoldsSelection,
  selectWholeLetter,
} from "@ohmail/letter-body/letter-focus";
import { useMessageWindow, useWindowHost } from "../../frame/windows.js";
import { useWindowMenu } from "../../frame/use-window-menu.js";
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
  letter,
}: {
  message: EngineMessage;
  anchor: Element | Point | null;
  returnFocus?: HTMLElement;
  onClose: () => void;
  markUnread?: (id: string) => void;
  /** The letter's own frame the menu was opened over: Copy and Select all act on its text. */
  letter?: HTMLIFrameElement | null;
}) {
  const t = useText("reader");
  const tm = useText("message");
  const { commands } = useFrame();
  const press = usePressWhereOn();
  const windows = useMessageWindow(message.id);
  const answer = useAnswer();
  const ownAddresses = useOwnAddresses();
  const mirror = useMirror().mirror;
  const replyAll = hasReplyAll(message, ownAddresses, mirror);
  const then = (run: () => void) => () => {
    onClose();
    run();
  };
  const answers = (how: "reply" | "reply_all" | "forward") =>
    then(() => {
      if (answer === null) commands.write(draftFor(how, message, ownAddresses, mirror));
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
      {letter ? (
        <>
          {letterHoldsSelection(letter) ? (
            <MenuItem icon="copy" onPress={then(() => void copyLetterSelection(letter))}>
              {tm("menuCopy")}
            </MenuItem>
          ) : null}
          <MenuItem icon="pick" onPress={then(() => selectWholeLetter(letter))}>
            {tm("menuSelectAll")}
          </MenuItem>
          <MenuRule />
        </>
      ) : null}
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
  const words = useText("compose");
  const windowItem = useMessageWindow(message?.id);
  const [menu, setMenu] = useWindowMenu<MenuTarget & { letter: HTMLIFrameElement | null }>(
    Boolean(windowItem && message),
  );
  const subject = message?.subject;
  useEffect(() => {
    if (host?.current?.kind === "reader" && subject !== undefined) {
      host.title(drawsNoWords(subject) ? words("noSubject") : subject);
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
          const letter = target instanceof HTMLIFrameElement && target.matches(LETTER_FRAME) ? target : null;
          contextTrigger((at) => setMenu({ at, anchor: event.currentTarget, letter })).onContextMenu(event);
        }
      : undefined,
    menu:
      windowItem && message && menu ? (
        <LetterMenu
          message={message}
          anchor={menu.at}
          returnFocus={menu.anchor}
          onClose={() => setMenu(null)}
          letter={menu.letter}
        />
      ) : null,
  };
}
