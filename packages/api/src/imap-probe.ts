import { resolveCname as dnsResolveCname } from "node:dns/promises";
import { type MailboxErrorCode } from "@trafficflow/db";
import {
  ImapAdapter, buildImapAuth, fingerprint256Of, googleAuthHint, loopbackHarnessReason, verifySmtpLogin,
  type GoogleAuthHint, type ImapConfig, type NetTimeouts, type SmtpLoginProof, type TlsPin,
} from "@trafficflow/core/adapters/imap";
import { MAIL_DIAL_PORTS, MAX_PINNED_ADDRESSES, MailDialRefusal, clearMailDial } from "@trafficflow/core/net";
import {
  ServiceError, privateNetworkPin, ssrfRefusalAsServiceError, type HostResolver,
  type ProbeTlsDetail, type ProbeTlsFailureKind, type ProvenEndpoint,
  type SmtpProbe, type SmtpProbeInput, throttleKeysFor, type ThrottleKeys,
} from "@trafficflow/services/mail";
import { probeHostRefusal } from "./probe-host-refusal.js";
import type { ApiDeps } from "./deps.js";
import { imapAdmission } from "./routes/shared.js";

/**
 * The add-time probe SSRF guard — resolve and validate the host, cap the port, before any dial.
 * The probe dials a `host:port` the caller typed: on the hosted service that is a connect oracle
 * into the deployment's own network, so private/loopback/link-local/CGNAT addresses and non-mail
 * ports are refused before the socket opens. On a local install this must not fire — a user's own
 * mail server may sit on a LAN address — so the guard is a policy the host states once: {@link
 * ALLOW_ANY_PROBE_HOST} on the sidecar, {@link makeProbeHostGuard} on Cloud. The resolver is
 * required, with no node:dns default: the test sandbox blocks DNS, so a default would ship the
 * permit branch unexecuted.
 */

/** The mail ports the hosted probe will dial: the managed policy's one set (`mail-dial.ts`). */
export const MAIL_PROBE_PORTS: Record<"imap" | "smtp", ReadonlySet<number>> = MAIL_DIAL_PORTS;

/**
 * The add-time probe's host/port gate. `check` throws a {@link ServiceError} to refuse a dial; a
 * return is permission. The return value is the pin: a `void` check resolved the hostname,
 * cleared its addresses, and handed the same name to the dialler for a second, independent lookup
 * — a DNS-rebinding server answers the check with a public address and the socket with a private
 * one. A permit is therefore the addresses the dial may connect to, threaded as `ImapConfig.pin`.
 * `null` means "no pin" and belongs to a policy that cleared nothing ({@link
 * ALLOW_ANY_PROBE_HOST}); it is deliberately not an empty array — "I checked nothing" and
 * "nothing is permitted" must not share a value.
 */
export interface ProbeHostGuard {
  check(host: string, port: number | undefined, transport: "imap" | "smtp"): Promise<readonly string[] | null>;
}

/** The most addresses one probe pins: the managed policy's one bound (`mail-dial.ts` says why). */
export const MAX_PINNED_PROBE_ADDRESSES = MAX_PINNED_ADDRESSES;

/**
 * The guard's answer as the dialler takes it: a bounded address list, or `undefined` for
 * "dial by name" (the local policy, which cleared nothing). See {@link MAX_PINNED_PROBE_ADDRESSES}.
 * Exported for `send-adapter.ts`, which runs the same guard at its own dial: two spellings of
 * "what the guard cleared" would be two things to keep in step.
 */
export function pinFrom(cleared: readonly string[] | null): readonly string[] | undefined {
  if (cleared === null || cleared.length === 0) return undefined;
  return cleared.slice(0, MAX_PINNED_PROBE_ADDRESSES);
}

/**
 * The guard, asked on behalf of a person. The two probes are the ONE seam where a host refusal is
 * read by whoever typed the host, so the gate's own words stop here (`probe-host-refusal.ts`);
 * the dial door has its own mapping and does not come through this function.
 */
async function checked(
  guard: ProbeHostGuard, host: string, port: number | undefined, transport: "imap" | "smtp",
): Promise<readonly string[] | null> {
  try {
    return await guard.check(host, port, transport);
  } catch (err) {
    throw probeHostRefusal(err, transport);
  }
}

/**
 * The LOCAL policy: dial anything. A desktop install's own mail server may be on a LAN address or
 * a non-standard port, and this process opens sockets only on the user's own machine, so there is
 * no cross-tenant network to protect. Named explicitly (never a default) so that a HOSTED
 * deployment cannot get "allow any host" by forgetting to wire the enforcing guard.
 */
export const ALLOW_ANY_PROBE_HOST: ProbeHostGuard = {
  // `null`, never `[]`: this policy resolves nothing, so it has no cleared address to pin to and
  // must say so. A pin here would also be wrong on the merits — a desktop user's mail server may
  // be a mDNS/LAN name whose address the OS resolver is the only thing that knows.
  async check() { return null; /* local install: a LAN mail server on a non-standard port is legitimate */ },
};

/**
 * The HOSTED policy: the managed decision (`clearMailDial`, the organizer asks the same one), said
 * in this package's words. A port that carries no mail is refused with the ports on offer; a private,
 * loopback, link-local, CGNAT, unresolvable or unparseable host is the gate's own refusal. The
 * resolver is REQUIRED — see the section header for why there is no `node:dns` default.
 */
export function makeProbeHostGuard(
  resolver: HostResolver,
  /** The switch THIS deployment's operator sets to permit private targets, named in the refusal. */
  opts: { privateSwitch?: string } = {},
): ProbeHostGuard {
  return {
    async check(
      host: string, port: number | undefined, transport: "imap" | "smtp",
    ): Promise<readonly string[]> {
      // The RETURN is the cleared address set, and returning it is the half that makes this a
      // whole guard rather than a check the socket is free to ignore. See {@link ProbeHostGuard}.
      try {
        return await clearMailDial(resolver, host, port, transport);
      } catch (err) {
        /* A SENTENCE COMPOSED FROM THE SET ITSELF, for the connect form, where the person can only fix
           a port if told which are on offer. It is already ours, so `probe-host-refusal.ts` passes it
           untouched; the port and the set ride as FIELDS, so the dial door says them without this text. */
        if (err instanceof MailDialRefusal && err.port !== undefined) {
          const offered = [...(err.ports ?? [])];
          throw new ServiceError(
            "validation_failed", 400,
            `Mail is not carried on port ${err.port}. Use ${offered.join(", ")}.`,
            { port: err.port, ports: offered },
          );
        }
        // The gate's refusal as this package has always said it; the switch rides on it so
        // `probe-host-refusal.ts` can name it, and nothing else moves.
        const said = ssrfRefusalAsServiceError(err);
        if (!opts.privateSwitch || !(said instanceof ServiceError)) throw said;
        throw new ServiceError(said.code, said.httpStatus, said.message, { privateSwitch: opts.privateSwitch }, said.retryable);
      }
    },
  };
}

/**
 * The active guard for a set of deps — the enforcing policy on Cloud, ALLOW_ANY otherwise.
 * Exported because the SEND path runs it too (`send-adapter.ts`): a stored host was checked once,
 * at add time, and the socket resolves the name again, so the same guard has to run at the dial.
 */
export function probeHostGuardFor(deps: ApiDeps): ProbeHostGuard {
  return deps.services?.probeHostGuard ?? ALLOW_ANY_PROBE_HOST;
}

/**
 * Try the credentials before storing them, and say which thing failed: `POST /mailboxes` used to
 * answer 201 `connected` (the column default) with zero connection attempts. Not a third
 * connector: the other dialers begin from a stored `mailboxId`. Reused below the seam:
 * `ImapAdapter`, the admission counter (a probe is a new login), the failure taxonomy; the
 * classification copies the worker's `classifyMailboxError` order, pinned by a specimen table.
 * Nothing here logs — the input carries a plaintext password and a throw can quote it.
 * `MailboxService.update` is probed; the SMTP block, the sidecar's first-run seal and the
 * worker's env bootstrap surface a bad password on their own paths.
 */

