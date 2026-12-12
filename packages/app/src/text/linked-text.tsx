import { externalTargetOf, mailtoTargetOf, proseDestination } from "@ohmail/app-logic/session/open-external";

/** Calendar text may end a sentence after a URL. A URI list carries one exact destination per line. */
export function linkedText(text: string, list = false) {
  const parts = list
    ? text.split(/^(https?:\/\/[^\s]+|mailto:[^\s]+)/im)
    : text.split(/(\b(?:https?:\/\/|mailto:)[^\s<>"]+)/i);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const label = list ? part : proseDestination(part, parts[index - 1]?.at(-1));
    const href = externalTargetOf(label) ?? mailtoTargetOf(label);
    if (!href) return part;
    return (
      <span key={index}>
        <a href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>
        {part.slice(label.length)}
      </span>
    );
  });
}
