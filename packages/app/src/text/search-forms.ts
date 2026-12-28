import { displayNameKey } from "@ohmail/app-logic/text";

/** The spellings a search compares: the typed text, its NFC form, and the folded one. */
export function searchForms(text: string): { plain: string; nfc: string; folded: string } {
  const plain = text.toLowerCase();
  const nfc = plain.normalize("NFC");
  /* Folded uses the shared visible spelling, which drops the invisible break controls pasting hides inside a word;
     an all-invisible word falls back to itself so it does not match everything. ß and a final sigma fold too. */
  const folded = (displayNameKey(nfc) || nfc).replaceAll("ς", "σ").replaceAll("ß", "ss");
  return { plain, nfc, folded };
}
