/**
 * THE DOOR'S ROOM ABOVE THE KEYBOARD. The iPhone's web view lays the page out under the keyboard and only its visual
 * viewport shrinks; Android's shrinks the layout itself. The door's stage stands in the window less what the keyboard
 * covers (`--way-keyboard` on the document's root, `placement.css`), so a step's press stays above the keys. The part
 * covered is read from the visual viewport, and from native's height while the viewport has not caught up, as Write's
 * room is (`packages/app/src/write/keyboard-viewport.ts`). Where the layout already shrank, nothing is taken twice.
 */
import type { Signal } from "@ohmail/app/host";
import type { KeyboardReading } from "../../../src/shell/bridge-kinds";

/** Less than this is a viewport's own movement (a bar, a rounding), never a keyboard. */
const KEYBOARD_MIN = 100;
const ROOM = "--way-keyboard";

interface RoomWindow {
  readonly innerHeight: number;
  readonly visualViewport?: {
    readonly height: number;
    readonly offsetTop: number;
    readonly scale: number;
    addEventListener(type: "resize" | "scroll", fn: () => void): void;
    removeEventListener(type: "resize" | "scroll", fn: () => void): void;
  } | null;
  requestAnimationFrame(fn: () => void): number;
  cancelAnimationFrame(id: number): void;
  addEventListener(type: "resize", fn: () => void): void;
  removeEventListener(type: "resize", fn: () => void): void;
}

interface RoomRoot {
  readonly style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
}

/** Keep the door's stage above the keyboard until the returned stop is called. */
export function keyboardRoom(win: RoomWindow, keyboard: Signal<KeyboardReading>, root: RoomRoot): () => void {
  let base = win.innerHeight;
  let frame = 0;
  let taken = "";
  const update = (): void => {
    frame = 0;
    const native = keyboard.read().height;
    const layout = win.innerHeight;
    if (native === 0) base = layout;
    const viewport = win.visualViewport;
    // A pinch's zoom moves the visual viewport: that is no keyboard.
    const covered = viewport && viewport.scale === 1 ? Math.max(0, layout - (viewport.offsetTop + viewport.height)) : 0;
    const shrunk = base - layout > KEYBOARD_MIN;
    const room = covered > KEYBOARD_MIN ? covered : native > 0 && !shrunk ? native : 0;
    const next = room > 0 ? `${Math.round(room)}px` : "";
    if (next === taken) return;
    taken = next;
    if (next === "") root.style.removeProperty(ROOM);
    else root.style.setProperty(ROOM, next);
  };
  const schedule = (): void => {
    if (!frame) frame = win.requestAnimationFrame(update);
  };
  const unsubscribe = keyboard.subscribe(schedule);
  win.visualViewport?.addEventListener("resize", schedule);
  win.visualViewport?.addEventListener("scroll", schedule);
  win.addEventListener("resize", schedule);
  update();
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    unsubscribe();
    win.visualViewport?.removeEventListener("resize", schedule);
    win.visualViewport?.removeEventListener("scroll", schedule);
    win.removeEventListener("resize", schedule);
    root.style.removeProperty(ROOM);
  };
}
