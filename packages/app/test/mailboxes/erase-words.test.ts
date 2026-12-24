import { describe, expect, it } from "vitest";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import mailboxesDe from "../../messages/mailboxes.de.json" with { type: "json" };
import mailboxesEn from "../../messages/mailboxes.en.json" with { type: "json" };
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };
import trashDe from "../../messages/trash.de.json" with { type: "json" };
import trashEn from "../../messages/trash.en.json" with { type: "json" };

type Catalogue = Record<string, Record<string, unknown>>;
const EN: Catalogue = { ...frameEn, ...mailboxesEn, ...ohboxEn, ...trashEn };
const DE: Catalogue = { ...frameDe, ...mailboxesDe, ...ohboxDe, ...trashDe };

/** A namespace's sentence by its key, as the removal dialog reads it. */
const at = (of: Catalogue, ns: string, key: string): string => {
  const value = (of[ns] as Record<string, unknown> | undefined)?.[key];
  if (typeof value !== "string") throw new Error(`no ${ns}.${key} sentence`);
  return value;
};

/** The words the removal's warning must carry, per language, written here and not read from the catalogue. */
const WARNED = {
  en: {
    erased: ["ohmail", "copy", "drafts", "mail server keeps"],
    safe: ["stay", "folders", "mail server"],
    what: ["copy in ohmail", "permanently deleted"],
  },
  de: {
    erased: ["ohmail", "Kopie", "Entwürfe", "Mailserver behält"],
    safe: ["bleiben", "Ordner", "Mailserver"],
    what: ["Kopie in ohmail", "unwiderruflich gelöscht"],
  },
} as const;

/** Where the choice to erase is offered, the copy is named as ohmail's, in both languages. */
const CHOSEN = { en: ["ohmail", "copy"], de: ["ohmail", "Kopie"] } as const;

/** The trash's own promise, per language and key: mail is never erased there — it is the mail server's mail. */
const TRASH_PROMISE = {
  en: [
    ["trash", "noErase", "never erased"],
    ["ohbox", "deleteNoTrash", "never erased"],
    ["rail", "folderErrNoTrash", "never erased"],
  ],
  de: [
    ["trash", "noErase", "nichts endgültig gelöscht"],
    ["ohbox", "deleteNoTrash", "nie endgültig gelöscht"],
    ["rail", "folderErrNoTrash", "nichts endgültig gelöscht"],
  ],
} as const;

describe("what the erase warning says, in both catalogues", () => {
  it("names ohmail's copy with its drafts as what is deleted, and the mail server's mail and folders as staying", () => {
    for (const lang of ["en", "de"] as const) {
      const of = lang === "en" ? EN : DE;
      const words = WARNED[lang];
      const erased = at(of, "mailboxes", "removeCopyErased");
      for (const word of words.erased) {
        expect(erased, `${lang} removeCopyErased does not say "${word}"`).toContain(word);
      }
      const safe = at(of, "mailboxes", "removeMailSafe");
      for (const word of words.safe) {
        expect(safe, `${lang} removeMailSafe does not say "${word}"`).toContain(word);
      }
      const what = at(of, "mailboxes", "removeEraseWhat");
      for (const word of words.what) {
        expect(what, `${lang} removeEraseWhat does not say "${word}"`).toContain(word);
      }
      const choice = at(of, "mailboxes", "removeEraseChoice");
      for (const word of CHOSEN[lang]) {
        expect(choice, `${lang} removeEraseChoice does not say "${word}"`).toContain(word);
      }
    }
  });

  it("does not say what the trash messages say, and the trash's promise stays about the mail server", () => {
    for (const lang of ["en", "de"] as const) {
      const of = lang === "en" ? EN : DE;
      for (const [ns, key, promise] of TRASH_PROMISE[lang]) {
        expect(at(of, ns, key), `${lang} ${ns}.${key} lost its promise`).toContain(promise);
      }
      // The warning takes no share of that promise: an erasure that says nothing is erased promises the wrong
      // deletion, and the trash's sentence is about the mail server, not about ohmail's copy.
      for (const key of ["removeCopyErased", "removeMailSafe", "removeEraseWhat"]) {
        const line = at(of, "mailboxes", key);
        expect(line, `${lang} ${key} says what the trash says`).not.toMatch(/never\b[^.]*erased/i);
        expect(line, `${lang} ${key} says what the trash says`).not.toMatch(
          /(nichts|nie)\s+endgültig\s+gelöscht/i,
        );
      }
    }
  });
});
