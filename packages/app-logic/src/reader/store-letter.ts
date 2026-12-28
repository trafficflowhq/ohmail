"use client";

/**
 * A LETTER THE MIRROR'S WINDOW NO LONGER HOLDS IS THE STORE'S TO ANSWER. The open letter lives in the address, so a
 * reload, a copied link or a restored tab names an id; where the mirror does not hold it (the window evicted it) and
 * the engine never tombstoned it, the store is asked for that one letter by id (`engine.fetchMessage`), once a drain
 * has filled the mirror (before that, the drain may still bring it). Its answer: the letter, opened off the mirror
 * and never written into it; `missing`: no store holds it (a link from another account's mirror, mail the server no
 * longer has), and the claim is the column's to drop. Where no store lookup stands (`unavailable`: a host with no
 * such door) the reader can fall back to the pressed Search result, or drop an unanswered link. An
 * unavailable answer keeps the row it found as a fallback and re-projects it every render, so the list's newest
 * row (read state, tags) still shows. An ask the wire failed (no answer reached us) is asked again on
 * each completed drain, at most the shared re-ask rule's cap. A failed ask or a reply for another id
 * leaves the column as it stands.
 */
import type { EngineMessage } from "@ohmail/wire";
import { createSessionReask, wireFailed } from "@ohmail/client-engine";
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
    readonly fallback?: EngineMessage;
  } | null>(null);
  useEffect(() => {
    if (!ask || engine === null) {
      setAnswer(null);
      return undefined;
    }
    let here = true;
    const request = { engine, id: openId, reference };
    let failure: string | null = null;
    let settled = false;
    let heard: (() => void) | null = null;
    let attached = false;
    let stop: (() => void) | null = null;
    const notify = (): void => heard?.();
    setAnswer({ ...request, letter: ASKING });
    /* The list may supply the row while the ask is pending: keep one initial capture, look up again on the answer. */
    const lookUp = () => (known.current?.id === openId ? known.current : engine.storePageRowById(openId));
    const fetchLetter = () => {
      failure = null;
      settled = false;
      notify();
      const initial = lookUp();
      void engine.fetchMessage(openId).then((out) => {
        if (!here || (reference !== "trash" && engine.messageIsGone(openId))) return;
        const row = out.state === "unavailable" ? (lookUp() ?? initial) : null;
        const down = out.state === "failed" && wireFailed(out.errorClass);
        if (down) {
          failure = out.errorClass;
        } else {
          settled = true;
          stop?.();
          stop = null;
        }
        notify();
        setAnswer({
          ...request,
          ...(row ? { fallback: row } : {}),
          letter:
            out.state === "ready" && out.message.id === openId
              ? { state: "found", message: out.message }
              : out.state === "missing"
                ? MISSING
                : out.state === "unavailable"
                  ? { state: "unavailable" }
                  : NONE,
        });
        /* The re-ask rule is made once per effect, so its cap spans consecutive failures. */
        if (down && !attached) {
          attached = true;
          stop = createSessionReask(null, {
            subscribe: (cb) => {
              heard = cb;
              return () => {
                heard = null;
              };
            },
            cause: () => failure,
            answered: () => settled,
            reask: () => {
              if (here) fetchLetter();
            },
            drains: { completed: () => engine.drainsCompleted(), subscribe: (cb) => engine.subscribe(cb) },
          }).attach();
        }
      });
    };
    fetchLetter();
    return () => {
      here = false;
      stop?.();
      stop = null;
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
  /* An unavailable answer's fallback re-projects every render: the list's newest row wins over the one
     captured when the ask landed. A null projection keeps the unavailable answer. */
  if (answer.letter.state === "unavailable" && engine !== null) {
    const row = verified?.id === openId ? verified : (engine.storePageRowById(openId) ?? answer.fallback);
    const live = row !== undefined ? engine.storePageRow(row) : null;
    return live !== null ? { state: "found", message: live } : answer.letter;
  }
  return answer.letter;
}
