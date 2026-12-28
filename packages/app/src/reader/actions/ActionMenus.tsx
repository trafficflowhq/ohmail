import { useBinding } from "@ohmail/app-logic/keys";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useScreenerAcknowledgements } from "@ohmail/app-logic/consent";
import type { RefObject } from "react";
import type { TagEntity } from "@ohmail/wire";
import { Dialog, Menu, MenuItem, MenuRule } from "@ohmail/ui/base";
import { PlaceMenu, type PlaceMenuModel } from "./PlaceMenu.js";
import { LaterMenu } from "./LaterMenu.js";
import { MovePicker } from "@ohmail/ui/mail";
import type { useResurfaceTime } from "../../frame/room.js";
import { TagPicker } from "../../tags/TagPicker.js";
import { useShortcutsMenu } from "../../keys/ShortcutsMenuItem.js";
import { useText } from "../../text/index.js";
import { movePickerFolders, useConversationMovePicker } from "../../folder/move-into.js";
import { CARD_DELETE_KEY, isCardDeleteKey, type PanelMenu } from "../keys.js";
import { ResurfaceMenu } from "./ResurfaceMenu.js";
import type { ActionWords, OpenPanel, PanelRoom, Placed } from "./panel-verbs.js";
import type { Verbs } from "./use-verbs.js";

function openScreening(root: HTMLElement | null, fallback?: () => void): void {
  const opener = root?.querySelector<HTMLButtonElement>('button[data-id="screening"]:not([hidden])');
  if (opener) opener.click();
  else fallback?.();
}

const isPicker = (id: string): boolean => id === "resurface" || id === "tag" || id === "move";
function menuAnchor(root: HTMLElement | null, which: PanelMenu): HTMLElement | null {
  const target = isPicker(which) || which === "place" ? which : null;
  const own = target ? root?.querySelector<HTMLElement>(`[data-id="${target}"]:not([hidden])`) : null;
  return own ?? root?.querySelector<HTMLElement>("[data-more]") ?? null;
}

/** The reader panel's open menu and the control it opened from. */
export function useActionMenu(
  stop: RefObject<HTMLDivElement | null>,
  verbs: Verbs,
  onScreenKey?: () => void,
) {
  const [menu, setMenu] = useState<OpenPanel>(null);
  const [armed, setArmed] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  /* Where the keys stood when t pressed from a list row; the tag picker gives them back there. */
  const keysFrom = useRef<HTMLElement | null>(null);
  const acknowledgements = useScreenerAcknowledgements();
  const trashAcknowledged = acknowledgements.has("moveToTrash");
  const close = () => setMenu(null);
  const trash = () => {
    close();
    verbs.act("delete");
  };
  const confirmTrash = () => {
    acknowledgements.remember?.("moveToTrash");
    trash();
  };
  const toggle = (which: Exclude<OpenPanel, null>) => (at: HTMLElement) => {
    keysFrom.current = null;
    setArmed(false);
    anchor.current = at;
    setMenu((open) => (open === which ? null : which));
  };
  const byKey = (which: PanelMenu) => {
    if (which === "cardDelete" && trashAcknowledged) return trash();
    /* s: where the pill has the place, its popover opens; s again there is the sender card. */
    if (which === "screening" && stop.current?.querySelector('[data-id="place"]:not([hidden])'))
      which = "place";
    else if (which === "screening") return openScreening(stop.current, onScreenKey);
    /* t may press from a row beside the letter: the picker gives the keys back where they stood. */
    if (which === "tag") {
      const at = stop.current?.ownerDocument?.activeElement;
      keysFrom.current = at instanceof HTMLElement && at.closest("[data-listing]") ? at : null;
    }
    setArmed(which === "place");
    anchor.current = menuAnchor(stop.current, which);
    setMenu((open) => (open === which ? null : which));
  };
  return {
    stop,
    armed,
    anchor,
    keysFrom,
    menu,
    setMenu,
    close,
    toggle,
    byKey,
    trash,
    confirmTrash,
    trashAcknowledged,
  };
}

const MORE_REPEAT_MS = 300;

