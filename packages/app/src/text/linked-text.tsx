import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

/**
 * The closing marks at the end of the text before a prose URL, reversed back to the opener order.
 * The marks must follow whitespace, an opening bracket or brace, a quotation mark or an apostrophe
 * (a bracket or quote that may open the prose), so a URL after plain letters keeps its trailing
 * marks. One to three stars or exactly two tildes, optionally with a single backtick on one side
 * only, or a single backtick alone; four stars and double backticks are no paired opener.
 */
const CLOSING_MARK =
  /(?:(?:^|[\s\p{Ps}\p{Pi}\p{Pf}\p{Quotation_Mark}])((?:`(?:\*{1,3}|~~))|(?:\*{1,3}|~~)`?|`))$/u;

function closingInlineMark(before: string): string | null {
  const marks = CLOSING_MARK.exec(before)?.[1];
  return marks === undefined ? null : marks.split("").reverse().join("");
}

/** Calendar text may end a sentence after a URL. A URI list carries one exact destination per line. */
export function linkedText(text: string, list = false) {
  const parts = list
    ? text.split(/^([ \t]*(?:https?:\/\/[^\s]+|mailto:[^\s]+))/im)
    : text.split(/(\b(?:https?:\/\/|mailto:)[^\s<>"]+)/i);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    // A saved URI list may indent its lines; keep the indentation out of the destination.
    const indent = list ? part.slice(0, part.length - part.trimStart().length) : "";
    const before = parts[index - 1] ?? "";
    let label = list ? part.slice(indent.length) : proseDestination(part, before.at(-1));
    // Prose http(s) links may sit inside inline code, bold or strike marks, itself inside quotation
    // marks: peel the closing quote with proseDestination from the character before the marks, then
    // the marks. Only a complete matching closer is peeled; a stray mark stays part of the link.
    if (!list && /^https?:/i.test(part)) {
      const closer = closingInlineMark(before);
      if (closer !== null) {
        const candidate = proseDestination(part, before.at(-closer.length - 1));
        if (candidate.endsWith(closer)) label = candidate.slice(0, -closer.length);
      }
    }
    const href = externalTargetOf(label) ?? mailtoTargetOf(label);
    if (!href) return part;
    return (
      <span key={index}>
        {indent}
        <a href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
        {part.slice(indent.length + label.length)}
      </span>
    );
  });
}
