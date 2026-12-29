import type { DraftInput, DraftResult, StoredLetter } from "./draft-port.js";
import { draftUserPayload } from "./draft-prompt.js";
import { ModelDeclinedError } from "./model-declined.js";

/**
 * A DRAFT THAT IS A RECEIVED LETTER IS NO DRAFT. A model can hand back the letter it was asked to answer, or write
 * in its sender's place. Both are told here from the words alone, for every provider and every host, before a draft is
 * shown or stored. The letters compared are the ones the input carries as `stored`; they never travel to a model.
 */

/**
 * Of so many words a draft and a letter have to be before the one can be the other given back. Below that nothing is
 * told: "Wann kommst du?" given back unchanged is let through, because a good answer to a short letter can hold its very
 * words ("Freitag um zehn passt."). Only {@link inSendersPlace} looks at a short one.
 */
const LETTER = 20;
/** So many words of its own, at its start and its end together, a letter given back can have. */
const BESIDE = 2;
/** While a draft is written, so many words of a letter in a row at its end are not shown before others follow them. */
const RUN = 4;
/** A quoted line of fewer words is the letter's only as a line of its own. */
const SHORT = 3;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const plain = (text: string): string => text.normalize("NFKC").toLowerCase().replaceAll("ß", "ss");
const wordsOf = (text: string): string[] => plain(text).match(WORD) ?? [];
const linesOf = (text: string): string[] => text.split(/\r\n?|\n/).filter((line) => /[\p{L}\p{N}]/u.test(line));

/** Where a letter seems to go on with an older one below its own words: a mail program's heading, or a marked line. */
const OLDER = /^[ \t]*(?:>|-{2,}[ \t]*(?:original|ursprüngliche)|\*?(?:von|from|de|da)[ \t]*:|(?:am|on|le|il|el) .{0,160}(?:schrieb|wrote|écrit|scritto|escribió).{0,120}:[ \t]*$)/imu;
/** The words above an older letter. A line of the letter's own can look like a heading, so this alone decides nothing. */
function newWords(text: string): string {
  const own = text.slice(0, Math.max(0, text.search(OLDER)));
  return own.trim() === "" ? text : own;
}
/** A letter as a draft is compared with it: whole, and its words above an older one where it seems to quote one. */
const readingsOf = (text: string): string[] => [...new Set([text, newWords(text)])];

/** Every letter of the input that carries its stored words, the answered one first. */
const lettersOf = (input: Pick<DraftInput, "incoming" | "context">): StoredLetter[] =>
  [input.incoming, ...input.context.threadMessages].flatMap((letter) => letter.stored ?? []);

/**
 * What a draft may not be a piece of: a letter somebody else wrote, or the one it answers whoever wrote it. Each as it is
 * stored, with its words above an older letter in it, and as the model was given it.
 */
function receivedWords(input: DraftInput): string[] {
  const { incoming, context } = draftUserPayload(forDrafter(input));
  const given = [incoming, ...context.threadMessages];
  const texts = [input.incoming, ...input.context.threadMessages].flatMap(({ stored }, i) =>
    stored === undefined || (stored.own && i > 0) ? [] : [stored.text, given[i]?.text ?? given[i]?.snippet ?? ""]);
  return texts.map(wordsOf).filter((words) => words.length >= LETTER).map((words) => ` ${words.join(" ")} `);
}

/** The words a writer is known by: the display name, else the parts of the address. */
const nameOf = (letter: StoredLetter): string[] => {
  const name = wordsOf(letter.fromName ?? "");
  return name.length > 0 ? name : wordsOf(letter.from.split("@")[0] ?? "").filter((word) => word.length > 2);
};

/**
 * Is the draft written in the sender's place: under their name, or with the greeting they wrote to the person? A name the
 * person shares with them is the person's.
 */
function inSendersPlace(body: string, input: DraftInput): boolean {
  const letter = input.incoming.stored;
  if (letter === undefined || letter.own) return false;
  const name = nameOf(letter);
  const own = new Set(lettersOf(input).filter((other) => other.own).flatMap(nameOf));
  const draft = linesOf(body).map(wordsOf);
  return readingsOf(letter.text).some((reading) => {
    const received = linesOf(reading).map(wordsOf);
    const greeting = received[0] ?? [];
    if (draft.some((words) => words.join(" ") === greeting.join(" ")) && greeting.length <= 6
      && greeting.some((word) => own.has(word)) && !greeting.some((word) => name.includes(word))) return true;
    const signatures = received.slice(1).slice(-3).map((words) => words.join(" "));
    const greeted = greeting.slice(0, 4);
    // A draft that greets the sender is written to them: one first name under it is the person's, who can share it.
    const toSender = (draft[0] ?? []).slice(0, 4).some((word) => name.includes(word));
    return draft.slice(1).slice(-2).some((words, i, last) => {
      if (words.length > 6 || words.every((word) => own.has(word) || greeted.includes(word))) return false;
      if (words.every((word) => name.includes(word))) return words.length > 1 || !toSender;
      // A line with more than the name is a signature only at the very end: above that it can be a quoted one.
      return i === last.length - 1 && signatures.includes(words.join(" ")) && words.some((word) => name.includes(word));
    });
  });
}

