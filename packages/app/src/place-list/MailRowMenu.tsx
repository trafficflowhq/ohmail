import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import { Fragment, useContext, useState } from "react";
import type { EngineMessage, TagEntity } from "@ohmail/wire";
import { cssPoint } from "@ohmail/app-logic/geometry";
import { useRowHold } from "@ohmail/app-logic/lists/row-hold";
import type { ListVerbs } from "@ohmail/app-logic/place-list";
import type { MessageAction, MoveSubject, MoveTarget } from "@ohmail/app-logic/press/actions";
import {
  CONVERSATION_ROW_MOVE,
  awaitsReplyCopy,
  conversationRowReads,
  moveTargetsOf,
  readIsItsRelease,
} from "@ohmail/app-logic/reader";
import { Dialog, type IconName } from "@ohmail/ui/base";
import { MovePicker, Row, type RowProps } from "@ohmail/ui/mail";
import { useMessageWindow } from "../frame/windows.js";
import { FrameContext } from "../frame/commands.js";
import { MailRowMenu, type ContextItem, type MenuTarget } from "../frame/ContextMenu.js";
import { useTagsPreference } from "../tags/preference.js";
import { TagPicker } from "../tags/TagPicker.js";
import { useOwnAddresses } from "../frame/room.js";
import { hasReplyAll } from "../reader/actions/use-verbs.js";
import { useText } from "../text/index.js";
import { movePickerFolders, useFolderMovePicker } from "../folder/move-into.js";
import type { ListMenuItem } from "./ListMenu.js";

export { MailRowMenu, type MenuTarget } from "../frame/ContextMenu.js";

const LETTER_ACTIONS = [
  ["open", "row.open", "mail", 0],
  ["reply", "actionReply", "reply", 1],
  ["replyAll", "actionReplyAll", "replyall", 1],
  ["forward", "row.forward", "forward", 1],
  ["later", "actionLater", "later", 2],
  ["park", "actionSetAside", "parked", 2],
  ["resurface", "actionResurface", "resurface", 2],
  ["tag", "actionTag", "tags", 3],
  ["screen", "action", "screener", 3],
  ["move", "actionMove", "move", 3],
  ["done", "actionDone", "check", 4],
  ["read", "verb.markRead", "read", 4],
  ["unread", "actionMarkUnread", "unread", 4],
  ["select", "row.select", "pick", 4],
  ["deselect", "row.deselect", "pick", 4],
  ["delete", "actionDelete", "trash", 5],
] as const satisfies readonly [string, string, IconName, number][];

type LetterAction = (typeof LETTER_ACTIONS)[number][0];
type LetterMenuActions = Partial<
  Record<LetterAction, (() => void) | Pick<ContextItem, "onPress" | "keepOpen">>
>;

/** A shared order and wording, with only the actions the place handed. */
export function useMailRowItems(
  actions: LetterMenuActions,
  selectedIds: readonly string[],
  extras: readonly ContextItem[] = [],
  windowItem?: ContextItem,
) {
  const t = useText("ohbox");
  const screening = useText("screening");
  const reader = useText("reader");
  const engine = useContext(FrameContext)?.api.host.engine;
  const pendingReplyCopy = selectedIds.some((id) => awaitsReplyCopy(engine?.store, id));
  let group = 0;
  const items: ContextItem[] = windowItem ? [windowItem] : [];
  for (const [id, word, icon, nextGroup] of LETTER_ACTIONS) {
    const action = actions[id];
    if (action) {
      items.push({
        actionId: id,
        label: (id === "screen" ? screening : id === "read" ? reader : t)(word),
        icon,
        apart: nextGroup !== group || (items.length === 1 && Boolean(windowItem)),
        ...(typeof action === "function" ? { onPress: action } : action),
        ...(pendingReplyCopy && (id === "later" || id === "park")
          ? {
              disabled: true,
              description: reader("replyCopyWaiting"),
              note: reader("replyCopySending"),
            }
          : {}),
      });
      group = nextGroup;
    }
    if (id === "open") items.push(...extras);
  }
  return items;
}

