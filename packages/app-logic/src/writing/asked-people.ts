/**
 * WHOM AN OLD LETTER ASKS TO ANSWER. A letter this device copied before the server said so carries no `replyTo`, so
 * the reply asks the server for that one letter as it opens, and the people it names stand in the reply from then on.
 * Offline, or against a server that does not know either, the answer goes to the author as it always did.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineMessage } from "@ohmail/wire";
import type { OhmailEngine } from "@ohmail/client-engine";

type Asked = Pick<EngineMessage, "replyTo" | "replyToUnclear" | "authors" | "to" | "cc" | "answersId">;

export function useAskedPeople(
  engine: OhmailEngine,
  answering: string | null,
): (letter: EngineMessage) => EngineMessage {
  const [asked, setAsked] = useState<ReadonlyMap<string, Asked>>(new Map());
  /* One object per letter and answer: what reads the open reply compares its parent by identity. */
  const joined = useRef(new WeakMap<EngineMessage, EngineMessage>());
  useEffect(() => {
    const held = answering === null ? undefined : engine.read().get<EngineMessage>("message", answering);
    if (!held || held.local === true || held.replyTo !== undefined) return;
    let here = true;
    void engine.fetchMessage(held.id).then((out) => {
      if (!here || out.state !== "ready" || out.message.replyTo === undefined) return;
      const { replyTo, replyToUnclear, authors, to, cc, answersId } = out.message;
      joined.current = new WeakMap();
      setAsked((all) =>
        new Map(all).set(held.id, {
          replyTo,
          to,
          cc,
          ...(replyToUnclear ? { replyToUnclear } : {}),
          ...(authors ? { authors } : {}),
          ...(answersId ? { answersId } : {}),
        }),
      );
    });
    return () => {
      here = false;
    };
  }, [engine, answering]);
  return useCallback(
    (letter) => {
      const people = letter.replyTo === undefined ? asked.get(letter.id) : undefined;
      if (people === undefined) return letter;
      const known = joined.current.get(letter);
      if (known) return known;
      const whole = { ...letter, ...people };
      joined.current.set(letter, whole);
      return whole;
    },
    [asked],
  );
}
