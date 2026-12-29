import { displayNameKey } from "@ohmail/app-logic/text";

/** The spellings a search compares: the typed text, its NFC form, and the folded one. */
export function searchForms(text: string): { plain: string; nfc: string; folded: string } {
  const plain = text.toLowerCase();
  const nfc = plain.normalize("NFC");
  /* Folded uses the shared visible spelling, which drops the invisible break controls pasting hides inside a word;
     an all-invisible word falls back to itself so it does not match everything. ß, σ and a dotted i fold too.
     Latin ligatures from pasted text (ﬁ, ﬀ …) unfold one character at a time; a whole-string NFKC would
     turn ① into 1. */
  const folded = (displayNameKey(nfc) || nfc)
    .replaceAll("ς", "σ")
    .replaceAll("ß", "ss")
    .replaceAll("i\u0307", "i")
    .replace(/[\u{FB00}-\u{FB06}]/gu, (ligature) => ligature.normalize("NFKC"));
  return { plain, nfc, folded };
}
