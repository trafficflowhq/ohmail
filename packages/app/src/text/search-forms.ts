/** The spellings a search compares: the typed text, its NFC form, and the folded one. */
export function searchForms(text: string): { plain: string; nfc: string; folded: string } {
  const plain = text.toLowerCase();
  const nfc = plain.normalize("NFC");
  /* Pasted text may hide a soft hyphen inside a word; drop those before folding, but keep an all-soft-hyphen word
     unmatched (the fallback) so it does not match everything. ß written as ss (or the other way) and a final sigma
     where the label has an internal one: same word. */
  const folded = (nfc.replaceAll("\u00ad", "") || nfc).replaceAll("ς", "σ").replaceAll("ß", "ss");
  return { plain, nfc, folded };
}
