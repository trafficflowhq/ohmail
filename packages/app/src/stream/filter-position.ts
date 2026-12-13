import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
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
      const edge = scroller.getBoundingClientRect().top;
      const card = cards(scroller).find((c) => c.getBoundingClientRect().bottom > edge);
      mark.current = {
        id: card?.dataset.streamItem,
        offset: card ? card.getBoundingClientRect().top - edge : 0,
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
    if (filtering || !before || before.route !== route) return;
    // Reinstating the address is not a new request to land at the top of that card.
    landed.current = before.flight;
    setLinked(before.linked);
    if (!scroller || !armed || !ids.length) return;
    const index = before.id === undefined ? -1 : ids.indexOf(before.id);
    if (index >= 0 && (index < start || index >= end)) {
      ensure(index);
      return;
    }
    const restore = () => {
      const card = cards(scroller).find((c) => c.dataset.streamItem === before.id);
      const top = card
        ? scroller.scrollTop +
          card.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          before.offset
        : before.top;
      read.own(() => scrollProgrammatically(scroller, top));
    };
    restore();
    const cancel = afterPaint(scroller, () => {
      restore();
      mark.current = null;
    });
    return cancel;
  }, [filtering, route, scroller, read, landed, setLinked, armed, ids, start, end, ensure]);
}
