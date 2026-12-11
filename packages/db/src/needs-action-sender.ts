/**
 * Whether Excluded holds this sender: its exact address, its host,
 * or any parent of the host a person typed (`paperbird.example` covers `mail.paperbird.example`). Never a bare
 * top-level label.
 */
export function isNeedsActionExcluded(address: string, excluded: { has(value: string): boolean }): boolean {
  const a = senderAddressOf(address);
  if (a === null) return false;
  if (excluded.has(a)) return true;
  const labels = a.slice(a.lastIndexOf("@") + 1).split(".");
  for (let i = 0; i <= labels.length - 2; i++) if (excluded.has(labels.slice(i).join("."))) return true;
  return false;
}

/** A host in its one stored spelling: lowercased ASCII (an international name as punycode), or "" for none. */
function needsActionHost(host: string): string {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "" || h.length > 253 || /[\s@/:?#[\]\\%]/.test(h)) return "";
  let ascii: string;
  try {
    ascii = new URL(`http://${h}/`).hostname;
  } catch {
    return "";
  }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(ascii) ? ascii : "";
}

/** `local@host` with the host in its stored spelling, or null when the address has no readable host. */
export function senderAddressOf(address: string): string | null {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf("@");
  if (at <= 0) return null;
  const host = needsActionHost(a.slice(at + 1));
  return host === "" ? null : `${a.slice(0, at)}@${host}`;
}