/** The verdict, structurally identical to `MailboxProbeVerdict` in `packages/services`. */
export type ImapProbeVerdict =
  | { verdict: "ok"; proven?: ProvenEndpoint; folders?: number }
  | { verdict: "store_unverified"; code: MailboxErrorCode; proven?: ProvenEndpoint }
  /**
   * `localServer`: refused by a server on this computer, dialled under the local wait. `authHint`:
   * why Google refused the sign-in, on an `auth` refusal from one of its hosts only.
   */
  | { verdict: "refuse"; code: MailboxErrorCode; tls?: ProbeTlsDetail; localServer?: true; authHint?: GoogleAuthHint };

/**
 * What the probe is asked to try — a union, because there are two kinds of credential. `pass` is
 * a password typed into the connect form; `accessToken` is the OAuth2 member, minted seconds ago
 * by the Microsoft callback's code exchange, before anything is stored. The OAuth arm carries a
 * token and not a refresh token: a probe is one dial with one login and there is no mailbox id
 * for a token provider to cache against, so the callback simply returns the token it was given.
 * It does not go through `buildImapAuth`: that is the one interpreter of a stored `meta.authType`
 * and its value is failing closed on a row it does not recognise — there is no row here. The
 * password arm still routes through the builder.
 */
export type ImapProbeCredential =
  | {
    host: string; port?: number; secure?: boolean; user: string; pass: string; accessToken?: undefined; allowInsecure?: boolean;
    /** A fingerprint the person trusted for a server on this computer — a claim this probe re-reads. */
    trustCertificate?: string;
  }
  | { host: string; port?: number; secure?: boolean; user: string; accessToken: string; pass?: undefined; allowInsecure?: undefined };

export interface ImapProbeInput {
  accountId: string;
  address: string;
  imap: ImapProbeCredential;
}

/**
 * How many probes may be in flight for one address. Two, the same number as
 * `MAX_IMAP_PER_MAILBOX` but not for the same reason: the deadline path releases its slot late
 * (see the `finally` below), and a serverless invocation killed first never releases it. At a cap
 * of one, a single hung probe would lock somebody out of adding their own mailbox until the 90 s
 * reclaim window rolled; the second slot is the retry that gets them through.
 */
export const MAX_PROBES_PER_ADDRESS = 2;

/**
 * How long the whole probe may take before it is abandoned. The connect flow is interactive —
 * somebody is watching this submit button — and a hung probe holds the invocation and shows a
 * spinner that means nothing. Twenty seconds, the outer bound rather than the only one: {@link
 * PROBE_TIMEOUTS} tightens the client's own deadlines below it so the library normally rejects
 * first with a classifiable errno. The race exists because imapflow's socket deadline does not
 * always fire (`imap-types.ts` records one stretching to eight minutes); on expiry the user is
 * told the server accepted the connection and then stopped answering — `err_timeout`'s outcome.
 */
export const PROBE_DEADLINE_MS = 20_000;

/**
 * Tighter than {@link DEFAULT_NET_TIMEOUTS}, for the one reason that distinguishes this dial from
 * every other: a person is waiting for it. 15 s to connect is right for a background sync cycle
 * and much too long to sit in front of a form that has already been submitted.
 */
export const PROBE_TIMEOUTS = { connectionMs: 10_000, greetingMs: 10_000, socketMs: 12_000 };

/**
 * The classifier, in the same order as the sync worker's `classifyMailboxError`: structural
 * evidence before the flag, because imapflow stamps `authenticationFailed = true` on every
 * failure of the LOGIN command, unconditionally — a flag read first makes every probe below it
 * unreachable and produces a confidently wrong "the mail server refused this password" about a
 * password that is fine. One place this is finer than the worker's: the worker answers `connect`
 * for both "host does not exist" and "host at its connection cap", and here they must diverge —
 * the `connect` class is split by evidence of contact, as two named sets, and an unknown atom
 * falls through to the safe answer (refuse) rather than being read as permission to store.
 */

/** RFC 5530 atoms that mean the server received our LOGIN and declined to serve it RIGHT NOW. */
const SERVER_BUSY_RESPONSE_CODES: ReadonlySet<string> = new Set(["UNAVAILABLE", "LIMIT"]);

/**
 * imapflow's own constants for "the server hung up on us". Every member implies a socket was
 * established — `ClosedAfterConnectTLS` a completed TLS handshake, `ClosedAfterConnectText` a
 * completed TCP connect, `EConnectionClosed` and `NoConnection` a connection that existed and
 * stopped; `ETHROTTLE` is a tagged reply. A mistyped host cannot produce any of them: it fails at
 * DNS or the SYN ({@link CONNECT_ERRNOS}). This set is what makes the at-cap case work: a
 * provider at its per-account cap sends `* BYE [UNAVAILABLE]` and closes, imapflow discards the
 * bracket atom, and the pending login rejects with a bare connection error carrying no response
 * code to promote.
 */
const SERVER_BUSY_CODES: ReadonlySet<string> = new Set([
  "NoConnection", "EConnectionClosed", "ClosedAfterConnectText", "ClosedAfterConnectTLS",
  "ETHROTTLE",
]);

/** OS-level dial failures: nothing answered, so nothing about this configuration is proven. */
const CONNECT_ERRNOS: ReadonlySet<string> = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH", "ENETDOWN",
  "ECONNRESET", "EPIPE", "EAI_AGAIN", "EADDRNOTAVAIL",
]);

const TIMEOUT_ERRNOS: ReadonlySet<string> = new Set([
  "ETIMEDOUT", "ESOCKETTIMEDOUT", "ERR_SOCKET_CONNECTION_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  // imapflow@1.5.0's own four.
  "CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT", "ETIMEOUT",
]);

/** The OpenSSL / Node verification constants imapflow surfaces verbatim. */
const CERT_CODES: ReadonlySet<string> = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "EPROTO",
]);

const isTlsCode = (code: string): boolean =>
  code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL_") || CERT_CODES.has(code);

interface ErrorShape {
  code?: unknown;
  message?: unknown;
  authenticationFailed?: unknown;
  serverResponseCode?: unknown;
}

const codeOf = (err: unknown): string =>
  typeof (err as ErrorShape | null)?.code === "string" ? String((err as ErrorShape).code) : "";

const responseCodeOf = (err: unknown): string =>
  typeof (err as ErrorShape | null)?.serverResponseCode === "string"
    ? String((err as ErrorShape).serverResponseCode) : "";

/** Thrown by {@link withDeadline} only. Distinct so it cannot be confused with a server's timeout. */
class ProbeDeadlineExceeded extends Error {
  constructor() { super("probe deadline exceeded"); this.name = "ProbeDeadlineExceeded"; }
}

/**
 * Turn a throw from `connect()` into a verdict. Exported for its own test: the order is the part
 * that regresses silently, and a test that can only reach it through a socket is a test written
 * once and never mutated. It is the classifier only, and that is the one way to inherit half of
 * this file: a new call site that wants to try credentials must build {@link makeImapProbe}, not
 * call this — everything that bounds a probe lives in the closure that returns ({@link
 * PROBE_DEADLINE_MS}, the tightened timeouts, the admission acquire/release pair, the
 * close-before-release ordering). Dialling by hand compiles, classifies correctly, and silently
 * has none of them.
 */
