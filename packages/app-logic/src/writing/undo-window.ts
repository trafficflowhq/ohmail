/**
 * UNDO SEND: how long a pressed send waits on this device before it is handed to the mail server.
 * Inside the window Undo takes it back with nothing sent. The window ends early when the page that
 * shows the send is left (the message then goes as a plain Send does), and a send a session left
 * inside it is sent by the next start, once, under its key: a press on Send is never lost and never
 * delivered twice.
 *
 * This file imports nothing, so a suite's setup can name the window without loading the send machine.
 */
export const UNDO_SEND_MS = 5_000;

/**
 * THE ONE SWITCH of sending in the thread: on, a pressed send is a message of its thread from the press on, held
 * for its undo window, and nothing of it is handed to the sidebar's foot. Off is the flow sends had before (a
 * healthy send leaves its editor at once and the sidebar's foot finishes it; no Undo), which stays whole behind
 * this switch until the switch is removed with it.
 */
let inThread = true;

/** Whether a pressed send is drawn in its thread and held for its undo window. */
export const sendsInThread = (): boolean => inThread;

/** The suites of the flow before stand with the switch off; `null` puts it back on. */
export function setSendsInThreadForTest(on: boolean | null): void {
  inThread = on ?? true;
}

let held = UNDO_SEND_MS;

/** The window a send pressed now is held for. */
export const undoSendWindow = (): number => held;

/**
 * The suites read what a send does once it is handed to the server, so they stand without the wait (`0`: a pressed
 * send goes at once, drawn in its thread as it is after the window). The window's own tests put the product's
 * window back with `null`.
 */
export function setUndoSendWindowForTest(ms: number | null): void {
  held = ms ?? UNDO_SEND_MS;
}

/** Allow a slow render and two frames even when the first takes nine seconds. */
export const UNDO_PAINT_LIMIT_MS = 9_100;

/**
 * Called after the queued render commits. The first frame still precedes paint.
 * A hidden document may stop frames entirely, so fall back to the ordinary clock there.
 */
export function afterUndoPaint(doc: Document | undefined, start: () => void): () => void {
  const win = doc?.defaultView;
  if (!doc || !win?.requestAnimationFrame || doc.hidden) {
    start();
    return () => {};
  }
  let active = true;
  let frame = win.requestAnimationFrame(() => {
    if (active) frame = win.requestAnimationFrame(finish);
  });
  function cancel(): void {
    active = false;
    win?.cancelAnimationFrame(frame);
    doc?.removeEventListener("visibilitychange", finish);
  }
  function finish(): void {
    if (!active) return;
    cancel();
    start();
  }
  doc.addEventListener("visibilitychange", finish);
  return cancel;
}
