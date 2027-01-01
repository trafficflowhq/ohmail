import {
  MailboxSideRefusal, ServiceError, privateNetworkScope, type HostResolver,
} from "@trafficflow/services/mail";
import type { TlsPin } from "@trafficflow/core/adapters/imap";
import { pinFrom, probeHostGuardFor } from "./imap-probe.js";
import type { ApiDeps } from "./deps.js";

/**
 * THE HOST GUARD AT THE DIAL, which is the only moment it means anything. A stored `meta.host` was
 * cleared ONCE, when the mailbox was added, and every dial since handed the NAME to a fresh socket
 * that resolved it again — so the address checked and the address dialled were never one fact.
 * Here they are: resolve, clear, dial what was cleared. The name travels untouched, because SNI
 * and certificate validation must see what the user typed; a self-host install clears nothing and
 * so pins nothing. ONE module and not a copy per door — the send adapter and the attachment door
 * dial the same stored credential, and two spellings would be one door fixed and one door open.
 */

/**
 * The core gate's word for "the resolver had nothing to say", reached here as the tail of the
 * `ServiceError` message `@trafficflow/services/mail` wraps it in. Matched rather than assumed:
 * `send-adapter-pin.test.ts` drives a throwing resolver end to end, so a reworded refusal reddens
 * there instead of quietly turning every DNS blip into a terminal verdict. See {@link hostRefusal}.
 */
const UNRESOLVED = "host did not resolve";

const LEG = { imap: "incoming (IMAP)", smtp: "outgoing (SMTP)" } as const;
const refusedAddress = (leg: string): string =>
  `This mailbox's ${leg} server is at an address that is not one this service will connect to. `
    + "Check the server settings in Settings → Mailboxes.";
const refusedPlaintext = (leg: string): string =>
  `This mailbox's ${leg} server's address is no longer on your own network, `
    + "so ohmail will not send your password to it unencrypted.";

/** Both address refusals, per leg. A planned letter keeps the one it met, and Drafts looks its words up by the sentence. */
export const HOST_REFUSED_SENTENCES = { imap: refusedAddress(LEG.imap), smtp: refusedAddress(LEG.smtp) } as const;
export const PLAINTEXT_REFUSED_SENTENCES = { imap: refusedPlaintext(LEG.imap), smtp: refusedPlaintext(LEG.smtp) } as const;

/** Resolve, check through the deployment's guard, and answer with the addresses the dial may use. */
export async function clearedFor(
  deps: ApiDeps, host: string, port: number, transport: "imap" | "smtp",
): Promise<readonly string[] | undefined> {
  try {
    return pinFrom(await probeHostGuardFor(deps).check(host, port, transport));
  } catch (err) {
    throw hostRefusal(err, transport);
  }
}

/**
 * The guard's refusal as a dialling door owes it, and the CLASS is the decision. `resolveStale`
 * reads a `ServiceError` from the send factory as "this mailbox can never be dialled again" and
 * settles a stranded send terminally `unverified` — right for a server at an address this service
 * will not connect to, wrong for a resolver that was down for a minute. Before this guard existed
 * a DNS failure arrived from the socket as an ordinary dial error and the row was deferred, so a
 * resolver failure keeps leaving by that door.
 */
function hostRefusal(err: unknown, transport: "imap" | "smtp"): unknown {
  if (!(err instanceof ServiceError)) return err;
  const leg = LEG[transport];
  // The socket's own code, as before the guard: the send reads an unresolved host by it.
  if (err.message.endsWith(UNRESOLVED)) {
    return Object.assign(new Error(`the ${leg} server's hostname did not resolve`), { code: "ENOTFOUND" });
  }
  /* A STORED PORT THAT CARRIES NO MAIL, read off the guard's own fields. Still terminal: the port is
     the person's to change, so the sentence names it and where it lives. */
  const said = err.details as { port?: unknown; ports?: unknown } | undefined;
  if (typeof said?.port === "number") {
    const ports = Array.isArray(said.ports) ? said.ports.filter((p): p is number => typeof p === "number") : [];
    const choice = ports.length > 1 ? `${ports.slice(0, -1).join(", ")} or ${ports.at(-1)}` : ports.join("");
    return new MailboxSideRefusal(
      "mailbox_port_refused", 502,
      `This mailbox's ${leg} server is set to port ${said.port}, which does not carry mail. `
        + `Change the port in Settings → Mailboxes${choice ? ` (${choice})` : ""}.`,
    );
  }
  return new MailboxSideRefusal(
    "mailbox_host_refused", 502,
    HOST_REFUSED_SENTENCES[transport],
    // Which leg, and which of the two refusals under this code: a client words it from these.
    { transport, why: "address" },
  );
}

