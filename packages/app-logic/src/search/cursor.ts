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

type Held = { asked: string; i: number; id: string | null; resume?: true; pending?: true };

export function useSearchCursor(
  asked: string,
  count: number,
  idAt: (i: number) => string | null,
  openId: string | null = null,
  /** The hit it stood on when this list was last left: it stands on it again once the hit is listed. */
  resumeId: string | null = null,
  /** Where the list already found the open id, so the scan below need not run again. */
  knownIndex = -1,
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
    if (openId !== null) {
      if (knownIndex >= 0 && knownIndex < count && idAt(knownIndex) === openId) return knownIndex;
      if (idAt(i) === openId) return i;
      let keep = -1;
      for (let k = 0; k < count; k++) {
        const id = idAt(k);
        if (id === openId) return k;
        if (keep < 0 && held.id !== null && id === held.id) keep = k;
      }
      return keep < 0 ? i : keep;
    }
    if (held.id === null || idAt(i) === held.id) return i;
    for (let k = 0; k < count; k++) if (idAt(k) === held.id) return k;
    return i;
  })();
  // An empty list, still being read, keeps the hit the cursor holds, unless the row a person opened is the one listed.
  const listed = at < 0 ? null : idAt(at);
  const opened = openId !== null && listed === openId;
  const waiting = held.resume === true && held.id !== null && listed !== held.id && !opened;
  const atId = waiting ? held.id : (listed ?? held.id);
  // A step whose slot the list does not reach yet keeps that slot, unless the person opened the listed row.
  const atSlot = held.pending && held.i >= count && !opened ? held.i : Math.max(at, 0);
  useEffect(() => {
    // The resumed hit is held once it is listed, then the row settles and follows the list without any flag.
    if (opened || (pos.resume === true && listed !== null && listed === held.id)) {
      if (pos.asked !== asked || pos.i !== atSlot || pos.id !== listed || pos.resume === true) {
        setPos({ asked, i: atSlot, id: listed });
      }
    } else if (pos.asked !== asked) setPos({ asked, i: 0, id: null });
    // A deliberate step onto an empty slot waits there until the hit arrives, then holds it, however the list shifts.
    else if (pos.pending === true && at === pos.i && listed !== null) {
      setPos({ asked, i: atSlot, id: listed });
    } else if (pos.i !== atSlot || (pos.id !== null && pos.id !== atId)) {
      setPos({ asked, i: atSlot, id: pos.id === null ? null : atId });
    }
  }, [
    pos.asked,
    pos.i,
    pos.id,
    pos.pending,
    pos.resume,
    asked,
    atSlot,
    atId,
    openId,
    at,
    listed,
    opened,
    held.id,
  ]);
  return {
    at,
    stepTo: (i) => {
      const id = idAt(i);
      setPos({ asked, i, id, ...(id === null && { pending: true as const }) });
    },
  };
}
