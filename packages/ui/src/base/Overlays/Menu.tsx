import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button } from "../Primitives/Button.js";
import { ITEM, checkedStop, firstStop, repairMenuFocus, menuKeys } from "./menu-keys.js";
import "./menu.css";
import { fitMenuChoices, markMenuScroll, sizeMenuChoices } from "./menu-choices.js";
import {
  clearMenuReport,
  EDGE,
  placeMenu,
  placeMenuAboveReport,
  watchMenuPosition,
  type MenuFit,
  type Point,
} from "./menu-place.js";
import { cssRect } from "../ui-zoom.js";
import { useOverlayEscape } from "./overlay-escape.js";
import { useOverlayFocus } from "./overlay-focus.js";
import { POPOVER_REPORT, popoverHost, portalRenderer } from "./portal-renderer.js";
import { useCardBerth } from "./card-berth.js";
import "./overlay.css";

export interface MenuProps {
  open: boolean;
  id?: string;
  modal?: boolean;
  /** Stand in the window's overlay layer when a scroller or toolbar would cover the menu. */
  portal?: boolean;
  /** Open in the surrounding form, which positions the menu below its trigger. */
  inline?: boolean;
  /** Keep the frame's report and menu choices reachable when they would overlap. */
  avoidReport?: boolean;
  onClose: () => void;
  /**
   * What it comes out of: the control that opened it, or a point in the window in the page's px (a right
   * click read through `cssPoint`, as `contextTrigger`, `Row` and `AgendaRow` hand it).
   * Left out: it comes up from the foot, on every device.
   */
  anchor?: RefObject<Element | null> | Point | Element;
  /** The control that opened a menu positioned at a point. */
  returnFocus?: RefObject<Element | null> | Element;
  /** Resolve the return control at close when the opener can move. */
  resolveReturnFocus?: () => HTMLElement | null;
  /** Its name, said to a screen reader. */
  label: string;
  /** The id of an element that describes the menu, said after its name. */
  describedBy?: string;
  /**
   * `context`: the verbs about the thing under the pointer, with their keys. `card`: a card of a few
   * lines and controls. `picker`: a field followed by choices. `ask`: a question before an act.
   */
  kind?: "context" | "card" | "ask" | "picker";
  /**
   * A title over the whole list, and for a card a note at its right. A menu of more than one titled group leaves
   * it out and holds a `MenuGroup` for each, so that each group is said by its own title.
   */
  title?: string;
  titleHint?: string;
  toolbarMenu?: boolean;
  aside?: string;
  /** Open upwards; align its right edge to the anchor's; twice as wide. */
  up?: boolean;
  /** Open above this element while keeping the trigger's horizontal alignment and focus. */
  upFrom?: Element;
  /** Open below the whole toolbar while keeping the trigger’s horizontal alignment. */
  belowFrom?: Element;
  right?: boolean;
  wide?: boolean;
  /** Fit an ask to its contents within the available viewport. */
  fitContent?: boolean;
  /** Stay at the anchor on the phone, where a menu otherwise comes up from the foot. */
  anchored?: boolean;
  /** Keep an anchored card whole, or let a row menu scroll beside its trigger. */
  fit?: MenuFit;
  /** Fit an anchored list of choices and show where more rows can be scrolled into view. */
  fitChoices?: boolean;
  /** Show a named close control if the menu takes the viewport's full height. */
  closeWhenFull?: string;
  /** The control that takes focus when the overlay opens. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Whether this menu takes initial focus on a touch device. Defaults to true for an explicit initial field. */
  initialFocusOnTouch?: boolean;
  /**
   * The app's own keys over this menu (a card's digits, the key that sends), asked before Esc, Tab and the
   * arrows. True: the key was taken, and the menu does nothing with it. Taken or not, it never reaches what
   * lies under the menu. A key it takes keeps its browser default unless it cancels it (Mod+Enter on a focused
   * item would also press it).
   */
  onKey?: (e: KeyboardEvent<HTMLDivElement>) => boolean;
  children: ReactNode;
}

/**
 * A box that cuts what is drawn inside it, a fixed overlay too (the rail's places fade at their edges by a mask): a
 * menu that comes out of something in it stands in the window's overlay layer instead.
 */
export const MENUS_LEAVE = "[data-menus-leave]";

/** Whether a menu out of this control must stand over the window, whatever its caller asked. */
const leavesItsBox = (opener: Element | null | undefined): boolean =>
  typeof Element !== "undefined" && opener instanceof Element && opener.closest(MENUS_LEAVE) !== null;
function MenuVeil({ dim, onClose }: { dim: boolean; onClose: () => void }) {
  return (
    <div
      className="oh-veil"
      data-veil=""
      data-dim={dim ? "" : undefined}
      onPointerDown={(event) => {
        // The veil must not take focus after closing the menu restores it.
        event.preventDefault();
        if (event.pointerType !== "touch") onClose();
      }}
      onClick={(event) => {
        // Keep the veil in place until a tap's click has landed on it.
        event.stopPropagation();
        onClose();
      }}
    />
  );
}

