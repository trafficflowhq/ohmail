/**
 * A mail date as an instant, read by hand where the runtime's `Date` parser differs. The phone runs
 * Hermes, which refuses common RFC 5322 Date headers (no weekday, no seconds, `UT`, `+02:00`, a
 * lower-case month; measured on a device) and reads a two-digit year as year 26. mailparser then
 * stores the time of the parse as the sent date, and imapflow leaves the ENVELOPE date a string.
 *
 * Reads RFC 5322 dates, their obsolete forms (two-digit years, comments) with the zone names below,
 * and the RFC 3501 date-time, the way Node reads them where Node reads them at all (the sent date is in
 * every stored `fp1` key). Anything else goes to the runtime's parser. A valid Date passes; null otherwise.
 */
const MONTHS = "january february march april may june july august september october november december".split(" ");
// Minutes east of UTC. RFC 5322's names, then common ones whose meaning is known out of band (§4.3).
// Ambiguous names (IST, AST) and the military letters are left to the runtime.
const ZONES: Record<string, number> = {
  ut: 0, utc: 0, gmt: 0, z: 0, edt: -240, est: -300, cdt: -300, cst: -360, mdt: -360, mst: -420, pdt: -420, pst: -480,
  wet: 0, west: 60, bst: 60, cet: 60, mez: 60, cest: 120, mesz: 120, eet: 120, eest: 180, msk: 180,
  hkt: 480, sgt: 480, awst: 480, jst: 540, kst: 540, acst: 570, acdt: 630, aest: 600, aedt: 660, nzst: 720, nzdt: 780,
  hst: -600, akst: -540, akdt: -480, adt: -180, nst: -210, ndt: -150, brt: -180, art: -180,
};
const FORM =
  /^(?:[a-z]+,?\s*)?(\d{1,2})[\s-]+([a-zä]{3,9})\.?[\s-]+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,](\d+))?\s*(?:([a-z]{1,5})?\s*(?:([+-])(\d{2}):?(\d{2})(?:\s+([a-z]{1,5}))?)?)$/i;
// German spellings read in the last-fallback pass; the sept short form joins the first retry as before.
const MONTH_ALIASES = new Map<string, string>([
  ["sept", "Sep"],
  ["mär", "Mar"],
  ["märz", "Mar"],
  ["mrz", "Mar"],
  ["mai", "May"],
  ["okt", "Oct"],
  ["oktober", "Oct"],
  ["dez", "Dec"],
  ["dezember", "Dec"],
]);
/** No real Date header is longer; a longer one goes straight to the runtime. */
const MAX_READ = 300;

export function mailDate(v: unknown): Date | null {
  if (v instanceof Date) return twoDigitYear(v);
  if (typeof v !== "string") return null;
  const read = readLine(v);
  if (read === "impossible") return null; // a day no calendar has; the runtime would roll it into the next month
  if (read !== "unknown") return read;
  const retry = retryClock(v); // a time split by a comment before the runtime can half-read it
  if (retry !== null) return retry;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? twoDigitYear(new Date(t)) : retryClock(v, true);
}

/** A second pass for times split by a comment across the weekday comma or the clock colon, or between the digits of an offset that a zone name follows; the long ninth-month spelling reads as Sep, and with aliases the German month spellings. */
function retryClock(v: string, aliases = false): Date | null {
  if (v.length > MAX_READ) return null;
  const s = uncomment(v);
  if (s === null) return null;
  // In the aliases pass a leading dotted day ("7. Dez. 2026") loses its dot after the day; the month period stays for FORM.
  const base = aliases ? s.trim().replace(/^(?:([a-z]+)\.?,?\s+)?(\d{1,2})\.(?=\s+[a-zä]{3,9}\.?\s)/i, "$1 $2") : s;
  const m = FORM.exec(
    base
      .replace(/\s+/g, " ")
      .trim()
      .replace(/ *([,:]) */g, "$1")
      .replace(/([+-])\s*(\d{2})\s*:?\s*(\d{2})(?=\s*[a-z]{1,5}$|$)/i, "$1$2$3"),
  );
  if (m === null) return null;
  const key = m[2]!.toLowerCase();
  m[2] = (aliases || key === "sept" ? MONTH_ALIASES.get(key) : undefined) ?? m[2];
  const read = fromParts(m, aliases);
  return read instanceof Date ? read : null;
}

