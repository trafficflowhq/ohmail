export function mailWidgetFragment(action: string, letter?: string): string | null {
  if (action === "ohbox") return "#/ohbox";
  if (action === "screener") return "#/screener";
  if (action === "reads") return "#/reads";
  if (action === "receipts") return "#/receipts";
  if (action === "later") return "#/triage/reply";
  if (!letter || !/^[A-Za-z0-9._:-]{1,128}$/.test(letter)) return null;
  return `#/${action.startsWith("a") ? "triage/reply" : "ohbox"}/m/${encodeURIComponent(letter)}`;
}
