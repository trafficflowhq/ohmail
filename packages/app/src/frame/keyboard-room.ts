import { uiZoom } from "@ohmail/app-logic/geometry";
import { scrollIntoViewProgrammatically, stampLive } from "@ohmail/app-logic/session/programmatic-scroll";
import type { KeyboardReading, Signal } from "../host/signals.js";

const MIN_KEYBOARD = 100;
/** The keys' height and the window's are rounded apart. */
const ROUNDED = 2;

/** Whether everything around it still stands where the app scrolled it to a frame ago: no person moved it since. */
const untouched = (field: Element): boolean => {
  for (let box = field.parentElement; box; box = box.parentElement) if (!stampLive(box)) return false;
  return true;
};

/**
 * The field being written, brought back when the keys take room: it is tapped first, and they come over it, at times in
 * the same frame. A page scrolled away from it since stays. The reply does this for itself.
 */
function writtenField(win: Window & typeof globalThis) {
  let field: Element | null = null;
  let seen = false;
  let again = false;
  const watch = win.IntersectionObserver
    ? new win.IntersectionObserver((entries) => (seen = entries.at(-1)!.intersectionRatio > 0.5), {
        threshold: [0, 0.5, 1],
      })
    : null;
  return {
    at(active: Element | null) {
      const next = active?.matches("input, textarea") && !active.closest(".oh-composer") ? active : null;
      if (next === field) return;
      watch?.disconnect();
      field = next;
      seen = true;
      again = false;
      if (next) watch?.observe(next);
    },
    /** The room as it is drawn now; `true` asks for one more frame, when what follows the window's height is drawn too. */
    roomed(lower: boolean): boolean {
      const back = field !== null && ((lower && seen) || (again && untouched(field)));
      if (back) scrollIntoViewProgrammatically(field!, { block: "nearest" });
      again = back && lower;
      return again;
    },
    stop: () => watch?.disconnect(),
  };
}

/**
 * The part of the frame still under the keys after the browser has resized its own view: `--fr-keyboard-cover` for
 * the frame, and `--kb` for every sheet and menu that stands on the keys.
 */
export function watchKeyboardRoom(root: HTMLElement, keyboard: Signal<KeyboardReading | null>): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) return () => undefined;

  const viewport = win.visualViewport;
  let width = win.innerWidth;
  let height = win.innerHeight;
  /* Whether this host's window ended above the keys when they were last up: turned with them, it still does. */
  let ends = false;
  /* The height it was turned to with the keys up: their own new height may be told after the window's. */
  let turned = -1;
  let frame = 0;
  const written = writtenField(win);
  let room = height;
  const stood = root.style.getPropertyValue("--kb");
  const clear = () => {
    if (!root.hasAttribute("data-keys-up")) return;
    root.removeAttribute("data-keys-up");
    root.style.removeProperty("--fr-keyboard-cover");
    if (stood) root.style.setProperty("--kb", stood);
    else root.style.removeProperty("--kb");
  };
  const say = (covered: string) => {
    if (!root.hasAttribute("data-keys-up")) root.setAttribute("data-keys-up", "");
    for (const name of ["--fr-keyboard-cover", "--kb"])
      if (root.style.getPropertyValue(name) !== covered) root.style.setProperty(name, covered);
  };
  const measure = () => {
    frame = 0;
    const native = keyboard.read()?.height ?? 0;
    const layout = win.innerHeight;
    const pinched = (viewport?.scale ?? 1) !== 1;
    /* A pinched view's measures say nothing about the keys: what was said before stands while they are up. */
    if (pinched && native && root.hasAttribute("data-keys-up")) return;
    if (width !== win.innerWidth) {
      width = win.innerWidth;
      turned = ends && native ? layout : -1;
      if (!native || Math.abs(height - layout - native) > MIN_KEYBOARD) height = layout;
    }
    if (turned !== layout) turned = -1;
    else if (native) height = layout + native;
    const visual = viewport?.height ?? layout;
    /* What the browser took from its view for the keys; a page panned under them covers less of its foot. */
    const taken = !pinched && layout - visual > MIN_KEYBOARD;
    const cover = pinched ? 0 : Math.max(0, layout - visual - (viewport?.offsetTop ?? 0));
    const active = doc.activeElement;
    const editing = active?.matches(
      "input:not([readonly]), textarea:not([readonly]), [contenteditable=true], [contenteditable=plaintext-only]",
    );
    const given = Math.max(0, height - layout);
    const left = Math.max(0, native - given);
    const remaining = left > ROUNDED ? left : 0;
    /* Turned, the phone may tell the keys' new height first: only a window they do not shorten runs on under them. */
    if (native && (remaining === 0 || given <= ROUNDED)) ends = given > MIN_KEYBOARD;
    // A focused field can gain unobscured room; a same-width shrink must wait for the keys.
    const roomy = editing && layout > height && cover === 0 && !pinched;
    if (native === 0 && (!editing || roomy)) height = layout;
    written.at(editing ? active : null);
    const up = native > 0 || (editing === true && taken);
    const covered = !up ? 0 : taken ? cover : Math.max(cover, remaining);
    /* The window may end above the keys before they are told: it is lower then, and laid out anew once they are. */
    const lower = layout - covered < room || (up && !root.hasAttribute("data-keys-up"));
    room = layout - covered;
    /* A text size chosen for the page enlarges every length written into it, and the window's measures are not. */
    if (up) say(`${covered / uiZoom(doc)}px`);
    else clear();
    if (written.roomed(lower)) schedule();
  };
  const schedule = () => {
    if (!frame) frame = win.requestAnimationFrame(measure);
  };
  const restored = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) schedule();
  };
  const stop = keyboard.subscribe(schedule);
  win.addEventListener("resize", schedule);
  win.addEventListener("pageshow", restored);
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  doc.addEventListener("focusin", schedule);
  doc.addEventListener("focusout", schedule);
  measure();
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    written.stop();
    stop();
    win.removeEventListener("resize", schedule);
    win.removeEventListener("pageshow", restored);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    doc.removeEventListener("focusin", schedule);
    doc.removeEventListener("focusout", schedule);
    clear();
  };
}
