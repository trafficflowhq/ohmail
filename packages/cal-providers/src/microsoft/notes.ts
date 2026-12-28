/**
 * MAY AN EVENT'S BODY BE REPLACED BY TEXT? A change of the notes writes the whole body as plain text,
 * so it is made only where that loses nothing of what a person keeps there. Asked of the event as
 * Graph hands it out with no preference for the body's format, which is markup ("Get event": "If the
 * header is not specified, the body property is returned in HTML format").
 *
 * Never an online meeting and never an event with attachments: "Inadvertently removing the meeting
 * blob from the body would disable meeting online" ("Update event", notes on the body property), and
 * a picture in the text is an attachment the text would no longer show.
 *
 * Markup is replaced only where it is nothing but paragraphs and line breaks. One more shape is
 * text: the frame Exchange puts around a body that was written as text, which says so in a comment
 * of its head. Anything this does not know is a body that stays as it is: the answer is no.
 */
import { filled, isRecord, type Json } from "../json-answers.js";

/** Where a meeting is joined. A body that names one of these carries a meeting's block, in markup or in text. */
const MEETING_ADDRESSES = [
  "teams.microsoft.com/",
  "teams.live.com/",
  "join.skype.com/",
  "meet.lync.com/",
  "aka.ms/jointeamsmeeting",
];

/** Exchange's own mark on a body it made markup of from text. */
const FROM_TEXT = "<!-- converted from text -->";

/** The page's frame: these may carry attributes, none of them is seen. */
const FRAME = new Set(["html", "head", "meta"]);
/** Paragraphs and line breaks. With an attribute they are styled, and no longer only that. */
const LINES = new Set(["body", "div", "p", "br"]);
/** What Exchange wraps converted text in, with its own attributes. Only in a body it marked as made from text. */
const TEXT_WRAPPERS = new Set(["font", "span", "div", "p"]);

const SPACE = new Set([" ", "\t", "\r", "\n", "\f"]);
const nameChar = (ch: string): boolean =>
  (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");

/**
 * One tag from its `<`: its name in lower case, whether it carries an attribute, and where it ends.
 * `null` for anything that is no plain tag: a declaration, an instruction, a name with a prefix, a tag
 * that never ends. One pass over its characters, quotes honoured.
 */
function tagAt(
  text: string,
  from: number,
): { readonly name: string; readonly attributes: boolean; readonly end: number } | null {
  let i = from + 1;
  if (text[i] === "/") i++;
  const start = i;
  while (i < text.length && nameChar(text[i]!)) i++;
  if (i === start) return null;
  const name = text.slice(start, i).toLowerCase();
  let attributes = false;
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ">") return { name, attributes, end: i + 1 };
    if (SPACE.has(ch) || ch === "/") continue;
    // A name glued to another character (a prefix, as office programs write) is no tag this knows.
    if (i === start + name.length) return null;
    attributes = true;
    if (ch === '"' || ch === "'") {
      const close = text.indexOf(ch, i + 1);
      if (close === -1) return null;
      i = close;
    }
  }
  return null;
}

/** Is this markup nothing but paragraphs and line breaks around its words? */
export function onlyParagraphs(markup: string): boolean {
  const fromText = markup.includes(FROM_TEXT);
  let inBody = false;
  let at = 0;
  // The lower-cased input once, with each non-ASCII unit a space so it keeps the length of the original; each style block asks for it again.
  let lowerMarkup: string | undefined;
  for (;;) {
    const lt = markup.indexOf("<", at);
    if (lt === -1) return true;
    if (markup.startsWith("<!--", lt)) {
      // Exchange's own comments stand in the head of a body it made from text; a comment anywhere else is not known.
      const close = markup.indexOf("-->", lt + 4);
      if (!fromText || inBody || close === -1) return false;
      at = close + 3;
      continue;
    }
    const tag = tagAt(markup, lt);
    if (tag === null) return false;
    if (tag.name === "style") {
      // The style sheet Exchange writes into the head of a body made from text; none else.
      const close = (lowerMarkup ??= markup.replace(/[^\x00-\x7f]/g, " ").toLowerCase()).indexOf(
        "</style>",
        tag.end,
      );
      if (!fromText || inBody || close === -1) return false;
      at = close + "</style>".length;
      continue;
    }
    if (tag.name === "body") inBody = true;
    const known =
      FRAME.has(tag.name) ||
      (LINES.has(tag.name) && !tag.attributes) ||
      (fromText && inBody && TEXT_WRAPPERS.has(tag.name));
    if (!known) return false;
    at = tag.end;
  }
}

/** Does the event, read with no preference for its body's format, lose nothing when its body becomes text? */
export function bodyReplaceable(raw: Json): boolean {
  // Graph says both of every event: an answer that does not is not one to decide from.
  if (raw.isOnlineMeeting !== false || raw.hasAttachments !== false) return false;
  if (raw.onlineMeeting !== undefined && raw.onlineMeeting !== null) return false;
  if (filled(raw.onlineMeetingUrl) !== undefined) return false;
  if (!isRecord(raw.body)) return false;
  const { contentType, content } = raw.body;
  if (typeof content !== "string") return false;
  const lower = content.toLowerCase();
  if (MEETING_ADDRESSES.some((address) => lower.includes(address))) return false;
  if (contentType === "text") return true;
  return typeof contentType === "string" && contentType.toLowerCase() === "html" && onlyParagraphs(content);
}

/** Notes as two readings of one body may differ and still be the same notes: the line ends and what trails them. */
export function sameNotes(a: string | null | undefined, b: string | null | undefined): boolean {
  const told = (v: string | null | undefined): string => (v ?? "").replaceAll("\r\n", "\n").trimEnd();
  return told(a) === told(b);
}
