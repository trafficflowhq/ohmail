import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Answer } from "../contract.js";
import { gatedAsk, type GatedAnswer } from "../gated.js";
import {
  SECURITY_START,
  securityModelOf,
  securityStep,
  type SecurityAct,
  type SecurityDoor,
  type SecurityEvent,
  type SecurityModel,
} from "./model.js";

const TAKEN = { ok: true } as const;
/** A door that gave no answer at all: nothing is known, so nothing is claimed beyond "it did not go through". */
const UNANSWERED = { ok: false, word: "said", said: "" } as const;

/**
 * Security's model over its door. Opening it reads what is enrolled, once. Every verb is TRIED first; only the
 * server's refusal asks the factor, whose verified answer sends the parked verb once more; a second such refusal is
 * the sign-in remedy. After a verb that changes what is enrolled the read is asked again, as the next call.
 *
 * A pane that was left sends nothing and steps nothing. The guard is armed in the effect, so a tree mounted twice
 * over still reads.
 */
export function useSecurity(door: SecurityDoor): SecurityModel {
  /** The one place the state lives: each event is stepped from here as it arrives, never inside a state updater. */
  const held = useRef(SECURITY_START);
  const [state, setState] = useState(SECURITY_START);
  const alive = useRef(false);
  /** How many verbs were sent: a read asked beside one says nothing once the next has gone out. */
  const verbs = useRef(0);

  const send = useCallback(
    function step(event: SecurityEvent): void {
      if (!alive.current) return;
      const next = securityStep(held.current, event);
      held.current = next.state;
      setState(next.state);
      if (next.run === null) return;

      /** What is enrolled, asked again after a verb that changed it. A pane that was left asks nothing. */
      const readAgain = async (): Promise<void> => {
        if (!alive.current) return;
        // The verb was taken whatever this read says: a read that gave no answer is a read that failed.
        step({ kind: "read", answer: await door.read().catch(() => UNANSWERED) });
      };
      /** A verb whose answer carries nothing: once taken, what is enrolled is read again. */
      const changed = async (answer: Answer<null>): Promise<GatedAnswer> => {
        if (!answer.ok) return answer;
        await readAgain();
        return TAKEN;
      };
      /** One passkey's verb: refused with a sentence, the list is read again too, for it may be gone on another device. */
      const listed = async (answer: Answer<null>): Promise<GatedAnswer> => {
        if (!answer.ok && "said" in answer) await readAgain();
        return changed(answer);
      };
      /** The door's call for a verb, and what follows a verb that was taken. */
      const perform = async (act: SecurityAct): Promise<GatedAnswer> => {
        const turn = ++verbs.current;
        switch (act.kind) {
          case "newCodes": {
            const made = await door.newCodes();
            if (!made.ok) return made;
            step({ kind: "made", ...made.value });
            await readAgain();
            return TAKEN;
          }
          case "startAuthenticator": {
            const started = await door.startAuthenticator();
            if (!started.ok) return started;
            step({ kind: "started", ...started.value });
            return TAKEN;
          }
          case "activate": {
            const taken = await door.activate(act.code);
            if (!taken.ok) {
              /* It may have gone through and lost its answer, so what stands is asked beside the refusal, which waits
                 for nothing. The key and the code stay: the read does not say whose authenticator it is. */
              if ("said" in taken && alive.current)
                void door.read().then(
                  (now) => now.ok && turn === verbs.current && step({ kind: "read", answer: now }),
                  () => undefined,
                );
              return taken;
            }
            step({ kind: "activated" });
            await readAgain();
            return TAKEN;
          }
          case "removeAuthenticator":
            return changed(await door.removeAuthenticator());
          case "addPasskey":
            return changed(door.addPasskey ? await door.addPasskey(() => alive.current) : UNANSWERED);
          case "renamePasskey":
            return listed(await door.renamePasskey(act.id, act.label));
          case "removePasskey":
            return listed(await door.removePasskey(act.id));
        }
      };
      void perform(next.run.act).then(
        (answer) => step({ kind: "answered", answer }),
        () => step({ kind: "answered", answer: UNANSWERED }),
      );
    },
    [door],
  );

  useEffect(() => {
    alive.current = true;
    void door.read().then(
      (answer) => send({ kind: "read", answer }),
      () => send({ kind: "read", answer: UNANSWERED }),
    );
    return () => {
      alive.current = false;
    };
  }, [door, send]);

  const checkCodes = useCallback(
    async (shown: SecurityModel["codes"]): Promise<boolean> => {
      if (!alive.current || held.current.codes !== shown || shown.at !== "shown") return false;
      const result = await door.read().catch(() => UNANSWERED);
      if (!alive.current || held.current.codes !== shown || !result.ok) return false;
      send({ kind: "read", answer: result });
      const { recoveryCodes, recoveryGeneration } = result.value;
      // Older servers omit the generation from both replies and confirm only that unused codes remain.
      return (
        recoveryCodes &&
        recoveryGeneration === shown.generation &&
        (recoveryGeneration === undefined || Boolean(recoveryGeneration))
      );
    },
    [door, send],
  );

  const ask = useMemo(() => gatedAsk(state.gate, send), [state.gate, send]);
  return useMemo(
    () => securityModelOf(state, ask, send, () => checkCodes(state.codes), door.addPasskey !== undefined),
    [state, ask, send, checkCodes, door],
  );
}