/** True when a Date header names a civil day no calendar has (31 Feb) — not mere syntax this does not read. */
export function isImpossibleDay(v: unknown): boolean {
  return typeof v === "string" && readLine(v) === "impossible";
}

/** What one header line gives: a date, "impossible" (a day no calendar has), or "unknown" (the runtime's turn). */
function readLine(v: string): Date | "impossible" | "unknown" {
  const s = v.length > MAX_READ ? null : uncomment(v);
  const m = s === null ? null : FORM.exec(s.replace(/\s+/g, " ").trim());
  if (m === null) return "unknown";
  const read = fromParts(m);
  return read === null ? "unknown" : read;
}

/** The string with its (nested) comments as spaces, in one pass; null when they do not balance. */
function uncomment(v: string): string | null {
  let out = "";
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (depth > 0) {
      if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) out += " ";
    } else if (c === "(") depth = 1;
    else if (c === ")") return null;
    else out += c;
  }
  return depth === 0 ? out : null;
}

/** A Date in years 0-99 is a two-digit year the runtime read literally (Hermes: "24 Oct 26" is year 26). */
function twoDigitYear(d: Date): Date | null {
  if (!Number.isFinite(d.getTime())) return null;
  const y = d.getUTCFullYear();
  if (y < 0 || y > 99) return d;
  const out = new Date(d.getTime());
  out.setUTCFullYear(y + (y < 50 ? 2000 : 1900));
  return out;
}

function fromParts(m: RegExpExecArray, lastPass = false): Date | null | "impossible" {
  const name = m[2]!.toLowerCase();
  const month = MONTHS.findIndex((full) => full === name || full.slice(0, 3) === name);
  if (month < 0) return null;
  const word = m[8]?.toLowerCase();
  // No zone, a clock word or an unknown name: left to the runtime, as before.
  if (word === "am" || word === "pm" || (m[9] === undefined && (word === undefined || ZONES[word] === undefined))) return null;
  // A zone word after the offset is read only when the word before names no zone, or on the last pass is a
  // redundant GMT or UTC, and the trailing word names a known zone; else the runtime.
  const prefixOK = word === undefined || (lastPass && (word === "gmt" || word === "utc"));
  if (m[12] !== undefined && (!prefixOK || ZONES[m[12]!.toLowerCase()] === undefined)) return null;
  // Years 0-99 of any width are two-digit years, as Node reads them; a 3-digit one is 1900 + it (RFC 5322 §4.3).
  let year = Number(m[3]);
  if (year < 100) year += year < 50 ? 2000 : 1900;
  else if (m[3]!.length === 3) year += 1900;
  const [day, hh, mm, ss] = [m[1], m[4], m[5], m[6] ?? "0"].map(Number) as [number, number, number, number];
  // A recognized header names its civil day before any zone is applied: 31 Feb is no date, and the
  // runtime's overflow into the next month is another day, not this one.
  if (day < 1 || day > daysInMonth(year, month)) return "impossible";
  if (hh > 23 || mm > 59 || ss > 60) return null;
  const ms = m[7] === undefined ? 0 : Number(m[7].slice(0, 3).padEnd(3, "0"));
  // An offset wins over a name.
  const zone = m[9] !== undefined ? (m[9] === "-" ? -1 : 1) * (Number(m[10]) * 60 + Number(m[11])) : ZONES[word!]!;
  if (Math.abs(zone) > 24 * 60 || Number(m[11] ?? 0) > 59) return null;
  const local = Date.UTC(year, month, day, hh, mm, Math.min(ss, 59), ms);
  return new Date(local - zone * 60_000);
}

/** The civil length of a month, leap years and the 1900 exception included. */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}
