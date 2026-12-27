/**
 * WHAT CONNECTING A MAILBOX CARRIES between the one form and a shell's wire. Types and closed lists; no behaviour.
 *
 * A wire never throws: every call answers {@link Answered}. A password is a {@link Secret}, never a string. A mailbox
 * is named by a {@link MailboxId}, which only the account's own rows or a wire's answer hand out.
 */
import type { AuthHint } from "@ohmail/client-engine";
import type { FirstRunProbeOk } from "../../doors/first-run-host.js";
import type { Secret } from "./secret.js";

/** An id the account's own list or a wire's answer handed. A route's word is not one, and a string does not compile. */
export type MailboxId = string & { readonly __ofTheAccount: unique symbol };

/** The incoming or the outgoing server. */
export type Leg = "imap" | "smtp";

/** Why a tried login was refused, as the server classes it. */
export const PROBE_REASONS = ["auth", "connect", "tls", "timeout", "storage", "sync", "unknown"] as const;
export type ProbeReason = (typeof PROBE_REASONS)[number];

/** What was wrong with a certificate, or that the server offers no encryption at all. */
export const PROBE_TLS_KINDS = [
  "hostname_mismatch",
  "expired",
  "not_yet_valid",
  "self_signed",
  "untrusted",
  "tls_unavailable",
  "generic",
] as const;
export type ProbeTlsKind = (typeof PROBE_TLS_KINDS)[number];

/** A certificate refusal in detail. Names and hosts come from a mail server: bounded, drawn as words. */
export interface RefusedTls {
  /** `null`: a kind a newer server names that this build has no sentence for: named all the same, and it opens nothing. */
  readonly kind: ProbeTlsKind | null;
  readonly certHost: string | null;
  readonly expectedHost: string | null;
  /** A name the certificate proves and the server answers to: offered as one press, never applied. */
  readonly suggestedHost: string | null;
  /** No encryption: `offered` on a private network (a consent line may open), `not_private` otherwise. */
  readonly plaintext: "offered" | "not_private" | null;
  /** On the operator's own network: the setting that makes this server trust a private authority. */
  readonly trustVariable: string | null;
  /** A server on this computer serving its own certificate: its SHA-256 fingerprint, in that form alone. */
  readonly certificate: string | null;
}

/**
 * What a refusal says beyond its code: the fields this record names, each read by its type and copied one by one.
 * Never the answer's own `details` whole: what a server echoes of a request stays behind.
 */
export interface RefusalDetails {
  /** `details.reason` when it is an identifier: a probe's reason, an allowance's, a sign-in's. */
  readonly reason: string | null;
  readonly transport: Leg | null;
  readonly tls: RefusedTls | null;
  readonly plaintextOffers?: readonly Leg[];
  readonly authHint: AuthHint | null;
  /** The server that refused is on this computer. */
  readonly localServer: boolean;
  /** A validation refusal's field, an identifier with dots. */
  readonly field: string | null;
  readonly port?: number;
  readonly ports?: readonly number[];
  readonly privateSwitch?: string;
  /** Why a new or stored host was refused. */
  readonly why: string | null;
  /** `credentials`: the write a disconnected mailbox refused. */
  readonly write: string | null;
  /** The provider a mailbox signs in with. */
  readonly provider: string | null;
  readonly mailboxLimit: number | null;
  readonly mailboxCount: number | null;
}

/** A refused call, as a shell's adapter read it off its transport. No answer at all is `status` 0. */
export interface Refusal {
  readonly status: number;
  /** The machine name, when it is an identifier. */
  readonly code: string | null;
  /** The server's own sentence, bounded; empty where there was none. */
  readonly message: string;
  readonly details: RefusalDetails;
}

export type Answered<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal };

/** One server of a connection. The two claims stand only where ticked for this server after its own offer. */
export interface ConnectServer {
  readonly host: string;
  readonly port?: number;
  readonly secure?: boolean;
  readonly user?: string;
  readonly allowInsecure?: true;
  readonly trustCertificate?: string;
}

/** A mailbox as typed, for the test and for the connect alike: the test dials what the connect dials. */
export interface ConnectInput {
  readonly address: string;
  readonly provider: string;
  readonly imap: ConnectServer & { readonly pass: Secret };
  readonly smtp?: ConnectServer & { readonly pass?: Secret };
  /**
   * The name this mailbox's letters carry, as it is stored; `null`: none, as the form showed it. The connect alone
   * carries it, never the test. Left out where the mount never said who the person is and none was typed.
   */
  readonly displayName?: string | null;
}

/** What a passed test proved: the host that answered, the login it took, the folders, the sending leg. */
export type ConnectProbed = FirstRunProbeOk;

/** Corrections to a connected mailbox. A blank is left out: it keeps the stored value. Credentials ride when changed. */
export interface ConnectPatch {
  readonly imap?: { host?: string; port?: number; user?: string; pass: Secret; allowInsecure?: true };
  readonly smtp?: { host?: string; port?: number; user?: string; pass: Secret; allowInsecure?: true };
  readonly displayName?: string | null;
}

export interface Connected {
  readonly mailboxId: MailboxId;
  readonly address: string | null;
  /** A name the server stored although the form said none, and would not take off again: said, never passed over. */
  readonly nameLeft?: string;
}

