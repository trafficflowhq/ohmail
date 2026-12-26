/**
 * Settings › Security, as data: whether recovery codes and an authenticator stand, new codes in place of the old
 * set, an authenticator added, replaced or removed. The pane draws a {@link SecurityModel} and reaches nothing; its
 * hook reaches the server through a {@link SecurityDoor} and guards every verb with the group's one gated machine.
 *
 * Two secrets pass through, each held only until its sheet is closed: the fresh recovery codes, and the
 * authenticator's key. Everything the pane says is a claim about what is enrolled, so a read that failed draws its
 * reason and nothing below it: an unread session never offers the verb that replaces the codes in use. A set just
 * made stays visible until Done or until a read confirms it has been superseded. A failed read is shown beside
 * it. A new authenticator's key and its controls also stay available over a failed read.
 */
import type { Answer, GatedAsk } from "../contract.js";
import {
  GATED_IDLE,
  gatedStep,
  type GatedAnswer,
  type GatedDialogEvent,
  type GatedRefusal,
  type GatedRun,
  type GatedState,
} from "../gated.js";

/** One passkey: what its person called it, when it came and when it last signed in, as instants. */
export interface Passkey {
  readonly id: string;
  readonly label: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

/** What the account has enrolled. */
export interface Enrolled {
  readonly passkey: boolean;
  /** Each passkey, where the server lists them: an older one says only that there is one. */
  readonly passkeys?: readonly Passkey[];
  readonly authenticator: boolean;
  /** Unused recovery codes exist. */
  readonly recoveryCodes: boolean;
  /** How many of them, where the server says it: an older one says only that there are some. */
  readonly recoveryCount?: number;
  readonly recoveryGeneration?: string;
}

/** How a host reaches the account's second factors. Every call is one request. */
export interface SecurityDoor {
  read(): Promise<Answer<Enrolled>>;
  /** Makes a new set of recovery codes. The set in use stops working. */
  newCodes(): Promise<Answer<{ readonly codes: readonly string[]; readonly generation?: string }>>;
  /** Starts an authenticator's enrolment: the key to type into the app. */
  startAuthenticator(): Promise<Answer<{ readonly key: string; readonly uri?: string }>>;
  /** Finishes the enrolment with the app's code, as typed and trimmed. */
  activate(code: string): Promise<Answer<null>>;
  removeAuthenticator(): Promise<Answer<null>>;
  /**
   * Makes a passkey on this device and enrols it. Left out where the device cannot make one for this server. The
   * device's own dialog opens only while `standing` says the pane is still there.
   */
  addPasskey?(standing: () => boolean): Promise<Answer<null>>;
  renamePasskey(id: string, label: string): Promise<Answer<null>>;
  /** Every other session is signed out with it, as with an authenticator removed. */
  removePasskey(id: string): Promise<Answer<null>>;
}

/** The gated verbs, as the machine parks and sends them. The authenticator's code rides the act while it is sent. */
export type SecurityAct =
  | { readonly kind: "newCodes" }
  | { readonly kind: "startAuthenticator" }
  | { readonly kind: "activate"; readonly code: string }
  | { readonly kind: "removeAuthenticator" }
  | { readonly kind: "addPasskey" }
  | { readonly kind: "renamePasskey"; readonly id: string; readonly label: string }
  | { readonly kind: "removePasskey"; readonly id: string };

/** What the pane draws. */
export interface SecurityModel {
  /**
   * What is enrolled: asked, read, or a read that failed with its reason. Below a failed read nothing is drawn; a set
   * of codes just made, and a new authenticator's key, stand beside it all the same.
   */
  readonly enrolled:
    | { readonly at: "loading" }
    | { readonly at: "failed"; readonly why: GatedRefusal }
    | ({ readonly at: "read" } & Enrolled);
  /** The recovery codes' sheet: at rest; asked before the set is replaced; the fresh codes, shown once. */
  readonly codes:
    | { readonly at: "rest" }
    | { readonly at: "asked" }
    | { readonly at: "superseded" }
    | { readonly at: "shown"; readonly codes: readonly string[]; readonly generation?: string };
  /** The authenticator's sheet: at rest, or its key with the code being typed. */
  readonly authenticator:
    | { readonly at: "rest" }
    | { readonly at: "key"; readonly key: string; readonly uri?: string; readonly code: string };
  /** The question over one passkey: none, its new name being typed, or whether it goes. */
  readonly passkey:
    | { readonly at: "rest" }
    | { readonly at: "rename"; readonly id: string; readonly label: string }
    | { readonly at: "remove"; readonly id: string };
  /** The verb on its way, for the control that says it is working. */
  readonly working: SecurityAct["kind"] | null;
  /** Why the last verb did not go through, and which verb it was. */
  readonly problem: { readonly with: SecurityAct["kind"]; readonly why: GatedRefusal } | null;
  /** A factor landed after Cancel: nothing ran. */
  readonly nothingRan: boolean;
  /** The factor is asked: the pane hands this to its factor slot. */
  readonly ask: GatedAsk | null;
  /** Generate or Replace: asks first. */
  askNewCodes(): void;
  /** The question's own Confirm: only this replaces the set. */
  confirmNewCodes(): void;
  cancelNewCodes(): void;
  /** Done: the codes leave memory. */
  codesDone(): void;
  checkCodes(): Promise<boolean>;
  startAuthenticator(): void;
  typeCode(code: string): void;
  activate(): void;
  /** Cancel: the key and the code leave memory. */
  cancelAuthenticator(): void;
  /** Offered only while a passkey is also enrolled. */
  removeAuthenticator(): void;
  /** Left out where this device cannot make a passkey. */
  addPasskey?: () => void;
  askRenamePasskey(id: string): void;
  typePasskey(label: string): void;
  /** Offered only while another factor would survive it: {@link passkeyMayGo}. */
  askRemovePasskey(id: string): void;
  /** The open question's own Confirm. */
  confirmPasskey(): void;
  cancelPasskey(): void;
}

/** Whether a passkey may go: another passkey or an authenticator has to remain. The server holds the same rule. */
export const passkeyMayGo = (enrolled: Enrolled): boolean =>
  enrolled.authenticator || (enrolled.passkeys?.length ?? 0) > 1;

/** The pane's state: what was read, the two sheets, and the one gated act. */
export interface SecurityState {
  readonly enrolled: SecurityModel["enrolled"];
  readonly codes: SecurityModel["codes"];
  readonly authenticator: SecurityModel["authenticator"];
  readonly passkey: SecurityModel["passkey"];
  readonly gate: GatedState<SecurityAct>;
}

/** The person's presses, by the model's verbs. */
export type SecurityPress =
  | { readonly kind: "askNewCodes" }
  | { readonly kind: "confirmNewCodes" }
  | { readonly kind: "cancelNewCodes" }
  | { readonly kind: "codesDone" }
  | { readonly kind: "startAuthenticator" }
  | { readonly kind: "typeCode"; readonly code: string }
  | { readonly kind: "activate" }
  | { readonly kind: "cancelAuthenticator" }
  | { readonly kind: "removeAuthenticator" }
  | { readonly kind: "addPasskey" }
  | { readonly kind: "askRenamePasskey"; readonly id: string }
  | { readonly kind: "typePasskey"; readonly label: string }
  | { readonly kind: "askRemovePasskey"; readonly id: string }
  | { readonly kind: "confirmPasskey" }
  | { readonly kind: "cancelPasskey" };

export type SecurityEvent =
  | SecurityPress
  /** The door answered the read of what is enrolled. */
  | { readonly kind: "read"; readonly answer: Answer<Enrolled> }
  /** The door made the new set: it is shown before anything else is asked. */
  | { readonly kind: "made"; readonly codes: readonly string[]; readonly generation?: string }
  /** The door started an enrolment: its key. */
  | { readonly kind: "started"; readonly key: string; readonly uri?: string }
  /** The door took the code: the key and the code leave memory. */
  | { readonly kind: "activated" }
  /** The act on its way is over: taken, or refused with a word. */
  | { readonly kind: "answered"; readonly answer: GatedAnswer }
  | GatedDialogEvent;

export interface SecurityStepped {
  readonly state: SecurityState;
  /** The verb to send now, once; `null` where the event sends nothing. */
  readonly run: GatedRun<SecurityAct> | null;
}

export const SECURITY_START: SecurityState = {
  enrolled: { at: "loading" },
  codes: { at: "rest" },
  authenticator: { at: "rest" },
  passkey: { at: "rest" },
  gate: GATED_IDLE,
};

const stays = (state: SecurityState): SecurityStepped => ({ state, run: null });

/** A read's answer as what the pane draws. A read is never parked: a door that asks the factor for it is refused. */
function enrolledOf(answer: Answer<Enrolled>): SecurityState["enrolled"] {
  if (answer.ok) return { at: "read", ...answer.value };
  if ("said" in answer) return { at: "failed", why: { word: "said", said: answer.said } };
  return { at: "failed", why: { word: "sign_in" } };
}

/** A verb is tried through the machine: a second one while one is on its way, or its factor asked, is not taken. */
function tried(state: SecurityState, act: SecurityAct, taken: Partial<SecurityState> = {}): SecurityStepped {
  const next = gatedStep(state.gate, { kind: "try", act });
  if (next.run === null) return stays(state);
  return { state: { ...state, ...taken, gate: next.state }, run: next.run };
}

/**
 * A press, applied. Every verb stands on a session that was read: over an unread one nothing is asked or sent but
 * the ways out of a sheet an act's own answer carries.
 */
function pressed(state: SecurityState, press: SecurityPress): SecurityStepped {
  const { enrolled, codes, authenticator, passkey } = state;
  // Taken whatever the read after the act said: the set's Done, which sends nothing, and the key's code, the code
  // that finishes its enrolment, and its Cancel.
  switch (press.kind) {
    case "codesDone":
      return codes.at === "shown" ? stays({ ...state, codes: { at: "rest" } }) : stays(state);
    case "typeCode":
      return authenticator.at === "key"
        ? stays({ ...state, authenticator: { ...authenticator, code: press.code } })
        : stays(state);
    case "activate": {
      if (authenticator.at !== "key") return stays(state);
      const code = authenticator.code.trim();
      return code === "" ? stays(state) : tried(state, { kind: "activate", code });
    }
    case "cancelAuthenticator":
      return authenticator.at === "key" ? stays({ ...state, authenticator: { at: "rest" } }) : stays(state);
    case "cancelPasskey":
      return passkey.at === "rest" ? stays(state) : stays({ ...state, passkey: { at: "rest" } });
  }
  if (enrolled.at !== "read") return stays(state);
  switch (press.kind) {
    case "askNewCodes":
      return codes.at === "rest" || codes.at === "superseded"
        ? stays({ ...state, codes: { at: "asked" } })
        : stays(state);
    case "cancelNewCodes":
      return codes.at === "asked" ? stays({ ...state, codes: { at: "rest" } }) : stays(state);
    case "confirmNewCodes":
      // Only the question's own Confirm sends: the question closes as the verb leaves.
      return codes.at === "asked"
        ? tried(state, { kind: "newCodes" }, { codes: { at: "rest" } })
        : stays(state);
    case "startAuthenticator":
      return authenticator.at === "rest" ? tried(state, { kind: "startAuthenticator" }) : stays(state);
    case "removeAuthenticator":
      // Taking the last factor away from inside a session is how an account becomes unreachable.
      return enrolled.authenticator && enrolled.passkey && authenticator.at === "rest"
        ? tried(state, { kind: "removeAuthenticator" })
        : stays(state);
    case "addPasskey":
      return tried(state, { kind: "addPasskey" });
    case "askRenamePasskey": {
      const named = enrolled.passkeys?.find((each) => each.id === press.id);
      return named
        ? stays({ ...state, passkey: { at: "rename", id: named.id, label: named.label } })
        : stays(state);
    }
    case "typePasskey":
      return passkey.at === "rename"
        ? stays({ ...state, passkey: { ...passkey, label: press.label } })
        : stays(state);
    case "askRemovePasskey":
      return passkeyMayGo(enrolled) && enrolled.passkeys?.some((each) => each.id === press.id)
        ? stays({ ...state, passkey: { at: "remove", id: press.id } })
        : stays(state);
    case "confirmPasskey": {
      const rest = { passkey: { at: "rest" } } as const;
      if (passkey.at === "remove") return tried(state, { kind: "removePasskey", id: passkey.id }, rest);
      const label = passkey.at === "rename" ? passkey.label.trim() : "";
      if (passkey.at !== "rename" || label === "") return stays(state);
      // The name it has already: the question closes and nothing is sent.
      return enrolled.passkeys?.some((each) => each.id === passkey.id && each.label === label)
        ? stays({ ...state, ...rest })
        : tried(state, { kind: "renamePasskey", id: passkey.id, label }, rest);
    }
  }
}

/** One event, applied: the state after it, and the verb to send now, if any. */
export function securityStep(state: SecurityState, event: SecurityEvent): SecurityStepped {
  switch (event.kind) {
    case "read": {
      const enrolled = enrolledOf(event.answer);
      const shown = state.codes;
      if (
        enrolled.at === "read" &&
        shown.at === "shown" &&
        shown.generation !== undefined &&
        (!enrolled.recoveryCodes ||
          (enrolled.recoveryGeneration !== undefined && enrolled.recoveryGeneration !== shown.generation))
      ) {
        return stays({ ...state, enrolled, codes: { at: "superseded" } });
      }
      return stays({ ...state, enrolled });
    }
    case "made":
      return stays({
        ...state,
        codes: {
          at: "shown",
          codes: event.codes,
          ...(event.generation === undefined ? {} : { generation: event.generation }),
        },
      });
    case "started":
      return stays({
        ...state,
        authenticator: { at: "key", key: event.key, ...(event.uri ? { uri: event.uri } : {}), code: "" },
      });
    case "activated":
      return stays({ ...state, authenticator: { at: "rest" } });
    case "answered":
    case "verified":
    case "cancelled":
    case "discarded": {
      const { state: gate, run } = gatedStep(state.gate, event);
      // A verb that went through leaves nothing behind: the act, and a code it carried, are dropped.
      const settled = gate.at === "done" ? { at: "idle" as const, nothingRan: gate.nothingRan } : gate;
      return { state: { ...state, gate: settled }, run };
    }
    default:
      return pressed(state, event);
  }
}

/** The model a state draws, with the factor's ask and the verbs the hook hands in. */
export function securityModelOf(
  state: SecurityState,
  ask: GatedAsk | null,
  press: (press: SecurityPress) => void,
  checkCodes: SecurityModel["checkCodes"],
  canAddPasskey: boolean,
): SecurityModel {
  const { gate } = state;
  return {
    enrolled: state.enrolled,
    codes: state.codes,
    authenticator: state.authenticator,
    passkey: state.passkey,
    working: gate.at === "trying" ? gate.act.kind : null,
    problem: gate.at === "refused" ? { with: gate.act.kind, why: gate.refusal } : null,
    nothingRan: gate.nothingRan,
    ask,
    askNewCodes: () => press({ kind: "askNewCodes" }),
    confirmNewCodes: () => press({ kind: "confirmNewCodes" }),
    cancelNewCodes: () => press({ kind: "cancelNewCodes" }),
    codesDone: () => press({ kind: "codesDone" }),
    checkCodes,
    startAuthenticator: () => press({ kind: "startAuthenticator" }),
    typeCode: (code) => press({ kind: "typeCode", code }),
    activate: () => press({ kind: "activate" }),
    cancelAuthenticator: () => press({ kind: "cancelAuthenticator" }),
    removeAuthenticator: () => press({ kind: "removeAuthenticator" }),
    ...(canAddPasskey ? { addPasskey: () => press({ kind: "addPasskey" }) } : {}),
    askRenamePasskey: (id) => press({ kind: "askRenamePasskey", id }),
    typePasskey: (label) => press({ kind: "typePasskey", label }),
    askRemovePasskey: (id) => press({ kind: "askRemovePasskey", id }),
    confirmPasskey: () => press({ kind: "confirmPasskey" }),
    cancelPasskey: () => press({ kind: "cancelPasskey" }),
  };
}
