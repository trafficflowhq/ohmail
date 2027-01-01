/**
 * THE DOCK'S MEASURES. A reply stands at the foot of its reading column and the conversation scrolls above it. Its
 * text starts at six lines, grows with what is written to the larger of eight lines and 40 % of the column, and
 * never takes the conversation under 200 px; expanded it takes the column but for a 148 px strip. Where the column
 * is under 640 px high, and on a phone, it is compact: five lines once open, 112 px of conversation kept, a 64 px
 * strip when expanded, its own Send in its foot (the panel's row goes to the conversation), and a press in the
 * conversation puts it aside as one line.
 *
 * The column is measured, never guessed: the three values are written on the composer (`--oh-dock-min`,
 * `--oh-dock-cap`, `--oh-dock-wide`) and the form on the reading sheet (`data-dock`), where the kit lays them out.
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import { useReplyRunState } from "@ohmail/app-logic/piles";
import { scrollProgrammatically, stampLive } from "@ohmail/app-logic/session/programmatic-scroll";
import {
  dockedBoxes,
  dockedFieldSeen,
  showWrittenLine,
  type DockedBoxes,
} from "../editor/scroll-selection.js";

const FULL = { lines: 6, keep: 200, peek: 148 } as const;
const COMPACT = { lines: 5, keep: 112, peek: 64 } as const;
const LANDSCAPE = { lines: 3, keep: 230, peek: 96 } as const;
const CAP_LINES = 8;
const CAP_SHARE = 0.4;
/** A reading column lower than this is compact. */
export const COMPACT_BELOW = 640;

/** What the text may take, in px: its cap as it grows, and its height when expanded. */
export function dockRoom(
  o: { readonly pane: number; readonly chrome: number; readonly line: number },
  compact: boolean,
  landscape = false,
): { readonly lines: number; readonly cap: number; readonly wide: number } {
  const m = landscape ? LANDSCAPE : compact ? COMPACT : FULL;
  const least = m.lines * o.line;
  const grows = Math.max(CAP_LINES * o.line, o.pane * CAP_SHARE);
  return {
    lines: m.lines,
    cap: Math.round(Math.max(least, Math.min(grows, o.pane - o.chrome - m.keep))),
    wide: Math.round(Math.max(least, o.pane - o.chrome - m.peek)),
  };
}

/**
 * Measure the reading column the composer stands in, while it stands. `aside`: the reply is put aside as a line.
 * Answers whether the dock is compact; `null` before the first measure.
 */
