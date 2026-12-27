"use client";

/**
 * THE ONE CONNECT FORM'S HOOK: the machine of `model.ts` over the wire a mount hands in, with the address-first
 * helper and the provider's sign-in beside it. It returns what the form draws and the presses it offers.
 *
 * THE PASSWORD IS NOT HERE. It lives in the password field's own box and nowhere above it; this hook holds a handle
 * to that field and asks it for the seal at the press. What the hook returns, what it keeps for a caller and what it
 * hands on when the form ends hold no password.
 */
import { useMemo, useSyncExternalStore, type RefObject } from "react";
import { localTestPending } from "../../doors/local-server-host.js";
import { hostFieldOf, useAddressFirst } from "./address-first.js";
import { inputOf, patchOf, validPort } from "./body.js";
import { NONE, type ConnectFormInput, type PasswordHandle } from "./calls.js";
import { claimsOf, linesOf, type ConsentLine, type HostsNow } from "./consents.js";
import {
  PROTON,
  PROVIDERS,
  appPasswordPresetFor,
  providerById,
  type DiscoveredServer,
  type Discovery,
  type ProviderPreset,
} from "./providers.js";
import { PORT_INVALID } from "./refusal.js";
import { secretIsEmpty } from "./secret.js";
import { nameRefused, senderNameOf, senderNameShown } from "./sender-name.js";
import { codeElsewhere, newWaysOf, secondWayOf, wayOf, WAYS_SHUT } from "./sign-in.js";
import { useMissingBlanks } from "./missing.js";
import { useNamedMachine, type NameLeft } from "./name-left.js";
import {
  hostsNow,
  newServerPortFields,
  presetOf,
  type ConnectFacts,
  type ConnectState,
  type Parked,
  type TypedField,
} from "./state.js";
import type { CodeCeremony, SignInGate, SignInProvider } from "./types.js";
import type { Machine } from "./use-machine.js";
import { useSignInPress, useSignInReturn, useWays } from "./use-sign-in.js";

export type { ConnectCalls, ConnectFormInput, PasswordHandle } from "./calls.js";

/** The mode a connect states, by what the form was opened for. An edit connects nothing. */
export const MODE_OF: Readonly<Record<"join" | "firstRun" | "add" | "standalone", "seed" | "add">> =
  Object.freeze({
    join: "seed",
    firstRun: "seed",
    add: "add",
    standalone: "seed",
  });

const WITHOUT_MICROSOFT = PROVIDERS.filter((preset) => preset.id !== "microsoft");

/**
 * The tiles this server can connect. Microsoft takes no password, so where its sign-in is not run here its tile would
 * lead nowhere: it is not drawn. Until the server has said which sign-ins it runs, every tile stands.
 */
function presetsHere(
  purpose: ConnectFacts["purpose"],
  ways: ReturnType<typeof useWays>,
  runsCode: boolean,
): readonly ProviderPreset[] {
  if (purpose === "standalone" || ways === null) return PROVIDERS;
  const signsIn =
    wayOf("microsoft", ways, runsCode, false) !== null || codeElsewhere("microsoft", ways, runsCode);
  return signsIn ? PROVIDERS : WITHOUT_MICROSOFT;
}

