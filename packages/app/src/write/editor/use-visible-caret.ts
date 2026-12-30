import { useEffect } from "react";
import type { Editor } from "@tiptap/react";
import { writingLineInView } from "./scroll-selection.js";

/** A turned or folded page is looked at this often, and stands still once it was alike so many times in a row. */
const LOOK_MS = 60;
const ALIKE = 2;
const LOOKS = 30;
/** What a person does with the page. */
const PERSON = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
/** How long a scroll rests before the line is looked for. */
const SCROLL_REST_MS = 100;

/**
 * THE LINE BEING WRITTEN STAYS IN VIEW when the room around it changes under it. Two things change it: a paste can wrap
 * the draft action onto another row after the editor first revealed the caret, and a phone folds or turns. Only a
 * caret that was in view is brought back: a change while the person reads the letters above leaves them there.
 */
export function useVisibleCaret(editor: Editor | null) {
  useEffect(() => {
    if (!editor || typeof ResizeObserver !== "function") return;
    const port = editor.view.dom.closest(".oh-composer-scroll");
    const win = port?.ownerDocument.defaultView;
    if (!port || !win) return;
    const reveal = (): void => {
      if (editor.isFocused && editor.state.selection.empty) editor.commands.scrollIntoView();
    };
    let edited = false;
    /* The edit's own resize is observed in the frame that draws it; the mark ends with the next one. */
    const onUpdate = (): void => {
      edited = true;
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => (edited = false)));
    };
    editor.on("update", onUpdate);
    const watch = new ResizeObserver(() => {
      if (edited) reveal();
    });
    watch.observe(port);
    const release = watchTurn(editor, win, reveal);
    return () => {
      watch.disconnect();
      editor.off("update", onUpdate);
      release();
    };
  }, [editor]);
}

/** After a change of the window's width, once the page stands still: the reveal, if the line was in view before. */
function watchTurn(editor: Editor, win: Window, reveal: () => void): () => void {
  let width = win.innerWidth;
  let inView = true;
  let looking = 0;
  const shape = (): string => {
    const { top, bottom } = editor.view.dom.getBoundingClientRect();
    return [win.innerWidth, win.innerHeight, top, bottom].join(" ");
  };
  const stop = (): void => {
    win.clearTimeout(looking);
    looking = 0;
    width = win.innerWidth;
  };
  const wait = (last: string, alike: number, left: number): void => {
    looking = win.setTimeout(() => {
      const now = shape();
      const same = now === last ? alike + 1 : 0;
      if (same < ALIKE && left > 0) return wait(now, same, left - 1);
      stop();
      if (inView) reveal();
      else note();
    }, LOOK_MS);
  };
  /* Read while the page keeps its width: scrolls that the turn itself makes say nothing about the person. */
  const note = (): void => {
    if (looking === 0 && win.innerWidth === width && !editor.isDestroyed)
      inView = writingLineInView(editor.view);
  };
  /* A key or a press in the text brings its line into view by itself; only a scroll can take it away. */
  const onSelection = (): void => {
    inView = true;
  };
  let resting = 0;
  const onScroll = (): void => {
    win.clearTimeout(resting);
    resting = win.setTimeout(note, SCROLL_REST_MS);
  };
  /* Each step of a window dragged wider starts the wait anew: one reveal at the end. */
  const onResize = (): void => {
    if ((win.innerWidth === width && looking === 0) || editor.isDestroyed) return;
    win.clearTimeout(looking);
    wait(shape(), 0, LOOKS);
  };
  /* Whoever scrolls, presses or types during the wait has the say from here on; a scroll has it at once. */
  const onPerson = (event: Event): void => {
    const scrolls = event.type === "wheel" || event.type === "touchmove";
    if (scrolls) inView = false;
    else if (looking === 0) return;
    stop();
    onScroll();
  };
  const doc = win.document;
  editor.on("selectionUpdate", onSelection);
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  for (const act of PERSON) doc.addEventListener(act, onPerson, { capture: true, passive: true });
  win.addEventListener("resize", onResize, { passive: true });
  return () => {
    win.clearTimeout(looking);
    win.clearTimeout(resting);
    editor.off("selectionUpdate", onSelection);
    doc.removeEventListener("scroll", onScroll, { capture: true });
    for (const act of PERSON) doc.removeEventListener(act, onPerson, { capture: true });
    win.removeEventListener("resize", onResize);
  };
}
