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
  if (delta) scrollProgrammatically(port, port.scrollTop + delta);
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
  const box = port.parentElement;
  if (box?.closest("[data-reading-scroll]") && !box.closest("[data-writing-keyboard]")) {
    scrollIntoViewProgrammatically(box, { block: "nearest", inline: "nearest" });
  }
  return true;
}