export interface ConnectForm {
  readonly state: ConnectState;
  readonly facts: ConnectFacts;
  /** The tiles, in the table's order, and the tile chosen. */
  readonly presets: readonly ProviderPreset[];
  readonly preset: ProviderPreset | null;
  /** The provider whose mail reaches other apps only through its own bridge, and whether the typed address is its. */
  readonly bridgeLabel: string;
  readonly bridged: boolean;
  /** The mailbox an edit is about signs in with an app password that a changed account password ends. */
  readonly appPasswordSubject: boolean;
  /** How the chosen tile, or an edit's mailbox, connects here when not by password. */
  readonly way: { readonly provider: SignInProvider; readonly by: "redirect" | "code" } | null;
  /** The provider's sign-in by code exists on this server and is run elsewhere, after setup. */
  readonly codeElsewhere: boolean;
  /** Outlook.com and Exchange Online require provider sign-in for new connections. */
  readonly microsoftOnly: boolean;
  readonly readingWays: boolean;
  /** A password stands refused on a tile whose provider signs people in here: that sign-in may be offered beside it. */
  readonly signInInstead: boolean;
  /** The password way was taken where the provider signs people in here, or an edit's mailbox could: whose sign-in that is. */
  readonly insteadProvider: SignInProvider | null;
  /** The selected authentication method for a provider with more than one way. */
  readonly authChoice: ConnectState["authChoice"];
  /**
   * Under a new connection's password fields: who may start the tile's own sign-in here (`open`, `paid_plan`, `admin_required`, `full`),
   * or `null` where it is not run here. `paid_plan` draws it unavailable with the way to upgrade; `full` hides it.
   */
  readonly insteadGate: SignInGate | null;
  readonly signInReturnedWithoutConnection: boolean;
  /** A sign-in by code, as the shell says to draw it. */
  readonly code: CodeCeremony | null;
  readonly hosts: HostsNow;
  /** The mailbox is connected under a name nobody asked for: drawn in place of the form until that is settled. */
  readonly nameLeft: NameLeft | null;
  /** What the name's field holds: what was typed, or before that the name a new mailbox would send under. */
  readonly senderName: string;
  readonly lines: readonly ConsentLine[];
  /** The press on its way. */
  readonly busy: "test" | "connect" | "edit" | "signIn" | null;
  /** The press parked behind the second factor, with its three answers. */
  readonly asking: {
    readonly verb: Parked["verb"];
    onVerified(): void;
    onCancel(): void;
    onDiscarded(): void;
  } | null;
  readonly ready: boolean;
  /** A lookup of who hosts this domain's mail is out. */
  readonly looking: boolean;
  /** Connect was pressed with no servers while that lookup is out: it is answered when the lookup is. */
  readonly waits: boolean;
  /** The servers the lookup found, as two host fields would hold them, where the fields do not hold them yet. */
  readonly found: { readonly imap: string | null; readonly smtp: string | null } | null;
  /** The test waits on a server on this computer, which may take minutes. */
  readonly longWait: boolean;
  /** The field's handle is attached here. */
  readonly password: RefObject<PasswordHandle | null>;
  /** Only presence and the number of edits to the password field. */
  readonly passwordInput: Machine["passwordInput"];
  type(field: TypedField, value: string): void;
  choose(id: string): void;
  /** The password field changed: whether it holds anything now. Never what. */
  passwordChanged(filled: boolean): void;
  byPassword(): void;
  byProvider(): void;
  tick(line: ConsentLine, on: boolean): void;
  takeSuggestion(): void;
  takeFound(): void;
  lookUp(): void;
  test(): void;
  submit(): void;
  signIn(): void;
  stopCode(): void;
}

const filled = (value: string): boolean => value.trim() !== "";

/** A found server as one host field holds it, where the field does not hold it already. */
function foundFor(
  server: DiscoveredServer | null | undefined,
  kind: "imap" | "smtp",
  field: string,
): string | null {
  if (!server) return null;
  const value = hostFieldOf(server, kind);
  return value === field.trim() ? null : value;
}

/** The found servers on offer: those a press with no servers was answered with, or those after a server that did not. */
function foundNow(state: ConnectState, guess: Discovery | null, manual: boolean): ConnectForm["found"] {
  const { shown, offerHosts, typed } = state;
  if (shown?.offers?.kind === "servers") return shown.offers;
  if (!manual || !offerHosts) return null;
  const imap = foundFor(guess?.imap, "imap", typed.imapHost);
  const smtp = foundFor(guess?.smtp, "smtp", typed.smtpHost);
  return imap !== null || smtp !== null ? { imap, smtp } : null;
}

/**
 * THE PRESS, built once from the form as it stands and frozen: parked behind the second factor, it is re-sent as
 * this value. The password is sealed at this moment and nowhere else; with none typed there is no press.
 */
