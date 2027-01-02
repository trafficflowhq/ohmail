/**
 * A RECIPIENT LINE AS TEXT AND AS CHIPS: the one wire string of a To, Cc or Bcc row, the settled entries and the tail
 * still being typed, a move of one entry between rows, and which invalid entries a field shows. Pure: every surface
 * with a recipient row reads these (the old chip field, the new letter's lines), and none of them draws anything.
 */

import { matchAddresses, type AddressBookEntry } from "@ohmail/client-engine";
import { recipientParts } from "@trafficflow/core/mailto";
import { wireAddress } from "../text/idn.js";
import { parseRecipients } from "./compose.js";

/** Offer up to six recipients that have not already been chosen. */
export function suggestRecipients(
  book: readonly AddressBookEntry[],
  typed: string,
  taken: readonly string[],
) {
  const skip = new Set(taken.map((address) => address.toLowerCase()));
  const query = typed.trim();
  // Leave room for recipients already on a line, so they cannot crowd out another match.
  const limit = 6 + skip.size;
  const matches = matchAddresses(book, query, limit);
  if (/\s/u.test(query) && matches.length < limit) {
    // A full name can add matches without displacing an address already offered for these words.
    const offered = new Set(matches);
    matches.push(...matchAddresses(book, query, limit, true).filter((entry) => !offered.has(entry)));
  }
  return matches
    .filter((entry) => !skip.has(entry.address))
    .slice(0, 6)
    .map((entry) => ({ name: entry.name, address: entry.address, they: entry.evidence === "they_wrote" }));
}

export function recipientAddressKey(entry: string): string | undefined {
  return parseRecipients(entry).addresses[0]?.address.toLowerCase();
}

/**
 * A settled entry holds the address in the form it is stored and mailed in; the chip shows it in its own letters. An
 * entry that is refused keeps the text it was typed in.
 */
function wireEntry(entry: string): string {
  const typed = (/<([^<>]*)>$/.exec(entry)?.[1] ?? entry).trim();
  const address = wireAddress(typed);
  if (address === typed || parseRecipients(entry).addresses.length === 0) return entry;
  const at = entry.lastIndexOf(typed);
  return entry.slice(0, at) + address + entry.slice(at + typed.length);
}