export function verdictFor(err: unknown, host?: string, login?: { user?: string; pass?: string }): ImapProbeVerdict {
  // Google's reason, closed and on its hosts only; never the server's text. No host, no hint. The
  // login only tells a refused App Password on a Workspace address apart; it is never kept.
  const auth = (): ImapProbeVerdict => {
    const authHint = host === undefined ? null : googleAuthHint(err, host, login);
    return authHint === null ? { verdict: "refuse", code: "auth" } : { verdict: "refuse", code: "auth", authHint };
  };
  // ── ABOVE THE FLAG: what the server, or the socket, NAMED. ──────────────────────────────
  const server = responseCodeOf(err);
  if (SERVER_BUSY_RESPONSE_CODES.has(server)) return { verdict: "store_unverified", code: "connect" };

  const code = codeOf(err);
  if (code) {
    if (isTlsCode(code)) return { verdict: "refuse", code: "tls" };
    if (TIMEOUT_ERRNOS.has(code)) return { verdict: "refuse", code: "timeout" };
    // The split. Contact made and declined ⇒ storable; nothing reached ⇒ unproven, so refused.
    if (SERVER_BUSY_CODES.has(code)) return { verdict: "store_unverified", code: "connect" };
    if (CONNECT_ERRNOS.has(code)) return { verdict: "refuse", code: "connect" };
  }

  // ── THE TLS LAYER ITSELF: imapflow's own flag, set on all five of its TLS failure sites ──
  // (`imap-flow.js`: STARTTLS absent, STARTTLS injection, a plain-socket death mid-upgrade, the
  // upgrade timeout, and a handshake error). Most of those also carry a `code` the block above
  // already classified; the one that carries NO code at all — "Server does not support STARTTLS"
  // — used to fall through to `unknown`, telling the user we could not tell why, about a server
  // whose problem is precisely nameable. Below the code checks so a named errno keeps its finer
  // class; above the auth flag because imapflow stamps that on every failed LOGIN regardless.
  if ((err as ErrorShape & { tlsFailed?: unknown } | null)?.tlsFailed === true) {
    return { verdict: "refuse", code: "tls" };
  }

  // ── THE FLAG: "the LOGIN command did not succeed", and nothing above it explained why. ──
  if ((err as ErrorShape | null)?.authenticationFailed === true) return auth();

  // ── BELOW THE FLAG: reachable only for a throw that carried no flag at all. ─────────────
  if (server === "AUTHENTICATIONFAILED" || server === "AUTHORIZATIONFAILED") {
    return auth();
  }
  const message = typeof (err as ErrorShape | null)?.message === "string"
    ? String((err as ErrorShape).message) : "";
  if (/\b(authentication|login|credentials|password)\b.*\b(fail|refus|reject|invalid|denied)/i.test(message)
    || /\b(invalid|incorrect)\b.*\b(credentials|password|login)\b/i.test(message)) {
    return auth();
  }

  // A throw nobody can name is NOT permission to store. The message says we could not tell,
  // which is true, rather than picking the likeliest-sounding of four sentences.
  return { verdict: "refuse", code: "unknown" };
}

/* ── THE LADDER ────────────────────────────────────────────────────────────────────────────
 *
 * What a mail client is expected to do with a bare hostname: try the standard combinations in
 * a fixed order and keep the first one that yields a valid certificate and an IMAP greeting.
 * PLAINTEXT IS NOT ON THE LADDER — a rung that would authenticate over an unencrypted socket
 * exists only behind the consent gate in {@link makeImapProbe}, and never as a fallback.
 */

export interface ProbeAttempt { port: number; secure: boolean }

/**
 * The dial order for one probe. No port → 993 implicit TLS, then 143 STARTTLS — the standard
 * ladder. Port with no mode → that port only, canonical mode first (993 speaks TLS from the first
 * byte; anything else is presumed cleartext-then-STARTTLS), then the other mode on the same port
 * — a user who typed a port is saying where the server is, not how it negotiates, and the
 * wrong-mode rung costs one greeting timeout on the failure path only. Port and mode → exactly
 * that, once: an explicit combination is respected verbatim — it is what every provider preset
 * sends.
 */
export function probeAttempts(port?: number, secure?: boolean): ProbeAttempt[] {
  if (port !== undefined) {
    if (secure !== undefined) return [{ port, secure }];
    return port === 993
      ? [{ port, secure: true }, { port, secure: false }]
      : [{ port, secure: false }, { port, secure: true }];
  }
  return [{ port: 993, secure: true }, { port: 143, secure: false }];
}

/* ── WHAT THE TLS LAYER SAID, PRECISELY ──────────────────────────────────────────────────── */

/**
 * "The server has no STARTTLS" — the ONE TLS failure that licenses the consent flow, so it is
 * matched narrowly: imapflow@1.5.0's `_failSTARTTLS` throws exactly this message with
 * `tlsFailed = true` and NO `code`; every other `tlsFailed` site attaches one.
 */
export const isStarttlsUnavailable = (err: unknown): boolean =>
  (err as { tlsFailed?: unknown } | null)?.tlsFailed === true
  && !codeOf(err)
  && /does not support STARTTLS/i.test(
    typeof (err as ErrorShape | null)?.message === "string" ? String((err as ErrorShape).message) : "",
  );

/**
 * "We spoke TLS to something that answered in plaintext." OpenSSL reports it as a version
 * mismatch, which {@link CERT_CODES} would classify as a certificate problem — but no
 * certificate was ever presented, and for the consent gate the difference is the whole
 * question: this is evidence of TLS being ABSENT on the port, not of TLS being broken.
 */
const isNotTlsListener = (err: unknown): boolean => {
  const code = codeOf(err);
  if (code === "ERR_SSL_WRONG_VERSION_NUMBER") return true;
  const message = typeof (err as ErrorShape | null)?.message === "string"
    ? String((err as ErrorShape).message) : "";
  return code === "EPROTO" && /wrong version number/i.test(message);
};

const TLS_KIND_BY_CODE: Record<string, ProbeTlsFailureKind> = {
  ERR_TLS_CERT_ALTNAME_INVALID: "hostname_mismatch",
  CERT_HAS_EXPIRED: "expired",
  CERT_NOT_YET_VALID: "not_yet_valid",
  DEPTH_ZERO_SELF_SIGNED_CERT: "self_signed",
  SELF_SIGNED_CERT_IN_CHAIN: "self_signed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "untrusted",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "untrusted",
};

interface PeerCertLike { subject?: { CN?: unknown }; subjectaltname?: unknown }

/** The names on the certificate a failed identity check attached to its error. */
function certNamesOf(err: unknown): { certHost: string | null; altNames: string[] } {
  const cert = (err as { cert?: PeerCertLike } | null)?.cert;
  const cn = typeof cert?.subject?.CN === "string" ? cert.subject.CN : null;
  const san = typeof cert?.subjectaltname === "string" ? cert.subjectaltname : "";
  const altNames = san.split(",")
    .map((s) => s.trim())
    .filter((s) => s.toUpperCase().startsWith("DNS:"))
    .map((s) => s.slice(4));
  return { certHost: cn ?? altNames[0] ?? null, altNames };
}

/**
 * Does this SAN/CN list cover `host`? RFC 6125 matching, wildcards in the LEFTMOST label only —
 * `*.example.com` covers `mail.example.com`, never `example.com` and never `a.b.example.com`.
 */
export function certCoversHost(names: readonly string[], host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!h) return false;
  for (const raw of names) {
    const n = raw.trim().toLowerCase().replace(/\.$/, "");
    if (n === h) return true;
    if (n.startsWith("*.")) {
      const dot = h.indexOf(".");
      if (dot > 0 && h.slice(dot) === n.slice(1)) return true;
    }
  }
  return false;
}

/** Classify a TLS-layer throw into the detail the refusal message is built from. */
export function tlsDetailOf(err: unknown, expectedHost: string): ProbeTlsDetail {
  if (isStarttlsUnavailable(err)) return { kind: "tls_unavailable" };
  const kind = TLS_KIND_BY_CODE[codeOf(err)];
  if (!kind) return { kind: "generic" };
  if (kind !== "hostname_mismatch") return { kind };
  const { certHost } = certNamesOf(err);
  return { kind, expectedHost, ...(certHost ? { certHost } : {}) };
}

/** A syntactically plausible DNS name — the only shape ever surfaced as a suggestion. */
const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/**
 * The canonical-host suggestion for a hostname mismatch — the vanity-CNAME shape: a vanity
 * `mail.<own-domain>` host that is a CNAME to the provider's real server, whose chain-valid
 * certificate names the provider's hosts. Not a trust decision: Node validates the chain before
 * the identity, so `ERR_TLS_CERT_ALTNAME_INVALID` — the only path here — means the certificate is
 * trusted and current, wrong only in name. The suggestion is derived from that certificate and
 * only ever shown: the user confirms it, the re-probe dials the confirmed name, and the handshake
 * verifies strictly against it. A spoofed DNS answer can steer the suggestion but never past
 * validation; silently connecting to it would be the trust change this does not make.
 */
