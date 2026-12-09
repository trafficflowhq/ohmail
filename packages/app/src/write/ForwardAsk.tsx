import { useRef } from "react";
import { Dialog } from "@ohmail/ui/base";
import { readingScroller } from "@ohmail/ui/mail";
import { useText, type Text } from "../text/index.js";
import { useForwardOpener, useWriting } from "./above.js";

/**
 * A forward of a letter ohmail flagged: why, and the question, before anything is written. It is a question that
 * waits for its answer (an alert dialog named by it), and the keys start on the answer that sends nothing: the press
 * of Forward that asked it leaves the panel's verbs, and an Enter there must never forward the letter.
 */
export function ForwardAsk({ ask }: { readonly ask: string }) {
  const t = useText("write");
  const w = useWriting();
  const opener = useForwardOpener();
  const dock = useRef<HTMLSpanElement>(null);
  const reader = useRef<Element | null>(null);
  const returnFocus = () => {
    reader.current ??= dock.current?.closest("[data-read-column], [data-stream-window-item]") ?? null;
    if (opener.current?.isConnected) return opener.current;
    return (
      reader.current?.querySelector<HTMLElement>('button[data-id="forward"]:not([hidden]):not(:disabled)') ??
      readingScroller(reader.current) ??
      reader.current?.querySelector<HTMLElement>("button[data-sender-line]") ??
      null
    );
  };
  return (
    <>
      <span ref={dock} hidden />
      <Dialog
        open
        alert
        hot
        title={t("reply.ask.question")}
        line={askWords(t, ask)}
        onClose={w.closeReply}
        returnFocus={returnFocus}
        confirm={{ label: t("reply.ask.confirm"), onPress: w.confirmForward, guardRepeat: true }}
        cancel={{ label: t("reply.ask.cancel"), keyHint: "Esc" }}
        keysOn="cancel"
      />
    </>
  );
}

function askWords(t: Text, ask: string): string {
  switch (ask) {
    case "otp":
      return t("reply.ask.otp");
    case "verification":
      return t("reply.ask.verification");
    case "password_reset":
      return t("reply.ask.password_reset");
    case "security_alert":
      return t("reply.ask.security_alert");
    default:
      return t("reply.ask.sensitive");
  }
}
