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
