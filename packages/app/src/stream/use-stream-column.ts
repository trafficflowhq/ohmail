import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEngine } from "@ohmail/app-logic/engine";
import { cssRect } from "@ohmail/app-logic/geometry";
import { useStreamNear } from "@ohmail/app-logic/lists/stream-near";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import { useStreamWindow } from "@ohmail/app-logic/lists/stream-window";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import { StreamVisits, type StreamModel } from "@ohmail/app-logic/streams";
import { onReplyPress } from "@ohmail/app-logic/writing/sent-reveal";
import { useListPosition } from "../frame/list-position.js";
import { useFilterPosition } from "./filter-position.js";
import type { ReaderEntry } from "../host/index.js";

export interface Clip {
  readonly phone: boolean;
  readonly whole: ReadonlySet<string>;
  readonly linked: string | null;
  /** The item opened whole (true), or shut again (false); the press on it says which. */
  readonly set: (id: string, whole: boolean) => void;
}

/** Keep the letter in place as its inline editor opens, closes or changes parent. */
export function useHoldForReply(
  model: StreamModel,
  reply: ReturnType<NonNullable<ReaderEntry["useInlineReply"]>>,
): void {
  const replyHost = reply?.messageId ?? null;
  useEffect(
    () =>
      onReplyPress((parent) => {
        if (replyHost !== null && reply?.conversations.get(replyHost)?.messages.some((m) => m.id === parent))
          model.scroll.hold(replyHost);
      }),
    [reply, replyHost, model.scroll],
  );
  const lastHost = useRef<string | null>(null);
  useLayoutEffect(() => {
    const closed = lastHost.current;
    if (closed !== null && closed !== replyHost && !reply?.conversations.has(closed))
      model.scroll.hold(closed, true);
    lastHost.current = replyHost;
  }, [replyHost, model.scroll, reply]);
}

export function useStreamViewport(model: StreamModel, phone: boolean) {
  const root = useRef<HTMLDivElement | null>(null);
  const positions = useContext(StreamVisits)?.positions;
  const [restores] = useState(() => model.addressedId !== null || positions?.has(model.place) === true);
  /* The cards share the column width. Subsequent changes come from layout, never from individual cards. */
  const column = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = column.current;
    const scroller = model.scroller;
    if (!scroller || !node) return;
    const measureGutter = () => {
      if (!phone) {
        // Both dimensions are in layout pixels, including when the interface is zoomed.
        const gutter = scroller.offsetWidth - scroller.clientWidth;
        scroller.style.setProperty("--oh-stream-scrollbar-gutter", `${gutter}px`);
      }
    };
    measureGutter();
    setWidth(node.offsetWidth);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      measureGutter();
      const card = entries.find((entry) => entry.target === node);
      if (card) setWidth(card.contentRect.width);
    });
    observer.observe(node);
    if (!phone) observer.observe(scroller);
    return () => observer.disconnect();
  }, [model.scroller, phone]);
  const { attach: attachScroller } = model;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      root.current = node;
      attachScroller(node);
    },
    [attachScroller],
  );
  const ids = useMemo(() => model.items.map((item) => item.id), [model.items]);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!model.scroller) return;
    return afterPaint(model.scroller, () => setArmed(true));
  }, [model.scroller]);
  const { start, end, opening, inFlight, padTopPx, padBottomPx, ensure } = useStreamWindow({
    armed,
    ids,
    getRoot: () => root.current,
    cardAttribute: "data-stream-window-item",
    endFlight: () => (model.read.edgeFlight() ? model.read.hands() : null),
  });
  const browserRestore = useListPosition({
    name: "receipts-cards",
    scroller: root,
    rowSelector: "[data-stream-item]",
    footerSelector: ".st-search-tail",
    ready: armed && ids.length > 0,
    enabled: phone && model.place === "receipts",
    seek(id) {
      const index = ids.indexOf(id);
      if (index < 0) return false;
      ensure(index);
      return true;
    },
  });
  const mounted = useMemo(() => ids.slice(start, end), [ids, start, end]);
  const openingIds = useMemo(() => ids.slice(0, opening), [ids, opening]);
  const { near, onApproach } = useStreamNear(mounted, openingIds, armed, () => root.current, inFlight);
  const mountedKey = mounted.join("\u0000");
  const { prefetch, scroller, place } = model;
  const engine = useEngine();
  useEffect(() => {
    const Observer = scroller?.ownerDocument.defaultView?.IntersectionObserver;
    if (!scroller || !armed || !Observer) return;
    let active = true;
    const observer = new Observer(
      (entries) => {
        if (!active) return;
        const changes = new Map<string, boolean>();
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.streamItem;
          if (id) changes.set(id, entry.isIntersecting);
        }
        const near: string[] = [];
        const departed = new Set<string>();
        for (const [id, visible] of changes) {
          if (visible) near.push(id);
          else departed.add(id);
        }
        onApproach(near, departed);
        if (near.length && place === "news") prefetch?.(near);
      },
      { root: scroller, rootMargin: "100% 0px" },
    );
    for (const card of scroller.querySelectorAll("[data-stream-item]")) observer.observe(card);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [scroller, place, armed, onApproach, prefetch, engine, mountedKey]);
  return {
    attach,
    root,
    column,
    width,
    ids,
    start,
    end,
    padTopPx,
    padBottomPx,
    ensure,
    near,
    armed,
    restores: restores || browserRestore,
    browserRestore,
  };
}

