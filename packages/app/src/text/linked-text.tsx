import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

/** Inline code and bold markers; opener and closer are the same string. */
const MARK_PAIRS: ReadonlyArray<[string, string]> = [
  ["`", "`"],
  ["**", "**"],
];

/** Whether the text before a prose URL ends with one of these openers, whole or after whitespace. */
function opensInlineMark(before: string): string | null {
  for (const [opener] of MARK_PAIRS) {
    if (
      before.endsWith(opener) &&
      (before.length === opener.length || /\s/.test(before[before.length - opener.length - 1]!))
    ) {
      return opener;
    }
  }
  return null;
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
    // Prose http(s) links may sit inside inline code or bold marks; drop only a matched closing one.
    if (!list && /^https?:/i.test(part)) {
      const opener = opensInlineMark(before);
      if (opener !== null && label.endsWith(opener)) label = label.slice(0, -opener.length);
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