async function suggestedHostFor(
  host: string,
  seen: { certHost: string | null; altNames: string[] },
  resolveCname: (host: string) => Promise<string | null>,
): Promise<string | null> {
  const { certHost, altNames } = seen;
  const names = altNames.length > 0 ? altNames : certHost ? [certHost] : [];
  const target = await resolveCname(host).catch(() => null);
  if (
    target && HOSTNAME_RE.test(target)
    && target.toLowerCase() !== host.trim().toLowerCase()
    && certCoversHost(names, target)
  ) return target;
  if (
    certHost && !certHost.includes("*") && HOSTNAME_RE.test(certHost)
    && certHost.toLowerCase() !== host.trim().toLowerCase()
  ) return certHost;
  return null;
}

/**
 * The default CNAME resolver — consulted ONLY on the hostname-mismatch failure path, never on
 * a working dial, so no route test and no healthy connect ever depends on DNS being reachable.
 * Absence of a CNAME and a resolver failure are the same answer: no suggestion from DNS.
 */
async function nodeResolveCname(host: string): Promise<string | null> {
  try {
    const target = (await dnsResolveCname(host))[0]?.trim().replace(/\.$/, "");
    return target ? target : null;
  } catch {
    return null;
  }
}

/**
 * WHERE A SERVER WITH NO TLS IS, for the one decision that turns on it: plaintext is offered only
 * for a host on a private network or this machine. A non-empty guard answer is the ENFORCING
 * policy's cleared set, public by construction, so it answers with no DNS; otherwise the
 * deployment's `probeScopeResolver` is asked, and a deployment without one offers nothing.
 */
type PlaintextScope = { kind: "private"; pin: readonly string[] } | { kind: "not_private" } | { kind: "unknown" };

async function plaintextScopeFor(
  deps: ApiDeps, host: string, cleared: readonly string[] | null,
): Promise<PlaintextScope> {
  if (cleared !== null && cleared.length > 0) return { kind: "not_private" };
  const resolver = deps.services?.probeScopeResolver;
  if (!resolver) return { kind: "unknown" };
  const pin = await privateNetworkPin(host, resolver).catch(() => null);
  return pin ? { kind: "private", pin: pin.slice(0, MAX_PINNED_PROBE_ADDRESSES) } : { kind: "not_private" };
}

/**
 * A certificate this process cannot verify, on a mail server on the operator's own network: the
 * operator can make THIS server trust its authority, and a deployment that says how
 * (`probeOperatorTrust`) has that named in the refusal. Everywhere else the detail is unchanged.
 */
async function withTrustHint(
  deps: ApiDeps, host: string, cleared: readonly string[] | null, tls: ProbeTlsDetail,
): Promise<ProbeTlsDetail> {
  const variable = deps.services?.probeOperatorTrust;
  if (!variable || (tls.kind !== "self_signed" && tls.kind !== "untrusted")) return tls;
  const scope = await plaintextScopeFor(deps, host, cleared);
  return scope.kind === "private" ? { ...tls, trustVariable: variable } : tls;
}

/** The `tls_unavailable` refusal, carrying whether plaintext may be offered for this host. */
function noTlsRefusal(scope: PlaintextScope, canConsent: boolean): ImapProbeVerdict {
  const plaintext = scope.kind === "private" ? (canConsent ? { plaintext: "offered" as const } : {})
    : scope.kind === "not_private" ? { plaintext: "not_private" as const } : {};
  return { verdict: "refuse", code: "tls", tls: { kind: "tls_unavailable", ...plaintext } };
}

/** The refusal when OUR OWN budget, not the mail server, is the reason nothing was tried. */
const busy = (): ServiceError => new ServiceError(
  "mailbox_busy", 429,
  "we are already opening a connection to that mailbox — wait a moment and try again",
  { retryAfter: 10 },
  true,
);

/** The refusal when this account has tried too many mail server sign-ins for now. */
const probesSpent = (retryAfter: number): ServiceError => new ServiceError(
  "rate_limited", 429, "too many connection attempts for now; try again later", { retryAfter }, true,
);

/**
 * ADMIT ONE PROBE: its budget over time first (`spend`, the hosted hosts' alone), then its slot in
 * flight. The caller derives both keys before this, so a host that cannot key them refuses with
 * nothing counted, and a refused budget takes no slot. A slot held is the caller's to release.
 */
async function admitProbe(
  deps: ApiDeps, i: { accountId: string; slot: string; login: string; max: number },
): Promise<void> {
  const admission = imapAdmission(deps);
  const wait = await admission.spend?.(deps.db, { accountId: i.accountId, target: i.login, now: deps.now() }) ?? null;
  if (wait !== null) throw probesSpent(wait);
  if (!await admission.acquire(deps.db, { mailboxId: i.slot, max: i.max, now: deps.now() })) throw busy();
}

/**
 * The admission key for an address nothing has been stored for yet. The admission counter keys on
 * a mailbox id and does not hash it — an opaque internal UUID needs no protection. At probe time
 * there is no id and the only stable identity is the account plus the address, which is an
 * identity, so the address is stored only as the deployment's keyed hash (`throttle-keys.ts`, as
 * the sign-in slots key it): a plain digest is reversed by enumeration. Trimmed and lower-cased
 * first, so the same mailbox typed with different capitalisation shares one budget — matching mail
 * 0021's `lower(address)` index; it is a connection budget, not a uniqueness rule. A key provider
 * that cannot derive the subkey throws here, before admission, so nothing is counted or dialled.
 * The counter prepends its own namespace: the stored key is `imap:mailbox:probe:<hash>:<account>`.
 */
export function probeAdmissionKey(keys: ThrottleKeys, accountId: string, address: string): string {
  return `probe:${keys.address(address.trim().toLowerCase())}:${accountId}`;
}

/**
 * Race a promise against a deadline. The loser still settles and must not crash the process:
 * `Promise.race` does not cancel the other side, so when the deadline wins, `p` rejects later — a
 * dead socket, an `ETIMEOUT` — with nobody awaiting it, which in Node is an unhandled rejection;
 * an IMAP failure arriving out of band has taken this process down before. The noop catch
 * attached before the race is what makes the abandoned attempt merely abandoned. The timer is
 * cleared on both arms — a probe finishing in 200 ms must not keep a 20 s handle alive — and
 * `unref`'d where the runtime has it.
 */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let settled = false;
  // Attached to the ORIGINAL promise, not to a derived one, and before the race: a rejection that
  // arrives after the deadline has already answered has nowhere else to go.
  p.catch(() => { /* the deadline arm owns the answer; this arrival is only being disarmed */ });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p.then((v) => { settled = true; return v; }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { if (!settled) reject(new ProbeDeadlineExceeded()); }, ms);
        (timer as unknown as { unref?: () => void }).unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** What a probe needs of an adapter — the seam the ladder tests dial through. */
export interface ProbeDialer {
  connect(): Promise<void>;
  close(): Promise<void>;
  /**
   * OPTIONAL, and optional is the point: every existing caller of {@link makeImapProbe} injects a
   * two-method double, and requiring a third would break them all to serve one new option. The
   * real `ImapAdapter` has it; a double that does not simply yields an ok verdict with no count,
   * which the copy layer already has to handle (a probe built without {@link
   * ImapProbeOptions.countFolders} never counts either).
   */
  listFolders?(): Promise<string[]>;
  /**
   * DESTROY the socket now — no LOGOUT, which would queue behind the command being abandoned.
   * Optional for the reason above, and synchronous because that is what lets the slot release
   * wait for it: the real `ImapAdapter` has it, and a double's `close()` resolves anyway.
   */
  forceClose?(): void;
}

