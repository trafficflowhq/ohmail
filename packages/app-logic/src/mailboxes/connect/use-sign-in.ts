"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NONE, type ConnectFormInput, type SignInCalls } from "./calls.js";
import { reasonCodeOf, saidOf, saidOfReturn } from "./refusal.js";
import {
  deviceSignInFailureKey,
  deviceSignInRefusalCode,
  googleStartFailure,
  PRESET_OF_SIGN_IN,
  WAYS_SHUT,
} from "./sign-in.js";
import type { Answered, CodeCeremony, SignInProvider, SignInReturn, SignInWays } from "./types.js";
import { NO_ANSWER, type Machine } from "./use-machine.js";

const nothing = { subscribe: (): (() => void) => () => undefined, read: (): null => null };

/** The ceremonies this shell runs: pending until read, and shut when the read fails. */
export function useWays(signIn: SignInCalls | "none"): SignInWays | null {
  const [answer, setAnswer] = useState<{ wire: SignInCalls; ways: SignInWays } | null>(null);
  useEffect(() => {
    if (signIn === NONE) return;
    let wanted = true;
    void signIn
      .ways()
      .catch(() => WAYS_SHUT)
      .then((ways) => {
        if (wanted) setAnswer({ wire: signIn, ways });
      });
    return () => {
      wanted = false;
    };
  }, [signIn]);
  if (signIn === NONE) return WAYS_SHUT;
  return answer?.wire === signIn ? answer.ways : null;
}

/** The returns a mailbox's form has said: a form opened again after them starts afresh. */
const told = new WeakSet<SignInReturn>();

/**
 * A SIGN-IN THAT CAME BACK WITH NOTHING CONNECTED is said where its landing is this form: the join, and the form of
 * the mailbox whose sign-in it was. Elsewhere the landing is the Mailboxes pane, which draws it. Once per return, and
 * it presses nothing: a refused sign-in is started again only by the person.
 */
export function useSignInReturn(input: ConnectFormInput, machine: Machine): boolean {
  const signIn = input.door.signIn;
  const returned: SignInReturn | null = useSyncExternalStore(
    signIn === NONE ? nothing.subscribe : signIn.returned.subscribe,
    signIn === NONE ? nothing.read : signIn.returned.read,
    nothing.read,
  );
  const said = useRef<SignInReturn | null>(null);
  const { purpose } = input;
  const mailbox = input.subject?.id;
  const { dispatch } = machine;
  useEffect(() => {
    if (returned === null || said.current === returned) return;
    if (returned.kind !== "refused" && returned.kind !== "failed") return;
    if (purpose !== "join") {
      if (mailbox === undefined || returned.mailbox !== mailbox || told.has(returned)) return;
      told.add(returned);
      dispatch({ kind: "said", shown: saidOfReturn(returned, purpose), reason: returned.reason });
      return;
    }
    said.current = returned;
    dispatch({ kind: "provider", id: PRESET_OF_SIGN_IN[returned.provider ?? "microsoft"], byHand: true });
    dispatch({ kind: "said", shown: saidOfReturn(returned, purpose), reason: returned.reason });
  }, [purpose, mailbox, returned, dispatch]);
  return purpose === "join" && (returned?.kind === "refused" || returned?.kind === "failed");
}

export interface SignInPress {
  /** The press is on its way to the shell. */
  readonly signingIn: boolean;
  /** A sign-in by code, as the shell says to draw it. */
  readonly code: CodeCeremony | null;
  signIn(): void;
  stopCode(): void;
}

/**
 * THE SHELL'S SIGN-IN BY CODE, AS ONE FORM WATCHES IT. Setup's add, first run and run again own a code from the start:
 * they watch the shell's ceremony, so a code started there, or kept across a reload, stays on screen and keeps its
 * poll. An edit and a reconnect watch only a ceremony they started themselves, and never resume one.
 */