export function useDock(
  composer: RefObject<HTMLElement | null>,
  phone: boolean,
  aside: boolean,
  landscape: boolean,
): boolean | null {
  const running = useReplyRunState() !== null;
  const [compact, setCompact] = useState<boolean | null>(phone && !running ? true : null);
  useLayoutEffect(() => {
    const el = composer.current;
    const sheet = el?.closest<HTMLElement>('.oh-sheet[data-kind="reading"]');
    const win = el?.ownerDocument.defaultView;
    if (!el || !sheet || !win) return undefined;
    let frame = 0;
    /* What the reply is seen in, at the last measure and as it is laid out now. */
    let stood: DockedBoxes = new Map();
    let boxes = stood;
    let files = false;
    const measure = (): void => {
      frame = 0;
      const pane = sheet.clientHeight;
      if (pane === 0) return;
      const bringBack = dockedFieldSeen(el, stood, boxes);
      stood = boxes;
      const had = files;
      files = el.querySelector(".oh-attachroom") !== null;
      const small = phone || pane < COMPACT_BELOW;
      // Use the shorter editor on a phone, but keep the Reply Run panel with Skip and Exit.
      const inlineSend = small && !running;
      setCompact(inlineSend);
      sheet.dataset.dock = aside && !running ? "line" : inlineSend ? "compact" : "full";
      const text = el.querySelector<HTMLElement>(".oh-composer-scroll");
      const thread = sheet.querySelector<HTMLElement>(":scope > .oh-sheet-body");
      if (!text || !thread) return;
      const line = parseFloat(win.getComputedStyle(text).lineHeight) || 27;
      /* The conversation runs on under the dock's top edge: what of it stands over the reply is what is kept. */
      const dock = sheet.querySelector<HTMLElement>(":scope > .oh-sheet-dock");
      /* Only the jump button in the foot reads the dock's height: write it there, on the foot alone. Every letter
         sits on the sheet, and a variable written there restyles them all. */
      const foot = sheet.querySelector<HTMLElement>(":scope > .oh-sheet-foot");
      const under = dock ? Math.max(0, -parseFloat(win.getComputedStyle(dock).marginTop) || 0) : 0;
      /* Everything of the column that is neither the conversation nor the text, all read before the write below. */
      const dockH = dock ? dock.offsetHeight : 0;
      const threadH = thread.clientHeight;
      const textH = text.clientHeight;
      const chrome = pane - (threadH - under) - textH;
      const room = dockRoom({ pane, chrome, line }, small, small && landscape);
      /* The way to the latest letter stands over the dock, not over the reply's foot. */
      if (dock && foot) foot.style.setProperty("--oh-sheet-dock-h", `${dockH}px`);
      el.style.setProperty("--oh-dock-min", String(room.lines));
      el.style.setProperty("--oh-dock-cap", `${room.cap}px`);
      el.style.setProperty("--oh-dock-wide", `${room.wide}px`);
      bringBack?.();
      /* The last file is off: what scrolled above the text is laid out in full again, and the caret with it. */
      if (had && !files) showWrittenLine(el);
    };
    const schedule = (): void => {
      if (!frame) frame = win.requestAnimationFrame(measure);
    };
    measure();
    const watch =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            boxes = dockedBoxes(el);
            schedule();
          })
        : null;
    watch?.observe(sheet);
    watch?.observe(el);
    const text = el.querySelector(".oh-composer-scroll");
    if (text) watch?.observe(text);
    return () => {
      if (frame) win.cancelAnimationFrame(frame);
      watch?.disconnect();
      delete sheet.dataset.dock;
    };
  }, [composer, phone, aside, landscape, running]);
  return compact;
}

const AT_END = 56;

/**
 * An explicit reply brings the latest message into view. A restored draft keeps the reader's landing.
 * Only the bottom edge needs to follow the dock as it grows. `newestFirst`: the order the reading column shows.
 */
export function useThreadLanding(
  composer: RefObject<HTMLElement | null>,
  bringToLatest: boolean,
  newestFirst: boolean,
): void {
  useLayoutEffect(() => {
    const el = composer.current;
    const port = el
      ?.closest('.oh-sheet[data-kind="reading"]')
      ?.querySelector<HTMLElement>("[data-reading-scroll]");
    if (!el || !port) return undefined;
    if (newestFirst) {
      if (bringToLatest && port.scrollTop !== 0) scrollProgrammatically(port, 0);
      return undefined;
    }
    if (typeof ResizeObserver !== "function") return undefined;
    let atEnd = bringToLatest || port.scrollHeight - port.scrollTop - port.clientHeight < AT_END;
    const toEnd = (): void => scrollProgrammatically(port, port.scrollHeight - port.clientHeight);
    const onScroll = (): void => {
      // A scroll from our last landing can arrive after the letters have grown again.
      if (bringToLatest && stampLive(port)) return;
      const gap = port.scrollHeight - port.scrollTop - port.clientHeight;
      atEnd = bringToLatest ? gap <= 1 : gap < AT_END;
    };
    if (bringToLatest) toEnd();
    port.addEventListener("scroll", onScroll, { passive: true });
    const watch = new ResizeObserver(() => {
      if (atEnd) toEnd();
    });
    watch.observe(el);
    watch.observe(port);
    // A letter can grow without changing the viewport or the editor.
    if (bringToLatest) {
      for (const child of port.children) watch.observe(child);
    }
    return () => {
      port.removeEventListener("scroll", onScroll);
      watch.disconnect();
    };
  }, [composer, bringToLatest, newestFirst]);
}
