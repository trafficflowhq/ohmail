import type { WaitingSend, FromOption, OhmailEngine } from "@ohmail/client-engine";
import { COMPOSE_SEND_KEY } from "@ohmail/app-logic/writing/mail-send";
import { outgoingFiles, type OutgoingSend } from "@ohmail/app-logic/writing/shell-compose";
import { composeLandingMessage } from "@ohmail/app-logic/writing/writing-of";
import { useEffect } from "react";
import { useFrame } from "../../frame/index.js";
import type { Route } from "../../frame/contract.js";
import { useWritingIfMounted } from "../above.js";

/** A temporary selection until the Sent copy arrives. */
export const PENDING_LETTER = "pending-send-";

const RESTORED = PENDING_LETTER + "restored-";

export function restoredId(send: WaitingSend): string {
  return RESTORED + send.id;
}

/** Rebuild the card from the queued envelope without pressing Send again. */
export function restoredLetter(
  send: WaitingSend,
  scope: string,
  choices: readonly FromOption[],
  engine: OhmailEngine,
) {
  const m = send.mutation;
  const out: OutgoingSend = {
    ...outgoingFiles(engine, m),
    lane: COMPOSE_SEND_KEY,
    at: send.at,
    body: m.body,
    html: m.html ?? null,
    subject: m.subject ?? null,
    to: m.to ?? [],
    cc: m.cc ?? [],
    mailboxId: m.mailboxId ?? null,
    send: { phase: "queued" },
  };
  const from = choices.find((choice) => choice.id === out.mailboxId)?.address ?? null;
  const pending = composeLandingMessage(restoredId(send), out, scope, from, out.attachments?.length ?? 0);
  return { pending, out, filed: false, press: null };
}

/** Replace a live selection when it is filed, or clear it after a reload lost the local letter. */
export function usePendingLetter(route: Route) {
  const landing = useWritingIfMounted()?.composeLanding;
  const expired =
    route.place === "ohbox" && route.open?.startsWith(PENDING_LETTER) && route.open !== landing?.id;
  const { commands } = useFrame();
  useEffect(() => {
    if (expired) {
      const restored = landing && landing.id.startsWith(RESTORED) && !route.open?.startsWith(RESTORED);
      commands.open(restored ? landing.id : null, "replace");
    } else if (landing && !landing.message.local && route.open === landing.id)
      commands.go({ place: "ohbox", open: landing.message.id }, { replace: true });
  }, [commands, expired, landing, route.open]);
  return { landing, expired };
}
