/**
 * THE SENDER'S PLACE IS READ ONCE PER MIRROR. The place pill (the reader's bar, the cursor row's menu, a folder's row
 * slots) reads where a sender's mail goes, and that reading walks the whole mirror for the sender's letters. Every
 * arrow press drew it twice for the same letter, once in the row and once in the reader; kept here per engine, it is
 * read again only when something it was read from moves.
 */

interface Sign<T> {
  readonly from: readonly unknown[];
  readonly place: T;
}

const SIGNS_KEPT = 256;
const signs = new WeakMap<object, Map<string, Sign<unknown>>>();

const same = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

/**
 * The place `read` answers for `key` within `engine`, read again only when one of `from` (the mirror's version and
 * every input the reading takes) is no longer what it was read from.
 */
export function senderSign<T>(engine: object, key: string, from: readonly unknown[], read: () => T): T {
  let kept = signs.get(engine);
  if (!kept) signs.set(engine, (kept = new Map()));
  const sign = kept.get(key);
  if (sign && same(sign.from, from)) return sign.place as T;
  const place = read();
  kept.delete(key);
  if (kept.size >= SIGNS_KEPT) kept.delete(kept.keys().next().value as string);
  kept.set(key, { from, place });
  return place;
}