export interface ImapProbeOptions {
  /**
   * COUNT THE FOLDERS on the rung that answers, for the TEST action's verdict.
   *
   * OFF BY DEFAULT, and deliberately: the create and claim paths have no use for the number, and a
   * LIST on those paths would spend a round trip inside the probe deadline to produce something
   * nobody reads. Only the test action — whose whole output is a sentence a person checks against
   * their own mailbox — turns it on.
   */
  countFolders?: boolean;
  maxPerAddress?: number;
  deadlineMs?: number;
  /**
   * Adapter construction, injectable so the LADDER — which config is dialled, in what order,
   * and which is never dialled at all — can be asserted without a socket. The default is the
   * real `ImapAdapter`, exactly as before.
   */
  adapterFactory?: (config: ImapConfig) => ProbeDialer;
  /**
   * One CNAME lookup, used ONLY to sharpen a hostname-mismatch refusal into a suggestion (see
   * {@link suggestedHostFor}). This is deliberately NOT the `HostResolver` the header note
   * declines to add: it runs on a path that has already failed, its answer can only add a
   * sentence, and a resolver outage degrades to the plain refusal.
   */
  resolveCname?: (host: string) => Promise<string | null>;
  /**
   * A SERVER ON THIS COMPUTER GETS THE SYNC DIAL'S WAIT: for a host `loopbackHarnessReason` admits,
   * the IMAP leg dials with these timeouts and the call's deadline is their sum, derived here and
   * never a second number. A local gateway (DavMail) holds the LOGIN while its own sign-in runs.
   * The desktop's local door passes it, nothing else does (a census pins the one caller).
   */
  localServerDial?: NetTimeouts;
  /**
   * A SERVER ON THIS COMPUTER MAY BE TRUSTED BY ITS OWN CERTIFICATE — see {@link LoopbackCertificateReader}.
   * Passed by the desktop's local door alone (a census pins the one caller); everywhere else a
   * self-signed certificate is refused as it always was.
   */
  loopbackCertificate?: LoopbackCertificateReader;
}

/**
 * READ THE ONE CERTIFICATE A MAIL SERVER ON THIS COMPUTER PRESENTS — a gateway such as Proton Mail
 * Bridge — on the rung that presented it, or `null` when it is not a single self-signed certificate
 * valid now. Its implementation is the desktop's (`host-pin-probe.ts`), the one place allowed an
 * unverified handshake; it sends no credential.
 */
export type LoopbackCertificateReader = (dial: {
  host: string; port: number; secure: boolean; protocol: "imap" | "smtp";
}) => Promise<TlsPin | null>;

/**
 * Whether a refused rung's certificate is one this door may offer to trust: self-signed, on a host
 * this computer is by spelling, and a reader to see it with. The reader's own refusal is `null`.
 */
async function ownCertificateOf(
  reader: LoopbackCertificateReader | undefined, host: string, cert: ProbeTlsDetail | null,
  attempt: ProbeAttempt | null, protocol: "imap" | "smtp",
): Promise<TlsPin | null> {
  if (!reader || cert?.kind !== "self_signed" || attempt === null || loopbackHarnessReason(host) === null) return null;
  return reader({ host, port: attempt.port, secure: attempt.secure, protocol }).catch(() => null);
}

/** The refusal that offers a server's own certificate, by its fingerprint. */
const ownCertificateRefusal = (seen: TlsPin): ImapProbeVerdict =>
  ({ verdict: "refuse", code: "tls", tls: { kind: "self_signed", certificate: { sha256: seen.sha256 } } });

/**
 * Build the add-time IMAP probe. Injected by `routes/mailboxes.ts` at the call site, the same
 * shape `routes/attachments.ts` injects `makeOpenAdapter(deps)`.
 */
