// NFC is the key: two spellings that read alike are one name, and tell no mailbox apart.
export const labelKey = (value: string) => value.trim().normalize("NFC").replace(/\s+/gu, " ");

// A display name may hide a lookalike character — a zero width space, a discretionary hyphen — that reads
// as nothing on screen. It goes before the key, so the two spellings count as one name and fall back.
// labelKey stays untouched: it also compares event titles and typed searches, where the character is data.
// The class covers the invisible break controls: zero width space, discretionary hyphen, word joiner and
// its legacy byte order mark equivalent. Meaningful joiners stay: they change the letters, not only the paint.
const INVISIBLE_BREAK_CONTROLS = /[\u200b\u00ad\u2060\ufeff]/gu;
export const displayNameKey = (value: string) => labelKey(value.replace(INVISIBLE_BREAK_CONTROLS, ""));