function pressOf(
  verb: Parked["verb"],
  machine: Machine,
  facts: ConnectFacts,
  sender: ConnectFormInput["sender"],
): Parked | null {
  const { typed, consents } = machine.held.current;
  const pass = machine.password.current?.take();
  const usablePass = pass !== undefined && !secretIsEmpty(pass) ? pass : undefined;
  const hosts = hostsNow(typed, facts);
  const claims = claimsOf(consents, hosts);
  if (verb === "edit") {
    if (facts.subject === null) return null;
    const body = patchOf(typed, usablePass, claims, facts.subject.displayName);
    if (body.imap === undefined && body.smtp === undefined && body.displayName === undefined) return null;
    // A password for receiving can be the one for sending too: the server then dials both and says which one refused.
    const smtpDialled = body.smtp !== undefined || body.imap !== undefined;
    const sent = Object.freeze({
      imap: body.imap ? hosts.imap : null,
      smtp: smtpDialled ? hosts.smtp : null,
    });
    return Object.freeze({ verb, subject: facts.subject.id, mode: null, body, sent });
  }
  if (usablePass === undefined) return null;
  const preset = presetOf(typed, facts);
  if (preset === null || facts.purpose === "edit" || facts.purpose === "reconnect") return null;
  const mode = verb === "connect" ? MODE_OF[facts.purpose] : null;
  // The test dials; the name is the connect's alone, as its field shows it.
  const { displayName: _typed, ...dialled } = typed;
  const name = senderNameShown(typed, sender);
  const named = verb === "test" || name === undefined ? dialled : { ...dialled, displayName: name };
  const body = inputOf(named, preset, usablePass, claims, newServerPortFields(facts.purpose));
  return Object.freeze({ verb, subject: null, mode, body, sent: Object.freeze({ ...hosts }) });
}

/**
 * The parked press's three answers, bound to that press: a factor of an older ceremony moves nothing newer. A late
 * "thrown away" of a ceremony already over still says that nothing ran, where no newer press waits.
 */
function askingOf(machine: Machine): ConnectForm["asking"] {
  const gate = machine.state.gate;
  if (gate.at !== "asking") return null;
  const parkedAt = machine.state.seq;
  const answer = (said: "verified" | "cancelled" | "discarded"): void => {
    const now = machine.held.current;
    const same = now.seq === parkedAt && now.gate.at === "asking";
    const over = said === "discarded" && now.gate.at !== "asking" && now.gate.at !== "trying";
    if (same || over) machine.dispatch({ kind: "factor", answer: said });
  };
  return {
    verb: gate.act.verb,
    onVerified: () => answer("verified"),
    onCancel: () => answer("cancelled"),
    onDiscarded: () => answer("discarded"),
  };
}

/**
 * Whether Connect can be pressed. An edit needs a changed name or password. A new connection's press is always live
 * once its provider is known: with a blank still empty it sends nothing and says which one.
 */
function readyOf(machine: Machine, facts: ConnectFacts, door: ConnectFormInput["door"]): boolean {
  if (facts.purpose !== "edit" && facts.purpose !== "reconnect")
    return presetOf(machine.state.typed, facts) !== null;
  if (door.edit === NONE || facts.subject === null) return false;
  const nameChanged =
    senderNameOf(machine.state.typed.displayName ?? "") !== senderNameOf(facts.subject.displayName ?? "");
  return machine.passwordInput.filled || nameChanged;
}

function useConnectAddress(
  lookup: ConnectFormInput["door"]["discover"],
  edits: boolean,
  typed: ConnectState["typed"],
  dispatch: Machine["dispatch"],
) {
  return useAddressFirst({
    address: edits ? "" : typed.address,
    ...(lookup === NONE || edits
      ? {}
      : { lookup: (body: { domain: string }, signal: AbortSignal) => lookup(body.domain, signal) }),
    chosen: typed.provider,
    chosenByHand: typed.byHand,
    choose: (id) => dispatch({ kind: "provider", id, byHand: false }),
  });
}

