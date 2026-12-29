/** Maximum entries in one attachment list, whether inline or staged. */
export const SEND_MAX_ATTACHMENT_PARTS = 100;

/** Maximum bytes read from the mail server for the complete original of a forward. */
export const FORWARD_MAX_RAW_BYTES = 32 * 1024 * 1024;

/**
 * The UTF-16 reading of a calendar part, when its UTF-8 text (`plain`) is only replacement characters
 * and NULs. One byte order comes from the first two bytes, marked (FF FE, FE FF) or not: an unmarked
 * ASCII opening pair, where the zero high byte beside a nonzero low byte names the order. The bytes are
 * then re-decoded as utf-16le or utf-16be, and kept only when the text opens with BEGIN:VCALENDAR; on
 * anything unexpected `plain` comes back verbatim, so one bad part never costs the letter. A cut mail
 * may end on a half UTF-16 unit: decode the complete code units only, and then require the text to
 * close with END:VCALENDAR, so a dropped tail cannot invent a complete calendar. The charset label is
 * never consulted.
 */
export function recoverCalendarText(bytes: Uint8Array, plain: string): string {
  const little = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[1] === 0 && bytes[0] !== 0);
  const big = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] !== 0);
  if ((!little && !big) || !plain.includes("\0") || /begin:(vcalendar|vevent)/i.test(plain)) return plain;
  try {
    const cut = bytes.length % 2 === 1 ? bytes.subarray(0, -1) : bytes;
    const decoded = new TextDecoder(little ? "utf-16le" : "utf-16be", { fatal: true }).decode(cut);
    if (!/^BEGIN:VCALENDAR/i.test(decoded.trimStart())) return plain;
    if (cut !== bytes && !decoded.trimEnd().toLowerCase().endsWith("end:vcalendar")) return plain;
    return decoded.charCodeAt(0) === 0xfeff ? decoded.slice(1) : decoded;
  } catch {
    return plain;
  }
}