export function makeImapProbe(deps: ApiDeps, opts: ImapProbeOptions = {}): (i: ImapProbeInput) => Promise<ImapProbeVerdict> {
  const countFolders = opts.countFolders === true;
  const max = opts.maxPerAddress ?? MAX_PROBES_PER_ADDRESS;
  const deadlineMs = opts.deadlineMs ?? PROBE_DEADLINE_MS;

  const makeAdapter = opts.adapterFactory ?? ((config: ImapConfig): ProbeDialer => new ImapAdapter(config));
  const resolveCname = opts.resolveCname ?? nodeResolveCname;

  const hostGuard = probeHostGuardFor(deps);

  const probeOnce = async (input: ImapProbeInput, local: NetTimeouts | null): Promise<ImapProbeVerdict> => {
    const callDeadlineMs = local ? local.connectionMs + local.greetingMs + local.socketMs : deadlineMs;
    // SSRF/port gate BEFORE admission and before any socket: on the hosted deployment this refuses
    // a host that resolves to a private/loopback/link-local address and a non-mail port, closing
    // the connect oracle and the cert-identity disclosure at the network layer. No-op on a local
    // install (see {@link ALLOW_ANY_PROBE_HOST}). It throws its own ServiceError to refuse.
    //
    // RESOLVED ONCE, HERE, FOR THE WHOLE LADDER. The permit is the cleared address set and every
    // rung below dials THAT, so the name is never resolved a second time: not between the check
    // and the first dial, and not between rung 993 and rung 143. A DNS answer that changes after
    // this line cannot move any connection this probe opens.
    const cleared = await checked(hostGuard, input.imap.host, input.imap.port, "imap");
    const pin = pinFrom(cleared);

    const keys = throttleKeysFor(deps.keyProvider);
    const key = probeAdmissionKey(keys, input.accountId, input.address);
    const login = keys.address((input.imap.user || input.address).trim().toLowerCase());

    // ADMISSION FIRST, before a socket exists, and ONCE for the whole ladder: the rungs dial
    // strictly one at a time, so a ladder holds exactly one login against the provider — the
    // property the counter caps. A counter failure REFUSES rather than admitting: an uncapped
    // dial is precisely the state the counter exists to prevent, and letting a broken counter
    // mean "go ahead" is how a control stops controlling without anything failing.
    await admitProbe(deps, { accountId: input.accountId, slot: key, login, max });

    const startedAt = Date.now();
    const budgetLeft = (): number => callDeadlineMs - (Date.now() - startedAt);

    // Two arms, one dialler. The password arm goes through the shared builder with no token
    // source: it yields `{ user, pass }` here, and an oauth2 `authType` — were one ever to arrive
    // in a request body — would THROW rather than dial with a refresh token as a password. The
    // oauth arm is a literal, already-minted access token; see {@link ImapProbeCredential} for why
    // it does not pretend to be a stored credential.
    const auth = input.imap.accessToken !== undefined
      ? { user: input.imap.user, fetchAccessToken: async (): Promise<string> => input.imap.accessToken! }
      : buildImapAuth({ user: input.imap.user }, input.imap.pass ?? "");

    /**
     * One rung: dial, then put the socket down before the next rung may start. The slot may not
     * go back while the socket may still be live: skipping the close on a deadline expiry left
     * the abandoned socket outliving the slot release — the counter said one login while the
     * provider still had two, which is how a probe ladder ends up refused for a mailbox nobody is
     * dialling. Destroying is what makes waiting affordable — `forceClose` is synchronous, so the
     * socket is down by the time the release runs. A dialer with no `forceClose` is a test
     * double, whose close resolves by construction.
     */
    const dialOnce = async (
      attempt: ProbeAttempt, allowInsecure: boolean, dialPin: readonly string[] | undefined = pin, tlsPin?: TlsPin,
    ): Promise<{ ok: true; folders?: number } | { ok: false; err: unknown; timedOut: boolean }> => {
      const adapter = makeAdapter({
        // The NAME, still — SNI and certificate validation must see what the user typed. Only
        // `pin` decides which address the socket goes to. See `ImapConfig.pin`.
        host: input.imap.host,
        port: attempt.port,
        secure: attempt.secure,
        ...(allowInsecure ? { allowInsecure: true } : {}),
        ...(dialPin ? { pin: dialPin } : {}),
        ...(tlsPin ? { tlsPin } : {}),
        auth,
        timeouts: local ?? PROBE_TIMEOUTS,
      });
      /** Every failing ending: destroy, then close, then the caller may release the slot. */
      const putDown = async (): Promise<void> => {
        try { adapter.forceClose?.(); } catch { /* the socket is going away regardless */ }
        await adapter.close().catch(() => { /* never came up, or already destroyed */ });
      };
      try {
        await withDeadline(adapter.connect(), Math.max(1, budgetLeft()));
      } catch (err) {
        await putDown();
        return { ok: false, err, timedOut: err instanceof ProbeDeadlineExceeded };
      }
      /**
       * The folder count, inside the same connection and the same deadline: a second dial to
       * count would be a second login against the provider, outside the admission slot's
       * one-login property. A LIST that throws is not a success — it falls through to the same
       * `verdictFor` ladder, so "signed in but your folders could not be read" gets a named
       * refusal rather than a green verdict with no number. A LIST that runs out of budget is
       * reported as a timeout, because that is what it is.
       */
      if (countFolders && typeof adapter.listFolders === "function") {
        try {
          const names = await withDeadline(adapter.listFolders(), Math.max(1, budgetLeft()));
          await adapter.close().catch(() => { /* the count is in hand; a noisy logout is not */ });
          return { ok: true, folders: names.length };
        } catch (err) {
          await putDown();
          return { ok: false, err, timedOut: err instanceof ProbeDeadlineExceeded };
        }
      }
      await adapter.close().catch(() => { /* the greeting was the evidence; a noisy logout is not */ });
      return { ok: true };
    };

    try {
      const attempts = probeAttempts(input.imap.port, input.imap.secure);

      // What the walk learns, for the one refusal reported at the end. The FIRST certificate
      // failure wins — on the standard ladder that is 993, the rung a provider presenting a
      // certificate at all presents it on first.
      let certDetail: ProbeTlsDetail | null = null;
      let certErr: unknown;
      /** The rung that presented that certificate. */
      let certAttempt: ProbeAttempt | null = null;
      let starttlsAbsent = false;
      let sawTimeout = false;
      let fallback: ImapProbeVerdict | null = null;

      for (const attempt of attempts) {
        if (budgetLeft() < 250) { sawTimeout = true; break; }
        const r = await dialOnce(attempt, false);
        if (r.ok) {
          return {
            verdict: "ok",
            proven: { host: input.imap.host, port: attempt.port, secure: attempt.secure },
            // Spread, never `folders: r.folders` — the key must be genuinely ABSENT when nobody
            // counted, because absent and `0` are different answers and the copy tells them apart.
            ...(r.folders === undefined ? {} : { folders: r.folders }),
          };
        }
        if (r.timedOut) { sawTimeout = true; continue; }

        if (isStarttlsUnavailable(r.err)) { starttlsAbsent = true; continue; }

        const v = verdictFor(r.err, input.imap.host, { user: input.imap.user, pass: input.imap.pass });
        // Contact was made and the server declined to serve RIGHT NOW — positive evidence for
        // exactly this combination, so it is the one stored. No later rung could learn more.
        if (v.verdict === "store_unverified") {
          return { ...v, proven: { host: input.imap.host, port: attempt.port, secure: attempt.secure } };
        }
        // The LOGIN was reached and refused: host, port and TLS mode are all PROVEN, only the
        // password is wrong. Walking on would retry a bad password against the same account,
        // which helps nobody and hurries providers toward a lockout.
        if (v.verdict === "refuse" && v.code === "auth") return v;

        if (v.verdict === "refuse" && v.code === "tls") {
          if (isNotTlsListener(r.err)) {
            // TLS spoken to a plaintext talker: evidence about the PORT, not about a
            // certificate. It neither blocks the consent gate nor beats the generic fallback.
            fallback = fallback ?? v;
          } else if (!certDetail) {
            certDetail = tlsDetailOf(r.err, input.imap.host);
            certErr = r.err;
            certAttempt = attempt;
          }
          continue;
        }
        if (v.verdict === "refuse" && v.code === "timeout") { sawTimeout = true; continue; }
        fallback = fallback ?? v;
      }

      /* A SERVER ON THIS COMPUTER WITH ITS OWN CERTIFICATE (a gateway such as Proton Mail Bridge),
         on the door that may trust one: its certificate is offered by its fingerprint, and a press
         that claims exactly that certificate is dialled pinned to it, on the rung that presented it. */
      const own = await ownCertificateOf(opts.loopbackCertificate, input.imap.host, certDetail, certAttempt, "imap");
      if (own !== null && certAttempt !== null) {
        const claimed = input.imap.pass !== undefined ? fingerprint256Of(input.imap.trustCertificate) : null;
        if (claimed === own.sha256 && budgetLeft() >= 250) {
          const r = await dialOnce(certAttempt, false, pin, own);
          const proven = { host: input.imap.host, port: certAttempt.port, secure: certAttempt.secure, tlsPin: own };
          if (r.ok) return { verdict: "ok", proven, ...(r.folders === undefined ? {} : { folders: r.folders }) };
          if (r.timedOut) return { verdict: "refuse", code: "timeout" };
          const v = verdictFor(r.err, input.imap.host, { user: input.imap.user, pass: input.imap.pass });
          if (v.verdict === "store_unverified") return { ...v, proven };
          // A certificate that changed since it was read is offered again, below; any other answer is the server's.
          if (!(v.verdict === "refuse" && v.code === "tls")) return v;
        }
        return ownCertificateRefusal(own);
      }

      /**
       * The consent gate — plaintext, never automatic, never on a server that has TLS. Dialled
       * only when all of the following held in this call, never on the client's word: the caller
       * carried the explicit consent flag and a password (an OAuth mailbox is refused this path
       * by type); a rung reached an IMAP greeting and the server named no STARTTLS; no rung
       * presented a certificate, valid or not (a certificate problem is not a downgrade path);
       * and the host resolves to a private network or this machine, whose addresses the dial is
       * pinned to. A public host is refused with the reason named.
       */
      const scope = starttlsAbsent && !certDetail
        ? await plaintextScopeFor(deps, input.imap.host, cleared) : null;
      if (
        scope?.kind === "private"
        && input.imap.allowInsecure === true && input.imap.pass !== undefined
        && budgetLeft() >= 250
      ) {
        const port = input.imap.port ?? 143;
        const r = await dialOnce({ port, secure: false }, true, scope.pin);
        if (r.ok) {
          return {
            verdict: "ok",
            proven: { host: input.imap.host, port, secure: false, insecure: true },
            ...(r.folders === undefined ? {} : { folders: r.folders }),
          };
        }
        if (!r.timedOut) {
          const v = verdictFor(r.err, input.imap.host, { user: input.imap.user, pass: input.imap.pass });
          if (v.verdict === "store_unverified") {
            return { ...v, proven: { host: input.imap.host, port, secure: false, insecure: true } };
          }
          return v;
        }
        sawTimeout = true;
      }

      // The one refusal, ranked by how much the walk actually learned: a certificate examined
      // beats "no TLS anywhere", beats "our clock expired", beats "nothing answered".
      if (certDetail) {
        const suggested = certDetail.kind === "hostname_mismatch"
          ? await suggestedHostFor(input.imap.host, certNamesOf(certErr), resolveCname)
          : null;
        return {
          verdict: "refuse", code: "tls",
          tls: await withTrustHint(deps, input.imap.host, cleared,
            suggested ? { ...certDetail, suggestedHost: suggested } : certDetail),
        };
      }
      if (starttlsAbsent) return noTlsRefusal(scope ?? { kind: "unknown" }, input.imap.pass !== undefined);
      // A deadline is OUR clock expiring, not a code the server sent — classified here rather
      // than fed to `verdictFor`, which would answer `unknown` and blame itself for a provider
      // that went quiet. The user-facing outcome is `err_timeout`'s and it is accurate.
      if (sawTimeout) return { verdict: "refuse", code: "timeout" };
      return fallback ?? { verdict: "refuse", code: "connect" };
    } finally {
      // Give the slot back exactly once, after the last rung's socket is down — every ending in
      // `dialOnce` now waits for that. Best-effort by necessity, never silent: a lost release
      // leaves the counter one high until the 90 s stale window reclaims it, which is the
      // bounded direction. The THROWN VALUE goes over, not its text: the logger reduces it to
      // `errorClass` + `errorCode`, so a database error's prose never reaches the line, and the
      // class and code that say WHICH failure it was survive — `String(err)` blanked both and
      // fed the message to `errorText` instead. Not only a database error: `imapAdmission` is
      // inside the try and throws `ServiceError` when the host wired no port.
      try {
        await imapAdmission(deps).release(deps.db, key, deps.now());
      } catch (err) {
        deps.logger?.warn?.("imap_probe_slot_release_failed", { err });
      }
    }
  };

  /* THE ENGINE'S OWN READING: a refusal this call dialled under the local wait says so, and only
     that one — a door without the option, or a remote host, answers exactly as before. */
  return async (input: ImapProbeInput): Promise<ImapProbeVerdict> => {
    /* The wait for THIS call, decided once from the typed host. */
    const local = opts.localServerDial && loopbackHarnessReason(input.imap.host) !== null
      ? opts.localServerDial : null;
    const verdict = await probeOnce(input, local);
    return local !== null && verdict.verdict === "refuse" ? { ...verdict, localServer: true } : verdict;
  };
}

