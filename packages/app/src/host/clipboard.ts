/**
 * One pending copy at a time in `holder`: the same text still pending means this press starts nothing; any other
 * text starts now and supersedes the old attempt. `finish` runs once, with the write's word, only for the newest.
 */
export async function copyOnce(
  holder: { current: { text: string } | null },
  text: string,
  write: (text: string) => Promise<boolean>,
  finish: (ok: boolean) => void,
): Promise<void> {
  if (holder.current?.text === text) return;
  const attempt = { text };
  holder.current = attempt;
  let ok = false;
  try {
    ok = await write(text);
  } catch {
    // The write stays undone when the host refuses it.
  }
  if (holder.current !== attempt) return;
  holder.current = null;
  finish(ok);
}

/** Copy exactly the text handed over and report whether the window accepted the write. */
export async function copyText(win: Window, text: string): Promise<boolean> {
  try {
    const clipboard = win.navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) return false;
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