/**
 * A plain div wrapper takes no keys: where the keys would land on one, they go back to the
 * menu-opener button it holds instead.
 */
function returnPoint(target: Element | null, explicit: boolean): Element | null {
  if (!target || explicit) return target;
  const active = target.ownerDocument?.activeElement;
  return target.tagName === "DIV" &&
    !target.hasAttribute("tabindex") &&
    active?.tagName === "BUTTON" &&
    active.getAttribute("aria-haspopup") === "menu" &&
    target.contains(active)
    ? active
    : target;
}

function keepListFocus(box: HTMLDivElement, held: RefObject<HTMLElement | null>, props: MenuProps): void {
  const item = held.current;
  if (!item) return;
  const dialog = props.kind === "card" || props.kind === "ask" || props.kind === "picker";
  if (!dialog) return repairMenuFocus(box, item, props.onClose);
  if (props.kind !== "picker" || box.contains(item)) return;
  held.current = null;
  const field = props.initialFocus?.current;
  if (field && box.contains(field) && box.ownerDocument.activeElement === box.ownerDocument.body)
    field.focus({ preventScroll: true });
}

/**
 * A short list that comes out of the thing you pressed. The arrows, Home and End move; Enter runs;
 * Esc (wherever the keys are, the topmost first), Tab and a press beside it close it, and the keys go back
 * to what opened it.
 */
export function Menu(props: MenuProps) {
  const {
    open,
    id,
    modal,
    inline,
    onClose,
    anchor,
    returnFocus,
    resolveReturnFocus,
    label,
    kind,
    title,
    aside,
    wide,
    fitContent,
    fitChoices,
    anchored,
    closeWhenFull,
    initialFocus,
    initialFocusOnTouch = initialFocus !== undefined || fitChoices === true,
    onKey,
    children,
  } = props;
  const renderPortal = useContext(portalRenderer);
  const box = useRef<HTMLDivElement | null>(null);
  const closeBar = useRef<HTMLDivElement | null>(null);
  const lastItem = useRef<HTMLElement | null>(null);
  const berth = useCardBerth(box);
  const [full, setFull] = useState(false);
  const dialog = kind === "card" || kind === "ask" || kind === "picker";
  const from = returnFocus ?? (anchor && !("x" in anchor) ? anchor : null);
  const portal = !inline && (props.portal || leavesItsBox(from && "current" in from ? from.current : from));
  useOverlayFocus(
    open,
    box,
    (el) => initialFocus?.current ?? (fitChoices ? checkedStop(el) : undefined) ?? firstStop(el),
    () => returnPoint(from && "current" in from ? from.current : from, returnFocus !== undefined),
    !initialFocusOnTouch,
    false,
    resolveReturnFocus,
  );
  useOverlayEscape(open, box, onClose);
  const host = open && portal ? popoverHost(from && "current" in from ? from.current : from) : undefined;
  useMenuPosition({ ...props, portal }, box, closeBar, setFull, host);
  // CSS can hide the focused item and the browser can blur it before the next render.
  useLayoutEffect(() => {
    if (!open) lastItem.current = null;
    else if (box.current && lastItem.current) keepListFocus(box.current, lastItem, props);
  });
  if (!open) return null;

  const rememberItem = (e: FocusEvent<HTMLDivElement>) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(ITEM);
    lastItem.current = item && e.currentTarget.contains(item) ? item : null;
  };

  const releaseItem = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget;
    if (next && next !== e.currentTarget.ownerDocument.body && !e.currentTarget.contains(next)) {
      lastItem.current = null;
    }
  };

  const contents = (
    <>
      {full && closeWhenFull ? (
        <div className="oh-menu-close" ref={closeBar}>
          <Button kind="quiet" icon="x" label={closeWhenFull} onPress={onClose} />
        </div>
      ) : null}
      {title ? (
        <h4 className="oh-text oh-menu-title" title={props.titleHint}>
          {title}
          {aside ? <small className="oh-menu-aside">{aside}</small> : null}
        </h4>
      ) : null}
      {children}
    </>
  );
  const drawn = (
    <div
      className="oh-over"
      data-inline={inline ? "" : undefined}
      data-fit-choices={fitChoices ? "" : undefined}
      data-toolbar-menu={props.toolbarMenu ? "" : undefined}
      data-popover={portal ? "" : undefined}
    >
      <MenuVeil dim={!anchor} onClose={onClose} />
      <div
        ref={box}
        className="oh-menu"
        id={id}
        role={dialog ? "dialog" : "menu"}
        aria-modal={dialog && modal ? true : undefined}
        aria-label={label}
        aria-describedby={props.describedBy}
        tabIndex={-1}
        data-kind={kind}
        data-wide={wide ? "" : undefined}
        data-fit-content={fitContent ? "" : undefined}
        data-anchored={anchored || inline || fitChoices ? "" : undefined}
        data-sheet={anchor ? undefined : ""}
        onFocusCapture={kind === "card" ? berth.onFocusCapture : rememberItem}
        onBlurCapture={kind === "card" ? berth.onBlurCapture : releaseItem}
        onKeyDown={(e) => menuKeys(e, dialog, onClose, onKey, props.toolbarMenu)}
      >
        {fitChoices ? (
          <div className="oh-menu-scroll" onScroll={(event) => markMenuScroll(event.currentTarget)}>
            <div className="oh-menu-choices">{contents}</div>
          </div>
        ) : (
          contents
        )}
      </div>
    </div>
  );
  return portal ? (host ? renderPortal(drawn, host) : null) : drawn;
}