export type Viewport = Pick<
  ReturnType<typeof useStreamViewport>,
  "ids" | "start" | "end" | "ensure" | "armed" | "browserRestore"
>;

function useStreamPosition(
  model: StreamModel,
  { ids, start, end, ensure, armed, browserRestore }: Viewport,
): void {
  const { scroller, place, read } = model;
  const positions = useContext(StreamVisits)?.positions;
  const [saved] = useState(() => (model.addressedId === null ? positions?.get(place) : undefined));
  const restoredPosition = useRef(false);
  const handAt = useRef<number | null>(null); // first hand count seen; a change is the reader's move
  useLayoutEffect(() => {
    if (scroller && !restoredPosition.current) handAt.current ??= read?.hands?.() ?? 0;
    if (!armed || !scroller || ids.length === 0 || restoredPosition.current) return;
    if (saved && !browserRestore && model.addressedId === null && (read?.hands?.() ?? 0) === handAt.current) {
      const index = saved.id === null ? -1 : ids.indexOf(saved.id);
      if (index >= 0 && (index < start || index >= end)) {
        ensure(index);
        return;
      }
      const anchor = Array.from(scroller.querySelectorAll<HTMLElement>("[data-stream-item]")).find(
        (card) => card.dataset.streamItem === saved.id,
      );
      const top =
        anchor && saved.offset !== null
          ? scroller.scrollTop + cssRect(anchor).top - cssRect(scroller).top - saved.offset
          : saved.top;
      scrollProgrammatically(scroller, top);
    }
    restoredPosition.current = true;
  }, [scroller, ids, saved, model.addressedId, read, ensure, start, end, armed, browserRestore]);
  useLayoutEffect(() => {
    if (!scroller || !positions) return;
    return () => {
      if (!restoredPosition.current) return;
      const portTop = cssRect(scroller).top;
      const anchor =
        scroller.clientHeight > 0
          ? Array.from(scroller.querySelectorAll<HTMLElement>("[data-stream-item]")).find(
              (card) => cssRect(card).bottom > portTop,
            )
          : undefined;
      positions.set(place, {
        top: scroller.scrollTop,
        id: anchor?.dataset.streamItem ?? null,
        offset: anchor ? cssRect(anchor).top - portTop : null,
      });
    };
  }, [positions, place, scroller]);
}

export interface Landing {
  id: string;
  entry: StreamModel["entered"] | null;
  mayExpand: boolean;
  priorToolbar: string | null;
  settled: boolean;
}