export function useReaderMore(
  room: PanelRoom,
  menu: OpenPanel,
  label: string,
  toggle: (at: HTMLElement) => void,
) {
  const morePress = useRef<{ time: number; bounds: DOMRect } | null>(null);
  useLayoutEffect(() => {
    if (menu !== "more") morePress.current = null;
  }, [menu]);
  const more = {
    label,
    behind: true,
    expanded: menu === "more" || menu === "cardDelete",
    onPress: (at: HTMLElement, event: MouseEvent<HTMLButtonElement>) => {
      if (room === "phone" && event.detail > 0 && menu !== "more") {
        morePress.current = { time: event.timeStamp, bounds: at.getBoundingClientRect() };
      }
      toggle(at);
    },
  };
  const catchMoreRepeat = (event: MouseEvent<HTMLDivElement>) => {
    // The phone sheet can put an action directly where the More button was tapped.
    const press = morePress.current;
    if (menu !== "more" || !press || !event.detail || event.timeStamp - press.time > MORE_REPEAT_MS) return;
    const { left, right, top, bottom } = press.bounds;
    const { clientX: x, clientY: y } = event;
    if (x < left || x >= right || y < top || y >= bottom) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return { more, catchMoreRepeat };
}

interface ActionMenusProps {
  armed: boolean;
  phone: boolean;
  words: ActionWords;
  anchor: RefObject<HTMLElement | null>;
  keysFrom: RefObject<HTMLElement | null>;
  menu: OpenPanel;
  setMenu: (menu: OpenPanel) => void;
  close: () => void;
  trash: () => void;
  confirmTrash: () => void;
  hour: ReturnType<typeof useResurfaceTime>;
  tags: readonly TagEntity[];
  verbs: Verbs;
  behind: readonly Placed[];
  confirm: boolean;
  separate?: boolean;
  calendarAction?: { label: string; onPress: () => void };
  /** The place's popover: where the sender's mail goes, the four places, and the sender card. */
  place?: PlaceMenuModel;
}

export function ActionMenus({
  armed,
  phone,
  anchor,
  keysFrom,
  words,
  menu,
  setMenu,
  close,
  trash,
  confirmTrash,
  hour,
  tags,
  verbs,
  behind,
  confirm,
  separate = false,
  calendarAction,
  place,
}: ActionMenusProps) {
  const t = useText("reader");
  const tp = useText("place");
  const shortcuts = useShortcutsMenu(close);
  const more = menu === "more" || menu === "cardDelete";
  /* The delete key opens More on Delete: the keyboard stands on what a second press does. */
  const deleteItem = useRef<HTMLButtonElement>(null);
  const draft = separate ? null : verbs.draft;
  const folders = useConversationMovePicker(menu === "move" ? verbs.moving : null, close);
  const actions =
    place && phone
      ? [...behind.filter((v) => v.id === "read"), ...behind.filter((v) => v.id !== "read")]
      : [...behind.filter((verb) => verb.id !== "read"), ...behind.filter((verb) => verb.id === "read")];
  return (
    <>
      {place ? (
        <PlaceMenu armed={armed} place={place} open={menu === "place"} anchor={anchor} close={close} />
      ) : null}
      <LaterMenu
        open={menu === "later"}
        anchor={anchor}
        close={close}
        words={words}
        verbs={verbs}
        setMenu={setMenu}
      />
      <ResurfaceMenu
        phone={phone}
        open={menu === "resurface"}
        onClose={close}
        anchor={anchor}
        act={(when) => verbs.act(when === null ? "resurface_now" : `resurface:${when}`)}
        stored={hour.stored}
        store={hour.store}
      />
      {menu === "tag" && verbs.tag !== null && <PanelTags {...{ anchor, keysFrom, verbs, tags, close }} />}
      <MovePicker
        avoidReport
        open={menu === "move"}
        onClose={close}
        anchor={anchor}
        label={words.move}
        title={words.move}
        places={verbs.moves.map((id) => ({ id, label: tp(id) }))}
        {...movePickerFolders(folders, (id) => {
          close();
          verbs.act(`move:${id as (typeof verbs.moves)[number]}`);
        })}
      />
      <Menu
        toolbarMenu={Boolean(place)}
        initialFocusOnTouch={Boolean(place)}
        anchored={Boolean(place)}
        upFrom={place ? (anchor.current?.closest(".oh-actionpanel-bar") ?? undefined) : undefined}
        fit="beside"
        open={more}
        initialFocus={menu === "cardDelete" ? deleteItem : undefined}
        onClose={close}
        anchor={anchor}
        label={words.more}
        up
        right
        avoidReport
        onKey={(e) => {
          if (menu === "more" && shortcuts.onKey?.(e)) return true;
          if (menu !== "cardDelete" || !isCardDeleteKey(e.nativeEvent)) return false;
          e.preventDefault();
          confirmTrash();
          return true;
        }}
      >
        {actions.map((v) => (
          <BehindMore key={v.id} verb={v} close={close} more={anchor} rule={false} />
        ))}
        {draft && actions.length > 0 ? <MenuRule /> : null}
        <DraftReplyItem draft={draft} close={close} words={words} />
        {calendarAction ? <CalendarItem action={calendarAction} close={close} /> : null}
        {((separate || place) && behind.length > 0) || calendarAction ? <MenuRule /> : null}
        <DeleteItem
          item={deleteItem}
          pill={Boolean(place)}
          onPress={confirm ? () => setMenu("confirmDelete") : trash}
          words={words}
        />
        {menu === "more" && !place ? shortcuts.item : null}
      </Menu>
      {confirm ? (
        <Dialog
          open={menu === "confirmDelete"}
          onClose={close}
          returnFocus={() => anchor.current}
          title={t("trashAsk")}
          hot
          kind="delete"
          confirm={{ label: words.move, onPress: confirmTrash, keyHint: "↵" }}
          cancel={{ label: t("resurface.cancel"), keyHint: "Esc" }}
        />
      ) : null}
    </>
  );
}

function DeleteItem({
  item,
  pill,
  onPress,
  words,
}: {
  item: RefObject<HTMLButtonElement | null>;
  pill: boolean;
  onPress: () => void;
  words: ActionWords;
}) {
  const key = useBinding(CARD_DELETE_KEY)?.chord ?? (pill ? CARD_DELETE_KEY : undefined);
  return (
    <MenuItem ref={item} icon="trash" keyHint={key} shortcut={key} onPress={onPress}>
      {words.delete}
    </MenuItem>
  );
}

function CalendarItem({
  action,
  close,
}: {
  action: NonNullable<ActionMenusProps["calendarAction"]>;
  close: () => void;
}) {
  return (
    <MenuItem
      icon="calendar"
      onPress={() => {
        close();
        action.onPress();
      }}
    >
      {action.label}
    </MenuItem>
  );
}

function DraftReplyItem({
  draft,
  close,
  words,
}: {
  draft: (() => void) | null;
  close: () => void;
  words: ActionWords;
}) {
  if (draft === null) return null;
  return (
    <MenuItem
      icon="spark"
      onPress={() => {
        close();
        draft();
      }}
    >
      {words.draftReply}
    </MenuItem>
  );
}

/**
 * A verb behind More. Resurface and Tag open their own menus in More's place, out of More's button: the press hands
 * the element More was pressed on.
 */
function BehindMore({
  verb,
  close,
  more,
  rule,
}: {
  verb: Placed;
  close: () => void;
  more: RefObject<HTMLElement | null>;
  rule: boolean;
}) {
  const picker = isPicker(verb.id);
  return (
    <>
      {rule ? <MenuRule /> : null}
      <MenuItem
        icon={verb.icon}
        keyHint={verb.keyHint ?? (verb.id === "tag" ? "t" : verb.id === "move" ? "m" : undefined)}
        shortcut={verb.shortcut ?? (verb.id === "tag" ? "t" : verb.id === "move" ? "m" : undefined)}
        opens={verb.dialog ? "dialog" : (verb.opens ?? (picker ? "menu" : undefined))}
        label={verb.name}
        disabled={verb.disabled}
        description={verb.disabledHint}
        onPress={() => {
          const at = more.current;
          if (!picker) close();
          if (at !== null) verb.onPress?.(at);
        }}
      >
        {verb.label}
      </MenuItem>
    </>
  );
}

function PanelTags({
  anchor,
  keysFrom,
  verbs,
  tags,
  close,
}: Pick<ActionMenusProps, "anchor" | "keysFrom" | "verbs" | "tags" | "close">) {
  return (
    <TagPicker
      anchor={anchor}
      resolveReturnFocus={() => (keysFrom.current?.isConnected ? keysFrom.current : null)}
      tags={tags}
      assigned={verbs.tagged}
      onToggle={(id, assigned) => {
        const tag = tags.find((tag) => tag.id === id);
        if (tag) verbs.tag?.(id, tag.name, assigned);
      }}
      onCreate={
        verbs.createTag === null
          ? undefined
          : (name) => {
              close();
              verbs.createTag?.(name);
            }
      }
      onClose={close}
    />
  );
}
