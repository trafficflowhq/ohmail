import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EntityReader, OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { COMPOSE_SEND_KEY, type SendState } from "@ohmail/app-logic/writing/mail-send";
import { useRecordWhileAlike } from "@ohmail/app-logic/press/stable-callback";
import type { OutgoingSend } from "@ohmail/app-logic/writing/shell-compose";
import { composeLandingMessage, landingFor } from "@ohmail/app-logic/writing/writing-of";
import { useFrame } from "../../frame/index.js";
import { useWindowHost } from "../../frame/windows.js";
import type { Writing } from "../../write/ports.js";
import { PENDING_LETTER } from "../../write/send/pending-letter.js";
import { outgoingBody } from "../../write/send/Outgoing.js";

interface Letter {
  pending: EngineMessage;
  press: number;
  out: OutgoingSend;
  filed: boolean;
}

/** Place the send machine's accepted press in the Ohbox. A detached composer owns its own window. */
export function useSentLetter(
  writing: Writing,
  reader: EntityReader,
  engine: OhmailEngine,
  scope: string,
  inThread: boolean,
  composeLane: SendState,
  markComposeReturn: () => void,
): Writing {
  const { route, commands } = useFrame();
  const detached = useWindowHost()?.current?.kind === "compose";
  const [letter, setLetter] = useState<Letter | null>(null);
  const requested = useRef<{ id: string; previous: number | undefined; press: number } | null>(null);
  const restoring = useRef<"undo" | "edit" | null>(null);
  const out = writing.outgoing(COMPOSE_SEND_KEY);
  const phase = writing.composeSend.phase;
  const { editOutgoing } = writing;
  const receipt = engine.localComposeReceipt();
  const request = requested.current;
  const arriving = request && out && out.at !== request.previous;
  useLayoutEffect(() => {
    if (!arriving || !request || !out) return;
    requested.current = null;
    const pending = composeLandingMessage(
      request.id,
      out,
      scope,
      writing.composeFrom.address,
      writing.compose.attachments?.length ?? 0,
    );
    setLetter({ pending, press: request.press, out, filed: false });
    commands.go({ place: "ohbox", open: pending.id });
  }, [arriving, request, out, scope, writing.composeFrom.address, writing.compose.attachments, commands]);
  const header = receipt.press === letter?.press ? receipt.header : null;
  const landing = useLanding(reader, letter, header, setLetter);
  const rejected = composeLane.phase === "failed" && composeLane.code === "draft_changed";
  const selectedPending =
    letter !== null && route.place === "ohbox" && route.open === letter.pending.id && !letter.filed;
  const failedInWrite = route.place === "write" && phase === "failed";
  const returnAfterConflict = rejected && selectedPending && !header && (!out || out.send.phase === "failed");
  useLayoutEffect(() => {
    // Returning to Write after a refusal hands this draft back to its editor.
    // A later retry must never send another draft from the old reader card.
    if (letter && (returnAfterConflict || failedInWrite)) {
      restoring.current = null;
      editOutgoing(COMPOSE_SEND_KEY);
      setLetter(null);
      if (returnAfterConflict) commands.go({ place: "write" });
      return;
    }
    if (!restoring.current) return;
    if (phase === "sent" || phase === "sending") {
      restoring.current = null;
      return;
    }
    if (out || (phase !== "idle" && phase !== "failed")) return;
    const undo = restoring.current === "undo";
    restoring.current = null;
    setLetter(null);
    if (selectedPending) {
      if (undo && phase === "idle") markComposeReturn();
      commands.go({ place: "write" });
    }
  }, [
    out,
    phase,
    failedInWrite,
    letter,
    commands,
    editOutgoing,
    returnAfterConflict,
    selectedPending,
    markComposeReturn,
  ]);
  // Keep the delivery stamp if the machine's Sent beat ends before the provider files the copy.
  const sent = out?.send.phase === "sent" ? out : null;
  useLayoutEffect(() => {
    if (letter && sent && letter.out.send.phase !== "sent") setLetter({ ...letter, out: sent });
  }, [letter, sent]);
  /* Made anew at every render; held while it says the same (`useRecordWhileAlike`), over what its functions close on. */
  return useRecordWhileAlike(
    {
      ...writing,
      composeLanding: landing,
      composeLandingRequested: Boolean(arriving),
      sendCompose(at) {
        requested.current = null;
        if (inThread && !detached && !at && !writing.compose.forwardOf) {
          requested.current = {
            id: route.open && route.open === landing?.id ? route.open : PENDING_LETTER + crypto.randomUUID(),
            previous: out?.at,
            press: engine.localComposeReceipt().press + 1,
          };
        }
        writing.sendCompose(at);
      },
      undoComposeSend() {
        restoring.current = "undo";
        writing.undoComposeSend();
      },
      editOutgoing(lane) {
        if (lane === COMPOSE_SEND_KEY) restoring.current = "edit";
        writing.editOutgoing(lane);
      },
      outgoing(lane) {
        const live = writing.outgoing(lane);
        if (lane !== COMPOSE_SEND_KEY || route.open !== landing?.id || !letter) return live;
        return (
          live ?? {
            ...letter.out,
            lane,
            send: header || letter.out.send.phase === "sent" ? { phase: "sent" } : writing.composeSend,
          }
        );
      },
    },
    [writing, engine, inThread, detached, route.open, landing, letter, header, out, arriving],
  );
}

function useLanding(
  reader: EntityReader,
  letter: Letter | null,
  header: string | null,
  setLetter: (letter: Letter) => void,
) {
  const version = header ? reader.version() : null;
  const landing = useMemo(() => {
    if (!letter) return null;
    const found = landingFor(
      { pending: letter.pending, header, filed: letter.filed },
      version !== null ? reader.list<EngineMessage>("message") : [],
    );
    return found ? { ...found, body: outgoingBody(letter.out) } : null;
  }, [reader, letter, version, header]);
  const stored = landing && !landing.message.local ? landing.message.id : null;
  useLayoutEffect(() => {
    if (!letter || !stored || letter.filed) return;
    setLetter({ ...letter, filed: true });
  }, [letter, stored, setLetter]);
  return landing;
}
