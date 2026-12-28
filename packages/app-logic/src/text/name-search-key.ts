import { displayNameKey } from "./label-key.js";

/** One spelling for both sides to compare: ß and a final sigma fold into the plain letters too. */
export function nameSearchKey(value: string): string {
  return displayNameKey(value.toLowerCase()).replaceAll("ς", "σ").replaceAll("ß", "ss");
}
