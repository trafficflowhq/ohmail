/**
 * THE PICTURES A MAILBOX HAS ALREADY BROUGHT, kept while it is on screen: a letter opened again shows its pictures
 * without asking its sender a second time, and a picture a letter uses in twenty places is asked for once. Bounded by
 * size: the longest unused of other letters go first, and a letter never pushes out its own, or one larger than the
 * shelf would find none of them again. A refusal is not kept: the letter opened again, or "Retry images.", asks again.
 */

/** Characters of `data:` addresses kept in all: some hundred newsletter pictures. */
const SHELF_MAX = 32 * 1024 * 1024;
/** A request older than this no longer stands for a new one: the letter's queue has given it up too. */
const COMING_MAX_MS = 15_000;

export interface PictureShelf {
  /** The picture of `letter` kept under this address, or what `load` brings. */
  take(letter: string, address: string, load: () => Promise<string | null>): Promise<string | null>;
}

export function pictureShelf(max = SHELF_MAX): PictureShelf {
  const kept = new Map<string, { letter: string; picture: string }>();
  const coming = new Map<string, { at: number; picture: Promise<string | null> }>();
  let size = 0;

  const keep = (letter: string, address: string, picture: string): void => {
    if (kept.has(address)) return;
    let own = picture.length;
    for (const one of kept.values()) if (one.letter === letter) own += one.picture.length;
    if (own > max) return;
    for (const [oldest, was] of kept) {
      if (size + picture.length <= max) break;
      if (was.letter === letter) continue;
      kept.delete(oldest);
      size -= was.picture.length;
    }
    kept.set(address, { letter, picture });
    size += picture.length;
  };

  return {
    take(letter, address, load) {
      const hit = kept.get(address);
      if (hit !== undefined) {
        // The last one used stands last.
        kept.delete(address);
        kept.set(address, hit);
        return Promise.resolve(hit.picture);
      }
      const now = performance.now();
      const asked = coming.get(address);
      if (asked && now - asked.at < COMING_MAX_MS) return asked.picture;
      const picture = load()
        .then((brought) => {
          if (brought !== null) keep(letter, address, brought);
          return brought;
        })
        .finally(() => {
          if (coming.get(address)?.picture === picture) coming.delete(address);
        });
      coming.set(address, { at: now, picture });
      return picture;
    },
  };
}
