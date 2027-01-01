/**
 * THE LETTER BEHIND A PHONE'S NEW-MAIL NOTICE, kept on the page's side. Native learns only a random handle: the page
 * keeps `[handle, letter]`, hands the handle to the poster beside the notice, and on a tap reads the letter back. The
 * last few are kept, newest first: a notice may still stand while later letters arrive in the open app. The letter is a
 * message's identifier, never a word a person reads.
 */
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";
import { scopeSuffix, type StorageScope } from "@ohmail/app-logic/storage/scope";
import { isWidgetGeneration } from "../../src/calendar/opened";

/** A letter's identifier as a place takes it: no path or query delimiters, and bounded. */
const LETTER = /^[A-Za-z0-9._:-]{1,128}$/;
const KEPT = 8;

type Pair = readonly [handle: string, letter: string];

/** Keep a letter under a new handle, and let go of it where its notice was not drawn. */
export interface NoticeLetters {
  keep(letter: string): string | null;
  drop(handle: string): void;
}

/** Where the letters are kept: the name's start, then the account's scope. */
const keyOf = (scope: StorageScope): string => `ohmail.notices.letter.${scopeSuffix(scope)}`;

const door = localStorageDoor("notices.letter");

const isPair = (value: unknown): value is Pair =>
  Array.isArray(value) && value.length === 2 && isWidgetGeneration(value[0]) && typeof value[1] === "string"
  && LETTER.test(value[1]);

/** What is kept in `scope`; anything that does not read closed is none. */
function pairsOf(scope: StorageScope): readonly Pair[] {
  try {
    const value: unknown = JSON.parse(door.get(keyOf(scope)) ?? "[]");
    return Array.isArray(value) ? value.filter(isPair).slice(0, KEPT) : [];
  } catch {
    return [];
  }
}

/**
 * Keep `letter` under a new random handle: the handle to hand native, or `null` where the letter is none a place takes
 * or the storage refuses it. The notice then goes without one, and a tap opens the app.
 */
export function keepNoticeLetter(scope: StorageScope, letter: string): string | null {
  const pair: Pair = [crypto.randomUUID(), letter];
  if (!isPair(pair)) return null;
  const pairs = [pair, ...pairsOf(scope)].slice(0, KEPT);
  return door.set(keyOf(scope), JSON.stringify(pairs)) === "stored" ? pair[0] : null;
}

/** Let go of the letter under `handle`: its notice was never drawn. */
export function dropNoticeLetter(scope: StorageScope, handle: string): void {
  const pairs = pairsOf(scope);
  const left = pairs.filter(([kept]) => kept !== handle);
  if (left.length < pairs.length) door.set(keyOf(scope), JSON.stringify(left));
}

/** What the emitter is handed: the two acts of one account. */
export const noticeLetters = (scope: StorageScope): NoticeLetters => ({
  keep: (letter) => keepNoticeLetter(scope, letter),
  drop: (handle) => dropNoticeLetter(scope, handle),
});

/**
 * A tap on the notice under `handle`: write its letter's place. Under a handle that keeps nothing, which any link on
 * the phone can name, the app is in front and stands where it stood.
 */
export function openNoticeLetter(scope: StorageScope, handle: string, write: (fragment: string) => void): void {
  const letter = noticeLetter(scope, handle);
  if (letter !== null) write(`#/ohbox/m/${letter}`);
}

/** The letter `handle` stands for in `scope`, or `null` where none is kept. */
export function noticeLetter(scope: StorageScope, handle: string): string | null {
  return pairsOf(scope).find(([kept]) => kept === handle)?.[1] ?? null;
}
