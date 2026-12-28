import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import { cssRect } from "@ohmail/app-logic/geometry";
import { useFiltering } from "@ohmail/app-logic/lists/quick-find";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { QuickCapture } from "../place-list/quick-return.js";
import type { Landing, Viewport } from "./use-stream-column.js";

type Mark = {
  id: string | undefined;
  offset: number;
  top: number;
  flight: Landing | null;
  linked: string | null;
  route: string | null;
  /** The stream's hand count when this mark became eligible; a change means the reader moved. */
  hands?: number;
};

function cards(port: HTMLElement) {
  return Array.from(port.querySelectorAll<HTMLElement>("[data-stream-item]"));
}

/** Keep a card in the same place while the virtual window replaces estimates with measured heights. */
export function useFilterPosition(
  model: StreamModel,
  viewport: Viewport,
  route: string | null,
  landed: RefObject<Landing | null>,
  linked: string | null,
  setLinked: (id: string | null) => void,
) {
  const capture = useContext(QuickCapture);
  const filtering = useFiltering(model.place);
  const mark = useRef<Mark | null>(null);
  const { scroller, read } = model;
  const { ids, start, end, ensure, armed } = viewport;
  useLayoutEffect(() => {
    if (!capture || !scroller || filtering) return;
    capture.current = () => {
      const edge = cssRect(scroller).top;
      const card = cards(scroller).find((c) => cssRect(c).bottom > edge);
      mark.current = {
        id: card?.dataset.streamItem,
        offset: card ? cssRect(card).top - edge : 0,
        top: scroller.scrollTop,
        flight: landed.current,
        linked,
        route,
      };
    };
    return () => {
      capture.current = null;
    };
  }, [capture, scroller, filtering, linked, landed, route]);
  useLayoutEffect(() => {
    const before = mark.current;
    if (filtering || !before) return;
    if (before.route !== route) {
      // Only a replay already under way is abandoned; before that the mark still owes its saved place.
      if (before.hands !== undefined) mark.current = null;
      return;
    }
    const hands = read.hands?.() ?? 0;
    // A hand scroll after the mark kept its first count: the reader's newer place is theirs.
    if (before.hands !== undefined && hands !== before.hands) {
      if (mark.current === before) mark.current = null;
      return;
    }
    // Reinstating the address is not a new request to land at the top of that card.
    landed.current = before.flight;
    // A fold since the mark stays folded: the live landing says the link is shut.
    setLinked(
      before.flight?.mayExpand === false && before.flight.id === before.linked ? null : before.linked,
    );
    if (!scroller || !armed || !ids.length) return;
    before.hands ??= hands;
    const index = before.id === undefined ? -1 : ids.indexOf(before.id);
    if (index >= 0 && (index < start || index >= end)) {
      ensure(index);
      return;
    }
    const restore = () => {
      const card = cards(scroller).find((c) => c.dataset.streamItem === before.id);
      const top = card
        ? scroller.scrollTop + cssRect(card).top - cssRect(scroller).top - before.offset
        : before.top;
      read.own(() => scrollProgrammatically(scroller, top));
    };
    restore();
    const cancel = afterPaint(scroller, () => {
      if (mark.current !== before) return;
      if ((read.hands?.() ?? 0) !== before.hands) {
        mark.current = null;
        return;
      }
      restore();
      mark.current = null;
    });
    return cancel;
  }, [filtering, route, scroller, read, landed, setLinked, armed, ids, start, end, ensure]);
}
