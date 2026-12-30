/**
 * TELEPHONE NUMBERS AND STREET ADDRESSES IN A LETTER'S OWN WORDS, for a finger: a number that can be called and an
 * address that can be looked up. Rather too few than a wrong one: a row of digits is taken whole or not at all, a
 * number without its country is one only after a word such as Phone, a plus before a sum is no country, and an address
 * has a street's name in it. The words on screen are the sender's, unchanged: a number leads to that number, and an
 * address asks first, naming the map it opens.
 *
 * The letter is a stranger's, so the walk is linear: each row of digits and each postcode is found once, and judged
 * by the few characters around it, of which there is a fixed number ({@link NEAR}, {@link MOST}).
 */
import { dialled, plainSeparators, SPACE_CLASS } from "@ohmail/app-logic/session/call-link";

export interface ContactRun {
  readonly at: number;
  readonly text: string;
  readonly kind: "phone" | "place";
  readonly href: string;
}

/** How many characters around a row or a postcode are read. */
const NEAR = 90;
/** How many rows and how many postcodes of one text are looked at: far more than a letter has. */
const MOST = 200;
/** The longest number, with its signs. */
const LONGEST = 28;

/** A row of digits with everything that may stand in a number: its groups are held together by white
 * space, the one class {@link SPACE_CLASS} defines — tab and all Unicode spaces, never a line break. */