/** Keep the first valid entry for an address, including its original display name. */
function uniqueChips(chips: readonly string[]): string[] {
  const seen = new Set<string>();
  return chips.map(wireEntry).filter((entry) => {
    const key = recipientAddressKey(entry);
    if (key === undefined) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The three rows a recipient can stand on, in their fixed visual order. */
export type RecipientRow = "to" | "cc" | "bcc";

/** One chip changing rows or places. `before` is the target-row chip index to insert in front
 *  of, or `null` to append. The ENTRY travels verbatim — wire text, never a display form. */
export interface RecipientMove {
  entry: string;
  from: RecipientRow;
  to: RecipientRow;
  before: number | null;
}

/**
 * `value` → the settled chips and the tail still being typed.
 *
 * Split on the same separators `parseRecipients` splits on. Every segment BEFORE the last
 * separator is settled; the final segment is the input's content. A value ending in a
 * separator therefore has an empty tail — which is exactly the state committing leaves behind.
 */
export function splitRecipients(value: string): { chips: string[]; tail: string } {
  const parts = recipientParts(value);
  const tail = (parts.pop()?.text ?? "").replace(/^\s+/, "");
  return { chips: uniqueChips(parts.map((p) => p.text.trim()).filter(Boolean)), tail };
}

/** One cell of a pasted line: a single address with no name, and nothing invalid. */
function plainAddressCell(cell: string): boolean {
  const parsed = parseRecipients(cell);
  return parsed.addresses.length === 1 && parsed.addresses[0]!.name === null && parsed.invalid.length === 0;
}

/** Quote a pasted name when a character in it would otherwise break the chip. */
function quotedName(name: string): string {
  return /[",;<>@()]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : name;
}

/**
 * One line copied from a table: a name in one cell and an address in another. When exactly one
 * cell is a bare address and the other holds plain text without an "@", they become one entry;
 * every other line stays as it is.
 */
function pairedLine(line: string): string {
  if (!line.includes("\t")) return line;
  const cells = line
    .split("\t")
    .map((cell) => cell.trim())
    .filter(Boolean);
  if (cells.length !== 2) return line;
  const [left, right] = cells;
  if (left !== undefined && right !== undefined) {
    if (plainAddressCell(left) && !right.includes("@")) return `${quotedName(right)} <${left}>`;
    if (plainAddressCell(right) && !left.includes("@")) return `${quotedName(left)} <${right}>`;
  }
  return line;
}

/** Settle pasted people, leaving a partial address editable at the cursor. */
export function pastedRecipients(value: string): { chips: string[]; tail: string } {
  const parts = recipientParts(value.split("\n").map(pairedLine).join("\n"), true);
  const chips = parts.map((part) => part.text.trim()).filter(Boolean);
  const last = chips.at(-1);
  const tail = last && !parts.at(-1)?.open && parseRecipients(last).invalid.length ? chips.pop()! : "";
  return { chips, tail };
}

/**
 * The inverse: chips and tail → the one wire string.
 *
 * With complete chips and an empty tail the string ends in `", "` — the trailing separator is what
 * keeps the last chip a CHIP through the next {@link splitRecipients}; without it the final
 * entry would fall back into the input. `parseRecipients` ignores the empty segment.
 */
export function joinRecipients(chips: readonly string[], tail: string): string {
  // A comma inside an unfinished quote or bracket would become part of that chip.
  return (
    uniqueChips(chips)
      .map((entry) => entry + (recipientParts(entry).at(-1)?.open ? "\n" : ", "))
      .join("") + tail
  );
}

/**
 * Apply one {@link RecipientMove} to the three rows — ONE new state, or `null` when the entry
 * is no longer where the move believed it was (a drag over a value that changed mid-flight).
 *
 * Pure, and the only writer of a cross-row move: the caller spreads the result into its own
 * state in a single update, which is what makes drag To→Cc safe while the same object also
 * holds the row being dragged FROM. The tails are untouched — a move never commits or edits
 * what somebody is still typing.
 */
export function moveRecipient(
  rows: { to: string; cc: string; bcc: string },
  move: RecipientMove,
): { to: string; cc: string; bcc: string } | null {
  const src = splitRecipients(rows[move.from]);
  const at = src.chips.indexOf(move.entry);
  if (at < 0) return null;
  const srcChips = [...src.chips];
  srcChips.splice(at, 1);
  if (move.from === move.to) {
    // The index the caller named was measured BEFORE the removal; everything past the removed
    // chip has shifted one left.
    let to = move.before ?? srcChips.length;
    if (move.before !== null && move.before > at) to = move.before - 1;
    srcChips.splice(to, 0, move.entry);
    return { ...rows, [move.from]: joinRecipients(srcChips, src.tail) };
  }
  const dst = splitRecipients(rows[move.to]);
  const dstChips = [...dst.chips];
  const key = recipientAddressKey(move.entry);
  if (key === undefined || !dstChips.some((entry) => recipientAddressKey(entry) === key)) {
    dstChips.splice(move.before ?? dstChips.length, 0, move.entry);
  }
  return {
    ...rows,
    [move.from]: joinRecipients(srcChips, src.tail),
    [move.to]: joinRecipients(dstChips, dst.tail),
  };
}

/**
 * The invalid entries a field should SHOW, withholding the one still being typed.
 *
 * An entry is "still being typed" when the field has focus and the value does not already end
 * in a separator — a trailing comma means the user committed it and moved on, so its error is
 * shown. It is a DISPLAY gate only: `composePlan` (and the reply's envelope plan) empty the
 * mutation on any invalid entry regardless, so nothing here can loosen the send guard.
 * It lives here because every surface with a recipient row needs it; `ComposeView` keeps its
 * own literal copy for the To field, where the bug was reported.
 */
export function gatedInvalid(raw: string, focused: boolean, invalid: string[]): string[] {
  const stillTyping = focused ? recipientParts(raw).at(-1)!.text.trim() : null;
  return stillTyping === null || stillTyping === ""
    ? invalid
    : invalid.filter((entry) => entry !== stillTyping);
}

/**
 * How many characters of an address the popover shows before it is truncated.
 *
 * Tuned to the popover's NARROWEST width — it is pinned to the field's own edges, so on a 390px
 * compose form there is room for roughly this many at 11.5px. The point of a character budget
 * rather than leaning on the browser is that the browser's only truncation is `text-overflow:
 * ellipsis`, which cuts the END — and the end of an address is the domain, the one part that most
 * often tells two recipients apart. So the domain is protected in CSS and the LOCAL part is
 * middle-truncated here.
 */
export const ADDRESS_MAX = 34;

/** The pieces of `s` as whole graphemes, each with its unit offset; a combining mark stays with its letter. */
function graphemes(s: string): { at: number; text: string }[] {
  const parts =
    typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)
      : Array.from(s, (text) => ({ segment: text }));
  const out: { at: number; text: string }[] = [];
  let at = 0;
  for (const { segment } of parts) {
    out.push({ at, text: segment });
    at += segment.length;
  }
  return out;
}

/** Keep the head and tail of `s`, an ellipsis in the MIDDLE, to `keep` visible characters. The cuts move inward to whole graphemes. */
function middle(s: string, keep: number): string {
  if (s.length <= keep) return s;
  if (keep <= 1) return "…";
  const head = Math.ceil((keep - 1) / 2);
  const tail = keep - 1 - head;
  if (/^[\x20-\x7e]*$/u.test(s)) return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
  let headCut = head;
  let tailCut = s.length - tail;
  for (const { at, text } of graphemes(s)) {
    if (at < head && head < at + text.length) headCut = at;
    if (at < tailCut && tailCut < at + text.length) tailCut = at + text.length;
  }
  return `${s.slice(0, headCut)}…${tail > 0 ? s.slice(tailCut) : ""}`;
}

/**
 * One address, shortened for the list but with its DOMAIN kept whole.
 *
 * "verylong…name@company.com": the local part loses its middle, the domain stays. A recipient in
 * a mail client is chosen by both halves — `john@work.example` and `john@home.example` are two
 * different people — so the browser's end-ellipsis, which would show `john@work.exa…` and
 * `john@home.exa…`, is exactly the wrong cut. The middle of the local part is the least
 * load-bearing thing to drop.
 */
export function truncateAddress(address: string, max = ADDRESS_MAX): string {
  if (address.length <= max) return address;
  const at = address.lastIndexOf("@");
  if (at <= 0) return middle(address, max);
  const domain = address.slice(at); // includes the "@"
  const local = address.slice(0, at);
  // The domain is never dropped. Whatever is left of the budget goes to the local part; if the
  // domain alone is already at the budget, the local collapses to a bare marker but is still there.
  const room = max - domain.length - 1; // 1 for the "…"
  if (room < 1) return `…${domain}`;
  return `${middle(local, room)}${domain}`;
}

/**
 * Labels for the whole shown list, middle-truncated AND guaranteed distinct.
 *
 * Truncating two different addresses to the same visible text in a mail client is a
 * wrong-recipient risk, not a cosmetic one — the reader picks the wrong row and the mail goes to
 * the wrong person. So any address whose short form collides with another in the SAME list is
 * shown in full instead. The inputs are distinct addresses, so the full-text fallback always
 * resolves; it only ever fires for the pathological case of two addresses that share a domain, a
 * local head and a local tail and differ only in a dropped middle.
 */
export function addressLabels(addresses: readonly string[], max = ADDRESS_MAX): string[] {
  const labels = addresses.map((a) => truncateAddress(a, max));
  for (;;) {
    const byLabel = new Map<string, number[]>();
    labels.forEach((label, i) => {
      const group = byLabel.get(label);
      if (group) group.push(i);
      else byLabel.set(label, [i]);
    });
    let progressed = false;
    for (const group of byLabel.values()) {
      if (group.length < 2) continue;
      for (const i of group) {
        if (labels[i] !== addresses[i]) {
          labels[i] = addresses[i]!;
          progressed = true;
        }
      }
    }
    // Either nothing collided, or every colliding entry is already shown in full — in which case
    // the inputs themselves were equal and no truncation is to blame.
    if (!progressed) return labels;
  }
}
