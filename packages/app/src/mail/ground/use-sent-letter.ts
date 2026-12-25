import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { EntityReader, OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { COMPOSE_SEND_KEY, type SendState } from "@ohmail/app-logic/writing/mail-send";
import { useRecordWhileAlike } from "@ohmail/app-logic/press/stable-callback";
import type { OutgoingSend } from "@ohmail/app-logic/writing/shell-compose";
import { composeLandingMessage, landingFor } from "@ohmail/app-logic/writing/writing-of";
import { useComposer } from "@ohmail/app-logic/writing/composer-record";
import { useFrame } from "../../frame/index.js";
import { useWindowHost } from "../../frame/windows.js";
import type { Writing } from "../../write/ports.js";
import { PENDING_LETTER, restoredLetter } from "../../write/send/pending-letter.js";
import { outgoingBody } from "../../write/send/Outgoing.js";

interface Letter {
  pending: EngineMessage;
  press: number | null;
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
  const [liveLetter, setLetter] = useState<Letter | null>(null);
  const { waiting, restored, editAsking } = useRestoredLetter(
    inThread && !detached && !liveLetter,
    scope,
    writing.composeFrom.choices,
    engine,
  );
  const letter = liveLetter ?? restored;
  const requested = useRef<{ id: string; previous: number | undefined; press: number } | null>(null);
  const out = writing.outgoing(COMPOSE_SEND_KEY);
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
  const selectedPending =
    letter !== null && route.place === "ohbox" && route.open === letter.pending.id && !letter.filed;
  const restoring = useReturnToWrite(
    writing,
    liveLetter,
    setLetter,
    composeLane,
    selectedPending,
    header,
    out,
    markComposeReturn,
  );
  // Keep the delivery stamp if the machine's Sent beat ends before the provider files the copy.
  const sent = out?.send.phase === "sent" ? out : null;
  useLayoutEffect(() => {
    if (liveLetter && !liveLetter.filed && sent && liveLetter.out.send.phase !== "sent")
      setLetter({ ...liveLetter, out: sent });
  }, [liveLetter, sent]);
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
        if (lane === COMPOSE_SEND_KEY && waiting && selectedPending) return editAsking(waiting);
        if (lane === COMPOSE_SEND_KEY) restoring.current = "edit";
        writing.editOutgoing(lane);
      },
      outgoing(lane) {
        const live = writing.outgoing(lane);
        if (lane !== COMPOSE_SEND_KEY || route.open !== landing?.id || !letter) return live;
        if (restored) return restored.out;
        return (
          live ?? {
            ...letter.out,
            lane,
            send: header || letter.out.send.phase === "sent" ? { phase: "sent" } : writing.composeSend,
          }
        );
      },
    },
    [
      writing,
      engine,
      inThread,
      detached,
      route.open,
      landing,
      letter,
      header,
      out,
      arriving,
      waiting,
      selectedPending,
      editAsking,
      restored,
    ],
  );
}

function useRestoredLetter(
  showRestored: boolean,
  scope: string,
  choices: Writing["composeFrom"]["choices"],
  engine: OhmailEngine,
) {
  const { mailSend, editAsking } = useComposer();
  useSyncExternalStore(mailSend.subscribeLine, mailSend.lineVersion, mailSend.lineVersion);
  const waiting = showRestored
    ? mailSend.line(true).find((item) => item.key === COMPOSE_SEND_KEY && item.restored)?.restored
    : undefined;
  const restored = useMemo(
    () => (waiting ? restoredLetter(waiting, scope, choices, engine) : null),
    [waiting, scope, choices, engine],
  );
  return { waiting, restored, editAsking };
}

function useReturnToWrite(
  writing: Writing,
  liveLetter: Letter | null,
  setLetter: (letter: Letter | null) => void,
  composeLane: SendState,
  selectedPending: boolean,
  header: string | null,
  out: OutgoingSend | null,
  markComposeReturn: () => void,
) {
  const { route, commands } = useFrame();
  const restoring = useRef<"undo" | "edit" | null>(null);
  const phase = writing.composeSend.phase;
  const { editOutgoing } = writing;
  const rejected = composeLane.phase === "failed" && composeLane.code === "draft_changed";
  const failedInWrite = route.place === "write" && phase === "failed";
  const returnAfterConflict = rejected && selectedPending && !header && (!out || out.send.phase === "failed");
  useLayoutEffect(() => {
    // Returning to Write after a refusal hands this draft back to its editor.
    // A later retry must never send another draft from the old reader card.
    if (liveLetter && (returnAfterConflict || failedInWrite)) {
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
    liveLetter,
    setLetter,
    commands,
    editOutgoing,
    returnAfterConflict,
    selectedPending,
    markComposeReturn,
  ]);
  return restoring;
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
    const { attachments: _picked, forwarded: _parts, ...out } = letter.out;
    setLetter({ ...letter, out, filed: true });
  }, [letter, stored, setLetter]);
  return landing;
}
