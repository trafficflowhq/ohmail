"use client";

/**
 * A LETTER THE MIRROR'S WINDOW NO LONGER HOLDS IS THE STORE'S TO ANSWER. The open letter lives in the address, so a
 * reload, a copied link or a restored tab names an id; where the mirror does not hold it (the window evicted it) and
 * the engine never tombstoned it, the store is asked for that one letter by id (`engine.fetchMessage`), once a drain
 * has filled the mirror (before that, the drain may still bring it). Its answer: the letter, opened off the mirror
 * and never written into it; `missing`: no store holds it (a link from another account's mirror, mail the server no
 * longer has), and the claim is the column's to drop. Where no store lookup stands (`unavailable`: a host with no
 * such door) the reader can fall back to the pressed Search result, or drop an unanswered link. A failed ask or
 * a reply for another id leaves the column as it stands.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useContext, useEffect, useRef, useState } from "react";
import { EngineContext } from "../engine/context.js";

export type StoreLetter =
  | { readonly state: "none" }
  | { readonly state: "asking" }
  | { readonly state: "found"; readonly message: EngineMessage }
  | { readonly state: "missing" | "unavailable" };

const NONE: StoreLetter = { state: "none" };
const ASKING: StoreLetter = { state: "asking" };
const MISSING: StoreLetter = { state: "missing" };

/** A reference can ask once its mirror has booted. A selected Trash row remains readable by its account id. */
export function useStoreLetter(
  openId: string,
  absent: boolean,
  verified?: EngineMessage,
  reference?: "reader" | "trash",
): StoreLetter {
  const binding = useContext(EngineContext);
  const engine = binding?.engine ?? null;
  const known = useRef(verified);
  known.current = verified;
  const listed = verified?.id === openId || engine?.storePageRowById(openId) !== undefined;
  /* A drain has filled the mirror and it holds mail: a mirror still filling, or empty before its first rows land
     (a world settled before its letters), is no answer that the letter is beyond it. */
  const ask =
    absent &&
    engine !== null &&
    binding !== null &&
    (listed ||
      (!binding.sync.bootstrapping &&
        (reference !== undefined || engine.read().list("message").length > 0))) &&
    (reference === "trash" || !engine.messageIsGone(openId));
  /* The stored answer belongs to the engine and reference that asked it: a replacement engine, or a link that
     changed address, must not inherit it. */
  const [answer, setAnswer] = useState<{
    readonly engine: NonNullable<typeof engine>;
    readonly id: string;
    readonly reference: typeof reference;
    readonly letter: StoreLetter;
  } | null>(null);
  useEffect(() => {
    if (!ask || engine === null) {
      setAnswer(null);
      return undefined;
    }
    let here = true;
    const request = { engine, id: openId, reference };
    setAnswer({ ...request, letter: ASKING });
    /* The list may supply the row while the ask is pending: keep one initial capture, look up again on the answer. */
    const lookUp = () => (known.current?.id === openId ? known.current : engine.storePageRowById(openId));
    const initial = lookUp();
    void engine.fetchMessage(openId).then((out) => {
      if (!here || (reference !== "trash" && engine.messageIsGone(openId))) return;
      const row = out.state === "unavailable" ? (lookUp() ?? initial) : null;
      const fallback = row ? engine.storePageRow(row) : null;
      setAnswer({
        ...request,
        letter:
          out.state === "ready" && out.message.id === openId
            ? { state: "found", message: out.message }
            : fallback !== null
              ? { state: "found", message: fallback }
              : out.state === "missing"
                ? MISSING
                : out.state === "unavailable"
                  ? { state: "unavailable" }
                  : NONE,
      });
    });
    return () => {
      here = false;
    };
  }, [ask, engine, openId, reference]);
  if (
    !ask ||
    answer === null ||
    answer.engine !== engine ||
    answer.id !== openId ||
    answer.reference !== reference
  )
    return NONE;
  return answer.letter;
}
