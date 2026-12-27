/**
 * THE FIRST-RUN LANGUAGE ERROR IS IN THE DOCUMENT'S CUT. The language switch shows the failure sentence
 * on the first screen, while the full catalogue still loads; a cut without it renders an empty alert.
 */
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import de from "../../messages/de.json";
import { firstScreenCatalog } from "../../i18n/first-screen";

const read = (tree: unknown, path: string): unknown => path.split(".").reduce<unknown>((at, k) => (at as Record<string, unknown> | undefined)?.[k], tree);

describe("the first screen's cut carries the language error", () => {
  for (const [lang, all] of [["en", en], ["de", de]] as const) {
    it(`names settings.languageFailed in ${lang}, with the same wording`, () => {
      const cut = firstScreenCatalog(all as never) as Record<string, unknown>;
      const drawn = read(cut.settings, "languageFailed");
      expect(drawn, "the cut does not carry the failure sentence").toBe(read(all as Record<string, unknown>, "settings.languageFailed"));
      expect(drawn, "the failure sentence is empty").not.toBe("");
      expect(typeof drawn).toBe("string");
    });

    it(`keeps settings.languageAria as the full translation in ${lang}`, () => {
      const cut = firstScreenCatalog(all as never) as Record<string, unknown>;
      expect(read(cut.settings, "languageAria")).toBe(read(all as Record<string, unknown>, "settings.languageAria"));
    });
  }
});