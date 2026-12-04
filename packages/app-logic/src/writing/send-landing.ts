import { useRef } from "react";
import { conversationKeyOf, isOwnSent, messageIdKey } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";

export interface LandingPress {
  pending: EngineMessage;
  header: string | null;
  filed: boolean;
}

export interface ComposeLanding {
  id: string;
  message: EngineMessage;
  storedId: string | null;
}

/** Only a Sent copy of this delivery in the sending mailbox may take over the pending row. */
export function landingFor(press: LandingPress, messages: readonly EngineMessage[]): ComposeLanding | null {
  const { pending, header } = press;
  const copies = header
    ? messages.filter(
        (m) =>
          m.mailboxId === pending.mailboxId &&
          isOwnSent(m) &&
          m.messageIdHeader &&
          messageIdKey(m.messageIdHeader) === messageIdKey(header),
      )
    : [];
  const stored = copies.find((m) => !m.local) ?? copies[0];
  if (!stored && press.filed) return null;
  return {
    id: pending.id,
    message: stored && !stored.local ? stored : pending,
    storedId: stored?.id ?? null,
  };
}

/** A provider may assign the conversation a thread ID when it files the letter. Keep the row's mounted key. */
export function useLandingRowKey(landing: ComposeLanding | null | undefined) {
  const keys = useRef(new Map<string, string>());
  if (landing && !landing.message.local) {
    keys.current.set(
      conversationKeyOf(landing.message),
      conversationKeyOf({ id: landing.id, threadId: null }),
    );
  }
  return (canonical: string) => keys.current.get(canonical) ?? canonical;
}