interface RowMenuActions {
  message: EngineMessage;
  filingIds?: readonly string[];
  verbs?: ListVerbs;
  done?: () => void;
  markUnread?: () => void;
  screen?: (anchor: HTMLElement) => void;
  folderMove?: boolean;
  /** The row stands for its conversation (Search): its verbs follow the Ohbox row's rule (`conversationRowReads`). */
  conversation?: boolean;
}

/**
 * A long press under a finger ticks the row, its picture included, once: what is done to one letter stands in the
 * letter itself. A row that cannot be ticked opens its menu, as a right click does.
 */
export function useRowMenuHold(onMenu: RowProps["onMenu"], selection?: RowProps["selection"]) {
  return useRowHold((event) => {
    const target = event.target as Element;
    const own = target.closest("button, a, input, textarea, select, [data-press]");
    if (own && !(selection && own.matches(".oh-selection-circle"))) return;
    if (selection) return () => selection.onPress(false);
    if (!onMenu) return;
    const row = event.currentTarget as HTMLDivElement;
    const at = cssPoint(event);
    return () => {
      if (row.isConnected) onMenu(at, row);
    };
  }, true);
}

/** The callbacks belong to the place. This component adds a door to them on its row. */
export function MailRow({
  actions,
  menuItems,
  ...props
}: RowProps & {
  actions?: RowMenuActions;
  menuItems?: (target: MenuTarget) => readonly ListMenuItem[];
}) {
  const [target, setTarget] = useState<MenuTarget | null>(null);
  const screening = useText("screening");
  const hasMenu = Boolean(props.onOpen || menuItems || actions);
  const messageId = actions?.message.id ?? props.messageId;
  const windows = useMessageWindow(messageId);
  const onMenu: RowProps["onMenu"] =
    props.onMenu ??
    (hasMenu
      ? (at, row) =>
          setTarget({ at, anchor: row.querySelector<HTMLElement>(".oh-row-open, .oh-row[tabindex]") ?? row })
      : undefined);
  const hold = useRowMenuHold(onMenu, props.selection);
  return (
    <>
      <Row
        {...props}
        selection={
          props.selection && props.listing
            ? { ...props.selection, description: props.listing.name }
            : props.selection
        }
        messageId={messageId}
        onDoubleOpen={windows?.onPress}
        onMenu={onMenu}
        menuHint={actions?.screen ? screening("rowMenuHint") : props.menuHint}
        hold={onMenu || props.selection ? hold : undefined}
      />
      {target?.anchor.isConnected ? (
        <LetterRowMenu
          target={target}
          actions={actions}
          items={menuItems?.(target) ?? []}
          windowItem={windows ? { ...windows, icon: "expand" } : undefined}
          open={props.onOpen}
          picked={props.picked}
          pick={props.selection}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  );
}

export function LetterRowMenu({
  target,
  actions,
  items,
  windowItem,
  open,
  picked,
  pick,
  onClose,
}: {
  target: MenuTarget;
  actions?: RowMenuActions;
  items: readonly ContextItem[];
  windowItem?: ContextItem;
  open?: () => void;
  picked?: boolean;
  pick?: RowProps["selection"];
  onClose: () => void;
}) {
  const { enabled: tagsEnabled } = useTagsPreference();
  const own = useOwnAddresses();
  const host = useContext(FrameContext)?.api.host;
  const trashAcknowledged = useScreenerAcknowledgements().has("moveToTrash");
  const [ask, setAsk] = useState<"tag" | "move" | "delete" | null>(null);
  const { message, verbs, markUnread, screen, folderMove, conversation } = actions ?? {};
  const act = (action: MessageAction) => () => {
    if (message) verbs?.onMessageAction(action, message);
  };
  const rowReader = host?.engine.verbRead();
  const read =
    verbs && message
      ? () => {
          verbs.bulkVerbs.run(
            "read",
            conversation && rowReader ? conversationRowReads(rowReader, message) : [message.id],
          );
        }
      : undefined;
  const unread =
    markUnread ??
    (verbs && message
      ? () => {
          verbs.bulkVerbs.run("unread", [message.id]);
        }
      : undefined);
  const readState = message?.unread ? read : unread;
  const moves = verbs && message && !folderMove ? moveTargetsOf(message) : [];
  const readCurrent = () => host?.engine.verbRead();
  const canDelete = verbs && message && readCurrent()?.get<EngineMessage>("message", message.id) != null;
  const rowItems = useMailRowItems(
    {
      open,
      done: actions?.done,
      ...(verbs && message
        ? {
            reply: act("reply"),
            replyAll: hasReplyAll(message, own, host?.engine.read() ?? null) ? act("reply_all") : undefined,
            forward: act("forward"),
            later: act("later"),
            park: act("aside"),
            resurface: act("resurface"),
            tag: tagsEnabled ? { onPress: () => setAsk("tag"), keepOpen: true } : undefined,
          }
        : {}),
      screen: screen ? () => screen(target.anchor) : undefined,
      move: moves.length ? { onPress: () => setAsk("move"), keepOpen: true } : undefined,
      ...(readState && message && !readIsItsRelease(message)
        ? { [message.unread ? "read" : "unread"]: readState }
        : {}),
      ...(pick ? { [picked ? "deselect" : "select"]: () => pick.onPress(false) } : {}),
      delete: canDelete
        ? trashAcknowledged
          ? () => verbs?.onMessageAction("delete", message!, conversation ? CONVERSATION_ROW_MOVE : undefined)
          : { onPress: () => setAsk("delete"), keepOpen: true }
        : undefined,
    },
    actions?.filingIds ?? (message ? [message.id] : []),
    items,
    windowItem,
  );
  if (ask && (ask !== "tag" || tagsEnabled) && verbs && message) {
    return (
      <LetterRowAsk
        ask={ask}
        target={target}
        verbs={verbs}
        message={message}
        moves={moves}
        onClose={onClose}
        subject={conversation ? CONVERSATION_ROW_MOVE : undefined}
      />
    );
  }
  return <MailRowMenu target={target} onClose={onClose} items={rowItems} />;
}

function LetterRowAsk({
  ask,
  target,
  verbs,
  message,
  moves,
  onClose,
  subject,
}: {
  ask: "tag" | "move" | "delete";
  target: MenuTarget;
  verbs: ListVerbs;
  message: EngineMessage;
  moves: readonly MoveTarget[];
  onClose: () => void;
  /** What the move and the delete act on; absent, the verbs' own default. */
  subject?: MoveSubject;
}) {
  const t = useText("ohbox");
  const reader = useText("reader");
  const { remember } = useScreenerAcknowledgements();
  const place = useText("place");
  const host = useContext(FrameContext)?.api.host;
  const folders = useFolderMovePicker([message.id], onClose);
  const run = (action: MessageAction) => {
    onClose();
    verbs.onMessageAction(action, message, subject);
  };
  if (ask === "move") {
    return (
      <MovePicker
        open
        anchor={target.anchor}
        onClose={onClose}
        label={t("moveLabel")}
        title={t("moveLabel")}
        places={moves.map((id) => ({ id, label: place(id) }))}
        {...movePickerFolders(folders, (id) => run(`move:${id as MoveTarget}`))}
      />
    );
  }
  if (ask === "delete") {
    return (
      <Dialog
        open
        onClose={onClose}
        returnFocus={() => target.anchor}
        title={reader("trashAsk")}
        hot
        kind="delete"
        confirm={{
          label: t("actionMove"),
          onPress: () => {
            remember?.("moveToTrash");
            run("delete");
          },
        }}
        cancel={{ label: reader("resurface.cancel") }}
      />
    );
  }
  const current = host?.engine.verbRead();
  return (
    <TagPicker
      anchor={target.anchor}
      point={"x" in target.at ? target.at : undefined}
      tags={current?.list<TagEntity>("tag") ?? []}
      assigned={current?.get<EngineMessage>("message", message.id)?.labels ?? message.labels ?? []}
      onToggle={(id, assigned) => verbs.bulkToggleTag([message.id], id, assigned)}
      onClose={onClose}
    />
  );
}