function useMenuPosition(
  {
    open,
    inline,
    portal,
    avoidReport,
    anchor,
    up,
    upFrom,
    belowFrom,
    right,
    fit: requestedFit,
    fitChoices,
    closeWhenFull,
    toolbarMenu,
  }: MenuProps,
  box: RefObject<HTMLDivElement | null>,
  closeBar: RefObject<HTMLDivElement | null>,
  setFull: (full: boolean) => void,
  host?: HTMLElement,
): void {
  const fit = fitChoices ? "beside" : requestedFit;
  const { x, y } = (anchor && "x" in anchor ? anchor : null) ?? {};
  const from = anchor && !("x" in anchor) ? anchor : null;
  useLayoutEffect(() => {
    const el = box.current;
    const stage = el?.parentElement;
    if (!open || inline || !el || !stage) return;
    const pane = fitChoices ? el.querySelector<HTMLElement>(".oh-menu-scroll") : null;
    const content = pane?.querySelector<HTMLElement>(".oh-menu-choices");
    const opener = () => (from && "current" in from ? from.current : from);
    const report = portal || avoidReport ? el.ownerDocument.querySelector(POPOVER_REPORT) : null;
    const selected = content ? checkedStop(content) : undefined;
    const position = (opening = false) => {
      const room = cssRect(stage);
      /* On the phone a toolbar's menu stands at the bar's full width, over the bar, whichever control opened it. */
      const bar =
        toolbarMenu && upFrom && el.ownerDocument.documentElement.dataset.device === "phone"
          ? cssRect(upFrom)
          : null;
      if (bar) {
        const wide = `${Math.min(bar.width, room.width - EDGE * 2)}px`;
        el.style.width = wide;
        el.style.minWidth = wide;
        el.style.maxWidth = wide;
      }
      const height =
        pane && content
          ? Math.min(content.offsetHeight, Number.parseFloat(getComputedStyle(pane).maxHeight) || Infinity)
          : fit || closeWhenFull || avoidReport
            ? Math.max(el.offsetHeight, el.scrollHeight + el.offsetHeight - el.clientHeight)
            : el.offsetHeight;
      if (closeWhenFull && room.height > EDGE * 2)
        setFull(height - (closeBar.current?.offsetHeight ?? 0) >= room.height - EDGE * 2);
      if (getComputedStyle(el).getPropertyValue("--oh-menu-sheet").trim() === "1") {
        if (fit || avoidReport) {
          el.style.left = "";
          el.style.top = "";
          el.style.maxHeight = "";
          delete el.dataset.up;
        }
        if (portal || avoidReport) clearMenuReport(el, room, report);
        return;
      }
      if (portal || avoidReport) el.style.removeProperty("--oh-menu-clearance");
      const control = opener();
      const r = control ? cssRect(control) : undefined;
      const at =
        x !== undefined && y !== undefined
          ? { x: x - room.left, y: y - room.top }
          : r && {
              left: (bar ?? r).left - room.left,
              top: (upFrom ? cssRect(upFrom).top : r.top) - room.top,
              right: (bar ?? r).right - room.left,
              bottom: (belowFrom ? cssRect(belowFrom).bottom : r.bottom) - room.top,
            };
      if (!at) return;
      const width = el.offsetWidth;
      const to = placeMenu(at, { width, height }, room, { up: up || !!upFrom, right, fit });
      if (avoidReport && report) placeMenuAboveReport(to, { width, height }, room, report);
      const start = content ? fitMenuChoices(content, room, to, height, selected) : 0;
      el.style.left = `${to.left}px`;
      el.style.top = `${to.top}px`;
      const maxHeight = to.maxHeight === undefined ? "" : `${to.maxHeight}px`;
      if (pane) sizeMenuChoices(pane, maxHeight, opening ? start : undefined);
      else if (fit || avoidReport) el.style.maxHeight = maxHeight;
      el.toggleAttribute("data-up", to.up);
    };
    position(true);
    if (!from && x === undefined && !fit && !closeWhenFull && !report) return;
    return watchMenuPosition(
      stage,
      () => position(),
      [el, stage, report, belowFrom, upFrom, pane, content, fitChoices ? opener() : null],
      fitChoices ? opener : undefined,
    );
  }, [
    open,
    inline,
    portal,
    host,
    avoidReport,
    toolbarMenu,
    x,
    y,
    from,
    up,
    upFrom,
    belowFrom,
    right,
    fit,
    fitChoices,
    closeWhenFull,
    box,
    closeBar,
    setFull,
  ]);
}
