import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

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
    const label = list ? part.slice(indent.length) : proseDestination(part, parts[index - 1]?.at(-1));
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
