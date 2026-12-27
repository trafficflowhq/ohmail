"use client";

/**
 * THE SENDER NAME A LETTER GOES UNDER, AS THE SCREEN SHOWS IT, and the one question of a mailbox that sends without one,
 * "Send as …?", held for the life of a frame. The server says which mailbox still has the question
 * (`MailboxFacts.senderNameOffer`) and keeps the answer; this holds an answer on its way, one that did not land, and
 * one that did until the roster says so. Nothing here answers by itself.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import type { MailboxFacts } from "../mail-state/mail-state.js";
import type { Answered } from "../mailboxes/connect/types.js";

/** How long an answer is waited for, and then how long the mailbox's own reading is: past both, Send is free. */
export const SENDER_NAME_WAIT_MS = 8_000;

/** Yes or no: the name is the server's own to write. It answers the name the mailbox then sends under. */
export type AnswerSenderName = (
  mailboxId: string,
  use: boolean,
) => Promise<Answered<{ readonly displayName: string | null }>>;

type Answer =
  | { readonly at: "saving"; readonly use: boolean }
  | { readonly at: "failed" }
  | { readonly at: "done"; readonly name: string | null };

export interface SenderNames {
  /** The name to offer for this mailbox; null where nobody is to be asked, or somebody was. */
  offer(mailboxId: string): string | null;
  /** The answer on its way, or being looked for: no letter goes meanwhile. Undefined: none is. */
  saving(mailboxId: string): boolean | undefined;
  /** The last answer did not land: the question stands. */
  failed(mailboxId: string): boolean;
  /** What the server answered here; undefined while nothing was. */
  decided(mailboxId: string): string | null | undefined;
  /**
   * The name on screen for this mailbox, null for none, and what a send states it was pressed under. Undefined: the
   * mailbox cannot be seen. The roster's own word, or the server's answer until the roster was read again.
   */
  shown(mailboxId: string): string | null | undefined;
  answer(mailboxId: string, use: boolean): void;
}

/** `work`, or null once it took too long. */
function within<T>(work: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const late = setTimeout(() => resolve(null), SENDER_NAME_WAIT_MS);
    const end = (value: T | null): void => {
      clearTimeout(late);
      resolve(value);
    };
    work.then(end, () => end(null));
  });
}

export function useSenderNames(
  facts: readonly MailboxFacts[] | null,
  send: AnswerSenderName,
  refresh: () => Promise<void>,
): SenderNames {
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(() => new Map());
  /** The mailboxes whose answer is out: read at the press, which two presses of one moment share a render of. */
  const out = useRef(new Set<string>());
  const answer = useCallback(
    (mailboxId: string, use: boolean): void => {
      if (out.current.has(mailboxId) || answers.get(mailboxId)?.at === "done") return;
      out.current.add(mailboxId);
      const put = (next: Answer): void => setAnswers((held) => new Map(held).set(mailboxId, next));
      put({ at: "saving", use });
      const asked = send(mailboxId, use);
      // However late it lands, the server's answer is what stands, and the question is over.
      asked.then(
        (said) => {
          if (said.ok) put({ at: "done", name: said.value.displayName });
        },
        () => undefined,
      );
      void within(asked).then(async (said) => {
        if (said?.ok) return void refresh();
        // Refused, or nobody knows what was kept: the mailbox is read again before any letter may go.
        await within(refresh());
        out.current.delete(mailboxId);
        setAnswers((held) =>
          held.get(mailboxId)?.at === "saving" ? new Map(held).set(mailboxId, { at: "failed" }) : held,
        );
      });
    },
    [answers, send, refresh],
  );
  return useMemo(() => {
    const seen = (mailboxId: string) => facts?.find((m) => m.id === mailboxId);
    const decided = (mailboxId: string): string | null | undefined => {
      const held = answers.get(mailboxId);
      return held?.at === "done" ? held.name : undefined;
    };
    return {
      offer: (mailboxId) => {
        const mailbox = seen(mailboxId);
        if (!mailbox?.senderNameOffer || mailbox.displayName?.trim()) return null;
        return answers.get(mailboxId)?.at === "done" ? null : mailbox.senderNameOffer;
      },
      saving: (mailboxId) => {
        const held = answers.get(mailboxId);
        return held?.at === "saving" ? held.use : undefined;
      },
      failed: (mailboxId) => answers.get(mailboxId)?.at === "failed",
      decided,
      shown: (mailboxId) => {
        const mailbox = seen(mailboxId);
        if (mailbox === undefined) return undefined;
        // The offer still standing says the roster was read before the answer.
        return mailbox.displayName?.trim() || (mailbox.senderNameOffer ? decided(mailboxId) : null) || null;
      },
      answer,
    };
  }, [facts, answers, answer]);
}
