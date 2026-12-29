import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { uiZoom } from "@ohmail/app-logic/geometry";
import { afterPaint } from "@ohmail/app-logic/lists/visit";
import {
  releasesReaderPosition,
  scrollProgrammatically,
} from "@ohmail/app-logic/session/programmatic-scroll";
import type { ListEntryPosition } from "../host/device.js";
import { keepsPositionKey } from "../keys/modifier-keys.js";
import { FrameContext } from "./commands.js";

const rowsIn = (list: HTMLElement, selector: string) =>
  Array.from(list.querySelectorAll<HTMLElement>(selector));
const rowId = (row: HTMLElement) => row.dataset.id ?? row.dataset.streamItem ?? null;
const gestures = ["pointerdown", "wheel", "touchstart", "keydown"];
function holdGestures(target: EventTarget, hold: () => void): () => void {
  const one = (event: Event) => {
    if (!releasesReaderPosition(event)) return;
    if (event.type === "keydown" && keepsPositionKey(event as KeyboardEvent)) return;
    hold();
  };
  for (const event of gestures) target.addEventListener(event, one, true);
  return () => {
    for (const event of gestures) target.removeEventListener(event, one, true);
  };
}

/** One increment to repeat an owed restore when a resize gives the pane its height. */
function useHeightWait(): [RefObject<boolean>, () => void] {
  const restored = useRef(false);
  const [, setUnfold] = useState(0);
  return [restored, () => setUnfold((count) => count + 1)];
}

/** A ready pane at zero height waits on its size, not on a render. */
function waitHeight(
  list: HTMLElement,
  ready: boolean,
  cancel: () => void,
  restored: RefObject<boolean>,
  unfold: () => void,
): () => void {
  const release = holdGestures(list, cancel);
  if (!ready || typeof ResizeObserver !== "function") return release;
  const sizes = new ResizeObserver(() => {
    if (!restored.current && list.clientHeight) unfold();
  });
  sizes.observe(list);
  return () => {
    sizes.disconnect();
    release();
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
  const [restored, unfold] = useHeightWait();
  const requested = useRef<string | null>(null);
  const finish = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => finish.current?.(), [enabled]);
  useLayoutEffect(() => (enabled ? undefined : setSaved(undefined)), [enabled]);

  useLayoutEffect(() => {
    const list = scroller.current;
    /* The size last: asked in a commit it lays the page out before the paint, so only a restore still owed asks. */
    if (!enabled || restored.current || !saved || !list) return;
    /* A gesture means the person took the place: keep it, do not jump. */
    const cancelRestore = () => {
      restored.current = true;
    };
    if (!ready || !list.clientHeight) return waitHeight(list, ready, cancelRestore, restored, unfold);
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
      if (requested.current === id) return holdGestures(list.ownerDocument, cancelRestore);
    }
    const restore = (row: HTMLElement | undefined) => {
      const footer = saved.footerOffset === null ? null : list.querySelector(footerSelector);
      const port = list.getBoundingClientRect();
      const shift =
        footer && saved.footerOffset !== null
          ? footer.getBoundingClientRect().bottom - port.bottom - saved.footerOffset
          : row
            ? row.getBoundingClientRect().top - port.top - saved.offset
            : null;
      const target = shift === null ? saved.top : list.scrollTop + shift / uiZoom(list.ownerDocument);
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
    const release = holdGestures(list.ownerDocument, stop);
    finish.current = () => {
      sizes?.disconnect();
      list.removeEventListener("scroll", align);
      cancel();
      release();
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
  }, [enabled, footerSelector, fragment, key, ready, restored, rowSelector, saved, scroller, storage]);

  return enabled && saved !== undefined;
}