export interface EchoGuard {
  /** The finished draft may not reach the person. */
  refuses: (body: string) => boolean;
  /** The words so far could still become the letter: they are not shown yet. */
  holds: (soFar: string) => boolean;
}

/** A draft is an echo only when it IS the letter: its words are one unbroken piece of it, but for {@link BESIDE}. */
export function echoGuard(input: DraftInput): EchoGuard {
  const letters = receivedWords(input);
  /** With so many words of its own at most. The last word of an `open` text can still grow. */
  const isPiece = (words: string[], own: number, open = false): boolean => {
    for (let before = 0; before <= own; before++) {
      for (let after = 0; before + after <= own; after++) {
        const piece = ` ${words.slice(before, words.length - after).join(" ")}${open && after === 0 ? "" : " "}`;
        if (letters.some((letter) => letter.includes(piece))) return true;
      }
    }
    return false;
  };
  return {
    refuses(body) {
      const words = wordsOf(body);
      return inSendersPlace(body, input) || (words.length >= LETTER && isPiece(words, BESIDE));
    },
    holds(soFar) {
      const words = wordsOf(soFar);
      const end = ` ${words.slice(-RUN).join(" ")}`;
      return isPiece(words, BESIDE - 1, true) || (words.length >= RUN && letters.some((letter) => letter.includes(end)));
    },
  };
}

/** What a drafter is asked with: the letters without the words kept for the comparison. */
function forDrafter(input: DraftInput): DraftInput {
  const { stored: _answered, ...incoming } = input.incoming;
  const threadMessages = input.context.threadMessages.map(({ stored: _earlier, ...letter }) => letter);
  return { ...input, incoming, context: { ...input.context, threadMessages } };
}

/**
 * THE ONE WAY A HOST ASKS A DRAFTER. An answer that is a received letter, or stands in its sender's place, is asked for
 * once more with that said; a second one ends as a model that declined, and the caller's own rule for that holds.
 */
export async function draftWithoutEcho(
  input: DraftInput, ask: (input: DraftInput) => Promise<DraftResult>, guard: EchoGuard = echoGuard(input),
): Promise<DraftResult> {
  const question = forDrafter(input);
  const first = await ask(question);
  if (!guard.refuses(first.body)) return first;
  const second = await ask({ ...question, repeated: true });
  if (guard.refuses(second.body)) throw new ModelDeclinedError("echo", null);
  return second;
}

/** A letter quoted in a text: what of it is still to be taken out there, each word once. */
class Quoted {
  private words: string;
  private readonly short: string[];

  constructor(letter: StoredLetter) {
    this.words = ` ${wordsOf(letter.text).join(" ")} `;
    this.short = linesOf(letter.text).map(wordsOf).filter((line) => line.length < SHORT).map((line) => line.join(" "));
  }

  /** Is the line the letter's? One of a few words is only as a line of its own. */
  has(line: string): boolean {
    const words = wordsOf(line);
    return words.length < SHORT ? this.short.includes(words.join(" ")) : this.words.includes(` ${words.join(" ")} `);
  }

  takes(line: string): boolean {
    if (!this.has(line)) return false;
    const said = wordsOf(line).join(" ");
    if (wordsOf(line).length < SHORT) this.short.splice(this.short.indexOf(said), 1);
    else this.words = this.words.replace(` ${said} `, " | ");
    return true;
  }
}

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The line an app put above each letter it quoted, "name · time", also behind words typed in front of it. */
function headingOf({ from, fromName }: StoredLetter): RegExp | null {
  const names = [fromName, from].flatMap((name) => name?.trim() ? [literal(name.trim())] : []);
  return names.length === 0 ? null : new RegExp(`(?:${names.join("|")}) · [^\\n]*\\p{N}[^\\n]*$`, "iu");
}

/**
 * THE PERSON'S OWN WORDS IN A TEXT FROM AN OLDER APP, which sent the quote along under them. A letter of the conversation is
 * taken out only below the line that app put above it, and only once. Everything else is the person's, also a sentence or a
 * whole letter they pasted.
 */
export function wordsBesideLetters(text: string, input: Pick<DraftInput, "incoming" | "context">): string {
  const letters = lettersOf(input).map((letter) => ({ heading: headingOf(letter), quoted: new Quoted(letter) }));
  const lines = text.split("\n");
  const above: string[] = [];
  const below: string[] = [];
  const found = new Set<Quoted>();
  lines.forEach((line, i) => {
    const headed = letters.filter(({ heading, quoted }) => heading?.test(line)
      && lines.slice(i + 1).filter((next) => next.trim() !== "").slice(0, 3).some((next) => quoted.has(next)));
    if (headed.length > 0) {
      const typed = line.replace(headed[0]!.heading!, "").trim();
      if (typed !== "") (found.size > 0 ? below : above).push(typed);
      for (const { quoted } of headed) found.add(quoted);
    } else if (found.size === 0) above.push(line);
    else if (line.trim() !== "" && ![...found].some((quoted) => quoted.takes(line))) below.push(line);
  });
  if (found.size === 0) return text;
  return [above, below].map((part) => part.join("\n").trim()).filter((part) => part !== "").join("\n\n");
}