const ROW = new RegExp(String.raw`[+(]?\d[\d ().${SPACE_CLASS}/-]*`, "g");
/** What stands right before a row that is part of something else. */
const JOINED = /(?:[\p{L}\p{N}_#/,=*+\u00AD\u200B\u200C\u200D\u2060\uFEFF-]|\d[.: ])$/u;
/** What goes on right after a row that is part of something else: more letters, a decimal, an extension, a range. */
const GOES_ON = /^(?:[\p{L}\p{N}_%‰°\u00AD\u200B\u200C\u200D\u2060\uFEFF]|[.,:][\d\p{L}-]|[/–-]| *(?:[+*=]|[–-] *\d|(?:x|ext(?:ension)?)(?=\b|[0-9])))/iu;
/** A sum or a measure around a number with a plus. */
const MONEY = String.raw`[€$£¥]|EUR|CHF|USD|GBP|SEK|NOK|DKK|PLN|Fr\b|SFr|Franken|Euro|Dollar|Pfund|Rappen|Cent`;
const SUM_BEFORE = new RegExp(String.raw`(?:^|[^\p{L}])(?:${MONEY})\.? *$`, "iu");
const SUM_AFTER = new RegExp(
  String.raw`^ *(?:${MONEY}|[%‰°]|(?:Prozent|percent|Punkte?|points?|Stück|Stk|pcs|pieces|Mio|Mrd|Tsd|Millionen|million|billion|kg|mg|km|cm|mm|m²|m³|ml|kWh?|MWh?|Hz|kB|MB|GB|TB|min|Std|Stunden|hours|Tage|days|Jahre|years|Grad|degrees)(?![\p{L}\p{N}]))`,
  "iu",
);
/** A unit of one letter, unless the letter names the next number, as in "T +41 … M +41 …". */
const LETTER_AFTER = /^ *[kgtmlhsWVACFK](?![\p{L}\p{N}'’]|[.:]? *[+(\d])/u;
/**
 * A currency code: three capital letters standing alone as a word — CHF, CAD, SEK, any. The labels
 * TEL, FAX and MOB are kept apart by a short closed list: capitals before a number are its label,
 * not a currency beside it, and the number stays a number to call.
 */
const CODE = String.raw`(?<![\p{L}\p{N}])(?!(?:TEL|FAX|MOB)(?![\p{L}\p{N}]))[\p{Lu}]{3}(?![\p{L}\p{N}])`;
/** A number next to a currency is a sum, and a sum is no number to call: the code before or behind it, past any white space. */
const SUM_CODE_BEFORE = new RegExp(String.raw`${CODE}[ ${SPACE_CLASS}]*$`, "u");
const SUM_CODE_AFTER = new RegExp(String.raw`^[ ${SPACE_CLASS}]*${CODE}`, "u");
/** The countries' numbers, and how many digits a whole number has where that is one length or close to it. */
const COUNTRY = new RegExp(
  "^(?:1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|21[1-368]|2[2346]\\d|25[0-8]|29[0179]|35\\d|37[0-8]" +
    "|38[0-35-79]|42[013]|50\\d|59\\d|67[02-9]|68[0-35-9]|69[0-2]|800|85[02356]|88[06]|96[0-8]|97[0-7]|99[2-68])",
);
const LENGTHS: Readonly<Record<string, readonly [number, number]>> = {
  "1": [11, 11],
  "7": [11, 11],
  "31": [11, 11],
  "32": [10, 11],
  "33": [11, 11],
  "34": [11, 11],
  "41": [11, 11],
  "43": [9, 14],
  "44": [11, 12],
  "48": [11, 11],
  "49": [9, 14],
};
/** The word that says a national number is one to call, right before it. */
const CALL =
  /(?:^|[^\p{L}])(?:tel|phone|telephone|mobile?|cell|handy|natel|call|ring|dial|hotline|whatsapp|ruf)(?:nummer|efon|efonnummer|ephone)?(?:[.:]| (?:is|ist|me|us|on|at|an|unter|number|no\.?))*[ :.]{0,3}$/iu;
/** North America: three, three and four, the only national form that does not begin with a zero. */
const AMERICAN = /^(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}$/;
const NATIONAL = /^\(?0\d{1,4}\)?(?:[ ./-]\d{2,7}){1,6}$|^0\d{8,10}$|^\(?0\d{1,4}\)?[ ./-]\d{8,9}$/;
const DAY = /^\(?\d{1,2}[./-]\d{1,2}[./-](?:19|20)?\d{2}(?!\d)/;

/** A number with its country: one that exists, as long as its numbers are, and not a sum in groups of three. */
function abroad(number: string, before: string, after: string): boolean {
  const groups = number.slice(1).replace(/\(0\)/, " ").split(/[ ()./-]+/).filter(Boolean);
  const digits = groups.join("");
  const country = COUNTRY.exec(digits)?.[0];
  if (country === undefined || SUM_BEFORE.test(before) || SUM_AFTER.test(after) || LETTER_AFTER.test(after)) return false;
  const [least, most] = LENGTHS[country] ?? [9, 15];
  if (digits.length < least || digits.length > most) return false;
  const threes = groups.length > 1 && groups.slice(1).every((group) => group.length === 3);
  if (threes && number.includes(".")) return false;
  /* The country stands alone, or the number has no groups, or only its first group runs on, as in +49171 5550188. */
  return groups[0] === country || (!threes && !number.includes("."));
}

/** Digits that go on in the piece behind, or began in the piece before: the number is cut and not whole. */
const GOES_ON_BEHIND = /^[ ()./–-]*\d/;
const BEGAN_BEFORE = /[\d+(][ ()./-]*$/;

/** A row of spaces says no more than one, and hides nothing behind it. */
const oneSpace = (text: string): string => text.replace(/ {2,}/g, " ");

function phoneRuns(text: string, lead: string, tail: string): ContactRun[] {
  // Letters bring narrow and unbreakable spaces; each is one character for the rules, but a run shows the sender's own.
  const spaces = plainSeparators(text);
  const runs: ContactRun[] = [];
  let looked = 0;
  for (const match of spaces.matchAll(ROW)) {
    if (looked++ >= MOST) break;
    // The signs after the last digit are the sentence's.
    let end = match[0].length;
    while (end > 0 && !/\d/.test(match[0][end - 1]!)) end--;
    if (end < 9 || end > LONGEST) continue;
    const number = match[0].slice(0, end);
    const own = spaces.slice(Math.max(0, match.index - 40), match.index);
    const before = oneSpace(match.index <= 40 ? lead + own : own).slice(-40);
    const behind = match.index + end;
    const after = oneSpace(spaces.slice(behind, behind + 60) + (behind + 60 > spaces.length ? tail : "")).slice(0, 20);
    if (GOES_ON_BEHIND.test(after) || (own.trim() === "" && match.index <= 40 && BEGAN_BEFORE.test(lead))) continue;
    if (JOINED.test(before) || GOES_ON.test(after) || DAY.test(number)) continue;
    // A currency beside the number — a code past any white space, before or behind — says a sum.
    if (SUM_CODE_BEFORE.test(before) || SUM_CODE_AFTER.test(after)) continue;
    const callable = number.startsWith("+")
      ? abroad(number, before, after)
      : CALL.test(before) &&
        (number.startsWith("00")
          ? abroad(number.replace(/^00[ ./-]?/, "+"), before, after)
          : NATIONAL.test(number) || AMERICAN.test(number));
    const href = callable ? dialled(number) : null;
    if (href !== null) runs.push({ at: match.index, text: text.slice(match.index, match.index + end), kind: "phone", href });
  }
  return runs;
}

/** A street's name characters: letters, marks of their own, apostrophes, the two dashes and the hyphen last; with the period that shortens in NAME_DOT. */
const NAME_CHARS = String.raw`\p{L}\p{M}’‐‑'-`;
const NAME = String.raw`[${NAME_CHARS}]`;
const NAME_DOT = String.raw`[.${NAME_CHARS}]`;
const HOUSE = String.raw`\d{1,4}(?:[-–]\d{1,4})?`;
/** The one space a letter may carry in an address: plain, unbreakable or narrow unbreakable. */
const ADDRESS_SPACE = String.raw`[  \u00A0\u202F]`;
/** The street's name with its number, by the words streets are called by. */
const STREET = [
  String.raw`(?:\p{Lu}${NAME}{0,40}(?:strasse|straße|str\.|weg|gasse|platz|allee|ufer|damm|graben|steig|halde|rain)|\p{Lu}${NAME}{1,40}${ADDRESS_SPACE}(?:Strasse|Straße|Weg|Gasse|Platz|Allee|Ring|Ufer|Damm))${ADDRESS_SPACE}${HOUSE}${ADDRESS_SPACE}?[A-Za-z]?`,
  String.raw`${HOUSE}(?:${ADDRESS_SPACE}?bis)?,?${ADDRESS_SPACE}(?:[Rr]ue|[Aa]venue|[Cc]hemin|[Rr]oute|[Bb]oulevard|[Pp]lace|[Qq]uai)${ADDRESS_SPACE}(?:${NAME_DOT}{1,20}${ADDRESS_SPACE}){0,4}${NAME}{1,30}`,
  String.raw`(?:[Rr]ue|[Aa]venue|[Cc]hemin|[Rr]oute|[Bb]oulevard|[Pp]lace|[Qq]uai|Via|[Vv]iale|[Pp]iazza|[Cc]orso)${ADDRESS_SPACE}(?:${NAME_DOT}{1,20}${ADDRESS_SPACE}){1,4}${HOUSE}`,
].join("|");
/** A street, after a comma or on the line before, right up to the postcode. */
const UP_TO_POSTCODE = new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}])(?:${STREET})(?:,${ADDRESS_SPACE}?|,?\n)(?:[A-Z]{1,2}-)?$`, "u");
/** The postcode with its town. After a postal country marker the year exclusion steps aside. */
const POSTCODE = new RegExp(
  String.raw`(?<!\d)(?:(?<=[A-Z]{1,2}-)|(?!(?:19|20)\d\d${ADDRESS_SPACE}))\d{4,5}${ADDRESS_SPACE}(?=\p{Lu})`,
  "gu",
);
const TOWN = new RegExp(
  String.raw`^(?:(?:St|Sta|Ste|Sto|Skt)\.${ADDRESS_SPACE}|\p{Lu}[\p{L}\p{M}'’]{1,3}${ADDRESS_SPACE})?\p{Lu}${NAME}{1,40}`,
  "u",
);

const MAPS = "https://www.openstreetmap.org/search";

function placeRuns(text: string): ContactRun[] {
  const runs: ContactRun[] = [];
  let looked = 0;
  for (const match of text.matchAll(POSTCODE)) {
    if (looked++ >= MOST) break;
    const street = UP_TO_POSTCODE.exec(text.slice(Math.max(0, match.index - NEAR), match.index))?.[0];
    if (street === undefined) continue;
    const from = match.index + match[0].length;
    const town = TOWN.exec(text.slice(from, from + NEAR))?.[0];
    if (town === undefined) continue;
    const written = street + match[0] + town;
    const href = `${MAPS}?${new URLSearchParams({ query: written.replace(/\s+/g, " ") })}`;
    runs.push({ at: match.index - street.length, text: written, kind: "place", href });
  }
  return runs;
}

/**
 * The runs of `text`, in order, none over another. A formatted letter hands its text piece by piece: `before` and
 * `after` are the words that stand right beside this one, on the same line. A number is judged with them, so one that
 * goes on there, or a sum whose currency stands there, is no number; a plain word, as in "Phone" in bold, is no
 * hindrance. An address that touches such a word may be cut, and stays text. A run never reaches into a neighbour.
 */
export function contactRuns(text: string, before = "", after = ""): ContactRun[] {
  if (!/\d{2}/.test(text)) return [];
  const cut = (run: ContactRun) =>
    (after.trim() !== "" && text.slice(run.at + run.text.length).trim() === "") ||
    (before.trim() !== "" && text.slice(0, run.at).trim() === "");
  const places = placeRuns(text);
  const clear = (run: ContactRun) =>
    places.every((place) => run.at + run.text.length <= place.at || run.at >= place.at + place.text.length);
  const phones = phoneRuns(text, plainSeparators(before.slice(-40)), plainSeparators(after.slice(0, 40)));
  return [...places.filter((place) => !cut(place)), ...phones.filter(clear)].sort((a, b) => a.at - b.at);
}
