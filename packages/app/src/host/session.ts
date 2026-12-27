import { mirrorOwnerOf } from "@ohmail/app-logic/session/sync-scheduler";
import type { HostContract, None } from "./contract.js";

/**
 * Who is signed in, as the server answered. A failure to ask is not an answer: `unknown` says
 * the question could not be put, and when it may be put again.
 */
export type SessionAnswer =
  | { kind: "owner"; accountId: string }
  | { kind: "none" }
  | { kind: "unknown"; retryAfterMs: number | null };

export interface HostSession {
  /** Asks who is signed in. Replaces `resolveOwner`. `none`: a shell with no account to ask about. */
  readonly resolve: (() => Promise<SessionAnswer>) | None;
  /** Told the account the shell has believed. Replaces `onConfirmed`. */
  readonly confirmed: ((accountId: string) => void) | None;
  /** Replaces `sessionRefused`. `none`: no hosted session stands behind this shell. */
  readonly state: "live" | "refused" | None;
  /**
   * The partition of everything the shell keeps in the browser: the value the host's engine was
   * built by, never a second read of anything. The web hands the account its engine's mirror is
   * named for, the desktop the mailbox it mounts, the paired page its pairing, the demo its own
   * word. Null while nobody is known: the frame then mounts nothing.
   *
   * It is fixed for the life of a mounted frame. A host whose scope changes mounts the frame
   * again, keyed by the scope; today's views read it once, as they mount, and keep it.
   */
  readonly scope: string | null;
  /**
   * The confirmed account behind {@link scope}, on a host whose scope is no account id: the desktop's names the mailbox
   * it mounts, the phone's its pairing. Null until the session has answered for this scope, once it is refused, and
   * where the scope is the account id itself.
   */
  readonly scopeAccount: string | null;
  /** The account ID carried by this host's mirror rows where the storage scope names a different record. */
  readonly mirrorAccount: string | null;
  /**
   * The ohmail account behind this session, as the server confirmed it: an opaque id, never an address. Null where no
   * account stands behind this shell, and until the answer has come.
   */
  readonly account: string | null;
  /** Present when the same confirmed session also supplied its address. */
  readonly accountAddress: string | null;
  /** The confirmed session’s profile name, where supplied. */
  readonly accountDisplayName: string | null;
  /**
   * The way back to a live session: sign in again, or reload the window. `none` withholds the control, and the frame
   * says in words to start ohmail again.
   */
  readonly recover: ((how: "signIn" | "reload") => void) | None;
  /** Ends the session. No input today: it lives inside the panes each mount hands in. */
  readonly signOut: (() => Promise<void>) | None;
  /**
   * The day the host says it is: the demo's frozen day, which its invented letters are dated around. `none` on every
   * real host: the clock is the device's. The ground reads it for the day clock and for every dated sentence it makes.
   */
  readonly today: Date | None;
}

/** Account operations require the same confirmed account as the frame's storage partition. */
export function confirmedAccountForScope({ engine, session }: Pick<HostContract, "engine" | "session">): string | null {
  const owner = mirrorOwnerOf(engine) ?? session.scope;
  return session.account === owner ? owner : null;
}

/**
 * The account whose own facts (its name, its devices, its second factor) this window may show, or null. Never compared
 * with {@link HostSession.mirrorAccount}: a desktop's copy carries an account id of its own, made on that computer.
 */
export function accountInView(host: Pick<HostContract, "engine" | "session">): string | null {
  const { scopeAccount } = host.session;
  // Any answer but a name of an account is no account: a host that gave none shows nobody's.
  return confirmedAccountForScope(host) ?? (typeof scopeAccount === "string" ? scopeAccount : null);
}
