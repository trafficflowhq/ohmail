import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

/**
 * One or two closing marks at the end of the text before a prose URL, reversed back to the opener order.
 * The marks must follow whitespace or an opening punctuation character (a bracket or brace that may open
 * the prose), so a URL after plain letters keeps its trailing marks.
 */
function closingInlineMark(before: string): string | null {
  const marks = /(?:^|[\s\p{Ps}])((?:\*\*|`){1,2})$/u.exec(before)?.[1];
  // Repeated identical marks (four stars or two backticks) are no paired opener.
  if (marks === undefined || marks === "****" || marks === "``") return null;
  return marks.split("").reverse().join("");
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
    // Prose http(s) links may sit inside inline code or bold marks; drop only a matched closing sequence.
    if (!list && /^https?:/i.test(part)) {
      const closer = closingInlineMark(before);
      if (closer !== null && label.endsWith(closer)) label = label.slice(0, -closer.length);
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
