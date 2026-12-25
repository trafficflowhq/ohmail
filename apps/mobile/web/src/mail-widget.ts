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
