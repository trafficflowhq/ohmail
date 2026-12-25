import type { AddressObject } from "mailparser";
import type { EmailAddress } from "@ohmail/wire";
import { cleanDisplayName } from "./mailbox-address.js";
import { parseAddressLine } from "./mime-parse.js";

/**
 * THE PEOPLE AN ADDRESS HEADER NAMES, where being wrong sends somebody's answer to a stranger. Two readers have to
 * agree: the letter's own parser, off the stored line exactly as it read the letter, and the plain grammar below. A
 * line they read differently names nobody, and the answer goes to the author.
 */

/** One mailbox a letter can be sent to, its domain written the one way it can be looked up. */
const REACHABLE = /^[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\u009f\ufffd]+@[^\s@<>()[\]\\,;:"\u0000-\u001f\u007f-\u009f\ufffd]+\.[^\s@<>()[\]\\,;:".\u0000-\u001f\u007f-\u009f\ufffd]+$/u;
/** What turns or hides letters on screen: it never belongs to a name, and it can turn the address beside it round. */
const DIRECTION_MARKS = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
/** A header is the sender's to write: past this many people the line names nobody. */
const PEOPLE_MAX = 200;

const reachable = (address: string): boolean =>
  address.length <= 320 && REACHABLE.test(address) && address === address.normalize("NFC")
  && address.search(DIRECTION_MARKS) < 0;

/** A stored line as text: it holds the letter's bytes one by one, unless something already decoded it. */
export function headerLineText(value: string): string {
  const bytes = /[^\u0000-\u00ff]/u.test(value) ? value : Buffer.from(value, "latin1").toString("utf8");
  return bytes.replace(/(?:\r?\n|\r)[ \t]*/g, " ").trim();
}

/** Quoted words become one letter and comments nothing; `null` where either is never closed. */
function withoutQuotes(line: string): string | null {
  let out = "", quoted = false, depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "\\" && (quoted || depth > 0)) i++;
    else if (quoted) quoted = c !== '"';
    else if (c === "(") depth++;
    else if (depth > 0) depth -= c === ")" ? 1 : 0;
    else if (c === '"') { quoted = true; out += "q"; }
    else out += c;
  }
  return quoted || depth > 0 ? null : out;
}

/** The quote signs taken off each end of a held address; the expression that restarts at every sign costs seconds on long runs. */
const stripQuotes = (held: string): string => {
  let from = 0;
  while (from < held.length && "'`\u2018\u201c".includes(held[from]!)) from++;
  let to = held.length;
  while (to > from && "'`\u2019\u201d".includes(held[to - 1]!)) to--;
  return held.slice(from, to);
};

/**
 * Does a name without quotes hold another address than the one in its brackets? Then readers differ about which is
 * meant. The same address again (`'vera@home.example' <vera@home.example>`) and an @ that is part of no address
 * (`Desk @ Shop`) leave no doubt.
 */
function namesAnother(phrase: string, address: string): boolean {
  const strip = (held: string) => stripQuotes(held).toLowerCase();
  // One pass, no expression: a match that can restart at every letter costs seconds on a name of one long word.
  for (const word of phrase.split(/\s+/u)) {
    const pieces = word.split("@");
    for (let i = 0; i + 1 < pieces.length; ) {
      // Two pieces side by side, both held, are one held address; the walk goes on behind it.
      if (pieces[i] !== "" && pieces[i + 1] !== "") {
        if (strip(`${pieces[i]}@${pieces[i + 1]}`) !== address.toLowerCase()) return true;
        i += 2;
      } else i += 1;
    }
  }
  return false;
}

/** The addresses of one line by the grammar of mail (RFC 5322), or `null` for a line that does not follow it. */
export function strictAddresses(line: string): string[] | null {
  const text = withoutQuotes(line);
  if (text === null) return null;
  const found: string[] = [];
  let part = "", group = false, angle = false;
  const close = (): boolean => {
    const entry = part.trim();
    part = "";
    if (entry === "") return true;
    const named = /^([^<>]*)<([^<>]*)>$/u.exec(entry);
    // A name with a comma and no quotes comes in pieces; a piece that holds an address is no name.
    if (named === null && !/[@<>]/u.test(entry)) return true;
    const address = (named ? named[2]! : entry).trim();
    const phrase = named ? named[1]!.trim() : "";
    if (!reachable(address) || namesAnother(phrase, address)) return false;
    found.push(address);
    return true;
  };
  for (const c of text) {
    if (c === "<") angle = true;
    if (c === ">") angle = false;
    if (angle || !",;:".includes(c)) { part += c; continue; }
    if (c === ":") {
      if (group || /[@<>]/u.test(part) || part.trim() === "") return null;
      group = true; part = "";
      continue;
    }
    if (c === ";" && !group) return null;
    if (!close()) return null;
    if (c === ";") group = false;
  }
  return !group && close() ? found : null;
}

const everybody = (people: AddressObject["value"]): AddressObject["value"] =>
  people.flatMap((p) => (p.group ? everybody(p.group) : [p]));

/** Everybody the stored lines of one address header name, each once; empty where the two readers disagree. */
export function peopleOfHeader(lines: readonly string[]): EmailAddress[] {
  const people = new Map<string, EmailAddress>();
  for (const stored of lines) {
    const line = headerLineText(stored);
    const strict = strictAddresses(line);
    if (strict === null) return [];
    const read = new Map<string, EmailAddress>();
    for (const p of everybody(parseAddressLine(line))) {
      const address = (p.address ?? "").toLowerCase();
      // An entry without an address is a piece of a name, or an empty group.
      if (address === "") continue;
      read.set(address, { name: cleanDisplayName((p.name ?? "").replace(DIRECTION_MARKS, "")) || null, address });
    }
    const agreed = new Set(strict.flatMap((a) => everybody(parseAddressLine(`<${a}>`))).map((p) => (p.address ?? "").toLowerCase()));
    if (agreed.size !== read.size || [...agreed].some((a) => !read.has(a) || !reachable(a))) return [];
    for (const [address, person] of read) if (!people.has(address)) people.set(address, person);
  }
  return people.size > PEOPLE_MAX ? [] : [...people.values()];
}
