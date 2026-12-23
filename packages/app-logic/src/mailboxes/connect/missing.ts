"use client";

import { useCallback, useEffect, useState } from "react";
import { hostFieldOf, type AddressFirst } from "./address-first.js";
import { NONE, type ConnectFormInput } from "./calls.js";
import type { Discovery } from "./providers.js";
import {
  presetOf,
  type ConnectFacts,
  type ConnectState,
  type NeededField,
  type ServersOffer,
  type Shown,
} from "./state.js";
import type { Machine } from "./use-machine.js";

/**
 * A NEW CONNECTION PRESSED WITH A BLANK STILL EMPTY: nothing is sent, and the form says which one. Over the servers it
 * says what is known of the address: the servers its domain names and the provider that runs its mail are offered, a
 * lookup still out is waited for, and only a domain nothing was found for is one ohmail does not know.
 */

const filled = (value: string): boolean => value.trim() !== "";
const said = (key: string, values?: Record<string, string>): Shown => ({
  said: { ns: "mailboxes", key, ...(values ? { values } : {}) },
  calm: false,
});

type Door = ConnectFormInput["door"];

/** The first blank that is still empty; null once each is filled. */
export function missingOf(machine: Machine, facts: ConnectFacts, door: Door): NeededField | null {
  const { typed } = machine.state;
  if (!filled(typed.address)) return "address";
  if (!machine.passwordInput.filled) return "password";
  if (presetOf(typed, facts)?.manual !== true) return null;
  if (!filled(typed.imapHost)) return "imapHost";
  return door.incomingOnly === true || filled(typed.smtpHost) ? null : "smtpHost";
}

/** The found servers as the empty fields would hold them; a field the person filled is left alone. */
function foundFor(guess: Discovery, typed: ConnectState["typed"], door: Door): ServersOffer | null {
  const imap = guess.imap !== null && !filled(typed.imapHost) ? hostFieldOf(guess.imap, "imap") : null;
  const smtp =
    guess.smtp !== null && !filled(typed.smtpHost) && door.incomingOnly !== true
      ? hostFieldOf(guess.smtp, "smtp")
      : null;
  return imap === null && smtp === null ? null : { kind: "servers", imap, smtp };
}

function serversSaid(
  missing: "imapHost" | "smtpHost",
  typed: ConnectState["typed"],
  door: Door,
  guess: Discovery | null,
): Shown {
  const preset = guess?.preset ?? null;
  if (preset !== null && preset.manual !== true)
    return {
      ...said("missingAtProvider", { provider: preset.label }),
      offers: { kind: "provider", id: preset.id, label: preset.label },
    };
  const found = guess === null ? null : foundFor(guess, typed, door);
  if (found !== null) {
    const servers = [found.imap && `IMAP ${found.imap}`, found.smtp && `SMTP ${found.smtp}`];
    return { ...said("missingFound", { servers: servers.filter(Boolean).join(", ") }), offers: found };
  }
  if (missing === "smtpHost") return { ...said("missingOutgoing"), wants: missing };
  if (door.incomingOnly === true || filled(typed.smtpHost))
    return { ...said("missingIncoming"), wants: missing };
  return { ...said(guess?.proton === true ? "missingBoth" : "missingServers"), wants: missing };
}

export interface MissingBlanks {
  /** A press waits for the lookup of the typed address's servers. */
  readonly waits: boolean;
  /** Says the blank a press found empty; false where none is and the press may go. */
  say(): boolean;
  /** The form changed: a waiting press is over. */
  forget(): void;
}

export function useMissingBlanks(
  machine: Machine,
  facts: ConnectFacts,
  door: Door,
  addressFirst: AddressFirst,
): MissingBlanks {
  const [waits, setWaits] = useState(false);
  const { state, dispatch } = machine;
  const edits = facts.purpose === "edit" || facts.purpose === "reconnect";
  const missing = edits || presetOf(state.typed, facts) === null ? null : missingOf(machine, facts, door);
  const { guess, unanswered } = addressFirst;
  const { typed } = state;
  const tell = useCallback(
    (blank: NeededField): void =>
      dispatch({
        kind: "said",
        shown:
          blank === "address" || blank === "password"
            ? { ...said(blank === "address" ? "missingAddress" : "missingPassword"), wants: blank }
            : serversSaid(blank, typed, door, guess),
      }),
    [dispatch, typed, door, guess],
  );
  useEffect(() => {
    if (!waits || unanswered) return;
    setWaits(false);
    if (missing !== null) tell(missing);
  }, [waits, unanswered, missing, tell]);
  return {
    waits,
    say: () => {
      if (missing === null) return false;
      if ((missing === "imapHost" || missing === "smtpHost") && door.discover !== NONE && unanswered) {
        dispatch({ kind: "said", shown: null });
        addressFirst.lookUp();
        setWaits(true);
      } else tell(missing);
      return true;
    },
    forget: () => setWaits(false),
  };
}