/** What the form is opened for. `standalone`: a phone's own mailbox, which that phone organizes itself. */
export const CONNECT_PURPOSES = ["join", "firstRun", "add", "edit", "reconnect", "standalone"] as const;
export type ConnectPurposeKind = (typeof CONNECT_PURPOSES)[number];

/** A provider whose own sign-in connects a mailbox. Another provider widens this list, and nothing else. */
export const SIGN_IN_PROVIDERS = ["microsoft", "google"] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** One provider's ceremonies: by redirect, or by a code typed at the provider. */
export interface SignInDoor {
  readonly redirect: boolean;
  readonly device: boolean;
  /**
   * Who may start a NEW sign-in here, where the server says: everyone (`open`), paid plans only (`paid_plan`: the
   * way is shown, unavailable, with the way to upgrade), or nobody any more (`full`: not shown). Absent is `open`.
   * Signing in again on a mailbox that already signs in this way is never gated.
   */
  readonly gate?: SignInGate;
}

export type SignInGate = "open" | "paid_plan" | "admin_required" | "full";

/** Which ceremonies this shell can run for a provider. Unread is shut; a provider a shell does not name is shut. */
export type SignInWays = Readonly<{ microsoft: SignInDoor; google?: SignInDoor }>;

/** Why a provider's sign-in came back refused: the four a return's address can say. */
export const SIGN_IN_REFUSALS = [
  "admin_consent_required",
  "consent_declined",
  "consent_failed",
  "state_invalid",
] as const;
export type SignInRefusalReason = (typeof SIGN_IN_REFUSALS)[number];

/** Why finishing a sign-in failed: the eight the server names. */
export const SIGN_IN_FAILURES = [
  "state_invalid",
  "state_expired",
  "account_mismatch",
  "provider_unavailable",
  "exchange_failed",
  "no_refresh_token",
  "no_address",
  "oauth_unconfigured",
] as const;
/** The further ones of Google's finish, which has a sentence of its own for each of both (`googleReturn_<reason>`). */
export const GOOGLE_FAILURES = [
  "state_spent",
  "state_spent_connected",
  "address_mismatch",
  "missing_permissions",
  "paid_plan_required",
  "google_seats_full",
  "mailbox_gone",
  "session_changed",
] as const;
export type SignInFailureReason = (typeof SIGN_IN_FAILURES)[number] | (typeof GOOGLE_FAILURES)[number];

/**
 * What a sign-in started earlier came back with. Reasons are narrowed where the return is read. `mailbox`: the mailbox
 * whose form started it, by the word its start kept; a claim, answered only where the account's own rows hold it.
 */
export type SignInReturn =
  | { readonly kind: "running"; readonly mailbox?: undefined }
  | {
      readonly kind: "connected";
      readonly created: boolean;
      readonly address: string | null;
      readonly mailbox?: string;
    }
  | {
      readonly kind: "refused";
      readonly reason: SignInRefusalReason;
      readonly provider?: SignInProvider;
      readonly mailbox?: string;
    }
  | {
      readonly kind: "failed";
      readonly mailbox?: string;
      readonly reason: SignInFailureReason | null;
      readonly message: string | null;
      readonly provider?: SignInProvider;
      /** No fault: a sign-in already finished was presented again. Said as a notice, in the server's sentence. */
      readonly calm?: true;
    };

/** A sign-in by code as a view may draw it. The shell holds the ceremony; a view holds nothing of it. */
export type CodeCeremony =
  | { readonly kind: "checking"; readonly refusal?: Refusal }
  | {
      readonly kind: "shown";
      readonly code: string;
      readonly openAt: string | null;
      readonly until: number;
      readonly refusal?: Refusal;
    }
  | {
      readonly kind: "ended";
      readonly why: "declined" | "expired" | "refused";
      readonly refusal: Refusal | null;
    }
  | { readonly kind: "connected"; readonly connected: Connected; readonly created: boolean };

/** What a mount knows of the person whose letters a new mailbox carries: enough to show a name, never to guess one. */
export interface SenderFacts {
  /** The signed-in person's own name; `null` where none is known. */
  readonly own: string | null;
  /** The account's mailboxes, the disconnected ones among them. */
  readonly mailboxes: readonly {
    readonly address: string;
    readonly displayName?: string | null;
    readonly status: string;
    readonly senderNameDecidedAt?: string;
    readonly createdAt?: string;
  }[];
}

/**
 * What a person typed into the form, the password apart: a password is in no record and in no holder.
 * A host is the field whole, a port after the name included (`mail.example.com:1143`).
 */
export interface ConnectTyped {
  readonly address: string;
  /** The provider's tile; `null` until one is chosen, by the person or by the address. */
  readonly provider: string | null;
  /** The tile was pressed by the person: the address no longer chooses. */
  readonly byHand: boolean;
  readonly user: string;
  readonly imapHost: string;
  readonly smtpHost: string;
  /** Separate port fields where the form draws them. */
  readonly imapPort: string;
  readonly smtpPort: string;
  /** On a provider that signs in: "use an app password instead" was taken. */
  readonly byPassword: boolean;
  /** The name the mailbox's letters carry, as typed; absent until its field is touched, and "" once it was emptied. */
  readonly displayName?: string;
}

/**
 * Typed words held by a caller that outlives the form (a wizard whose other steps unmount it). Memory only: nothing
 * of it is stored, and it never holds a password.
 */
export interface ConnectKept {
  read(): ConnectTyped | null;
  write(typed: ConnectTyped): void;
}
