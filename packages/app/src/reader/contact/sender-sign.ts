/**
 * THE SENDER'S PLACE IS READ ONCE PER MIRROR. The place pill (the reader's bar, the cursor row's menu, a folder's row
 * slots) reads where a sender's mail goes, and that reading walks the whole mirror for the sender's letters. Every
 * arrow press drew it twice for the same letter, once in the row and once in the reader; kept here per engine, it is
 * read again only when something it was read from moves.
 */

interface Signs {
  readonly from: readonly unknown[];
  readonly places: Map<string, unknown>;
}

const SIGNS_KEPT = 256;
const signs = new WeakMap<object, Signs>();

const same = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

/**
 * The place `read` answers for `key` within `engine`, read again only when one of `from` (the mirror's version and
 * every input the reading takes) is no longer what it was read from.
 */
export function senderSign<T>(engine: object, key: string, from: readonly unknown[], read: () => T): T {
  // The inputs include the whole placement map. Keeping them per letter pins old copies as mail changes.
  let kept = signs.get(engine);
  if (!kept || !same(kept.from, from)) {
    kept = { from, places: new Map() };
    signs.set(engine, kept);
  }
  const places = kept.places;
  if (places.has(key)) return places.get(key) as T;
  const place = read();
  if (places.size >= SIGNS_KEPT) places.delete(places.keys().next().value as string);
  places.set(key, place);
  return place;
}
