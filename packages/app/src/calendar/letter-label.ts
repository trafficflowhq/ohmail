import { drawsNoWords } from "@ohmail/app-logic/reader";
import type { Text } from "../text/index.js";

/** The name a letter's button wears: the subject when it has words, the generic open-the-letter name when it does not. */
export function letterLabel(subject: string | null | undefined, t: Text): string {
  return subject && !drawsNoWords(subject) ? subject : t("actions.openLetter");
}