function useCodeWatch(input: ConnectFormInput) {
  const { door, purpose } = input;
  const resumes = purpose === "add" || purpose === "firstRun";
  const [watchingCode, setWatchingCode] = useState(resumes);
  /* THE CONFIRMED ACCOUNT'S GATE. Until the host has confirmed that this frame's account is the storage scope's, no
     form shows, polls or starts a sign-in by code, whatever it is opened for. */
  const ready = input.deviceReady !== false;
  const codeDoor =
    watchingCode && door.signIn !== NONE && door.signIn.code !== NONE ? door.signIn.code : null;
  /* Unwatched, the shell's ceremony is neither drawn nor polled: its poll runs only while somebody listens. */
  const shown = ready ? codeDoor : null;
  const code: CodeCeremony | null = useSyncExternalStore(
    shown?.live.subscribe ?? nothing.subscribe,
    shown?.live.read ?? nothing.read,
    nothing.read,
  );

  /* A reload keeps the account-bound ceremony in the web wire; setup resumes it here, before the provider choice.
     The account check and family binding stay in the wire's resume and poll. */
  useEffect(() => {
    if (!resumes || !ready) return;
    if (door.signIn === NONE || door.signIn.code === NONE || door.signIn.code.resume === undefined) return;
    door.signIn.code.resume();
    if (door.signIn.code.live.read() !== null) setWatchingCode(true);
  }, [door.signIn, ready, resumes]);

  useEffect(() => {
    if (code?.kind !== "connected" || shown === null || shown.live.read() !== code) return;
    shown.stop();
    setWatchingCode(false);
    input.onDone({ kind: "connected", ...code.connected, created: code.created });
  }, [code, shown, input]);

  /* The form that leaves stops the ceremony it shows; one it never showed (an unconfirmed account's) is left alone. */
  const showing = useRef(shown);
  useEffect(() => {
    showing.current = shown;
  });
  useEffect(() => () => showing.current?.stop(), []);

  return { ready, shown, code, setWatchingCode };
}

/**
 * THE SIGN-IN'S ONE PRESS. Whose browser this is first; then the shell leaves for the provider, or begins a sign-in
 * by code. The shell holds the ceremony whole: this keeps no state, no code and no handle of it. A press overtaken
 * by a new choice is retired: `stillWanted` says so to the shell, which then records nothing and leaves nowhere.
 * `instead`: the tile's own sign-in while the password way stands taken on it, for the press beside a refused password.
 */
export function useSignInPress(
  input: ConnectFormInput,
  machine: Machine,
  way: { readonly provider: SignInProvider; readonly by: "redirect" | "code" } | null,
  instead: { readonly provider: SignInProvider; readonly by: "redirect" | "code" } | null = null,
): SignInPress {
  const { door, purpose, subject, guard } = input;
  const { held, alive, dispatch } = machine;
  const [signingIn, setSigningIn] = useState(false);
  const { ready, shown, code, setWatchingCode } = useCodeWatch(input);
  const edits = purpose === "edit" || purpose === "reconnect";

  const signIn = (): void => {
    const wire = door.signIn;
    const by = way ?? instead;
    if (by === null || wire === NONE || signingIn) return;
    if (by.by === "code" && !ready) return;
    const device = by.by === "code" && wire.code !== NONE ? wire.code : null;
    dispatch({ kind: "signIn", at: "pressed" });
    const mine = held.current.signIns;
    const wanted = (): boolean => alive.current && held.current.signIns === mine;
    setSigningIn(true);
    void (async () => {
      let answer: Answered<unknown> = { ok: true, value: "retired" };
      try {
        if (guard && !(await guard.before())) return;
        if (!wanted()) return;
        answer =
          device !== null
            ? await device.begin(by.provider, wanted)
            : await wire.start({
                provider: by.provider,
                purpose,
                ...(edits && subject !== null ? { mailboxId: subject.id } : {}),
                stillWanted: wanted,
              });
      } catch {
        answer = { ok: false, refusal: NO_ANSWER };
      } finally {
        if (alive.current) setSigningIn(false);
      }
      if (!wanted()) return;
      if (answer.ok) {
        if (answer.value === "leaving") dispatch({ kind: "signIn", at: "leaving" });
        if (answer.value === null) {
          if (input.onCodeStarted) input.onCodeStarted();
          else setWatchingCode(true);
        }
        return;
      }
      if (device !== null) {
        const code = deviceSignInRefusalCode(answer.refusal.code);
        dispatch({
          kind: "said",
          shown: { said: { ns: "mailboxes", key: deviceSignInFailureKey(code) }, calm: false },
          reason: code,
        });
        return;
      }
      const context = {
        purpose,
        preset: null,
        manual: false,
        ports: false,
        signInArmed: true,
        afterFactor: false,
        factor: false,
      };
      const google = by.provider === "google" ? googleStartFailure(answer.refusal) : null;
      dispatch({
        kind: "said",
        shown:
          google !== null
            ? saidOfReturn({ kind: "failed", reason: google, message: null, provider: "google" }, purpose)
            : { said: saidOf(answer.refusal, context), calm: false },
        reason: reasonCodeOf(answer.refusal),
      });
    })();
  };

  return {
    signingIn,
    code,
    signIn,
    stopCode: () => {
      shown?.stop();
      setWatchingCode(false);
    },
  };
}
