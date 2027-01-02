import { holdFilesForRestart, restartHold, subscribeRestartHold } from "@ohmail/app-logic/doors/app-update";
import { HOLD_RENEW_MS } from "./update-cadence.js";

const CHANNEL = "ohmail:held-files";
/** A window that ended without a word is believed this long: twice its own renewal, as the shell believes the main window. */
const BELIEVED_MS = 2 * HOLD_RENEW_MS;

type Word = { from: string; holds: boolean };

/**
 * FILES PICKED IN ANOTHER WINDOW HOLD THE RESTART TOO. They live in that window's memory only, and the shell takes a hold
 * from the main window alone: with a letter popped out, or a second mail window, "Restart to update" went ahead and the
 * letter came back without its files. Each other window says while it holds some, and the main window holds for it.
 */
export function shareHeldFiles(main: boolean): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  let channel: BroadcastChannel;
  // A webview may expose the constructor and still refuse to open a channel; that costs only this window.
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    return () => {};
  }
  return main ? holdForOthers(channel) : tellMain(channel);
}

function tellMain(channel: BroadcastChannel): () => void {
  const from = crypto.randomUUID();
  let renewal: ReturnType<typeof setInterval> | undefined;
  const tell = (holds: boolean): void => channel.postMessage({ from, holds } satisfies Word);
  const heed = (holds: boolean): void => {
    if (holds === (renewal !== undefined)) return;
    clearInterval(renewal);
    renewal = holds ? setInterval(() => tell(true), HOLD_RENEW_MS) : undefined;
    tell(holds);
  };
  const off = subscribeRestartHold((why) => heed(why !== null));
  heed(restartHold() !== null);
  const gone = (): void => heed(false);
  window.addEventListener("pagehide", gone);
  return () => {
    off();
    gone();
    window.removeEventListener("pagehide", gone);
    channel.close();
  };
}

function holdForOthers(channel: BroadcastChannel): () => void {
  const windows = new Map<string, () => void>();
  channel.onmessage = ({ data }: MessageEvent<Word>) => {
    const before = windows.get(data.from);
    windows.delete(data.from);
    if (data.holds) {
      const release = holdFilesForRestart();
      const silent = setTimeout(() => { windows.delete(data.from); release(); }, BELIEVED_MS);
      windows.set(data.from, () => { clearTimeout(silent); release(); });
    }
    // After the new hold, so that a renewal never lets go in between.
    before?.();
  };
  return () => {
    channel.close();
    for (const release of windows.values()) release();
    windows.clear();
  };
}
