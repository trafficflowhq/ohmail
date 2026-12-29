/** A stream item's sender and stamp, as its row and its sheet print them. */
import type { EngineMessage } from "@ohmail/wire";
import { headStamp, readerZone } from "@ohmail/app-logic/reader";
import type { StreamPlace } from "@ohmail/app-logic/streams";
import { senderName } from "@ohmail/app-logic/text/format";
import { useText, type Text } from "../text/index.js";

export function senderOf(m: EngineMessage): { name: string; address: string } {
  return { name: senderName(m), address: m.from.address };
}

/** The stamp on the reader's own calendar: the clock today, "yesterday" and the clock, then the day. */
export function stampOf(iso: string | null | undefined, t: Text, locale: string, now: Date = new Date()) {
  return headStamp(iso, now, readerZone(), locale, { yesterday: (time) => t("stamp.yesterday", { time }) });
}

/**
 * The place's own words. Each namespace is read by its name, never computed: a build that ships only the namespaces
 * its sources read (the desktop's window) finds both.
 */
export function useStreamText(place: StreamPlace): Text {
  const news = useText("news");
  const receipts = useText("receipts");
  return place === "news" ? news : receipts;
}

/** Fragments of the total pattern: the labels, the currency, the gap between currency and number, the number. */
const LABELS =
  /grand[ \t\u00a0\u202f]+total|order[ \t\u00a0\u202f]+total|total(?:[ \t\u00a0\u202f]+(?:paid|amount))?|amount[ \t\u00a0\u202f]+paid|gesamt(?:betrag)?|endbetrag|totalbetrag|betrag[ \t\u00a0\u202f]+bezahlt/;
const CURRENCY = /(?:CHF|EUR|USD|GBP|€|£)/;
const CURRENCY_GAP = /[ \t\u00a0\u202f]*/;
const NUMBER = /(?:\d{1,3}(?:[ '’.,\u00a0\u202f]\d{3})+|\d+)[.,]\d{2}/;

/** The whole amount in one piece, the currency before the number or after it, with no capture around it. */
const AMOUNT_SOURCE = `(?:${CURRENCY.source}${CURRENCY_GAP.source}${NUMBER.source}|${NUMBER.source}${CURRENCY_GAP.source}${CURRENCY.source})`;

/** One capture around the whole amount, the currency before the number or after it. */
const RECEIPT_TOTAL = new RegExp(
  `^[ \\t\\u00a0\\u202f]*(?:${LABELS.source})[ \\t\\u00a0\\u202f]*(?::[ \\t\\u00a0\\u202f]*)?(${AMOUNT_SOURCE})` +
    `[ \\t\\u00a0\\u202f]*$`,
  "gim",
);

/** A whole amount standing alone in words, as the total it reads as. */
const WHOLE_AMOUNT = new RegExp(`^${AMOUNT_SOURCE}$`, "i");
/** Every complete amount carried by a text, fenced by a non-word character or the text edge on both sides, so a punctuated currency works at either end; looked at from each place, so "27.12 CHF 96.00" gives both readings. */
const ALL_AMOUNTS = new RegExp(String.raw`(?:^|[^\w])(?=(${AMOUNT_SOURCE})(?!\w))`, "gi");

/** The key that ties the spellings of one total together: the currency in upper case, the mark read as its letters, and the digits only. */
function amountKey(said: string): string {
  return (
    CURRENCY.exec(said.toUpperCase().replace("€", "EUR").replace("£", "GBP"))![0] + said.replace(/\D/g, "")
  );
}

/** Show one explicitly stated total from the receipt text already available to the preview. */
export function receiptAmount(message: EngineMessage, text: string | null): string | undefined {
  if (message.amount) return message.amount;
  // One amount is one total, whichever side its currency stands on; the first spelling is shown.
  const totals = new Map<string, string>();
  for (const match of (text ?? message.snippet ?? "").matchAll(RECEIPT_TOTAL)) {
    const said = match[1]!.replace(/\s+/g, " ");
    const key = amountKey(said);
    if (!totals.has(key)) totals.set(key, said);
  }
  return totals.size === 1 ? totals.values().next().value : undefined;
}

/** A text as it reads for comparing totals: any case, single spaces. */
const forCompare = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

/** One candidate's edges: a lone figure is not the start or the end figures of a larger number on this side. */
function edgeClear(before: string, after: string, startsNumeric: boolean, endsNumeric: boolean): boolean {
  return (!endsNumeric || !/^[.,'’ ]?\d/.test(after)) && (!startsNumeric || !/\d[.,'’ ]?$/.test(before));
}

/** Whether the words carry this very total, not the first figures of a larger one. */
export function saysTotal(words: string, total: string): boolean {
  const text = forCompare(words);
  const sought = forCompare(total);
  if (WHOLE_AMOUNT.test(sought)) {
    const wanted = amountKey(sought);
    for (const match of text.matchAll(ALL_AMOUNTS)) {
      const said = match[1]!;
      const at = match.index! + match[0].length;
      const before = text.slice(0, at);
      const after = text.slice(at + said.length);
      if (!edgeClear(before, after, /^\d/.test(said), /\d$/.test(said))) continue;
      if (amountKey(said) === wanted) return true;
    }
    return false;
  }
  const startsNumeric = /^\d/.test(sought);
  const endsNumeric = /\d$/.test(sought);
  for (let at = text.indexOf(sought); at !== -1; at = text.indexOf(sought, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + sought.length);
    if (edgeClear(before, after, startsNumeric, endsNumeric)) return true;
  }
  return false;
}
