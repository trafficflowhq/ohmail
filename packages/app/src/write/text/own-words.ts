/**
 * WHAT A DRAFT IS MADE OF: the words the person wrote themselves. A quote they changed belongs to the text that is
 * saved and sent, but the received words in it stay the other person's: they carry the letter they came from in the
 * markup, and what the person typed between them does not. A draft as it landed is nobody's word either; it is made
 * again from what it was made of.
 */
import {
  hasEditedQuotedHistory,
  QUOTED_HISTORY_ATTRIBUTE,
  QUOTED_SOURCE_ATTRIBUTE,
  type RichValue,
} from "@ohmail/app-logic/writing/rich-text";
import type { WriteOwnText } from "../ports.js";

const BLOCK = "p, li, pre, blockquote, h1, h2, h3, hr";

function textOf(node: HTMLElement): string {
  for (const line of node.querySelectorAll("br")) line.replaceWith("\n");
  for (const block of node.querySelectorAll(BLOCK)) block.append("\n\n");
  return (node.textContent ?? "").replace(/\s*\n\s*\n\s*/g, "\n\n").trim();
}

/** The person's words above the quote, and the ones they typed into it. */
function written(value: RichValue): { note: string; inQuote: string } {
  if (!hasEditedQuotedHistory(value.html)) return { note: value.text, inQuote: "" };
  const { body } = new DOMParser().parseFromString(value.html, "text/html");
  const quote = body.ownerDocument.createElement("div");
  quote.append(...body.querySelectorAll(`[${QUOTED_HISTORY_ATTRIBUTE}]`));
  for (const received of quote.querySelectorAll(`[${QUOTED_SOURCE_ATTRIBUTE}]`)) received.remove();
  return { note: textOf(body), inQuote: textOf(quote) };
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

export interface DraftSource {
  /** The whole text a new draft takes the place of, kept as the person's own version. */
  readonly made: RichValue;
  /** The person's words in it, for the drafter. */
  readonly words: string;
  /** A draft stands as it landed, whatever was done to the quote under it. */
  readonly landed: boolean;
}

export function draftSource(texts: Omit<WriteOwnText, "messageId"> | null, now: RichValue): DraftSource {
  const { note, inQuote } = written(now);
  const join = (...said: string[]) => said.filter((part) => part.trim() !== "").join("\n\n");
  if (texts === null || texts.shown !== "draft" || flat(note) !== flat(texts.draft.text)) {
    return { made: now, words: join(note, inQuote), landed: false };
  }
  const { note: before, inQuote: beforeInQuote } = written(texts.yours);
  return {
    // Under a deleted quote the editor ends the same words in a line of their own.
    made: flat(now.text) === flat(texts.draft.text) ? texts.yours : now,
    words: join(before, beforeInQuote, inQuote),
    landed: true,
  };
}
