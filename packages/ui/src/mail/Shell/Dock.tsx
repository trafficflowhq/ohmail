import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { mailContextTrigger, type Point } from "../../base/Overlays/menu-place.js";
import { useReplacementFocus } from "../../base/use-replacement-focus.js";
import { KeyHint } from "../../base/Primitives/KeyHint.js";
import { cssPoint, uiZoom } from "../../base/ui-zoom.js";
import "./dock.css";

/** One place of the dock. */
export interface DockPlace {
  id: string;
  /** Its name: said to a screen reader, and written where the rail is one of words. */
  label: string;
  icon: IconName;
  /** The tab is named in words on the dock, even where the other tabs are icons. */
  words?: boolean;
  /** How many are unread or waiting there, as a badge. Zero is no badge at all. */
  count?: string;
  /** Somebody is waiting: the badge is hot. */
  countHot?: boolean;
  /** The registration's live count, read beside its own button. */
  useCount?: () => { readonly count: string; readonly hot: boolean } | null;
  current?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  onMenu?: (at: Point | Element, opener: HTMLElement) => void;
}

export interface DockProps {
  /** The landmark's name: "Places". */
  label: string;
  /** The places, in the rail's order. The first `floor` never leave. */
  places: readonly DockPlace[];
  /** How many places always stand: the tabs of the app. */
  floor: number;
  /** The rest of the places, behind one entry. It is the current one while the open place stands behind it. */
  more?: Pick<DockPlace, "label" | "current" | "count" | "countHot" | "onPress"> & {
    expanded?: boolean;
    drawer?: boolean;
  };
  /** The way to search. Left out where the host hands no place to search: the dock draws none. */
  search?: { label: string; current?: boolean; keyHint?: string; onPress?: () => void };
  /** The way to write. Left out where the host hands no place to write: the dock draws none. */
  write?: { label: string; icon?: IconName; keyHint?: string; onPress?: () => void };
  /** The way to the other product, where the rail stands upright: the round button, first. */
  switcher?: ReactNode;
  /** A product control that belongs with the places on the upright rail. */
  afterPlaces?: ReactNode;
  /** Controls that stay at the foot of the upright rail. */
  foot?: readonly DockPlace[];
  /**
   * One column in a low room: the dock stands upright beside the column, as it does beside two. The frame says so
   * from the room it laid out; the window's height alone never turns it.
   */
  upright?: boolean;
  /** How many places stand before the rail has measured its height. Left out: all of them. */
  shown?: number;
  /** The places that stand, whenever that changes: the app puts the others behind More. */
  onFit?: (ids: readonly string[]) => void;
}

const useNoCount = () => null;

function DockEntry({ place, hidden }: { place: DockPlace; hidden: boolean }) {
  const useCount = place.useCount ?? useNoCount;
  const counted = useCount();
  const count = counted?.count ?? place.count;
  const hot = counted?.hot ?? place.countHot;
  /* Every entry keeps its own id, so More can point its description at the folded current place. */
  const id = useId();
  return (
    <button
      id={id}
      type="button"
      className="oh-control oh-dock-entry"
      data-place={place.id}
      data-words={place.words ? "" : undefined}
      hidden={hidden}
      disabled={place.disabled}
      aria-current={place.current ? "page" : undefined}
      aria-label={count ? `${place.label}, ${count}` : place.label}
      data-tip={place.label}
      onClick={place.onPress}
      {...mailContextTrigger(place.onMenu)}
    >
      {place.words ? null : <Icon name={place.icon} size={20} />}
      <span className="oh-dock-word">{place.label}</span>
      {count ? (
        <span className="oh-dock-count" data-hot={hot ? "" : undefined}>
          {count}
        </span>
      ) : null}
    </button>
  );
}

