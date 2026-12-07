/**
 * THE CURSOR: an index into the RENDERED slots that stays on its hit as they re-derive, reset when the question
 * changes. Only a moved cursor holds a hit: an untouched one stays on the top row while the device's paint gives way
 * to the store's answer, whose top can be another letter.
 */
import { useEffect, useState } from "react";

export interface SearchCursor {
  /** The cursor's slot, -1 on an empty list. */
  readonly at: number;
  /** Move the cursor to a slot, holding the hit on it. */
  stepTo(i: number): void;
}

type Held = { asked: string; i: number; id: string | null; resume?: true };

export function useSearchCursor(
  asked: string,
  count: number,
  idAt: (i: number) => string | null,
  openId: string | null = null,
  /** The hit it stood on when this list was last left: it stands on it again once the hit is listed. */
  resumeId: string | null = null,
): SearchCursor {
  /* `resume`: the hit was held when the list was left; until it is listed again, no other row takes its place. */
  const [pos, setPos] = useState<Held>(() => ({
    asked,
    i: 0,
    id: resumeId,
    ...(resumeId !== null && { resume: true as const }),
  }));
  const held: Held = pos.asked === asked ? pos : { asked, i: 0, id: null };
  /* THE CURSOR STAYS ON ITS HIT: a hit listed above it later moves the hit's slot, never the cursor. */
  const at = (() => {
    if (count === 0) return -1;
    const i = Math.min(held.i, count - 1);
    const wanted = openId ?? held.id;
    if (wanted === null || idAt(i) === wanted) return i;
    for (let k = 0; k < count; k++) if (idAt(k) === wanted) return k;
    return i;
  })();
  // An empty list, still being read, keeps the hit the cursor holds, as a resumed hit not listed yet does.
  const waiting = held.resume === true && held.id !== null && (at < 0 || idAt(at) !== held.id);
  const atId = at < 0 || waiting ? held.id : (idAt(at) ?? held.id);
  const atSlot = Math.max(at, 0);
  useEffect(() => {
    if (openId !== null && atId === openId) {
      if (pos.asked !== asked || pos.i !== atSlot || pos.id !== openId) {
        setPos({ asked, i: atSlot, id: openId });
      }
    } else if (pos.asked !== asked) setPos({ asked, i: 0, id: null });
    else if (pos.i !== atSlot || (pos.id !== null && pos.id !== atId)) {
      setPos({ asked, i: atSlot, id: pos.id === null ? null : atId });
    }
  }, [pos.asked, pos.i, pos.id, asked, atSlot, atId, openId]);
  return { at, stepTo: (i) => setPos({ asked, i, id: idAt(i) }) };
}
