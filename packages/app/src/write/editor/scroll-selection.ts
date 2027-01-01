import type { EditorView } from "@tiptap/pm/view";
import {
  scrollIntoViewProgrammatically,
  scrollProgrammatically,
} from "@ohmail/app-logic/session/programmatic-scroll";

export function writingCaretRect(editable: HTMLElement, selection: Selection): DOMRect | undefined {
  const { focusNode, focusOffset } = selection;
  if (!focusNode || !editable.contains(focusNode)) return;
  const range = editable.ownerDocument.createRange();
  range.setStart(focusNode, focusOffset);
  range.collapse(true);
  const caret = range.getBoundingClientRect();
  if (caret.height) return caret;
  // The trailing break carries the empty line when the browser gives a collapsed range no box.
  const line = focusNode.childNodes[focusOffset];
  if (line instanceof HTMLBRElement) return line.getBoundingClientRect();
  // WebKit also places the caret just after a text child, a boundary with no rect of its own.
  let previous = focusNode.childNodes[focusOffset - 1];
  while (previous?.lastChild) previous = previous.lastChild;
  if (previous instanceof Text && previous.length) {
    range.setStart(previous, previous.length - 1);
    range.setEnd(previous, previous.length);
    return range.getBoundingClientRect();
  }
}

/** Rects are viewport pixels; scrollTop is in the scrollport's own (possibly zoomed) CSS pixels. */
export function revealWritingRect(
  port: HTMLElement,
  rect: Pick<DOMRect, "top" | "bottom">,
  margin = 0,
): void {
  const bounds = port.getBoundingClientRect();
  if (!bounds.height || rect.bottom - rect.top > bounds.height) return;
  const scale = bounds.height / parseFloat(getComputedStyle(port).height);
  const top = (rect.top - bounds.top) / scale - margin;
  const bottom = (rect.bottom - bounds.bottom) / scale + margin;
  const delta = top < 0 ? Math.floor(top) : Math.max(0, Math.ceil(bottom));
  const to = Math.max(0, port.scrollTop + delta);
  if (to !== port.scrollTop) scrollProgrammatically(port, to);
}

/** The caret's box: the browser's own where it stands at the selection's head, else what the editor works out. */
function caretOf(view: EditorView): Pick<DOMRect, "top" | "bottom"> {
  const selection = view.dom.ownerDocument.getSelection();
  const native =
    selection?.focusNode &&
    view.dom.contains(selection.focusNode) &&
    view.posAtDOM(selection.focusNode, selection.focusOffset) === view.state.selection.head
      ? writingCaretRect(view.dom, selection)
      : undefined;
  return native ?? view.coordsAtPos(view.state.selection.head);
}

/** Whether the line being written is on screen: inside the window and every box that scrolls or cuts around it. */
export function writingLineInView(view: EditorView): boolean {
  const caret = caretOf(view);
  const win = view.dom.ownerDocument.defaultView;
  if (!win || caret.top < -1 || caret.bottom > win.innerHeight + 1) return false;
  for (let box = view.dom.parentElement; box !== null; box = box.parentElement) {
    if (win.getComputedStyle(box).overflowY === "visible") continue;
    const bounds = box.getBoundingClientRect();
    if (caret.top < bounds.top - 1 || caret.bottom > bounds.bottom + 1) return false;
  }
  return true;
}

export function revealWritingSelection(view: EditorView): boolean {
  const port = view.dom.closest<HTMLElement>(".oh-composer-scroll");
  if (!view.editable || !port || !port.offsetHeight) return false;
  const caret = caretOf(view);
  // A pixel inside either edge leaves room for fractional font metrics and rounded scroll offsets.
  revealWritingRect(port, caret, 1);
  const paper = port.closest<HTMLElement>(".oh-sheet-dock .oh-composer");
  if (paper && paper.scrollHeight > paper.clientHeight + 1) revealInPaper(paper, caretOf(view));
  const box = port.parentElement;
  if (box?.closest("[data-reading-scroll]") && !box.closest("[data-writing-keyboard]")) {
    scrollIntoViewProgrammatically(box, { block: "nearest", inline: "nearest" });
  }
  return true;
}

/** What scrolls in a docked reply, the innermost first: its text, its lines above the text once files stand below, and
    its own paper; each with the height it is seen at. */
export type DockedBoxes = ReadonlyMap<HTMLElement, number>;

export function dockedBoxes(composer: HTMLElement): DockedBoxes {
  const inner = composer.querySelectorAll<HTMLElement>(".oh-composer-scroll, .oh-composer-envelope");
  return new Map([...inner, composer].map((box) => [box, box.getBoundingClientRect().height]));
}

/**
 * What a docked reply is seen in became lower, by a keyboard, a window or a file below the text: the line or field
 * being written in is brought back into view, if it was in view while the boxes stood as high as `stood` says. Whoever
 * had scrolled away from it keeps the place they were reading, and Send where they had brought it. `null`: nothing
 * became lower, or nothing is to be brought back.
 */
export function dockedFieldSeen(
  composer: HTMLElement,
  stood: DockedBoxes,
  now: DockedBoxes,
): (() => void) | null {
  if (![...now].some(([box, height]) => height < (stood.get(box) ?? 0) - 1)) return null;
  const line = writtenLine(composer)?.();
  if (!line) return null;
  const field = composer.ownerDocument.activeElement;
  for (const box of [...stood.keys()].filter((held) => held.contains(field))) {
    const height = stood.get(box)!;
    const { top } = box.getBoundingClientRect();
    // Lines that only wrap the reply's parts have no height of their own.
    if (height > 0 && (line.top < top - 1 || line.bottom > top + height + 1)) return null;
  }
  return () => showWrittenLine(composer);
}

/** The line a reply is written in, or what of it holds the keyboard, measured at each call; nothing while that is elsewhere. */
function writtenLine(composer: HTMLElement): (() => DOMRect) | null {
  const doc = composer.ownerDocument;
  const field = doc.activeElement;
  if (!(field instanceof HTMLElement) || !composer.contains(field)) return null;
  return () => {
    const selection = field.isContentEditable ? doc.getSelection() : null;
    return (selection && writingCaretRect(field, selection)) || field.getBoundingClientRect();
  };
}

/** Bring it into view in each box of the reply it is seen through, the innermost first. */
export function showWrittenLine(composer: HTMLElement): void {
  const at = writtenLine(composer);
  const field = composer.ownerDocument.activeElement as HTMLElement;
  if (!at) return;
  for (const box of dockedBoxes(composer).keys()) {
    if (!box.contains(field)) continue;
    if (box === composer) revealInPaper(box, at());
    else if (box.scrollHeight > box.clientHeight)
      revealWritingRect(box, at(), field.isContentEditable ? 1 : 0);
  }
}

/** In the reply's paper a line stands clear of the edge by its own height: what is written next is seen too. */
function revealInPaper(paper: HTMLElement, line: Pick<DOMRect, "top" | "bottom">): void {
  revealWritingRect(paper, line, line.bottom - line.top);
}
