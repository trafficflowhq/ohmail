import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import type { ListEntryPosition } from "../host/device.js";
import { FrameContext } from "./commands.js";

const rowsIn = (list: HTMLElement, selector: string) =>
  Array.from(list.querySelectorAll<HTMLElement>(selector));
const rowId = (row: HTMLElement) => row.dataset.id ?? row.dataset.streamItem ?? null;
const gestures = ["pointerdown", "wheel", "touchstart", "keydown"];
function holdGestures(list: HTMLElement, hold: () => void): () => void {
  const doc = list.ownerDocument;
  for (const event of gestures) doc.addEventListener(event, hold, true);
  return () => {
    for (const event of gestures) doc.removeEventListener(event, hold, true);
  };
}

/** A virtual list can ask to mount a saved row before measuring its offset. */
export function useListPosition({
  name,
  scroller,
  rowSelector,
  footerSelector,
  ready,
  enabled = true,
  seek,
}: {
  name: string;
  scroller: RefObject<HTMLElement | null>;
  rowSelector: ".oh-row[data-id]" | "[data-stream-item]";
  footerSelector: ".oh-listtail" | ".st-search-tail";
  ready: boolean;
  enabled?: boolean;
  seek(id: string): boolean;
}) {
  const host = useContext(FrameContext)?.api.host;
  const key = JSON.stringify([host?.session.scope, name]);
  const address = host?.device.address;
  const fragment = address?.read();
  const storage = address?.listPosition;
  const [saved, setSaved] = useState(() => {
    const position = storage?.read();
    return enabled && position?.key === key ? position : undefined;
  });
  const restored = useRef(false);
  const requested = useRef<string | null>(null);
  const finish = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => finish.current?.(), [enabled]);
  useLayoutEffect(() => (enabled ? undefined : setSaved(undefined)), [enabled]);

  useLayoutEffect(() => {
    const list = scroller.current;
    /* The size last: asked in a commit it lays the page out before the paint, so only a restore still owed asks. */
    if (!enabled || !ready || restored.current || !saved || !list?.clientHeight) return;
    const id = saved.id;
    const anchor = () =>
      id === null
        ? undefined
        : rowsIn(list, rowSelector).find(
            (row) => rowId(row) === id || row.dataset.ids?.split(" ").includes(id),
          );
    const first = anchor();
    if (!first && id !== null) {
      if (requested.current !== id && seek(id)) requested.current = id;
      if (requested.current === id) {
        /* A gesture while waiting for the row means the person took the place: keep it, do not jump. */
        return holdGestures(list, () => {
          restored.current = true;
        });
      }
    }
    const restore = (row: HTMLElement | undefined) => {
      const footer = saved.footerOffset === null ? null : list.querySelector(footerSelector);
      const port = list.getBoundingClientRect();
      const target =
        footer && saved.footerOffset !== null
          ? list.scrollTop + footer.getBoundingClientRect().bottom - port.bottom - saved.footerOffset
          : row
            ? list.scrollTop + row.getBoundingClientRect().top - port.top - saved.offset
            : saved.top;
      if (Math.abs(list.scrollTop - target) > 0.5) scrollProgrammatically(list, target);
    };
    restore(first);
    restored.current = true;
    // The first landing can remeasure the virtual window. Hold the same row through that paint.
    const stop = () => {
      finish.current?.();
      finish.current = null;
    };
    const footer = saved.footerOffset === null ? null : list.querySelector(footerSelector);
    const content = footer?.parentElement;
    const align = () => restore(anchor());
    const sizes = content && typeof ResizeObserver === "function" ? new ResizeObserver(align) : null;
    if (sizes && content) {
      sizes.observe(content);
      sizes.observe(list);
    }
    // Returning focus to the pressed link can scroll the pane after its first paint.
    if (footer) list.addEventListener("scroll", align, { passive: true });
    const cancel = afterPaint(list, () => {
      align();
      if (!footer) stop();
    });
    const doc = list.ownerDocument;
    for (const event of gestures) doc.addEventListener(event, stop, true);
    finish.current = () => {
      sizes?.disconnect();
      list.removeEventListener("scroll", align);
      cancel();
      for (const event of gestures) doc.removeEventListener(event, stop, true);
    };
  });

  useLayoutEffect(() => {
    const list = scroller.current;
    if (!storage || !enabled || !ready || !list || fragment === undefined) return;
    const take = (): ListEntryPosition | undefined => {
      if ((saved && !restored.current) || list.clientHeight === 0) return;
      const port = list.getBoundingClientRect();
      const anchor = rowsIn(list, rowSelector).find((row) => {
        const bounds = row.getBoundingClientRect();
        return bounds.bottom > port.top && bounds.top < port.bottom;
      });
      const footer = list.querySelector(footerSelector)?.getBoundingClientRect();
      return {
        key,
        id: anchor ? rowId(anchor) : null,
        offset: anchor ? anchor.getBoundingClientRect().top - port.top : 0,
        top: list.scrollTop,
        footerOffset:
          footer && footer.top < port.bottom && footer.bottom > port.top ? footer.bottom - port.bottom : null,
      };
    };
    return storage.watch(take);
  }, [enabled, footerSelector, fragment, key, ready, rowSelector, saved, scroller, storage]);

  return enabled && saved !== undefined;
}