function useDockFit({
  places,
  floor,
  shown,
  onFit,
  searches,
  writes,
  round,
}: Pick<DockProps, "places" | "floor" | "shown" | "onFit"> & {
  searches: boolean;
  writes: boolean;
  round: boolean;
}) {
  const rail = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const told = useRef("");
  const [foldedCurrent, setFoldedCurrent] = useState<string | undefined>(undefined);
  const tell = useRef(onFit);
  tell.current = onFit;
  /* The way to search and the way to write take room too: the rail fits again when either comes or goes. */

  /* Places leave from the end until the upright rail or the circular dock fits. */
  useLayoutEffect(() => {
    const el = rail.current;
    const row = strip.current;
    if (!el || !row) return;
    const fit = () => {
      const entries = [...row.querySelectorAll<HTMLElement>("[data-place]")];
      /* The room can hide the focused place: its button is kept before hidden is written. */
      const active = row.ownerDocument.activeElement;
      const limit = shown === undefined ? entries.length : Math.max(shown, floor);
      const across = round && getComputedStyle(el).flexDirection === "row";
      const tooSmall = () =>
        across ? row.scrollWidth > row.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
      entries.forEach((entry, index) => {
        entry.hidden = index >= limit;
      });
      for (let i = Math.min(limit, entries.length) - 1; i >= floor && tooSmall(); i--)
        entries[i]!.hidden = true;
      if (active instanceof HTMLElement && entries.includes(active) && active.hidden)
        moreButton.current?.focus({ preventScroll: true });
      /* The id of the folded current place, or none when it stands: More describes itself with it. */
      setFoldedCurrent(
        entries.find((entry) => entry.hidden && entry.getAttribute("aria-current") === "page")?.id,
      );
      const ids = entries.filter((entry) => !entry.hidden).map((entry) => entry.dataset.place ?? "");
      if (ids.join("\n") === told.current) return;
      told.current = ids.join("\n");
      tell.current?.(ids);
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    watch.observe(row);
    return () => watch.disconnect();
  }, [places, floor, round, shown, searches, writes]);

  const keptPlace = useKeptPlace(strip, moreButton);
  return { rail, strip, moreButton, foldedCurrent, keptPlace };
}

/** The current place's button, drawn and pressable. */
const CURRENT_PLACE = 'button[data-place][aria-current="page"]:not([hidden]):not(:disabled)';

/** Keeps the keyboard on its place when the entry mounts again, as it does when the count changes source. */
function useKeptPlace(
  strip: RefObject<HTMLDivElement | null>,
  moreButton: RefObject<HTMLButtonElement | null>,
) {
  const kept = useRef<string | undefined>(undefined);
  const keep = useReplacementFocus(strip, (host) => {
    const id = kept.current;
    if (id === undefined) return undefined;
    const found = [...host.querySelectorAll<HTMLButtonElement>("[data-place]")].find(
      (el) => el.dataset.place === id,
    );
    if (found === undefined)
      /* The kept place left the dock: the standing current place takes the keyboard. */
      return host.querySelector<HTMLButtonElement>(CURRENT_PLACE) ?? undefined;
    if (found.disabled) return undefined;
    return found.hidden ? (moreButton.current ?? undefined) : found;
  });
  return {
    onFocus: (event: FocusEvent<HTMLDivElement>) => {
      const place = (event.target as HTMLElement).dataset?.place;
      kept.current = place === undefined ? undefined : place;
      if (place === undefined) keep.onBlur(event);
      else keep.onFocus(event);
    },
    onBlur: keep.onBlur,
  };
}

/** A tap can stop a fling and deliver touch events without delivering a click. */
function useDockPress(onPress: (() => void) | undefined, fixed: boolean) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const clear = () => {
    start.current = null;
  };
  const stayed = (id: number, point: Point) => {
    const down = start.current;
    return down !== null && id === down.id && Math.hypot(point.x - down.x, point.y - down.y) < 8;
  };
  if (!fixed || !onPress) return { onClick: onPress };
  return {
    onClick: onPress,
    onTouchStart(event: TouchEvent<HTMLButtonElement>) {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      start.current = touch
        ? { id: touch.identifier, ...cssPoint(touch, event.currentTarget.ownerDocument) }
        : null;
    },
    onTouchMove(event: TouchEvent<HTMLButtonElement>) {
      const touch = event.touches[0];
      if (
        event.touches.length !== 1 ||
        !touch ||
        !stayed(touch.identifier, cssPoint(touch, event.currentTarget.ownerDocument))
      )
        clear();
    },
    onTouchCancel: clear,
    onContextMenu: clear,
    onTouchEnd(event: TouchEvent<HTMLButtonElement>) {
      const touch = event.changedTouches[0];
      const button = event.currentTarget;
      const doc = button.ownerDocument;
      const point = touch && cssPoint(touch, doc);
      const tap = event.touches.length === 0 && touch && point && stayed(touch.identifier, point);
      clear();
      if (!tap || !event.cancelable || event.defaultPrevented) return;
      const zoom = uiZoom(doc);
      if (!button.contains(doc.elementFromPoint(point.x * zoom, point.y * zoom))) return;
      // Consume the compatibility click before pressing, so ordinary taps also act once.
      event.preventDefault();
      onPress();
    },
  };
}

