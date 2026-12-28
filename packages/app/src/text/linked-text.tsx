import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

/**
 * The closing marks at the end of the text before a prose URL, reversed back to the opener order.
 * The marks must follow whitespace, an opening bracket or brace, a quotation mark or an apostrophe
 * (a bracket or quote that may open the prose), so a URL after plain letters keeps its trailing
 * marks. One to three stars, one to three underscores or exactly two tildes, optionally with a
 * single backtick on one side only, or a single backtick alone; four stars or underscores and
 * double backticks are no paired opener.
 */
const CLOSING_MARK =
  /(?:(?:^|[\s\p{Ps}\p{Pi}\p{Pf}\p{Quotation_Mark}])((?:`(?:\*{1,3}|_{1,3}|~~))|(?:\*{1,3}|_{1,3}|~~)`?|`))$/u;

function closingInlineMark(before: string): string | null {
  const marks = CLOSING_MARK.exec(before)?.[1];
  return marks === undefined ? null : marks.split("").reverse().join("");
}

const OPENING_CHAR = /[\p{Ps}\p{Pi}\p{Pf}\p{Quotation_Mark}]$/u;
const CLOSING_CHAR = /[\p{Pe}\p{Pi}\p{Pf}\p{Quotation_Mark}]$/u;

/** The label of a prose http(s) part, which may sit inside inline marks, itself inside a quote
 * or bracket. Direct marks: peel the punctuation and matching quote, then the complete marks.
 * Outer marks (bold around a quote or bracket): the punctuation, the reversed marks and then
 * the quote. A stray mark or a failed peel leaves the marks in the link. */
function proseLabel(part: string, before: string): string {
  const fallback = proseDestination(part, before.at(-1));
  const direct = closingInlineMark(before);
  if (direct !== null) {
    const candidate = proseDestination(part, before.at(-direct.length - 1));
    return candidate.endsWith(direct) ? candidate.slice(0, -direct.length) : fallback;
  }
  const outer = closingInlineMark(before.slice(0, -1));
  if (outer === null || !OPENING_CHAR.test(before)) return fallback;
  const plain = proseDestination(part);
  if (!plain.endsWith(outer)) return fallback;
  const inner = plain.slice(0, -outer.length);
  const peeled = CLOSING_CHAR.test(inner) ? proseDestination(inner, before.at(-1)) : inner;
  return peeled.length < inner.length ? peeled : fallback;
}

/** Calendar text may end a sentence after a URL. A URI list carries one exact destination per line. */
export function linkedText(text: string, list = false) {
  const parts = list
    ? text.split(/^([ \t]*(?:https?:\/\/[^\s]+|mailto:[^\s]+))/im)
    : text.split(/(\b(?:(?:_{1,3})?https?:\/\/|mailto:)[^\s<>"]+)/i);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    // A saved URI list may indent its lines; keep the indentation out of the destination.
    const indent = list ? part.slice(0, part.length - part.trimStart().length) : "";
    // In prose a leading run of underscores opens emphasis; it stays outside the link.
    const prefix = list ? "" : (/^_{1,3}/u.exec(part)?.[0] ?? "");
    const rest = part.slice(prefix.length);
    const before = parts[index - 1] ?? "";
    let label = list ? part.slice(indent.length) : proseDestination(rest, before.at(-1));
    // Prose http(s) links may sit inside inline marks, itself inside a quote or bracket.
    if (!list && /^https?:/i.test(rest)) {
      const open = before + prefix;
      label = proseLabel(rest, open);
      // An opener no marks ever close leaves the part plain.
      if (prefix !== "" && label.length >= proseDestination(rest, open.at(-1)).length) return part;
    }
    const href = externalTargetOf(label) ?? mailtoTargetOf(label);
    if (!href) return part;
    return (
      <span key={index}>
        {indent}
        {prefix}
        <a href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
        {part.slice(indent.length + prefix.length + label.length)}
      </span>
    );
  });
}