export function useConnectForm(input: ConnectFormInput): ConnectForm {
  const { door, purpose, subject } = input;
  const longWait =
    useSyncExternalStore(localTestPending.subscribe, localTestPending.read, localTestPending.read) &&
    door.localServerWait;
  const edits = purpose === "edit" || purpose === "reconnect";
  const readWays = useWays(door.signIn);
  const ways = readWays ?? WAYS_SHUT;
  const runsCode = door.signIn !== NONE && door.signIn.code !== NONE;
  const facts = useMemo(
    (): ConnectFacts => ({ purpose, subject, factor: input.factor, ways, code: runsCode }),
    [purpose, subject, input.factor, ways, runsCode],
  );
  const { machine, nameLeft } = useNamedMachine(input, facts);
  const { state, dispatch } = machine;
  const addressFirst = useConnectAddress(door.discover, edits, state.typed, dispatch);
  const missing = useMissingBlanks(machine, facts, door, addressFirst);
  const guessed = addressFirst.guess?.preset;
  const preset = guessed?.id === "microsoft" ? guessed : presetOf(state.typed, facts);
  const microsoftOnly = !edits && preset?.id === "microsoft";
  const fresh = newWaysOf(preset?.id ?? null, ways, runsCode, state.typed.byPassword, state.authChoice);
  const way = edits
    ? subject?.signsIn === "provider"
      ? wayOf(subject.provider, ways, runsCode, false)
      : null
    : fresh.way;

  const signInReturnedWithoutConnection = useSignInReturn(input, machine);
  const instead = edits ? secondWayOf(subject, ways) : fresh.instead;
  const signIn = useSignInPress(input, machine, way, instead);

  const press = (verb: Parked["verb"]): void => {
    // A submit event can arrive even when the button is disabled.
    if (microsoftOnly || (door.localServerWait && localTestPending.read())) return;
    if (missing.say()) return;
    const separatePorts = edits || (newServerPortFields(facts.purpose) && preset?.manual === true);
    const bad = (port: string): boolean => filled(port) && !validPort(port.trim());
    if (separatePorts && (bad(state.typed.imapPort) || bad(state.typed.smtpPort)))
      return dispatch({ kind: "said", shown: { said: PORT_INVALID, calm: false } });
    const act = pressOf(verb, machine, facts, input.sender);
    if (act !== null) dispatch({ kind: "press", act });
  };
  const found = foundNow(state, addressFirst.guess, !edits && preset?.manual === true);
  const gate = state.gate;
  const hosts = hostsNow(state.typed, facts);
  const submit = (): void => {
    if (way !== null && purpose !== "edit") return signIn.signIn();
    if (senderNameOf(state.typed.displayName ?? "") === undefined)
      return dispatch({ kind: "said", shown: nameRefused(purpose) });
    press(edits ? "edit" : "connect");
  };

  return {
    state,
    facts,
    presets: presetsHere(purpose, readWays, runsCode),
    preset,
    bridgeLabel: PROTON.label,
    bridged: !edits && addressFirst.guess?.proton === true,
    appPasswordSubject:
      subject !== null &&
      (providerById(subject.provider).authHints === true ||
        appPasswordPresetFor(subject.address)?.authHints === true),
    way,
    microsoftOnly,
    readingWays: readWays === null,
    codeElsewhere: !edits && codeElsewhere(preset?.id ?? null, ways, runsCode),
    signInInstead:
      instead !== null && state.shown !== null && !state.shown.calm && state.lastReason === "auth",
    insteadProvider: instead?.provider ?? null,
    authChoice: state.authChoice,
    insteadGate: edits ? null : fresh.gate,
    signInReturnedWithoutConnection,
    code: signIn.code,
    hosts,
    nameLeft,
    senderName: senderNameShown(state.typed, edits ? undefined : input.sender) ?? "",
    lines: linesOf(state.consents, hosts),
    busy: signIn.signingIn ? "signIn" : gate.at === "trying" ? gate.act.verb : null,
    asking: askingOf(machine),
    ready: !microsoftOnly && !longWait && readyOf(machine, facts, door),
    looking: !edits && addressFirst.looking,
    waits: missing.waits,
    found,
    longWait,
    password: machine.password,
    passwordInput: machine.passwordInput,
    type: (field, value) => {
      missing.forget();
      dispatch({ kind: "typed", field, value });
    },
    choose: (id) => {
      missing.forget();
      addressFirst.pick(id);
      dispatch({ kind: "provider", id, byHand: true });
    },
    passwordChanged: machine.passwordChanged,
    byPassword: () => {
      dispatch({ kind: "byPassword" });
      input.guard?.clear();
    },
    byProvider: () => {
      dispatch({ kind: "byProvider" });
      input.guard?.clear();
    },
    tick: (line, on) => dispatch({ kind: "tick", consent: line.kind, leg: line.legs, on }),
    takeSuggestion: () => dispatch({ kind: "suggestionTaken" }),
    takeFound: () => {
      if (found !== null) dispatch({ kind: "hostsTaken", imap: found.imap, smtp: found.smtp });
      input.guard?.clear();
    },
    lookUp: addressFirst.lookUp,
    test: () => {
      if (door.probe !== NONE) press("test");
    },
    submit,
    signIn: signIn.signIn,
    stopCode: signIn.stopCode,
  };
}

/** What support may be told of this form: the tile's id and the last refusal's closed word. Nothing typed. */
export function helpFacts(form: ConnectForm): {
  readonly provider: string | null;
  readonly reason: string | null;
} {
  return { provider: form.preset?.id ?? null, reason: form.state.lastReason };
}
