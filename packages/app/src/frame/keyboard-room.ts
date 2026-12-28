import type { KeyboardReading, Signal } from "../host/signals.js";

const MIN_KEYBOARD = 100;

/** The part of the frame still under the keys after the browser has resized its own view. */
export function watchKeyboardRoom(root: HTMLElement, keyboard: Signal<KeyboardReading | null>): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return () => undefined;

  const viewport = win.visualViewport;
  let width = win.innerWidth;
  let height = win.innerHeight;
  let frame = 0;
  const clear = () => {
    root.removeAttribute("data-keys-up");
    root.style.removeProperty("--fr-keyboard-cover");
  };
  const measure = () => {
    frame = 0;
    const native = keyboard.read()?.height ?? 0;
    const layout = win.innerHeight;
    if (width !== win.innerWidth) {
      width = win.innerWidth;
      if (!native || Math.abs(height - layout - native) > MIN_KEYBOARD) height = layout;
    }
    const visual = viewport?.height ?? layout;
    const cover = Math.max(0, layout - visual - (viewport?.offsetTop ?? 0));
    const active = doc.activeElement;
    const editing = active?.matches(
      "input:not([readonly]), textarea:not([readonly]), [contenteditable=true]",
    );
    const remaining = Math.max(0, native - Math.max(0, height - layout));
    // A focused field can gain unobscured room; a same-width shrink must wait for the keys.
    const roomy = editing && layout > height && cover === 0 && (viewport?.scale ?? 1) === 1;
    if (native === 0 && (!editing || roomy)) height = layout;
    if ((viewport?.scale ?? 1) !== 1 || (!native && !(editing && cover > MIN_KEYBOARD))) {
      clear();
      return;
    }
    root.setAttribute("data-keys-up", "");
    root.style.setProperty(
      "--fr-keyboard-cover",
      `${cover > MIN_KEYBOARD ? cover : Math.max(cover, remaining)}px`,
    );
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
