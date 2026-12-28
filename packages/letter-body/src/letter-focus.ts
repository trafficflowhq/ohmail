/**
 * A PRESS IN A FRAMED LETTER HANDS THE KEYS BACK. The press moves the focus into the letter's own
 * document, and the app's keys (j, k, Escape, g o) are read on the app's document: WebKit runs no
 * listener in a frame sandboxed without scripts, so nothing can forward them from inside. While the
 * letter holds the focus this looks at it on a short timer; once the press is over the focus goes
 * back to the app, unless the letter holds a link reached with Tab. The timer runs only while a
 * letter holds the focus.
 *
 * A selection stays in the letter's document after the focus leaves it, so copy and select-all are
 * run from the app's side on the letter last pressed (until a press in the app): mod+c while the
 * app's own selection is empty copies the letter's, and mod+a with the focus at the page root
 * selects the whole letter. A press in the letter drops a selection left in the app, so the app's
 * own selection is empty then. Tab can resume traversal inside the letter after a press.
 *
 * The app's own menu over a letter (the desktop opens it where the engine's would have opened,
 * `engine-menu.ts`) runs the same Copy and Select all ({@link copyLetterSelection},
 * {@link selectWholeLetter}), and its letter counts as the one last pressed, so mod+c copies it after.
 */

/** The frame a letter's own HTML is drawn in (`MessageBody.tsx`). */
export const LETTER_FRAME = "iframe.mb-frame";
/** How often the letter is looked at while it holds the focus and the window is in front. */
export const LETTER_FOCUS_POLL_MS = 100;
/** And while the window is not in front: no focus is taken back then, so slowly. */
const AWAY_POLL_MS = 1000;

const focusedFrame = (doc: Document): HTMLIFrameElement | null => {
  const a = doc.activeElement;
  return a instanceof HTMLIFrameElement && a.matches(LETTER_FRAME) && a.isConnected ? a : null;
};

/** Does the letter still want the keys: a press under way, or a link reached with Tab. */
export function letterKeepsFocus(frame: HTMLIFrameElement): boolean {
  const inner = frame.contentDocument;
  if (!inner) return false;
  try {
    // The root is `:active` while any press in the document is under way.
    if (inner.documentElement?.matches(":active")) return true;
  } catch { /* an engine without `:active` in selectors */ }
  const el = inner.activeElement;
  if (el && el !== inner.body && el !== inner.documentElement) {
    try {
      return el.matches(":focus-visible");
    } catch {
      return true;
    }
  }
  return false;
}

