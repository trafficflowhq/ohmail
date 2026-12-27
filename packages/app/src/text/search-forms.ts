/** The spellings a search compares: the typed text, its NFC form, and the folded one. */
export function searchForms(text: string): { plain: string; nfc: string; folded: string } {
  const plain = text.toLowerCase();
  const nfc = plain.normalize("NFC");
  /* Pasted text may hide a soft hyphen or zero-width space inside a word; drop those before folding, but keep an
     all-invisible word unmatched (the fallback) so it does not match everything. ß written as ss (or the other way)
     and a final sigma where the label has an internal one: same word. */
  const folded = (nfc.replace(/[\u00ad\u200b]/g, "") || nfc).replaceAll("ς", "σ").replaceAll("ß", "ss");
  return { plain, nfc, folded };
}
