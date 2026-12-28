/**
 * The words a sender result reads when it lands: the language on screen then, and the destination named in it, so
 * a sentence made when the press began never freezes the place in the language of that moment.
 */
import type { screenContact } from "@ohmail/app-logic/press";
import type { ScreeningDest } from "@ohmail/app-logic/press/sender-screening";
import { PILE_KEY } from "@ohmail/app-logic/screener";
import type { TranslationValue } from "@ohmail/app-logic/text/translator";
import { useResultLookup } from "../../text/reader.js";
import { useTextLookup } from "../../text/index.js";

type ContactWords = Parameters<typeof screenContact>[0]["t"];

/** The report's translator for one destination: `screening.` keys with a place name the place in the screen's language. */
export function useContactWords(): (dest: ScreeningDest) => ContactWords {
  const result = useResultLookup();
  const fallback = useTextLookup();
  return (dest) => {
    const translate = (key: string, values?: Record<string, TranslationValue>): string => {
      const lookup = result?.current ?? fallback;
      const dot = key.indexOf(".");
      const name = key.slice(dot + 1);
      if (key.slice(0, dot) === "screening" && typeof values?.place === "string") {
        return lookup("screening")(name, { ...values, place: lookup("screener")(PILE_KEY[dest]) });
      }
      return lookup(key.slice(0, dot))(name, values);
    };
    return translate;
  };
}