function watchLetterFocus(win: Window, every = LETTER_FOCUS_POLL_MS) {
  const doc = win.document;
  let timer: number | null = null;
  /** The letter last pressed, until a press in the app. */
  let last: HTMLIFrameElement | null = null;
  /** A collapse this handler left behind, so the next arrow can extend from there. */
  let collapsedAt: { frame: HTMLIFrameElement; node: Node; offset: number } | null = null;
  const look = (): void => {
    timer = null;
    const frame = focusedFrame(doc);
    if (!frame) return;
    if (frame !== last) collapsedAt = null;
    last = frame;
    /* A press in the letter ends a selection left in the app, as a press anywhere on one page ends the last one. Left
       standing, it took the copy key once the keys came back to the app: the letter's highlighted text stayed behind and
       the clipboard got the app's old selection, often one invisible word or space (a double-click on a heading, the
       word macOS picks for a context click). Shift with an arrow extended it instead of the letter's, too. */
    clearPageSelection(doc);
    if (!doc.hasFocus()) {
      timer = win.setTimeout(look, AWAY_POLL_MS);
      return;
    }
    if (letterKeepsFocus(frame)) {
      timer = win.setTimeout(look, every);
      return;
    }
    frame.blur();
    win.focus();
  };
  const onBlur = (): void => {
    if (timer === null && focusedFrame(doc)) timer = win.setTimeout(look, every);
  };
  const onPress = (): void => {
    last = null;
    collapsedAt = null;
  };
  const onKey = (e: KeyboardEvent): void => {
    // A key of a character being composed belongs to the input method, and a cancelled key belongs
    // to whoever cancelled it: no handoff, no copy, no select-all. The letter last pressed stays.
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) {
      collapsedAt = null;
      return;
    }
    // One rule for all letter shortcuts: a letter that is gone or covered by a sheet (an ancestor
    // inert) takes nothing. The memory stays, so the same letter can resume after the sheet leaves.
    if (!last?.isConnected || last.closest("[inert]")) {
      collapsedAt = null;
      return;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const target = last;
      if (
        (doc.activeElement === doc.body || doc.activeElement === doc.documentElement) &&
        target.contentDocument?.querySelector("a[href]")
      ) {
        // Let the browser continue from its position inside the letter after the focus handoff.
        target.focus({ preventScroll: true });
      }
      collapsedAt = null;
      return;
    }
    // After the handoff the browser would extend the page selection instead of the letter's.
    const shiftArrow = e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey &&
      (doc.activeElement === doc.body || doc.activeElement === doc.documentElement) &&
      (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown");
    // A keydown outside this path drops the memory; it only serves the next arrow of a pair.
    if (!shiftArrow) collapsedAt = null;
    if (shiftArrow) {
      const selected = last.contentDocument?.getSelection();
      if (selected && !selected.isCollapsed && doc.getSelection()?.isCollapsed && selected.anchorNode && selected.modify) {
        const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
        const direction = vertical ? (e.key === "ArrowUp" ? "backward" : "forward")
          : (e.key === "ArrowLeft" ? "left" : "right");
        // Move the focus end explicitly. Extending a double-clicked word can flip its anchor.
        const { anchorNode, anchorOffset } = selected;
        selected.collapse(selected.focusNode, selected.focusOffset);
        selected.modify("move", direction, vertical ? "line" : "character");
        if (selected.focusNode) {
          selected.setBaseAndExtent(anchorNode, anchorOffset, selected.focusNode, selected.focusOffset);
          // Remember where this left the caret, so the next arrow of the pair extends from there.
          collapsedAt = last && selected.isCollapsed && selected.anchorNode
            ? { frame: last, node: selected.anchorNode, offset: selected.anchorOffset }
            : null;
        }
        e.preventDefault();
        return;
      }
      // A collapse this handler left behind, still there: extend from it instead of the page's way.
      if (collapsedAt && last === collapsedAt.frame && selected &&
          selected.anchorNode === collapsedAt.node && selected.anchorOffset === collapsedAt.offset &&
          doc.getSelection()?.isCollapsed && selected.modify) {
        const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
        const direction = vertical ? (e.key === "ArrowUp" ? "backward" : "forward")
          : (e.key === "ArrowLeft" ? "left" : "right");
        const { node, offset } = collapsedAt;
        selected.collapse(node, offset);
        selected.modify("move", direction, vertical ? "line" : "character");
        if (selected.focusNode) selected.setBaseAndExtent(node, offset, selected.focusNode, selected.focusOffset);
        // At the letter's edge nothing moved: the starting point stays for the arrow that turns back.
        if (!selected.isCollapsed) collapsedAt = null;
        e.preventDefault();
        return;
      }
      collapsedAt = null;
    }
    if (e.ctrlKey === e.metaKey || e.altKey || e.shiftKey) return;
    const key = e.key?.toLowerCase();
    if (key !== "c" && key !== "a") return;
    const inner = last.contentDocument;
    if (!inner?.body || focusedFrame(doc)) return;
    const a = doc.activeElement;
    if (key === "c") {
      const own = doc.getSelection();
      const editable = a instanceof HTMLElement && (a.isContentEditable || a.matches("input, textarea, select"));
      if (editable || (own && !own.isCollapsed) || (inner.getSelection()?.isCollapsed ?? true)) return;
      if (copyFrom(doc, inner)) e.preventDefault();
      else last.focus();
      return;
    }
    if (a && a !== doc.body && a !== doc.documentElement) return;
    e.preventDefault();
    selectWholeLetter(last);
  };
  /** The app's menu over a letter makes it the letter last pressed, after the press on the menu. */
  const pick = (frame: HTMLIFrameElement): void => {
    last = frame;
    collapsedAt = null;
  };
  win.addEventListener("blur", onBlur);
  win.addEventListener("keydown", onKey, true);
  doc.addEventListener("mousedown", onPress, true);
  // A pen or touch press may arrive without a following mousedown; it must end the letter too.
  doc.addEventListener("pointerdown", onPress, true);
  const stop = () => {
    win.removeEventListener("blur", onBlur);
    win.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("mousedown", onPress, true);
    doc.removeEventListener("pointerdown", onPress, true);
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  };
  return { stop, wake: onBlur, pick };
}

