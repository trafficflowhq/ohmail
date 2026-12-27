"use client";

import { useRef, useState } from "react";
import { NONE, type ConnectFormInput } from "./calls.js";
import type { ConnectFacts, ConnectOutcome } from "./state.js";
import { useMachine, type Machine } from "./use-machine.js";

/** A mailbox that is connected under a name nobody asked for, until the person took it off or kept it. */
export interface NameLeft {
  readonly address: string | null;
  readonly name: string;
  /** The name is being taken off. */
  readonly busy: boolean;
  /** Takes the name off again. The mailbox is connected: this never connects it a second time. */
  retry(): void;
  /** The person saw the name and leaves it. */
  keep(): void;
}

type Connected = Extract<ConnectOutcome, { kind: "connected" }>;

/**
 * THE FORM'S MACHINE, where a connect that ended with a name the form said none of does not end the form: it says so, and ends once the name is
 * off, or was seen and kept. Any other outcome is the caller's at once.
 */
export function useNamedMachine(
  input: ConnectFormInput,
  facts: ConnectFacts,
): { readonly machine: Machine; readonly nameLeft: NameLeft | null } {
  const [held, setHeld] = useState<{ readonly of: Connected; readonly name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /* The edit's whole run: retry holds it, and keep ends nothing while it stands. */
  const held0 = useRef(false);
  const end = ({ nameLeft: _name, ...of }: Connected): void => {
    setHeld(null);
    input.onDone(of);
  };
  const retry = async (of: Connected): Promise<void> => {
    if (held0.current || input.door.edit === NONE) return;
    held0.current = true;
    setBusy(true);
    const off = await input.door.edit(of.mailboxId, { displayName: null }).catch(() => null);
    setBusy(false);
    if (off?.ok) {
      end(of);
      held0.current = false;
      return;
    }
    held0.current = false;
  };
  const keep = (of: Connected): void => {
    if (held0.current) return;
    held0.current = true;
    end(of);
    held0.current = false;
  };
  const onDone: ConnectFormInput["onDone"] = (outcome) =>
    outcome.kind === "connected" && outcome.nameLeft
      ? setHeld({ of: outcome, name: outcome.nameLeft })
      : input.onDone(outcome);
  return {
    machine: useMachine({ ...input, onDone }, facts),
    nameLeft:
      held === null
        ? null
        : {
            address: held.of.address,
            name: held.name,
            busy,
            retry: () => void retry(held.of),
            keep: () => keep(held.of),
          },
  };
}