/**
 * The SMTP probe — the other transport, same discipline: try it before storing it, say which
 * thing failed, never log a body or a throw; same ladder idea, and the same consent arm as the
 * IMAP walk, earned for THIS submission server on its own (an IMAP consent licenses nothing here).
 * The classifier reads sentences where the IMAP one reads codes, and that is nodemailer's doing:
 * `smtp-connection` wraps every TLS-layer failure in a fresh Error, so the OpenSSL code and the
 * `cert` object are gone and only the message text survives. Pinned to nodemailer@8.0.11; the
 * specimen table in the tests is what notices a version moving it.
 */

const smtpMessageOf = (err: unknown): string =>
  typeof (err as ErrorShape | null)?.message === "string" ? String((err as ErrorShape).message) : "";

/** SMTP replies that mean "the credentials were parsed and refused" (RFC 4954). */
const SMTP_AUTH_RESPONSE_CODES: ReadonlySet<number> = new Set([534, 535]);

/**
 * The certificate names an SMTP failure carried. MEASURED LIVE against the same vanity-CNAME
 * mailbox the suggestion above was written for:
 * on both the 465 handshake and the 587 upgrade, nodemailer routes the identity failure
 * through `_onSocketError` → `_formatError('ESOCKET')`, which OVERWRITES `err.code` but
 * PRESERVES the original message, `cert`, `reason` and `host`. So the cert object is first
 * choice, and Node's own sentence ("… is not in the cert's altnames: DNS:a, DNS:b") is the
 * fallback for any path that really does re-wrap into a fresh Error.
 */
export function smtpCertNamesOf(err: unknown): { certHost: string | null; altNames: string[] } {
  const { certHost, altNames } = certNamesOf(err);
  if (certHost || altNames.length > 0) return { certHost, altNames };
  const parsed = [...smtpMessageOf(err).matchAll(/DNS:([A-Za-z0-9.*-]+)/g)]
    .map((m) => m[1]!)
    .filter((n) => n.length > 0);
  return { certHost: parsed[0] ?? null, altNames: parsed };
}

/**
 * The TLS-layer classification of an SMTP dial failure, or null when TLS was not the layer.
 * Sentences first, code classes second — the reverse of the IMAP classifier — because
 * nodemailer's `_formatError` stamps its own transport code (`ESOCKET`/`ECONNECTION`/`ETLS`) over
 * whatever OpenSSL said, so the code alone reads "socket problem" about a certificate refusal: a
 * hostname mismatch arrives as `code: "ESOCKET"` with Node's full identity sentence intact, and a
 * code-gated version answered `connect` — a true sentence about the wrong thing.
 */
export function smtpTlsDetailOf(err: unknown, expectedHost: string): ProbeTlsDetail | null {
  const message = smtpMessageOf(err);
  const code = codeOf(err);
  // requireTLS sent STARTTLS even unadvertised and the server answered non-2xx: no upgrade to
  // be had. The one SMTP shape that maps to "this server offers no encryption".
  if (/upgrading connection with STARTTLS/i.test(message)) return { kind: "tls_unavailable" };
  // The phone's TLS shim says it in the platform's words, so it stamps the refusal itself.
  const shim = err as { certificateRefused?: unknown; certificateKind?: unknown } | null;
  if (shim?.certificateRefused === true) {
    const kind = shim.certificateKind;
    return kind === "untrusted" || kind === "expired" || kind === "not_yet_valid" || kind === "hostname_mismatch"
      ? { kind } : { kind: "generic" };
  }
  if (/does not match certificate'?s altnames/i.test(message)) {
    const { certHost } = smtpCertNamesOf(err);
    return { kind: "hostname_mismatch", expectedHost, ...(certHost ? { certHost } : {}) };
  }
  if (/certificate has expired/i.test(message)) return { kind: "expired" };
  if (/not yet valid/i.test(message)) return { kind: "not_yet_valid" };
  if (/self[- ]signed certificate/i.test(message)) return { kind: "self_signed" };
  if (/unable to (verify the first certificate|get local issuer certificate)/i.test(message)) {
    return { kind: "untrusted" };
  }
  if (code === "ETLS" || isTlsCode(code) || /initiating TLS/i.test(message)) return { kind: "generic" };
  return null;
}

/** TLS spoken to a plaintext listener (a 465 rung on a no-TLS server): no certificate was ever shown. */
const smtpNotTlsListener = (err: unknown): boolean => /wrong version number/i.test(smtpMessageOf(err));

/**
 * The submission ladder. 465 (implicit TLS) before 587 (STARTTLS) when no port is named —
 * RFC 8314 §3.3's preference — and mode negotiation on a named port, exactly as
 * {@link probeAttempts} does for IMAP.
 */
export function smtpProbeAttempts(port?: number, secure?: boolean): ProbeAttempt[] {
  if (port !== undefined) {
    if (secure !== undefined) return [{ port, secure }];
    return port === 465
      ? [{ port, secure: true }, { port, secure: false }]
      : [{ port, secure: false }, { port, secure: true }];
  }
  return [{ port: 465, secure: true }, { port: 587, secure: false }];
}

/** The non-TLS classification of an SMTP dial failure. Order mirrors {@link verdictFor}. */
export function smtpVerdictFor(err: unknown): ImapProbeVerdict {
  const code = codeOf(err);
  if (code) {
    if (TIMEOUT_ERRNOS.has(code)) return { verdict: "refuse", code: "timeout" };
    if (CONNECT_ERRNOS.has(code) || code === "ECONNECTION" || code === "ESOCKET" || code === "EDNS") {
      return { verdict: "refuse", code: "connect" };
    }
    if (code === "EAUTH") return { verdict: "refuse", code: "auth" };
  }
  const rc = (err as { responseCode?: unknown } | null)?.responseCode;
  if (typeof rc === "number") {
    if (SMTP_AUTH_RESPONSE_CODES.has(rc)) return { verdict: "refuse", code: "auth" };
    // 421: the server was reached, said it is shutting the door right now, and proved the
    // combination in the process — the SMTP twin of the IMAP `UNAVAILABLE` case.
    if (rc === 421) return { verdict: "store_unverified", code: "connect" };
  }
  return { verdict: "refuse", code: "unknown" };
}

/** Same keyspace prefix and keyed hash as the IMAP probe's, own namespace — the two budgets are independent. */
export function smtpProbeAdmissionKey(keys: ThrottleKeys, accountId: string, address: string): string {
  return `probe:smtp:${keys.address(address.trim().toLowerCase())}:${accountId}`;
}

export interface SmtpProbeOptions {
  maxPerAddress?: number;
  deadlineMs?: number;
  /**
   * The dial, injectable for the ladder tests. Default: {@link verifySmtpLogin} on the floor.
   *
   * It resolves to what the login PROVED — today the server's advertised `SIZE` — and a double
   * that resolves `undefined` is treated as "nothing was learned", so every pre-SIZE test double
   * keeps meaning exactly what it meant.
   */
  dial?: (
    smtp: {
      host: string; port: number; secure: boolean; auth: { user: string; pass: string };
      /** The cleared addresses this dial may connect to, when the deployment's guard cleared any
       * — see {@link ProbeHostGuard}. Optional so every existing double keeps compiling and keeps
       * meaning what it meant; a double that ignores it simply asserts less than the real dial. */
      pin?: readonly string[];
      /** Set on the consent dial only, with `pin` the private addresses the host resolved to. */
      allowInsecure?: boolean;
      /** Set on the pinned dial of a server on this computer only — see {@link LoopbackCertificateReader}. */
      tlsPin?: TlsPin;
    },
  ) => Promise<SmtpLoginProof | void>;
  resolveCname?: (host: string) => Promise<string | null>;
  /** As on {@link ImapProbeOptions.loopbackCertificate}, for the submission server. */
  loopbackCertificate?: LoopbackCertificateReader;
}