export function useStreamClips(
  model: StreamModel,
  phone: boolean,
  routeOpen: string | null,
  viewport: Viewport,
) {
  const [whole, setWhole] = useState<ReadonlySet<string>>(() => new Set());
  const [linkedOpen, setLinkedOpen] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [collapsedAction, setCollapsedAction] = useState<string | null>(null);
  useEffect(() => setCollapsedAction(null), [model.actionId]);
  useStreamPosition(model, viewport);
  const landed = useRef<Landing | null>(null);
  const setOne = useStableCallback((id: string, open: boolean) => {
    model.scroll.toggled(id, open);
    if (!open && model.actionId === id) setCollapsedAction(id);
    else if (open) setCollapsedAction((current) => (current === id ? null : current));
    if (landed.current?.id === id) {
      landed.current.mayExpand = false;
      setLinkedOpen((value) => (value === id ? null : value));
    }
    setWhole((was) => {
      if (was.has(id) === open) return was;
      const next = new Set(was);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  });
  const keyboardOpened = model.keyboardOpened;
  useLayoutEffect(() => {
    if (!phone && keyboardOpened !== null) setOne(keyboardOpened.id, true);
  }, [keyboardOpened, phone, setOne]);
  const openId = model.addressedId;
  const clip: Clip = { phone, whole, linked: linkedOpen === openId ? linkedOpen : null, set: setOne };
  const openAt = openId === null ? -1 : model.items.findIndex((m) => m.id === openId);

  useFilterPosition(model, viewport, routeOpen, landed, linkedOpen, setLinkedOpen);
  useStreamLanding({
    model,
    phone,
    routeOpen,
    viewport,
    openAt,
    openId,
    landed,
    linkedOpen,
    whole,
    setOne,
    setWhole,
    setLinkedOpen,
    setRestored,
  });
  return { clip, keyboardOpened, restored, whole, collapsedAction };
}

function useStreamLanding({
  model,
  phone,
  routeOpen,
  viewport,
  openAt,
  openId,
  landed,
  linkedOpen,
  whole,
  setOne,
  setWhole,
  setLinkedOpen,
  setRestored,
}: {
  model: StreamModel;
  phone: boolean;
  routeOpen: string | null;
  viewport: Viewport;
  openAt: number;
  openId: string | null;
  landed: RefObject<Landing | null>;
  linkedOpen: string | null;
  whole: ReadonlySet<string>;
  setOne: Clip["set"];
  setWhole: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setLinkedOpen: Dispatch<SetStateAction<string | null>>;
  setRestored: Dispatch<SetStateAction<string | null>>;
}): void {
  const { start, end, ensure, armed } = viewport;
  // A local step keeps its fold. Links and Search hits expand, and only Search asks the landing to read.
  const { scroll, entered: entry, read, openedLocally, openedInPlace, toolbar } = model;
  useEffect(() => {
    if (openAt < 0 || openId === null) {
      const previous = landed.current;
      const prior = previous?.priorToolbar ?? null;
      if (
        routeOpen === null &&
        previous?.settled &&
        prior !== null &&
        whole.has(prior) &&
        scroll.onScreen(prior)
      ) {
        setOne(previous.id, false);
        setRestored(prior);
      }
      landed.current = null;
      setLinkedOpen(null);
      return;
    }
    if (!armed || model.scroller === null) return;
    const request = !phone && entry?.letter === openId ? entry : null;
    if (landed.current?.id === openId && (!request || landed.current.entry === request)) return;
    if (openAt < start || openAt >= end) {
      ensure(openAt);
      return;
    }
    const local = openedLocally(openId);
    if (local && linkedOpen !== null && linkedOpen !== openId)
      setWhole((was) => new Set(was).add(linkedOpen));
    const mayExpand = !phone && (request !== null || !local);
    const prior = toolbar.current;
    const priorToolbar =
      model.place === "news" &&
      !phone &&
      !local &&
      !request &&
      prior !== null &&
      prior !== openId &&
      whole.has(prior)
        ? prior
        : null;
    const flight = { id: openId, entry: request, mayExpand, priorToolbar, settled: false };
    setRestored(null);
    landed.current = flight;
    setLinkedOpen(null);
    if (request) {
      read.enter(openId);
      request.taken();
    }
    if (openedInPlace(openId)) return;
    scroll.scrollTo(
      openId,
      mayExpand
        ? () => {
            if (landed.current !== flight) return;
            flight.settled = true;
            if (flight.mayExpand) setLinkedOpen(openId);
          }
        : undefined,
      !phone && local && request === null ? "center" : "start",
    );
  }, [
    landed,
    setLinkedOpen,
    setRestored,
    setWhole,
    openAt,
    start,
    end,
    openId,
    model.scroller,
    armed,
    scroll,
    entry,
    phone,
    read,
    openedLocally,
    openedInPlace,
    linkedOpen,
    ensure,
    routeOpen,
    whole,
    toolbar,
    setOne,
    model.place,
  ]);
}
