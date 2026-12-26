export function mailWidgetFragment(action: string, letter?: string): string | null {
  if (action === "ohbox") return "#/ohbox";
  if (action === "screener") return "#/screener";
  if (action === "reads") return "#/reads";
  if (action === "receipts") return "#/receipts";
  if (action === "later") return "#/later";
  if (!letter || !/^[A-Za-z0-9._:-]{1,128}$/.test(letter)) return null;
  // The alphabet above has no path or query delimiters, so the letter goes in as it stands.
  return `#/${action.startsWith("a") ? "later" : "ohbox"}/m/${letter}`;
}

export function makeMailWidgetOpener(
  resolve: (generation: string, action: string) => Promise<string | undefined>,
  push: (fragment: string) => void,
): (generation: string, action: string) => Promise<void> {
  // A newer tap supersedes an older one, even when the older finishes after it.
  let taps = 0;
  return async (generation, action) => {
    const tap = ++taps;
    const letter = await resolve(generation, action).catch(() => undefined);
    if (tap !== taps || !letter) return;
    const fragment = mailWidgetFragment(action, letter);
    if (fragment !== null) push(fragment);
  };
}