/** Copy the letter's selection from the app's side. Answers whether a copy ran. */
function copyFrom(doc: Document, inner: Document): boolean {
  // Firefox copies from the focused document even for a command on the letter.
  const supply = (event: ClipboardEvent) => {
    const text = inner.getSelection()?.toString();
    if (!text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };
  doc.addEventListener("copy", supply);
  // A page command may be absent or refuse (a sandboxed frame): the letter's own still gets a turn.
  const attempt = (target: Document): boolean => {
    try {
      return target.execCommand("copy");
    } catch {
      return false;
    }
  };
  try {
    return attempt(doc) || attempt(inner);
  } finally {
    doc.removeEventListener("copy", supply);
  }
}

/** Does the letter hold selected text. */
export function letterHoldsSelection(frame: HTMLIFrameElement): boolean {
  return !(frame.contentDocument?.getSelection()?.isCollapsed ?? true);
}

/** The menu's Copy: the letter's selected text, as mod+c copies it. Answers whether a copy ran. */
export function copyLetterSelection(frame: HTMLIFrameElement): boolean {
  const inner = frame.contentDocument;
  pickLetter(frame);
  if (!inner || !letterHoldsSelection(frame)) return false;
  return copyFrom(frame.ownerDocument, inner);
}

/** The menu's Select all: the whole letter, as mod+a selects it. */
export function selectWholeLetter(frame: HTMLIFrameElement): void {
  const inner = frame.contentDocument;
  pickLetter(frame);
  const own = inner?.getSelection();
  if (!inner?.body || !own) return;
  own.selectAllChildren(inner.body);
  // Only once the letter really holds the selection: a later page selection is the page's own.
  if (!own.isCollapsed) clearPageSelection(frame.ownerDocument);
}

function clearPageSelection(doc: Document): void {
  const own = doc.getSelection();
  if (own && !own.isCollapsed) own.removeAllRanges();
}

function pickLetter(frame: HTMLIFrameElement): void {
  const win = frame.ownerDocument.defaultView;
  if (win) watchers.get(win)?.pick(frame);
}

/** Firefox fires focus inside the letter without always blurring the containing window. */
export function armLetterFocus(frame: HTMLIFrameElement): () => void {
  const inner = frame.contentWindow;
  const outer = frame.ownerDocument.defaultView;
  const wake = () => outer && watchers.get(outer)?.wake();
  inner?.addEventListener("focus", wake);
  return () => inner?.removeEventListener("focus", wake);
}

/** One watcher per window, however many letters are mounted. */
const watchers = new WeakMap<Window, { count: number } & ReturnType<typeof watchLetterFocus>>();

export function holdLetterFocusWatch(win: Window): () => void {
  const held = watchers.get(win) ?? { count: 0, ...watchLetterFocus(win) };
  held.count += 1;
  watchers.set(win, held);
  return () => {
    held.count -= 1;
    if (held.count === 0) {
      held.stop();
      watchers.delete(win);
    }
  };
}
