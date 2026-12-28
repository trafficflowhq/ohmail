/**
 * The characters that read as nothing on screen and can sit inside a word or a prefix. One import-free
 * leaf shared by the connect form's name rule ({@link ../sender-name}) and the forward-prefix check
 * ({@link ../reply-subject}), so neither graph carries a copy of the pattern.
 */

// The four invisible break controls: zero width space, discretionary hyphen, word joiner and the
// byte order mark that stands in for a word joiner. Meaningful joiners stay: they change the letters.
const INVISIBLE_BREAK_CONTROLS = /[\u200b\u00ad\u2060\ufeff]/gu;

/** A display name without the characters that read as nothing on screen. */
export function withoutNameBreaks(value: string): string {
  return value.replace(INVISIBLE_BREAK_CONTROLS, "");
}