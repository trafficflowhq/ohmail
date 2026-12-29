/* One list format a language, made on first use: a row's draw made one a row before. A host without the constructor
   gets a plain join, and the fallback output is never cached. */
const LISTS = new Map<string, Intl.ListFormat>();
export function rowList(locale: string, parts: string[]): string {
  if (parts.length < 2) return parts[0] ?? "";
  if (typeof Intl.ListFormat !== "function") return parts.join(", ");
  let list = LISTS.get(locale);
  if (list === undefined) {
    list = new Intl.ListFormat(locale, { type: "conjunction" });
    LISTS.set(locale, list);
  }
  return list.format(parts);
}