/** Build the add-time SMTP probe. Injected by `routes/mailboxes.ts` beside {@link makeImapProbe}. */
export function makeSmtpProbe(deps: ApiDeps, opts: SmtpProbeOptions = {}): SmtpProbe {
  const max = opts.maxPerAddress ?? MAX_PROBES_PER_ADDRESS;
  const deadlineMs = opts.deadlineMs ?? PROBE_DEADLINE_MS;
  const dial: NonNullable<SmtpProbeOptions["dial"]> = opts.dial
    ?? deps.services?.smtpVerify
    ?? ((smtp): Promise<SmtpLoginProof> => verifySmtpLogin(smtp, PROBE_TIMEOUTS));
  const resolveCname = opts.resolveCname ?? nodeResolveCname;
  const hostGuard = probeHostGuardFor(deps);

  return async (input: SmtpProbeInput): Promise<ImapProbeVerdict> => {
    // SSRF/port gate, same as the IMAP probe — refused hosts and non-mail ports never reach a dial,
    // and the permit is the pin every rung of the submission ladder dials. The submission host is
    // its own name and gets its own check, so its pin is separate from the IMAP leg's.
    const cleared = await checked(hostGuard, input.smtp.host, input.smtp.port, "smtp");
    const pin = pinFrom(cleared);

    const keys = throttleKeysFor(deps.keyProvider);
    const key = smtpProbeAdmissionKey(keys, input.accountId, input.address);
    const login = keys.address((input.smtp.user || input.address).trim().toLowerCase());
    await admitProbe(deps, { accountId: input.accountId, slot: key, login, max });

    const startedAt = Date.now();
    const budgetLeft = (): number => deadlineMs - (Date.now() - startedAt);

    try {
      const attempts = smtpProbeAttempts(input.smtp.port, input.smtp.secure);
      let certDetail: ProbeTlsDetail | null = null;
      let certErr: unknown;
      let certAttempt: ProbeAttempt | null = null;
      let starttlsAbsent = false;
      let sawTimeout = false;
      let fallback: ImapProbeVerdict | null = null;

      for (const attempt of attempts) {
        if (budgetLeft() < 250) { sawTimeout = true; break; }
        let failure: { err: unknown } | null = null;
        let proof: SmtpLoginProof | void = undefined;
        try {
          proof = await withDeadline(dial({
            // The NAME, for SNI and the certificate check; `pin` alone decides the address.
            host: input.smtp.host, port: attempt.port, secure: attempt.secure,
            auth: { user: input.smtp.user, pass: input.smtp.pass },
            ...(pin ? { pin } : {}),
          }), Math.max(1, budgetLeft()));
        } catch (err) {
          // Held: the dial's failure is this attempt's verdict, classified below.
          failure = { err };
        }
        if (!failure) {
          return {
            verdict: "ok",
            proven: {
              host: input.smtp.host, port: attempt.port, secure: attempt.secure,
              // `?? null` and never `?? undefined`: a dial that resolved without a number said
              // "this server announced no ceiling", which is a fact worth storing as such. A test
              // double resolving `void` lands in the same place, which is what makes it inert.
              maxMessageBytes: proof?.maxMessageBytes ?? null,
            },
          };
        }
        if (failure.err instanceof ProbeDeadlineExceeded) { sawTimeout = true; continue; }

        // A 465 rung speaking plaintext is evidence about the PORT: it neither blocks the consent
        // gate nor beats the generic fallback, as on the IMAP walk.
        if (smtpNotTlsListener(failure.err)) { fallback = fallback ?? { verdict: "refuse", code: "connect" }; continue; }
        const tls = smtpTlsDetailOf(failure.err, input.smtp.host);
        if (tls) {
          if (tls.kind === "tls_unavailable") { starttlsAbsent = true; continue; }
          if (!certDetail) { certDetail = tls; certErr = failure.err; certAttempt = attempt; }
          continue;
        }
        const v = smtpVerdictFor(failure.err);
        if (v.verdict === "store_unverified") {
          return { ...v, proven: { host: input.smtp.host, port: attempt.port, secure: attempt.secure } };
        }
        if (v.verdict === "refuse" && v.code === "auth") return v;
        if (v.verdict === "refuse" && v.code === "timeout") { sawTimeout = true; continue; }
        fallback = fallback ?? v;
      }

      // The IMAP walk's own-certificate arm, for the submission server on this computer.
      const own = await ownCertificateOf(opts.loopbackCertificate, input.smtp.host, certDetail, certAttempt, "smtp");
      if (own !== null && certAttempt !== null) {
        if (fingerprint256Of(input.smtp.trustCertificate) === own.sha256 && budgetLeft() >= 250) {
          const proven = { host: input.smtp.host, port: certAttempt.port, secure: certAttempt.secure, tlsPin: own };
          try {
            const proof = await withDeadline(dial({
              host: input.smtp.host, port: certAttempt.port, secure: certAttempt.secure,
              auth: { user: input.smtp.user, pass: input.smtp.pass }, ...(pin ? { pin } : {}), tlsPin: own,
            }), Math.max(1, budgetLeft()));
            return { verdict: "ok", proven: { ...proven, maxMessageBytes: proof?.maxMessageBytes ?? null } };
          } catch (err) {
            if (err instanceof ProbeDeadlineExceeded) return { verdict: "refuse", code: "timeout" };
            if (!smtpTlsDetailOf(err, input.smtp.host)) {
              const v = smtpVerdictFor(err);
              return v.verdict === "store_unverified" ? { ...v, proven } : v;
            }
          }
        }
        return ownCertificateRefusal(own);
      }

      /* THE CONSENT GATE, the IMAP walk's rule verbatim: no STARTTLS on any rung, no certificate
         shown, the explicit flag in this call, and a host on a private network or this machine,
         pinned. Proven with `insecure`, which becomes the smtp row's own `meta.insecureConsent`. */
      const scope = starttlsAbsent && !certDetail
        ? await plaintextScopeFor(deps, input.smtp.host, cleared) : null;
      if (scope?.kind === "private" && input.smtp.allowInsecure === true && budgetLeft() >= 250) {
        const port = input.smtp.port ?? 587;
        try {
          const proof = await withDeadline(dial({
            host: input.smtp.host, port, secure: false,
            auth: { user: input.smtp.user, pass: input.smtp.pass },
            pin: scope.pin, allowInsecure: true,
          }), Math.max(1, budgetLeft()));
          return {
            verdict: "ok",
            proven: {
              host: input.smtp.host, port, secure: false, insecure: true,
              maxMessageBytes: proof?.maxMessageBytes ?? null,
            },
          };
        } catch (err) {
          if (err instanceof ProbeDeadlineExceeded) return { verdict: "refuse", code: "timeout" };
          const tls = smtpTlsDetailOf(err, input.smtp.host);
          if (tls) return { verdict: "refuse", code: "tls", tls };
          const v = smtpVerdictFor(err);
          if (v.verdict === "store_unverified") {
            return { ...v, proven: { host: input.smtp.host, port, secure: false, insecure: true } };
          }
          return v;
        }
      }

      // Same ranking as the IMAP walk: a certificate examined beats "no TLS", beats the clock,
      // beats "nothing answered".
      if (certDetail) {
        const suggested = certDetail.kind === "hostname_mismatch"
          ? await suggestedHostFor(input.smtp.host, smtpCertNamesOf(certErr), resolveCname)
          : null;
        return {
          verdict: "refuse", code: "tls",
          tls: await withTrustHint(deps, input.smtp.host, cleared,
            suggested ? { ...certDetail, suggestedHost: suggested } : certDetail),
        };
      }
      if (starttlsAbsent) return noTlsRefusal(scope ?? { kind: "unknown" }, true);
      if (sawTimeout) return { verdict: "refuse", code: "timeout" };
      return fallback ?? { verdict: "refuse", code: "connect" };
    } finally {
      try {
        await imapAdmission(deps).release(deps.db, key, deps.now());
      } catch (err) {
        deps.logger?.warn?.("smtp_probe_slot_release_failed", { err });
      }
    }
  };
}
