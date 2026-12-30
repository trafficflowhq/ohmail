/**
 * A NUMBER THAT IS CALLED BY A PRESS. Only one the person reads: a link whose words are the number it dials. A link
 * that calls behind other words opens nothing, whoever made it, and what was pressed is known to the shell that asks
 * before it dials ({@link takeCall}).
 */

/**
 * A letter's separators — its spaces and its joined hyphen — each stand for one plain space or "-", one
 * for one. The spaces are every white space of a letter that is not a line break, tab and all Unicode
 * spaces, as ONE definition ({@link SPACE_CLASS}): a number never goes over a line, and every white
 * space between two of its groups is a space. `contact-runs.ts` reads the same class for its rows.
 */
export const SPACE_CLASS = "\\t\\u000B\\u000C\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";

const SEPARATING = new RegExp(`[${SPACE_CLASS}]`, "g");

export function plainSeparators(text: string): string {
  return text.replace(SEPARATING, " ").replace(/[\u2010\u2011]/g, "-");
}

/** What a written number dials, or null for one that is not understood whole. The zero in "(0)" is not dialled. */
export function dialled(text: string): string | null {
  const written = plainSeparators(text).trim();
  const international = /^(?:\+|00)/.test(written);
  const plain = (
    international
      ? written.replace(/[ ./-]?\(0\)[ ./-]?/, " ").replace(/^00(?:[ ./-](?=[1-9]))?/, "+")
      : written
  )
    .replace(/([ ./-]?)\((\d+)\)([ ./-]?)/, (_, left, area, right) => (left || " ") + area + (right || " "))
    .trim();
  // One sign between two groups. Anything else in the row, and it is not one number.
  if (!/^\+?\d+(?:[ ./-]\d+)*$/.test(plain)) return null;
  const digits = plain.replace(/\D/g, "");
  // Within a country only a number with its leading zero runs to twelve: 0221 and eight digits.
  const [least, most] = international ? [8, 15] : [9, digits.startsWith("0") ? 12 : 11];
  if (digits.length < least || digits.length > most || (international && digits.startsWith("0"))) return null;
  return `tel:${international ? "+" : ""}${digits}`;
}

let pressed: string | null = null;

/** The press on a link that calls: whether its own words are the number. Kept for the shell's question. */
export function pressCall(anchor: Element): boolean {
  const href = anchor.getAttribute("href") ?? "";
  const seen = dialled(anchor.textContent ?? "");
  pressed = seen !== null && seen === href.replace(/[^+\d:a-z]/gi, "").toLowerCase() ? href : null;
  return pressed !== null;
}

/** Whether `url` is the number just pressed, once: the shell opens no other `tel:` address. */
export function takeCall(url: string): boolean {
  // The browser may hand the address back with its scheme lowercased or capitalised; only that first word folds.
  const callKey = (address: string): string => address.replace(/^tel:/i, "tel:").replace(/\s|%20/g, "");
  const same = pressed !== null && callKey(url) === callKey(pressed);
  pressed = null;
  return same;
}
