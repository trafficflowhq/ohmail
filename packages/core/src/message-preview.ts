import { MESSAGE_PREVIEW_LIMIT } from "./ai-credential-redaction.js";
import { htmlWords } from "./html-text.js";

// A document or a leading HTML block, never an angle bracket in prose or source code.
// Markup counts only with its closing tag: a lone <em> or <pre> in prose stays as written.
const LEADING_TAG_NAME = /^\s*<([a-z][a-z0-9]*)(?=[\s/>])/i;

// Fragment names whose closing pair marks the text as markup, grouped by role.
const PAIRED_FRAGMENT_ROLES = {
  lists: ["li", "dl", "dt", "dd"],
  tables: ["caption", "th", "tbody", "thead", "tfoot"],
  inline: ["em", "i", "u", "s", "small", "sub", "sup", "mark", "time", "code"],
  blocks: ["pre", "header", "main", "footer", "figure", "figcaption", "address"],
};
const PAIRED_FRAGMENT_CLOSES = new Map<string, RegExp>(
  Object.values(PAIRED_FRAGMENT_ROLES)
    .flat()
    .map((name) => [name, new RegExp(`<\\/${name}\\s*>`, "i")]),
);

// Padding a bulletin hides its words behind: whitespace plus invisible filler tokens at the start only.
// Direction marks (LRM, RLM, ALM) may sit before markup too; before ordinary words they stay as written.
function previewStart(raw: string): string {
  const plain = raw.replace(/^[\s\u034f\u200b\u200c\u00ad\u2060]+/u, "");
  const candidate = plain.replace(/^[\s\u034f\u200b\u200c\u00ad\u2060\u200e\u200f\u061c]+/u, "");
  if (candidate === plain) return plain;
  return candidate && !htmlPreviewFrom(candidate) ? plain : candidate;
}

function htmlPreviewFrom(text: string): boolean {
  const name = LEADING_TAG_NAME.exec(text)?.[1].toLowerCase() ?? "";
  const doc = /^\s*<(?:!doctype\s+html\b|!--|\?xml\b|(?:html|head|body|meta|link|title|style|script|table|tr|td|o:p|h[1-6]|div|p|center|section|article|span|font|br|img|a|strong|b|ul|ol|blockquote)(?=[\s/>]))/i.test(text);
  return doc || PAIRED_FRAGMENT_CLOSES.get(name)?.test(text) === true;
}

export function looksLikeHtmlPreview(text: string): boolean {
  return htmlPreviewFrom(previewStart(text));
}

/** Extract words before truncation. The head alone can fill the entire preview. */
export function snippetOfText(raw: string, html?: string | null): string {
  const text = previewStart(raw);
  const source = htmlPreviewFrom(text) ? text : !text.trim() ? html : null;
  let words = source ? htmlWords(source) : text;
  // A discussion of a tag can start with an unclosed comment, title or style element.
  if (!words.trim() && source === text && !/<(?:!doctype\s+html\b|\?xml\b|(?:html|head|body)(?=[\s/>]))/i.test(text)) {
    words = text;
  }
  // A blank document with a readable second part: fall back to that instead of an empty preview.
  if (!words.trim() && source === text && html && html !== text) {
    words = htmlWords(html);
  }
  const cleaned = previewWords(words);
  if (cleaned.length <= MESSAGE_PREVIEW_LIMIT) return cleaned;
  let cut = cleaned.slice(0, MESSAGE_PREVIEW_LIMIT);
  // A cut inside a surrogate pair would show a replacement glyph: end with one ellipsis instead.
  if (/[\uD800-\uDBFF]$/.test(cut) && /[\uDC00-\uDFFF]/.test(cleaned[MESSAGE_PREVIEW_LIMIT])) {
    cut = cut.slice(0, -1) + "…";
  }
  return cut;
}

/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: the
   preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). Nothing of
   the letter is masked: a code in it stays in the preview as written. */
const SEPARATOR = /(?:^|\s)([*=_~#+\-–—•·])(?:[\p{Zs}\t]?\1){4,}(?=\s|$)/gu;

function previewWords(text: string): string {
  return text.replace(SEPARATOR, " ").replace(/\s+/g, " ").trim() || text.replace(/\s+/g, " ").trim();
}
