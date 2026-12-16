/** Address grouping for Settings and its erase scope. Preserve stored whitespace. */
export function mailboxAddressKey(address: string): string {
  return address.toLowerCase();
}

/** A host in its one stored spelling: lowercased ASCII (an international name as punycode), or "" for none. */
export function needsActionHost(host: string): string {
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

/**
 * AN EXCLUSION AS A PERSON TYPED IT, normalised: an address (`name@host`) or a host, lowercased, an
 * international name as punycode, a leading `@` or `www.` dropped. `null` for anything that is neither.
 * A host is kept as typed: it covers itself and every host under it.
 */
export function needsActionExclusionOf(typed: string): string | null {
  const v = typed.trim().toLowerCase().replace(/^@/, "");
  if (v.length === 0 || v.length > 254 || /\s/.test(v)) return null;
  const at = v.indexOf("@");
  // An address is kept whole (its local part may well start "www."); only a bare host loses "www.".
  if (at >= 0) return at === 0 || v.indexOf("@", at + 1) >= 0 ? null : senderAddressOf(v);
  const host = needsActionHost(v.replace(/^www\./, ""));
  return host === "" ? null : host;
}