/**
 * A STORED PORT AS THE DIAL READS IT, and the one place the three API doors read one. A row written
 * before the create path validated its body can hold `"993"`, which the organizer has always dialled
 * (the worker's `toTransport` applies this rule); handed on raw, the port rule refused it with the
 * host sentence. Digits become the number they spell, nothing stored stays nothing (the caller's
 * default follows), and anything else comes back as it was stored (`PortAsStored`), for the port
 * rule to refuse as it always has (`portForDial`). The rule's set (`MAIL_DIAL_PORTS`) is not this
 * function's to widen.
 */
export function dialPort(stored: unknown): number | undefined | PortAsStored {
  if (stored === undefined || stored === null) return undefined;
  if (typeof stored === "number") return stored;
  if (typeof stored === "string" && /^[0-9]{1,5}$/.test(stored)) return Number(stored);
  return { asStored: stored };
}

/** A stored port that is not digits, kept as it was stored, for the dial door's port rule to refuse. */
export interface PortAsStored { readonly asStored: unknown }

/**
 * THE PORT THE DIAL DOOR IS ASKED ABOUT. A value kept as stored goes to the door as it was: on a
 * managed deployment the port rule refuses it, on a self-hosted one the socket does, as before
 * `dialPort` existed. The one place such a value is typed as a port, so no other caller can be.
 */
export function portForDial(port: number | PortAsStored): number;
export function portForDial(port: number | undefined | PortAsStored): number | undefined;
export function portForDial(port: number | undefined | PortAsStored): number | undefined {
  return typeof port === "object" ? (port.asStored as number) : port;
}

/**
 * One stored leg of a mailbox: where it dials, its TLS mode, its own plaintext consent, and the
 * certificate its row trusts for a server on this computer (the floor honours it on loopback only).
 */
interface DialLeg { host: string; port: number; secure: boolean; consent: boolean; tlsPin?: TlsPin }

/**
 * THE FIELDS ONE LEG DIALS WITH, and the only place `allowInsecure` is set for a stored consent.
 * A leg without TLS is asked again where its name resolves NOW and admitted only when every
 * address is private, pinned to them: the consent was given for a server on the person's own
 * network, and a name that has since moved must not carry the password there in clear.
 */
export async function dialFieldsFor(
  deps: ApiDeps, leg: DialLeg, transport: "imap" | "smtp",
): Promise<{ pin?: readonly string[]; allowInsecure?: true; tlsPin?: TlsPin }> {
  const pin = await clearedFor(deps, leg.host, leg.port, transport);
  const trusted = leg.tlsPin ? { tlsPin: leg.tlsPin } : {};
  if (!leg.consent || leg.secure) return pin ? { pin, ...trusted } : trusted;
  // The enforcing guard clears public addresses only, so a pin from it is never a private one.
  if (pin) throw new PlaintextDialRefused(transport);
  return { pin: await plaintextDialPin(deps.services?.probeScopeResolver, leg.host, transport), allowInsecure: true, ...trusted };
}

/**
 * The addresses a plaintext dial to `host` may use, from `resolver` at the moment of the dial.
 * No resolver, or one public address among the answers, is a refusal. A resolver that said
 * nothing leaves as the socket's own ENOTFOUND, for {@link hostRefusal}'s reason.
 */
export async function plaintextDialPin(
  resolver: HostResolver | undefined, host: string, transport: "imap" | "smtp",
): Promise<readonly string[]> {
  if (!resolver) throw new PlaintextDialRefused(transport);
  const scope = await privateNetworkScope(host, resolver);
  if (scope.kind === "private") return pinFrom(scope.pin)!;
  if (scope.kind === "public") throw new PlaintextDialRefused(transport);
  const leg = LEG[transport];
  throw Object.assign(new Error(`the ${leg} server's hostname did not resolve`), { code: "ENOTFOUND" });
}

/** The refusal, in the mailbox's own sentence. `mailbox_host_refused`'s class: no fault row. */
export class PlaintextDialRefused extends MailboxSideRefusal {
  constructor(readonly transport: "imap" | "smtp") {
    super(
      "mailbox_host_refused", 502,
      PLAINTEXT_REFUSED_SENTENCES[transport],
      { transport, why: "plaintext" },
    );
    this.name = "PlaintextDialRefused";
  }
}