/** The rail on touch: the app's tabs, More, and Search and Write where the host has them. Upright on an unfolded phone, with every place that fits. */
export function Dock({
  label,
  places,
  floor,
  more,
  search,
  write,
  switcher,
  afterPlaces,
  foot,
  upright,
  shown,
  onFit,
}: DockProps) {
  const round = more?.drawer === true && !upright;
  const morePress = useDockPress(more?.onPress, round);
  const writePress = useDockPress(write?.onPress, !upright);
  const { rail, strip, moreButton, foldedCurrent, keptPlace } = useDockFit({
    places,
    floor,
    shown,
    onFit,
    searches: Boolean(search),
    writes: Boolean(write),
    round,
  });
  return (
    <nav
      ref={rail}
      className="oh-dock"
      aria-label={label}
      data-upright={upright ? "" : undefined}
      data-drawer-dock={more?.drawer ? "" : undefined}
      data-round={round ? "" : undefined}
    >
      {switcher}
      <div className="oh-dock-places" ref={strip} onFocus={keptPlace.onFocus} onBlur={keptPlace.onBlur}>
        {places.map((place, index) => (
          <DockEntry
            /* A registered hook belongs to its own mount, separate from an entry with a supplied count. */
            key={`${place.id}:${place.useCount !== undefined}`}
            place={place}
            hidden={shown !== undefined && index >= Math.max(shown, floor)}
          />
        ))}
        {afterPlaces}
        {more ? (
          <button
            ref={moreButton}
            type="button"
            className="oh-control oh-dock-entry"
            aria-current={more.current || foldedCurrent ? "page" : undefined}
            aria-describedby={foldedCurrent}
            data-drawer-toggle={more.drawer ? "" : undefined}
            aria-haspopup={more.drawer ? "dialog" : "menu"}
            aria-expanded={more.drawer ? undefined : more.expanded}
            aria-label={more.count ? `${more.label}, ${more.count}` : more.label}
            data-tip={more.label}
            {...morePress}
          >
            <Icon name="more" size={20} />
            <span className="oh-dock-word">{more.label}</span>
            {more.count ? (
              <span className="oh-dock-count" data-hot={more.countHot ? "" : undefined}>
                {more.count}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
      {search || write ? (
        <div className="oh-dock-end">
          {search ? (
            <button
              type="button"
              className="oh-control oh-dock-entry"
              data-search=""
              aria-current={search.current ? "page" : undefined}
              aria-label={search.label}
              data-tip={search.label}
              onClick={search.onPress}
            >
              <Icon name="search" size={20} />
              <span className="oh-dock-word">{search.label}</span>
              {search.keyHint ? (
                <KeyHint shown unsaid>
                  {search.keyHint}
                </KeyHint>
              ) : null}
            </button>
          ) : null}
          {write ? (
            <button
              type="button"
              className="oh-control oh-dock-write"
              aria-label={write.label}
              data-tip={write.label}
              {...writePress}
            >
              <Icon name={write.icon ?? "write"} size={22} />
              <span className="oh-dock-word">{write.label}</span>
              {write.keyHint ? (
                <KeyHint shown unsaid>
                  {write.keyHint}
                </KeyHint>
              ) : null}
            </button>
          ) : null}
        </div>
      ) : null}
      {foot?.length ? (
        <div className="oh-dock-foot">
          {foot.map((place) => (
            <DockEntry key={place.id} place={place} hidden={false} />
          ))}
        </div>
      ) : null}
    </nav>
  );
}
