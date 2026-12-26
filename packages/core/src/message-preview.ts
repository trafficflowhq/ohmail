import { MESSAGE_PREVIEW_LIMIT } from "./ai-credential-redaction.js";
import { htmlWords } from "./html-text.js";

// A document or a leading HTML block, never an angle bracket in prose or source code.
// Markup counts only with its closing tag: a lone <em> or <pre> in prose stays as written.
const PAIRED_LEADING_TAG = /^\s*<(pre|em|i|tbody|thead|tfoot)(?=[\s/>])[\s\S]*?<\/\1\s*>/i;

export function looksLikeHtmlPreview(text: string): boolean {
  return /^\s*<(?:!doctype\s+html\b|!--|\?xml\b|(?:html|head|body|meta|link|title|style|script|table|tr|td|o:p|h[1-6]|div|p|center|section|article|span|font|br|img|a|strong|b|ul|ol|blockquote)(?=[\s/>]))/i.test(text) || PAIRED_LEADING_TAG.test(text);
}

/** Extract words before truncation. The head alone can fill the entire preview. */
export function snippetOfText(text: string, html?: string | null): string {
  const source = looksLikeHtmlPreview(text) ? text : !text.trim() ? html : null;
  let words = source ? htmlWords(source) : text;
  // A discussion of a tag can start with an unclosed comment, title or style element.
  if (!words.trim() && source === text && !/<(?:!doctype\s+html\b|\?xml\b|(?:html|head|body)(?=[\s/>]))/i.test(text)) {
    words = text;
  }
  return previewWords(words).slice(0, MESSAGE_PREVIEW_LIMIT);
}

/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: the
   preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). Nothing of
   the letter is masked: a code in it stays in the preview as written. */
const SEPARATOR = /(?:^|\s)([*=_~#+\-–—•·])(?:[ \u00a0]?\1){4,}(?=\s|$)/gu;

function previewWords(text: string): string {
  return text.replace(SEPARATOR, " ").replace(/\s+/g, " ").trim() || text.replace(/\s+/g, " ").trim();
}
