import { displayNameKey } from "./label-key.js";

/**
 * One spelling for both sides to compare: ß, a final sigma and a dotted capital İ fold into the plain letters too, and
 * the curled apostrophe folds to the straight key's.
 */
export function nameSearchKey(value: string): string {
  return displayNameKey(value.toLowerCase())
    .replaceAll("\u2019", "'")
    .replaceAll("ς", "σ")
    .replaceAll("ß", "ss")
    .replaceAll("i\u0307", "i");
}
