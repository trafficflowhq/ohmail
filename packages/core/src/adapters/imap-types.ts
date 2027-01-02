import type { ImapHistoryStore } from "./imap-history.js";
// `../mail.js`, not `../index.js`: this module needs the mail vocabulary, and the default barrel
// re-exports the model half beside it — so naming it here would put the classifier and the drafter
// into the import graph of every artifact that opens a mailbox.
import type { Change, LegacyIdentityColumns, MimeStructure, NativeLocator } from "../mail.js";
// The runtime imports of this module both come from `types.js`, a module with no imports of its
// own — see the note on the TLS floor below for why that restriction exists and what it is about
// (`imapflow` / `nodemailer` / `node:net`, none of which `types.js` touches).
// `RESERVED_FOLDER_LEAF` is the passive belt's SOURCE since the stage-2 folder verbs: the
// user-facing name validator (`folderNameError`) must refuse exactly what this belt hides, and
// two copies of one regex drift. The import points this way because `types.js` stays import-free.
import { DESTINATIONS as DESTINATIONS_VALUE, RESERVED_FOLDER_LEAF, isSentFolderOf } from "../types.js";

/**
 * The two model types this module's own interfaces are written in, handed on:
 * `MailboxAdapter.move`, `moveMany`, `setFlags`, `fetchPart`, `MoveManyResult` and
 * `SendResult.sentLocator` name {@link NativeLocator}; {@link ChangeBatch} and {@link
 * TargetedFetch} are arrays of {@link Change}. Without the re-export a consumer of
 * `MailboxAdapter` had no name for the argument it must pass (TS2459). `export type { … } from`
 * creates no local binding, so it does not shadow the `import type` above, which the rest of this
 * file still reads.
 */
export type { Change, NativeLocator } from "../mail.js";

/**
 * Canonical folders the worker watches. INBOX = Imbox. These are the six `Destination` strings
 * and nothing else: the set `ensureFolders()` creates, the set a reconcile may move a message
 * into, the set every list view filters on. Frozen — changing it is an IMAP data migration in the
 * customer's own mailbox: the News entry did exactly that in 0.22 (`ohmail/Reads` before it), so
 * the adapter resolves it through `pileFolder` and the organizer renames on its next pass.
 * The Sent folder is watched too and deliberately NOT here: its path is
 * server-specific and discovered at login (`ImapAdapter.findSentForScan`), we never create it or
 * move anything into or out of it, and it matches no view filter. See `ImapAdapter.changesSince`.
 */
export const WATCHED_FOLDERS = [
  "INBOX",
  "ohmail/Screener",
  "ohmail/News",
  "ohmail/Receipts",
  "ohmail/Screened",
  "ohmail/Quarantine",
] as const;

/**
 * `ohmail/*` folders that ensureFolders() creates at attach (INBOX always exists), and that the
 * filing pass makes again (`ensureOwnFolder`) when a filing finds one gone.
 */
export const OHMAIL_FOLDERS = WATCHED_FOLDERS.filter((f) => f !== "INBOX");

/**
 * The ORGANIZE predicate lives in the model (`types.ts#isOrganizedFolder`), not here, and is
 * re-exported so a caller already importing this module does not need two imports.
 *
 * Its docblock says why. In short: several callers that need it must not pull `imapflow` into their
 * import graph, and this module's entry point does.
 */
export { isOrganizedFolder, DESTINATIONS } from "../types.js";

/**
 * `WATCHED_FOLDERS` and `DESTINATIONS` hold the same six strings, and this asserts it at module load
 * — the {@link META_FOLDER_IS_UNWATCHED} idiom.
 *
 * They are two literals rather than one derivation on purpose: the web client's
 * folder-showcase guard parses the `export const WATCHED_FOLDERS = [ … ] as const` literal out of
 * this file's SOURCE to diff the marketing showcase against it, so replacing the literal with an
 * expression makes that guard stop guarding while staying green. The duplication is therefore
 * deliberate and this line is what keeps it honest.
 */
export const WATCHED_FOLDERS_ARE_THE_DESTINATIONS: boolean =
  WATCHED_FOLDERS.length === DESTINATIONS_VALUE.length
  && WATCHED_FOLDERS.every((f, i) => f === DESTINATIONS_VALUE[i]);

/**
 * Passive presence — the customer's own folders, read and never reorganized: enumerated,
 * ingested, searchable, threaded. Held three ways: {@link isOrganizedFolder} answers false,
 * `pipeline.ts#planChange` returns early for a passive arrival, and the row is `last_set_by =
 * 'external'` while moving passes require `'us'`. `\Trash`/`\Drafts` are never read as passive
 * folders. The provider's `\Junk` folder is read by normal sync and mirrored into Spam. Four user-commanded writes only: a spam verdict to native
 * `\Junk`, a not-junk rescue back to INBOX, a delete to native `\Trash` (never an expunge), and the
 * person's own rule bringing a confirmed sender's new letter out of `\Junk`, once (`junk-allowed.ts`);
 * destinations discovered, never created (`no_junk_folder`/`no_trash_folder`). `\All`/`\Flagged`
 * are virtual; `\Sent` is watched as its own folder; the `ohmail` namespace is excluded whole.
 */
export const PASSIVE_EXCLUDED_SPECIAL_USE: ReadonlySet<string> = new Set([
  "\\inbox", "\\sent", "\\drafts", "\\junk", "\\trash", "\\all", "\\flagged", "\\important",
]);

/**
 * Leaf names that mean one of the excluded classes on a server that names no SPECIAL-USE for them.
 *
 * This is a BELT, not the primary rule, and it earns its place on measured data rather than on
 * caution: a live dovecot deployment reports `INBOX.Trash` carrying the `\Trash` flag and, beside
 * it, `INBOX.Deleted Messages` and `INBOX.Junk` with **no special-use at all** — two former
 * specials a migration left behind, one of them still full. imapflow's own localized name table
 * missed both. The cost of the belt is a customer folder deliberately named `Junk` staying
 * invisible; the cost of not having it is ingesting a stranger's spam into somebody's search.
 */
export const PASSIVE_EXCLUDED_LEAF = RESERVED_FOLDER_LEAF;

/**
 * Sent-shaped canonical paths — top level or under the INBOX prefix. Re-exported from
 * `../types.js`, now the value's home, because a third reader is a browser bundle: the client
 * mirrors ask whether a row is the account's own sent mail and cannot reach this module. The
 * other two readers keep their stakes: the folders inventory (`packages/services/src/folders.ts`)
 * excludes these from the user-folder class, and the folder delete's stale-residue cleanup must
 * never take a Sent-folder instance row — Sent is scanned by UID watermark, so a deleted stale
 * Sent row is the last evidence its copy exists.
 */
export { SENT_SHAPED_CANONICAL } from "../types.js";

/**
 * Leaf names that mean the provider's Junk folder on a server naming no SPECIAL-USE — the
 * write-side belt for the three user-commanded writes. Split from {@link PASSIVE_EXCLUDED_LEAF}
 * rather than derived because the two belts fail in opposite directions: the passive belt errs
 * toward not reading (a false positive hides a customer folder), this one errs toward not writing
 * — no `bin`, no `deleted`, nothing that could be a customer's own archive. A miss costs nothing
 * destructive: the verdict falls back to `ohmail/Quarantine` under the closed code.
 */
export const JUNK_BY_NAME = /^(junk[ -]?(?:e-?mail)?|spam|bulk[ -]?mail|unerw(?:ü|ue)nscht)$/i;

/**
 * {@link JUNK_BY_NAME}'s pair for the provider's Trash. Narrower than the passive belt's trash
 * class for the same reason — `bin` alone is admitted only in its compound forms, because a
 * customer folder literally named `Bin` is plausible and a delete filed into it is a write into
 * somebody's own filing. A miss refuses the delete (closed code `no_trash_folder`); it never
 * expunges.
 */
export const TRASH_BY_NAME =
  /^(trash|recycle[ -]?bin|deleted[ -](?:items|messages)|gel(?:ö|oe)schte[ -](?:objekte|elemente|nachrichten)|papierkorb)$/i;

/**
 * The two write-side special folders one mailbox resolved, canonical paths or null.
 *
 * `null` is a fact, not an error: the mailbox genuinely has no such folder and the caller takes
 * the documented fallback (Quarantine for a spam verdict, refusal for a delete). Discovery NEVER
 * creates a folder — the Sent path's create-as-last-resort exists because a send has nowhere
 * else to put the copy; a verdict and a delete both have an honest fallback, so creating a
 * directory in somebody's mailbox is a write we have no reason to make.
 */
export interface SpecialFolders {
  junk: string | null;
  trash: string | null;
}

/** The `ohmail` namespace, in canonical (`/`-delimited) form, at any depth. */
const OHMAIL_SEGMENT = /(?:^|\/)ohmail(?:\/|$)/i;

/** Is this canonical path in ohmail's own tree (`ohmail/…`, at the root or under a personal namespace)? */
export const inOhmailNamespace = (path: string): boolean => OHMAIL_SEGMENT.test(path);

/** One folder as the server described it, reduced to what the passive decision reads. */
export interface ListedFolder {
  /** CANONICAL path — `/`-delimited, `ImapAdapter.toCanonical` applied. */
  path: string;
  /** The server's own SPECIAL-USE flag (`"\\Sent"`, …), or null/undefined when it gave none. */
  specialUse?: string | null;
  /** The LIST flags, lowercased or not — membership is tested case-insensitively. */
  flags?: ReadonlySet<string>;
  /** The role its NAME took on a server that flagged none (`folder-roles.ts`), as `\\sent`… */
  nameRole?: string | null;
}

/**
 * Why a `mailbox_folders` row is NOT one of the user's own folders, or `null` when it IS: the
 * Imbox, the organized six, the `ohmail` namespace and the mailbox's Sent folder (Sent-shaped, or
 * `recordedSent`, `mailboxes.sent_folder`). The services' folder reads and the worker's folder
 * `create` both ask this one rule.
 */
export function userFolderExclusion(path: string, recordedSent: string | null): string | null {
  if (path.toUpperCase() === "INBOX") return "it is the Imbox";
  if ((DESTINATIONS_VALUE as readonly string[]).includes(path)) {
    return "it is one of the folders ohmail organizes";
  }
  if (OHMAIL_SEGMENT.test(path)) return "it is inside the ohmail namespace";
  if (isSentFolderOf(path, recordedSent)) return "it is the mailbox's Sent folder";
  return null;
}

/**
 * Why this folder is NOT read as passive presence, or `null` when it IS — the
 * {@link loopbackHarnessReason} shape, for the same reason: an operator looking at a folder that
 * did not get ingested needs the sentence, not a boolean.
 *
 * `sentFolder` is the path the adapter resolved for THIS mailbox, which is the only way to exclude
 * a Sent folder on a server that advertises no SPECIAL-USE (`INBOX/Sent`, matched by name).
 */
export function passiveFolderExclusion(
  folder: ListedFolder, sentFolder: string | null,
): string | null {
  const path = folder.path;
  const flags = new Set([...(folder.flags ?? [])].map((f) => String(f).toLowerCase()));
  if (flags.has("\\noselect") || flags.has("\\nonexistent")) {
    return "the server reports it as not selectable";
  }
  if (path.toUpperCase() === "INBOX") return "it is the Imbox and is watched already";
  if (OHMAIL_SEGMENT.test(path)) return "it is inside the ohmail namespace";
  if ((DESTINATIONS_VALUE as readonly string[]).includes(path)) {
    return "it is one of the folders ohmail organizes";
  }
  if (sentFolder !== null && path === sentFolder) {
    return "it is the mailbox's Sent folder, watched on its own";
  }
  const special = (folder.specialUse ?? "").toLowerCase();
  if (special && PASSIVE_EXCLUDED_SPECIAL_USE.has(special)) {
    return `the server reports it as ${special}`;
  }
  const named = (folder.nameRole ?? "").toLowerCase();
  if (named && PASSIVE_EXCLUDED_SPECIAL_USE.has(named)) {
    return `its name reads as ${named} on a server that named none`;
  }
  const leaf = path.split("/").pop() ?? path;
  if (PASSIVE_EXCLUDED_LEAF.test(leaf)) {
    return `its name (${leaf}) is one of the excluded classes on a server that named none`;
  }
  return null;
}

/**
 * Historical passive-folder ceilings. They remain exported for compatibility with adapter clients
 * and old diagnostics, while the adapter now scans every admitted customer folder. Correctness
 * takes precedence over an alphabetic cut that could hide mail, and the per-pass message, byte,
 * and cycle budgets bound the work instead.
 */
export const DEFAULT_PASSIVE_FOLDERS_MAX = 256;

/** Historical no-LIST-STATUS ceiling retained for compatibility. It is no longer applied. */
export const PASSIVE_FOLDERS_MAX_NO_STATUS = 32;

// The TLS floor on the ohmail-to-provider leg. `ImapConfig.secure` is a caller-supplied boolean
// from the onboarding request body, and it used to be the only thing between the user's IMAP
// password and the wire — `secure: false` against a server without STARTTLS sent it in clear
// text. Both connection shapes are legitimate (implicit TLS 993/465, STARTTLS 143/587); the
// invariant is narrower: authentication never happens over a connection that did not become
// encrypted. Hence functions of `(host, secure)` returning options, and guards that assert on a
// server TRANSCRIPT — no LOGIN or AUTH reached it — rather than on a flag. No runtime imports:
// `packages/services` must import {@link loopbackHarnessReason} without pulling
// imapflow/nodemailer or `node:net` into the API bundle.

/**
 * The two TLS parameters that must never be left to a default. `imapflow@1.5.0` and
 * `nodemailer@8.0.11` pass their `tls` object straight into `tls.connect`, so the effective
 * defaults are Node's — and both are process globals: `NODE_TLS_REJECT_UNAUTHORIZED=0` silently
 * disables certificate validation unless `rejectUnauthorized: true` is explicit (measured: the
 * explicit form still fails under the env var, the only form that holds), and `node
 * --tls-min-v1.0` lowers `minVersion` so an unpinned client negotiated TLSv1 (measured). TLSv1.2,
 * not 1.3: the common shape is IMAP on 993 offering 1.3 while submission on 587 tops out at 1.2 —
 * a 1.3 floor breaks sending on a server whose receiving side is fine.
 */
export const TLS_FLOOR = { rejectUnauthorized: true, minVersion: "TLSv1.2" } as const;

/** The strict TLS parameter set applied to every non-loopback mail connection. */
export interface TlsFloorOptions { readonly rejectUnauthorized: true; readonly minVersion: "TLSv1.2" }

/**
 * THE ONE CERTIFICATE A PERSON TRUSTED for a mail server on this computer — a gateway such as
 * Proton Mail Bridge, which serves its own self-signed certificate. `sha256` is the DER SHA-256 in
 * Node's `fingerprint256` form (`AB:CD:…`), `pem` the certificate. Written only from a probe that
 * dialled it pinned; honoured only for a loopback host ({@link imapTlsFloor}).
 */
export interface TlsPin { readonly sha256: string; readonly pem: string }

/** The floor with one certificate as the whole trust store, and its fingerprint as the identity. */
export interface PinnedTlsOptions extends TlsFloorOptions {
  readonly ca: string[];
  readonly checkServerIdentity: (host: string, cert: { fingerprint256?: string }) => Error | undefined;
}

/** A certificate's SHA-256 as Node spells `fingerprint256`: 32 colon-separated upper-case hex pairs. */
const FINGERPRINT_256 = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

/** A fingerprint a person or a row claims, in that form, or `null` for anything else. */
export function fingerprint256Of(claim: unknown): string | null {
  if (typeof claim !== "string") return null;
  const upper = claim.trim().toUpperCase();
  return FINGERPRINT_256.test(upper) ? upper : null;
}

/** A credential row's stored `meta.tlsPin`, or `undefined` when it holds none (or a cleared `null`). */
export function storedTlsPin(meta: unknown): TlsPin | undefined {
  const pin = (meta as { tlsPin?: unknown } | null | undefined)?.tlsPin as { sha256?: unknown; pem?: unknown } | null | undefined;
  const sha256 = fingerprint256Of(pin?.sha256);
  return sha256 !== null && typeof pin?.pem === "string" && pin.pem.includes("BEGIN CERTIFICATE")
    ? { sha256, pem: pin.pem } : undefined;
}

/**
 * The floor's TLS options with the pin as the trust store: the certificate verifies as a chain of
 * one, and the identity check is the fingerprint — the certificate names no host a person typed.
 */
function pinnedTls(pin: TlsPin): PinnedTlsOptions {
  return {
    ...TLS_FLOOR,
    ca: [pin.pem],
    checkServerIdentity: (_host, cert) => (cert?.fingerprint256 === pin.sha256
      ? undefined : new Error("the certificate is not the one trusted for this server")),
  };
}

/**
 * Is `host` a literal IP address rather than a DNS name? Hand-rolled for the same reason
 * {@link loopbackHarnessReason} is: this module may not import `node:net`. A dotted quad is v4;
 * anything containing a colon can only be a v6 literal (RFC 952/1123 names cannot carry one).
 */
const isIpLiteral = (host: string): boolean => {
  const h = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (h.includes(":")) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m !== null && m.slice(1).every((n) => Number(n) >= 0 && Number(n) <= 255);
};

/**
 * The SNI name for a dial, or undefined when SNI must be omitted. RFC 6066 §3 forbids an IP
 * literal in SNI, and both `imapflow@1.5.0` and `nodemailer@8.0.11` apply exactly this rule when
 * deriving their own default. Pinned here because the derivation lives inside two dependencies'
 * internals: a multi-vhost server presents its default certificate to a dial with no SNI, which
 * fails hostname validation — indistinguishable from a wrong certificate. An explicit
 * `servername` is the difference between what a library happens to do and a floor the guards can
 * watch.
 */
export const sniServername = (host: string): string | undefined =>
  isIpLiteral(host) ? undefined : host;

/**
 * Why `host` is on THIS COMPUTER and therefore exempt from the floor, or `null` — the
 * `transactionPoolerReason` shape: a guard that only says no teaches the operator nothing. This
 * computer is an address that IS loopback (127.0.0.0/8, ::1) and the exact name `localhost`, which
 * every dial pins to 127.0.0.1 ({@link loopbackDialPin}) so no resolver is asked; the bracketed
 * `[::1]` is pinned to ::1 the same way, never resolved as a name. Deliberately mean:
 * `0.0.0.0`, `::ffff:127.0.0.1`, `localhost.evil.com`, an empty string and every `*.localhost` name
 * fail CLOSED — a name under `.localhost` is still a name, and a resolver can answer it anywhere.
 */
export function loopbackHarnessReason(host: string): string | null {
  if (loopbackDialPin(host) !== undefined) return "the host is localhost, which ohmail always dials at 127.0.0.1";
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  // Bracketed IPv6 literal, as it appears in a URL authority.
  const v6 = h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
  // ::1 in its collapsed and fully-written forms. Not ::ffff:127.0.0.1 — see above.
  if (v6 === "::1" || v6 === "0:0:0:0:0:0:0:1") return "the host is the IPv6 loopback address ::1";
  // 127.0.0.0/8, and only a well-formed dotted quad in it.
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const parts = m.slice(1).map(Number);
    if (parts.every((n) => n >= 0 && n <= 255) && parts[0] === 127) {
      return "the host is in the IPv4 loopback range 127.0.0.0/8";
    }
  }
  return null;
}

/** The one address the name `localhost` is dialled at, on both legs. */
export const LOCALHOST_DIAL_ADDRESS = "127.0.0.1";

/**
 * The pin for a host the exemption above admits by its SPELLING rather than as an address the
 * socket can take: the name `localhost` (a trailing dot and case aside) is dialled at 127.0.0.1,
 * the bracketed `[::1]` at ::1 — never a resolver's answer. `undefined` for every other host.
 */
export function loopbackDialPin(host: string): readonly string[] | undefined {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return [LOCALHOST_DIAL_ADDRESS];
  if (h === "[::1]" || h === "[0:0:0:0:0:0:0:1]") return ["::1"];
  return undefined;
}

/** The TLS-relevant slice of `ImapFlowOptions`, and nothing else. */
export interface ImapTlsFloorOptions {
  secure: boolean;
  /**
   * `imapflow@1.5.0`: start cleartext and REQUIRE the STARTTLS upgrade before
   * authenticating. Absent when `secure`, because the library throws
   * *"Misconfiguration: Cannot set both secure=true for TLS and doSTARTTLS=true for
   * STARTTLS."* on the pair. ALSO absent on the consent branch (see {@link imapTlsFloor}),
   * where its absence is what makes imapflow's upgrade opportunistic.
   */
  doSTARTTLS?: true;
  /** SNI, pinned. See {@link sniServername}; absent only for an IP-literal host. */
  servername?: string;
  tls?: TlsFloorOptions | PinnedTlsOptions;
}

/** The TLS-relevant slice of nodemailer's `SMTPTransport.Options`, and nothing else. */
export interface SmtpTlsFloorOptions {
  secure: boolean;
  /** `nodemailer@8.0.11`: send STARTTLS even if unadvertised, and treat any non-2xx as fatal. */
  requireTLS?: true;
  /** Would skip STARTTLS entirely. Pinned false so the option is visible, not merely absent. */
  ignoreTLS?: false;
  /** Would downgrade a FAILED upgrade to "continue unencrypted". Pinned false for the same reason. */
  opportunisticTLS?: false;
  /** SNI, pinned — `smtp-connection/index.js:84` reads it. See {@link sniServername}. */
  servername?: string;
  tls?: TlsFloorOptions | PinnedTlsOptions;
}

/**
 * IMAP: the options that make `imapflow` refuse to authenticate over cleartext. `secure: true`
 * needs nothing — TLS from the first byte. The dangerous case is `secure: false`, where
 * imapflow's default is opportunistic STARTTLS; `doSTARTTLS: true` converts that into a refusal
 * (`Server does not support STARTTLS`), checked in `startSession()` one line before
 * `authenticate()` — the ordering the whole guard rests on.
 */
export function imapTlsFloor(host: string, secure: boolean, allowInsecure = false, tlsPin?: TlsPin): {
  options: ImapTlsFloorOptions; exemptReason: string | null;
} {
  const exemptReason = loopbackHarnessReason(host);
  const servername = sniServername(host);
  const sni = servername ? { servername } : {};
  /* A TRUSTED CERTIFICATE ON THIS COMPUTER: encryption becomes mandatory, verified against that one
     certificate. Loopback only: off this computer the pin is ignored and the floor below applies. */
  if (exemptReason && tlsPin) {
    const tls = pinnedTls(tlsPin);
    return {
      options: secure ? { secure: true, ...sni, tls } : { secure: false, doSTARTTLS: true, ...sni, tls },
      exemptReason: null,
    };
  }
  // The exempt path adds NOTHING and removes NOTHING — it declines to add the floor, so
  // the harness gets byte-identical behaviour to before the TLS floor and no new hole is invented.
  if (exemptReason) return { options: { secure }, exemptReason };
  /**
   * The consent branch — the one way authentication may cross an unencrypted socket, reachable
   * only with `secure: false` AND an explicit `allowInsecure`, which callers derive from a stored
   * per-mailbox consent marker written after the probe proved the server offers no TLS at all and
   * the user opted in over copy saying the password and all mail travel unencrypted. It does not
   * abandon the upgrade: `doSTARTTLS` is simply absent (imapflow's opportunistic mode), so a
   * consented server that later gains STARTTLS is upgraded on the next dial, {@link TLS_FLOOR}
   * still validating the certificate. A `secure: true` config ignores the flag: there is nothing
   * to consent away.
   */
  if (!secure && allowInsecure) {
    return { options: { secure: false, ...sni, tls: TLS_FLOOR }, exemptReason: null };
  }
  return {
    options: secure
      ? { secure: true, ...sni, tls: TLS_FLOOR }
      : { secure: false, doSTARTTLS: true, ...sni, tls: TLS_FLOOR },
    exemptReason: null,
  };
}

/**
 * SMTP: the options that make `nodemailer` refuse to authenticate over cleartext.
 *
 * `requireTLS: true` does two things in `smtp-connection/index.js`, both needed:
 * `_actionEHLO` at `:1314` sends STARTTLS **even when the server never advertised it**
 * (`… || this.options.requireTLS`), and at `:1296` a failed EHLO no longer falls back to
 * HELO. `_actionSTARTTLS` at `:1401` then turns any non-2xx reply into a fatal `ETLS`
 * instead of the `opportunisticTLS` "continuing unencrypted" branch. AUTH is only reached
 * after `_upgradeConnection` has set `this.secure = true`.
 */
export function smtpTlsFloor(host: string, secure: boolean, allowInsecure = false, tlsPin?: TlsPin): {
  options: SmtpTlsFloorOptions; exemptReason: string | null;
} {
  const exemptReason = loopbackHarnessReason(host);
  const servername = sniServername(host);
  const sni = servername ? { servername } : {};
  // The IMAP floor's pinned branch, for the submission server on this computer.
  if (exemptReason && tlsPin) {
    const tls = pinnedTls(tlsPin);
    return {
      options: secure
        ? { secure: true, ignoreTLS: false, opportunisticTLS: false, ...sni, tls }
        : { secure: false, requireTLS: true, ignoreTLS: false, opportunisticTLS: false, ...sni, tls },
      exemptReason: null,
    };
  }
  if (exemptReason) return { options: { secure }, exemptReason };
  /* The consent branch, the SMTP twin of the IMAP one: reachable only with `secure: false` and a
     consent the SMTP probe earned for THIS submission server (the IMAP marker licenses nothing
     here). `requireTLS` is dropped, so an advertised STARTTLS is still taken and still validated,
     and `opportunisticTLS: false` keeps a FAILED upgrade fatal rather than quietly plaintext. */
  if (!secure && allowInsecure) {
    return {
      options: { secure: false, ignoreTLS: false, opportunisticTLS: false, ...sni, tls: TLS_FLOOR },
      exemptReason: null,
    };
  }
  return {
    options: secure
      ? { secure: true, ignoreTLS: false, opportunisticTLS: false, ...sni, tls: TLS_FLOOR }
      : { secure: false, requireTLS: true, ignoreTLS: false, opportunisticTLS: false, ...sni, tls: TLS_FLOOR },
    exemptReason: null,
  };
}

/** Password auth as STORED in a config — the historical shape, unchanged. */
export interface ImapPasswordAuth { user: string; pass: string }
/**
 * OAuth2 auth as STORED in a config: a CALLBACK, never a token.
 *
 * An access token is short-lived (minutes) and an `ImapConfig` outlives it — the worker holds one
 * for the life of a connection, the API reuses a transporter across sends. So the token is not a
 * field here; it is resolved at the moment it is needed ({@link ImapAdapter.connect} for IMAP,
 * `ImapAdapter.send` for SMTP) by calling this. On a socket death the existing reconnect builds a
 * FRESH adapter, whose `connect()` calls this again — which is the entire freshness story, with no
 * mid-session re-auth and no token pinning anywhere.
 */
export interface ImapOAuthAuth {
  user: string;
  fetchAccessToken: () => Promise<string>;
  /** Whose token this is. Microsoft files every SMTP submission into Sent Items itself; Gmail says so by capability. */
  provider?: "microsoft" | "google";
}
/** The auth a stored config may carry. The union defaults to the password path byte-for-byte. */
export type ImapAuth = ImapPasswordAuth | ImapOAuthAuth;
/**
 * The RESOLVED wire form handed to imapflow — the {@link ImapOAuthAuth} callback already awaited
 * into a literal `accessToken` (imapflow authenticates XOAUTH2 from `auth.accessToken` natively).
 * Distinct from {@link ImapAuth} so the CALLBACK form can never reach the sync options builder.
 */
export type ResolvedImapAuth = { user: string; pass: string } | { user: string; accessToken: string };

export interface ImapConfig {
  host: string;
  port: number;
  /**
   * IMPLICIT TLS from the first byte (IMAPS 993 / SMTPS 465) — **not** "is this connection
   * encrypted". `false` means cleartext-then-STARTTLS (143 / 587), which is now a
   * MANDATORY upgrade rather than an opportunistic one: see {@link imapTlsFloor}.
   */
  secure: boolean;
  /**
   * The user CONSENTED, at connect time, to authenticating this one mailbox over a socket that
   * never became encrypted — offered only after the probe proved the server has no TLS at all,
   * and honored only with `secure: false`. See the consent branch in {@link imapTlsFloor} for
   * exactly what it changes (a mandatory STARTTLS becomes an opportunistic one) and what it
   * does not (certificate validation of any upgrade that does happen). Every dialler that
   * builds a config from stored credential meta must thread `meta.insecureConsent` through
   * here, or a mailbox the probe admitted will strand on its first sync.
   */
  allowInsecure?: boolean;
  /** The certificate a person trusted for a server on this computer — see {@link TlsPin}. Threaded
   * from the `imap` row's `meta.tlsPin` by every dialler of a stored credential on the desktop. */
  tlsPin?: TlsPin;
  auth: ImapAuth;
  /**
   * The addresses this dial may connect to — the SSRF gate's clearance, carried to the socket.
   * `assertPublicHost` resolves a caller-supplied hostname; if the dial resolves the name a
   * second time, a DNS-rebinding server answers the gate with a public address and the socket
   * with `169.254.169.254` (the argument is at the top of `net/pinned-fetch.ts`). Only the IP
   * changes: `host` stays the NAME on both transports, so SNI and certificate validation still
   * see what the user typed. Absent means dial by name — every stored-credential dialler leaves
   * it undefined; it is set on the add-time probe under the hosted policy only. An empty array
   * reads as absent: the pin narrows a dial, never a second refusal mechanism.
   */
  pin?: readonly string[];
  smtp?: {
    host: string; port: number; secure: boolean; auth?: { user: string; pass: string };
    /** The submission server's own plaintext consent — see {@link smtpTlsFloor}. Threaded from
     * the `smtp` credential row's `meta.insecureConsent`, never from the IMAP row's. */
    allowInsecure?: boolean;
    /** The submission server's own trusted certificate, from the `smtp` row's `meta.tlsPin`. */
    tlsPin?: TlsPin;
    /** The submission leg's own pin — see {@link ImapConfig.pin}. Resolved separately because the
     * submission host is a different name from the IMAP host and was cleared by its own check. */
    pin?: readonly string[];
  };
  sentDomain?: string;
  /**
   * The Sent, Junk and Trash folders ohmail stored for this mailbox at its last attach
   * (`mailboxes.sent_folder`/`junk_folder`/`trash_folder`), canonical. Second in the role
   * precedence (`folder-roles.ts`): after the server's flag, before any name guess, so a role
   * never moves because a name table changed. Absent on a first attach.
   */
  storedFolders?: { sent?: string | null; junk?: string | null; trash?: string | null };
  /**
   * Network deadlines, in ms, for both transports (see {@link DEFAULT_NET_TIMEOUTS}). Neither
   * `imapflow` nor `nodemailer` fails fast by default — a provider that accepts the TCP
   * connection and then stops responding hangs the operation indefinitely. On the serverless host
   * the ceiling is the platform's 60 s `maxDuration`, and being killed by the platform is the one
   * failure with no error handling at all: no `finally`, no `adapter.close()`, no response. Every
   * deadline here sits well below it, so a hung mailbox produces a normal error inside our own
   * code.
   */
  timeouts?: Partial<NetTimeouts>;
  /**
   * UIDs per date-lookup command, set by the caller for the clock its pass runs under. Absent is
   * the adapter's default (a few commands for a large first import on a server-class link); the
   * phone passes a small size so a burst on a slow link is dated in commands its pass can stop
   * between.
   */
  dateReadCommandSize?: number;
}

/** The four network deadlines shared by the IMAP and SMTP transports. */
export interface NetTimeouts {
  /** TCP + TLS connect. */
  connectionMs: number;
  /** Server greeting after connect. */
  greetingMs: number;
  /** Inactivity on an established socket. */
  socketMs: number;
}

/**
 * Deadlines chosen against a 60-second serverless invocation ceiling: a cold IMAP LOGIN costs
 * 1–3 s, so 15 s to connect is generous, and the 25 s socket ceiling leaves room for the
 * reserve→SMTP→finalize sequence of a send to complete (or to fail cleanly) inside one
 * invocation instead of being killed halfway.
 */
export const DEFAULT_NET_TIMEOUTS: NetTimeouts = {
  connectionMs: 15_000,
  greetingMs: 15_000,
  socketMs: 25_000,
};

/**
 * The same deadlines for the worker's persistent, IDLE-held connections. `socketMs` is Node's
 * inactivity timer, and imapflow's handler recovers with a NOOP only while IDLING; otherwise it
 * emits `error`. imapflow auto-idles only when a mailbox is SELECTED, 15 s after the last command
 * — so the fatal window is connected, nothing selected, no command in flight, which is where the
 * thread backfill ran for minutes and a 25 s timer emitted ETIMEOUT with no listener. 120 s: 8x
 * the auto-idle delay, above the bounded DB-only stretches a cycle produces, below imapflow's 300
 * s default and the 15-minute `sync_lag` alert. Survival is {@link
 * ImapAdapterOpts.onConnectionError}'s job, not this number's.
 */
export const WORKER_NET_TIMEOUTS: NetTimeouts = {
  connectionMs: 15_000,
  greetingMs: 15_000,
  socketMs: 120_000,
};

export interface ImapCapabilities {
  move: boolean;         // RFC 6851 MOVE (else COPY + EXPUNGE)
  uidplus: boolean;      // RFC 4315 UIDPLUS → COPYUID/APPENDUID
  condstore: boolean;    // RFC 7162 CONDSTORE → changedSince MODSEQ fast path
  qresync: boolean;      // RFC 7162 QRESYNC
  idle: boolean;         // RFC 2177 IDLE
  specialUse: boolean;   // RFC 6154 SPECIAL-USE
  sentFolder: string | null; // resolved \Sent path (canonical name)
  /**
   * The Sent path the scan actually watches — `sentFolder` when SPECIAL-USE answered, otherwise
   * the memoised name-fallback (`findSentForScan`). Optional for adapter fakes; absence reads as
   * `sentFolder`. A separate field because `sentFolder` is where the SEND path appends and a read
   * must never redirect it. The reader that needs this one is the delete completion's Sent
   * exclusion: on a no-SPECIAL-USE server the watched Sent lives only in the fallback, and
   * excluding against `sentFolder` alone would leave those providers open to the stale-Sent-row
   * retry wedge.
   */
  watchedSentFolder?: string | null;
}

/**
 * How many messages ONE `changesSince` call may fetch bodies for.
 *
 * The unbounded-fetch outage: the first sync of a real mailbox fetched `source: true` for every
 * unknown UID in a single pass, so a mailbox of several thousand messages materialised itself —
 * bodies and all — in one array. The worker container's limit is 1 000 000 000 B; the process reached
 * 0.914 GB and was SIGKILLed, which logs nothing. It then crash-looped, because the folder
 * cursor is only persisted once a whole batch commits, so no restart ever made progress.
 */
export const DEFAULT_SYNC_BATCH_MAX_MESSAGES = 200;
/**
 * …and the byte budget for the same call, because a count alone does not bound memory:
 * 50 messages carrying 25 MB attachments is still 1.25 GB. Enforced against RFC822.SIZE,
 * which is a cheap pre-fetch, BEFORE any body is pulled.
 */
export const DEFAULT_SYNC_BATCH_MAX_BYTES = 32 * 1024 * 1024;

/**
 * How many messages one {@link MailboxAdapter.moveMany} call may carry. The destination pre-check
 * is a single `OR HEADER MESSAGE-ID …` command with one term per member: at 50 roughly 3 KB, at a
 * real screening session's thousand-plus members about 70 KB — which a command-line-capping
 * server refuses, and only on large backlogs, precisely the case the batched path exists for. The
 * `UID MOVE` set has the same shape. 50 is not tuned and need not be: ~5 commands per chunk means
 * 0.1 commands per message already; it keeps both commands comfortably small on the least
 * accommodating server.
 */
export const FILING_BATCH_MAX = 50;

/**
 * THE WRITE DOOR — asked by the adapter immediately before every IMAP write it issues for an
 * organizer: a MOVE, the COPY of a COPY-then-DELETE pair (the pair is one unit, asked once), a
 * `\Seen` STORE, a folder CREATE, RENAME, DELETE or sweep. Synchronous by contract: it answers
 * from the writer's own claim and what it has observed, never with a round trip, so asking it
 * costs no command. The caller hands it in with every write; a write with no door is refused.
 */
export interface WriteDoor {
  ask(write: MailboxWriteKind): WriteDoorAnswer;
}

/** What is about to be written. `expunge` is a lone DELETE whose COPY an earlier call made. */
export type MailboxWriteKind =
  | "move" | "expunge" | "seen" | "folder_create" | "folder_rename" | "folder_delete" | "folder_sweep";

export type WriteDoorAnswer = { admit: true } | { admit: false; reason: WriteDeclineReason };

export type WriteDeclineReason =
  /** The claim's last renewal is older than the window every other install reads it fresh in. */
  | "claim_stale"
  /** A stand-down was observed on the claim this writer rides. */
  | "stood_down"
  /** The mailbox was switched off under "Use folders" (read per batch by the caller). */
  | "folders_off"
  /** The writer is a READER, whose one write is `\Seen`, and this write is an organizer's. */
  | "no_lease"
  /** The writer's composition supplied no lease at all, so nothing it asks is admitted. */
  | "not_supplied"
  /** The caller handed no door at all. */
  | "no_door";

/**
 * NOTHING WAS WRITTEN: the door declined the command it was asked about. A refusal about the
 * WRITER, never about the message — callers let it through every per-message catch, and a cycle
 * ends on it. Anything written before this call stands; the pair rule means no half pair is left.
 */
export class WriteDeclinedError extends Error {
  constructor(readonly write: MailboxWriteKind, readonly reason: WriteDeclineReason) {
    super(`the ${write} was not issued: ${reason}`);
    this.name = "WriteDeclinedError";
  }
}

/**
 * What {@link MailboxAdapter.moveMany} answers — FOUR outcomes, because "declined" and "moved,
 * then could not say where" are opposite facts and a boolean told the caller only the first, and a
 * refused `UID MOVE` (imapflow's `false`) is a third: nothing moved, after the command.
 * `declined` used to carry both: three returns sat AFTER `UID MOVE` and answered with the
 * pre-write fallback, so a caller reading "nothing was written" re-filed mail that had moved.
 *
 * `moved` is keyed by the SOURCE locator's `ref` — the caller holds locators, not bare UIDs, and
 * a ref is the only key that stays meaningful across the epoch it names. Both are empty unless
 * the outcome is `batched`.
 */
export type MoveManyOutcome =
  /** The group ended as per-member {@link MailboxAdapter.move} would have left it. */
  | "batched"
  /** NOTHING WAS WRITTEN, before any command: the caller owes the whole group to `move`. */
  | "declined"
  /** The server MOVED the mail and did not name where: nothing was written, and the caller may
   * not move it again — the rows stay pending and `changesSince` adopts what the server shows. */
  | "moved_unmapped"
  /** The server REFUSED the `UID MOVE` (imapflow's `false`) and every member is still at its
   * source, re-probed: nothing moved, and the caller records the refusal per member. */
  | "refused";

export interface MoveManyResult {
  /** Which of the four happened. `batched` ⇒ `moved` and `gone` account for every locator. */
  outcome: MoveManyOutcome;
  /** Source `ref` → the locator the message now has at the destination. */
  moved: Map<string, NativeLocator>;
  /** Members the source folder no longer holds — the batch's `MessageGoneError`. */
  gone: NativeLocator[];
}

/**
 * THE STATE A FOLDER DELETE IS AUTHORIZED AGAINST — read by EXAMINE at the end of the sweep and
 * again immediately before the DELETE. Emptiness read at one moment and acted on at another is
 * how a message that arrived in between went into the server's DELETE with the folder; this is
 * the fence between the two moments.
 *
 * `modseq` is HIGHESTMODSEQ as a decimal string, or null on a server with no CONDSTORE (GreenMail
 * has none). Where it exists it is the stronger half: nothing can move an emptied folder's modseq
 * without a message having arrived in it first — an APPEND, a STORE and an EXPUNGE all need one.
 */
export interface FolderSweepFence {
  /** EXISTS as the server reported it. 0 is the only count a DELETE may follow. */
  exists: number;
  /** HIGHESTMODSEQ, decimal, or null where the server offers none. */
  modseq: string | null;
}

/** What {@link MailboxAdapter.moveAll} answers: how much it filed, and what it left behind. */
export interface FolderSweepResult {
  /** The sweep failed. Keep the marker if a copy or removal may have landed. */
  refused?: boolean;
  uncertain?: boolean;
  /** Messages the sweep found and filed. A source that no longer exists is 0. */
  moved: number;
  /** The fence for the DELETE. Null ⇒ no reading was had, and the DELETE fails closed. */
  fence: FolderSweepFence | null;
}

export type FolderDeleteOutcome =
  /** The folder was empty, unchanged since the sweep, and is gone. */
  | "deleted"
  /** Not there — another client removed it, or a crashed run already did. */
  | "already"
  /** The re-reading found messages: mail arrived while the folder was being emptied. */
  | "not_empty"
  /** Empty, but not the folder the sweep left: the modseq moved, so mail passed through it. */
  | "changed"
  /** No fence, or the server would not answer — fails closed, never a DELETE on a guess. */
  | "unverified";

/**
 * How many Sent messages the connect-time kickstart reads, newest first.
 *
 * ENVELOPE ONLY — no `source: true` — so this is a metadata fetch and not the memory hazard
 * {@link DEFAULT_SYNC_BATCH_MAX_MESSAGES} exists for. 500 is chosen to cover a real
 * correspondence graph on a mailbox with years of history while staying one bounded round of
 * fetches, and it runs ONCE per mailbox for the life of the account.
 */
export const DEFAULT_SENT_SCAN_MESSAGES = 500;

/** What tells a letter the person wrote to somebody from an automatic, bulk or invitation answer. */
export const SENT_HEAD_FIELDS = [
  "from", "to", "cc", "bcc", "subject", "date", "content-type", "auto-submitted", "precedence",
  "x-auto-response-suppress", "list-id", "list-unsubscribe", "list-unsubscribe-post", "feedback-id",
] as const;

/** One Sent letter as {@link MailboxAdapter.recentSentHeads} reads it: never its words, never a file. */
export interface SentHead {
  /** Its {@link SENT_HEAD_FIELDS} lines, as the server holds them. */
  lines: Buffer;
  /** Its parts' types, a calendar part's with its method: our answer to an invitation says so only there. */
  parts: string[];
}

/**
 * How many FLAG changes one `changesSince` call may report. The creates budget bounds memory;
 * this bounds TIME: the CONDSTORE fast path pushed every changed UID uncapped, and the worker
 * consumes each as its own transaction — mark-all-as-read across a large mailbox meant minutes on
 * the single serial queue, no other mailbox syncing, and `stop()` unable to finish inside the
 * platform's 30 s drain before SIGKILL. 500 is ~7 s of database round trips, inside imapflow's 15
 * s auto-idle delay and {@link WORKER_NET_TIMEOUTS}. A truncated pass sets `hasBacklog`, so the
 * worker re-kicks and 8 792 flags drain in about a minute.
 */
export const DEFAULT_SYNC_BATCH_MAX_FLAGS = 500;

/** Numeric timings and closed outcomes for one IMAP turn. */
export interface ImapTurnDiagnostics {
  /** Time from an observed wake or a completed backlogged turn to the start of the IMAP read. */
  queueWaitMs: number | null;
  selects: number;
  selectMs: number;
  uidRows: number;
  flagRows: number;
  metadataMs: number;
  mimeBytes: number;
  mimeMs: number;
  history: boolean;
  capReason: "none" | "candidates" | "bytes" | "daily_bytes" | "time" | "windows" | "flags" | "cooldown" | "read_bound";
  providerRefusal: boolean;
  cooldownMs: number;
}

export function newImapTurnDiagnostics(): ImapTurnDiagnostics {
  return {
    queueWaitMs: null, selects: 0, selectMs: 0, uidRows: 0, flagRows: 0, metadataMs: 0, mimeBytes: 0, mimeMs: 0,
    history: false, capReason: "none", providerRefusal: false, cooldownMs: 0,
  };
}

export interface ChangeBudget {
  /** Read only new INBOX UIDs. Leave all folder cursors to the full walk. */
  inboxOnly?: boolean;
  /** The host's requested batch size, subject to the adapter's limits. */
  messages?: number;
  /** Managed Exchange backlog turns steer toward this duration. */
  exchangeHistoryTargetMs?: number;
  /** Keep history reads on a shorter slice when the account has other mailboxes to watch. */
  exchangeHistorySliceMs?: number;
  diagnostics?: ImapTurnDiagnostics;
  /** Open a new historical sweep when no previous sweep is still in progress. */
  startHistorySweep?: boolean;
  /**
   * Letters were missing when the last pass read, and this one looks for them: it opens every folder,
   * whatever the LIST says of it, and reports those named here (folder → UIDs) that are still missing,
   * whichever page of the folder it reads.
   */
  lookAgain?: ReadonlyMap<string, readonly number[]>;
  /** Start a cold history sweep at the newest UID window. */
  newestHistoryFirst?: boolean;
}

export interface ImapAdapterOpts {
  idleRearm?: boolean;
  onCommand?: (verb: string) => void;
  onSocketState?: (state: "open" | "close" | "watch" | "unwatch") => void;
  /**
   * Told the decoded server path of every folder a write on this connection changes (APPEND, MOVE
   * and COPY targets, the selected folder of STORE, MOVE and EXPUNGE), as the command is sent. The
   * worker's folder watch uses it to recognise the server's report of our own write. In memory
   * only: the path is never logged or counted.
   */
  onFolderWrite?: (path: string) => void;
  /** Let a large mailbox's visit leave unchanged folders closed. Absent: every folder is opened. */
  folderSkip?: FolderSkipPort;
  /** Durable mailbox-scoped admission for provider history and refusals. */
  historyStore?: ImapHistoryStore;
  /** Inject a preconstructed (or fake) client for tests; when set, connect() does not dial. */
  client?: unknown;
  /** Force capability values (e.g. condstore:false to exercise the fallback path). */
  capabilityOverrides?: Partial<Omit<ImapCapabilities, "sentFolder">>;
  logger?: boolean;
  /** Per-call message cap. Default {@link DEFAULT_SYNC_BATCH_MAX_MESSAGES}. Test seam. */
  maxBatchMessages?: number;
  /** Per-call byte cap. Default {@link DEFAULT_SYNC_BATCH_MAX_BYTES}. Test seam. */
  maxBatchBytes?: number;
  /** Per-call flag cap. Default {@link DEFAULT_SYNC_BATCH_MAX_FLAGS}. Test seam. */
  maxBatchFlags?: number;
  /**
   * The connection died asynchronously — the one failure this class cannot report by throwing.
   * `ImapFlow` signals a dead socket, a server BYE or an ETIMEOUT by emitting `error`; with no
   * listener Node turns that into an uncaught exception and the worker's entrypoint exits by
   * design — a `try/catch` around the slow code could never catch it. The adapter therefore
   * ALWAYS attaches a listener (`ImapAdapter.connect`), supplied or not: containment must not
   * depend on a caller remembering. The worker detaches and quarantines just that mailbox. It
   * must not throw — a handler that rethrows inside an `error` listener reproduces the crash it
   * prevents.
   */
  onConnectionError?: (err: unknown) => void;
  /** A partial scan kept its connection but received a tagged refusal to read mail. */
  onFetchRefused?: (status: "NO" | "BAD") => void;
  /**
   * The clock the adapter's wall-clock ceilings read (`imap-bounds.ts`: {@link
   * IMAP_READ_DEADLINE_MS}, {@link IMAP_CYCLE_DEADLINE_MS}). A test seam: the slow-server
   * ceilings are minutes, so proving them against the real clock means sleeping minutes, and
   * lowering them means testing numbers the product does not ship. Handing the adapter its clock
   * lets a hostile-server test drive the SHIPPING constants to the millisecond. Defaults to
   * `Date.now`; nothing in production supplies it.
   */
  nowMs?: () => number;
  /** The host's log line, for the facts the adapter says itself: `imap_delimiter_defaulted`, `imap_folder_paths_dropped`. */
  log?: (event: string, detail: Record<string, unknown>) => void;
}

/** Why a folder was opened although the visit may leave unchanged ones closed. Fixed words. */
export type FolderOpenReason = "unswept" | "renumbered" | "arrivals" | "changed" | "count" | "unstated";
/**
 * What the folder skip remembers of a mailbox, kept by the host so that a reconnect loses none of it:
 * when each folder's last full read began (on {@link FolderSkipPort.now}), and the keys a folder was
 * judged the same by, while the read begun under that answer lasts.
 */
export interface FolderSkipMemory {
  readonly swept: Map<string, number>;
  readonly proofs: Map<string, { uidValidity: string; uidNext: number; messages: number; highestModseq: string }>;
}
/**
 * The host's half of the folder skip (`folder-skip.ts`). `mode` is asked for each folder, so a host
 * can take a mailbox back to `shadow` at any time. `note` is told each folder's answer: `same` (would
 * have stayed closed), `skipped`, `due` (the same, and read for its turn), the reason it was opened,
 * and what a change found in an unchanged folder came to: `raced` (the server states it now),
 * `missed` (it does not) or `unresolved` (it cannot be told). `now` is a clock that never runs back.
 */
export interface FolderSkipPort {
  mode(): "shadow" | "on";
  note(event: "same" | "skipped" | "due" | "raced" | "missed" | "unresolved" | FolderOpenReason): void;
  now(): number;
  readonly memory: FolderSkipMemory;
}
export interface PersistedFolderCursor {
  uidValidity: string;
  uidNext: number;
  highestModseq: string;
  /** Next historical UID in this epoch. Negative values count down by absolute UID. Zero marks completion. */
  scanNextUid?: number;
  /** Last prior-epoch locator examined after the live ranges completed. */
  scanResetAfter?: string;
  /**
   * The folder's `EXISTS` as this SELECT reported it — the first pull's denominator (mail 0083).
   * The adapter always read `mb.exists` and always discarded it, so no truthful total existed
   * anywhere: the import progress strip had a numerator with nothing to divide it by. Remaining
   * is the sum of this over watched folders minus the mirror count. Optional; absent means this
   * pass did not open the folder (the passive fast path, every fake adapter), and the writer
   * leaves the stored value alone rather than nulling it. A count, not a cursor: nothing decides
   * on it and it may go backwards.
   */
  serverExists?: number;
  /**
   * WHERE A BUDGETED PASS STOPPED IN THIS FOLDER — {@link BudgetStop} without the folder name,
   * because the row already names it, so a stop cannot be stored against the wrong one.
   *
   * Written by the caller from {@link ChangeBatch.budgetStop} at pass end and handed back as
   * {@link ImapCursor.budgetStop}; the adapter reads it THERE and never here, exactly as it
   * writes {@link serverExists} and never reads it. Absent is "this folder is not where the last
   * pass stopped", which is every folder but at most one.
   */
  budgetStop?: FolderBudgetStop;
}
/**
 * The pass-budget stop as ONE FOLDER'S row holds it — the lowest UID that folder still owes and
 * the epoch that UID belongs to. Split from {@link BudgetStop} rather than reused whole: the
 * folder is the row's own key, and a shape that can name a different one can be stored against
 * the wrong row.
 */
export interface FolderBudgetStop { uidValidity: string; uid: number; }
/**
 * One UID the adapter must not re-fetch, plus the `\Seen` state the database last observed for
 * it (`flag_state.observed_seen`, or the ingest-time flags before any flag row exists).
 *
 * `seen` is the PRIOR FLAGS the no-CONDSTORE fallback diffs against: a server that cannot
 * answer `changedSince` (Office 365 advertises no CONDSTORE) still answers a plain FLAGS fetch,
 * and a divergence from this baseline is exactly a flag change. `null`/absent means the repo
 * could not state a baseline (a dead-lettered UID, a pre-migration cursor) — such an entry is
 * never diffed, only protected from re-fetch.
 */
export interface KnownEntry { uid: number; messageId: string | null; seen?: boolean | null; }
export interface FolderCursor extends PersistedFolderCursor { known: KnownEntry[]; }
/**
 * Where a pass stopped because the shared byte budget was spent — the folder it did not take
 * from, and the lowest UID that folder still owes (everything at or above it there is untaken).
 * The epoch travels with the uid or the uid is not a fact: `uidValidity` is the server's own
 * spelling and is read through `epochOf` before anything compares it, never as a number.
 */
export interface BudgetStop {
  folder: string;
  uidValidity: string;
  /** Zero resumes the folder order after a transport failure. */
  uid: number;
}
/** One message coordinate: a UID is a fact only under the epoch that issued it. */
export interface MessageSite { folder: string; uidValidity: string; uid: number; }
export interface PriorKnownEntry extends KnownEntry {
  uidValidity: string;
  hasCurrentCopy: boolean;
}

export interface ImapCursor {
  readPriorEpoch?(folder: string, epoch: string, after: string, limit: number):
    Promise<{ rows: readonly PriorKnownEntry[]; release(): void }>;
  folders: Record<string, FolderCursor>;
  /** An alternate source for cold locator projections. An omitted page is never evidence. */
  knownWindows?: {
    rows: number;
    read(folder: string, epoch: string, from: number, through: number, limit?: number,
      arrivals?: { from: number; through: number }):
      Promise<{ rows: readonly KnownEntry[]; release(): void }>;
    /** How many letters the store holds in this folder at this epoch. */
    held?(folder: string, epoch: string): Promise<number>;
  };
  /** Where the previous pass's budget ran out, if it did — see {@link BudgetStop}. */
  budgetStop?: BudgetStop;
  /**
   * Messages the caller has SET ASIDE. The pass never fetches one whose epoch equals the folder's
   * live UIDVALIDITY, in any folder, with or without a cursor row; a row whose epoch the live one
   * contradicts is reported back in {@link ChangeBatch.setAsideStale}. Absent ⇒ none.
   */
  setAside?: readonly MessageSite[];
}

export interface ChangeBatch {
  creates: Change[];
  moves: Change[];
  flagChanges: Change[];
  deletes: Change[];
  newCursor: { folders: Record<string, PersistedFolderCursor> };
  /** The history cursor is held until this time. Arrivals can still have ready work. */
  historyRetryAt?: number;
  /**
   * Folders whose PERSISTED cursor this build could not read, and which were therefore scanned
   * from cold. Reported rather than logged here because the adapter has no logger; the caller
   * owes the fact a line. Absent ⇒ none.
   */
  rebootstrapped?: readonly string[];
  /**
   * At least one folder's backlog was truncated by the batch budget — another pass is owed. A
   * truncated folder's cursor is held at its previous value (see {@link
   * DEFAULT_SYNC_BATCH_MAX_MESSAGES}), so the worker cannot rely on cursor movement to know it is
   * done; it re-kicks on this flag instead of waiting out the poll interval — a big first sync
   * becomes short observable cycles instead of one three-hour cycle that looks dead. Optional so
   * every fake adapter keeps compiling; absent reads as `false`.
   */
  hasBacklog?: boolean;
  /** Folders whose reads could not be completed. Their cursor is retried on the next poll. */
  incompleteFolders?: readonly string[];
  /** A short fixed code per incomplete folder saying which read failed; never server text. */
  incompleteReasons?: Readonly<Record<string, string>>;
  /** An organizer folder was inaccessible or skipped during folder fallback, so a disappearance cannot be proved. */
  organizerFoldersUnread?: true;
  /** A read retired the transport after earlier folders had already answered. */
  scanFailure?: Error;
  /**
   * This pass stopped at this folder on a spent byte budget — the first sync CONTINUES, it did
   * not finish. Set with `hasBacklog`; absent means the pass reached every folder it scanned. A
   * caller that persists it and hands it back on the next cursor gets the resume across a
   * restart; the adapter remembers it in memory for the life of the connection either way.
   */
  budgetStop?: BudgetStop;
  /**
   * UIDs this pass asked the server for and did not get back — the caller owes each a durable
   * failure row BEFORE writing the folder cursor. RFC 3501 lets `UID FETCH` return fewer messages
   * than named, with no error, so did-not-arrive is indistinguishable from does-not-exist. The
   * cursor is published advanced — safe only because `message_failures` holds the UID,
   * `buildCursor` merges it into the known-set, and the targeted retry re-reads it on every
   * deploy; ignoring this field publishes a watermark over mail nothing will enumerate again
   * (`sync.ts`). iCloud omits the row for a quoted-string `Message-ID` under ENVELOPE;
   * `fetchCapped` re-asks without the suspect field. Optional; absent means nothing withheld.
   */
  unanswered?: ReadonlyArray<{
    folder: string; uidValidity: string; uid: number;
    /** Set when the server or our reading failed on this one letter: a short fixed code, never server text. */
    failure?: string;
  }>;
  /**
   * UIDs over `MAX_RAW_MESSAGE_BYTES` (by RFC822.SIZE) whose header block did not come back whole
   * either — the caller owes each a durable `mime_too_large` row before writing the cursor, exactly
   * as for {@link unanswered}. Such a message normally arrives as a header-only create ({@link
   * Change.oversizeBytes}) and its body is never fetched: past the MIME ceiling `normalizeMime`
   * refuses it deterministically AFTER a 100+ MiB transfer, so the ceiling is enforced pre-fetch.
   * The targeted retry probes these by size once per build. Optional; absent means none.
   */
  oversize?: ReadonlyArray<{ folder: string; uidValidity: string; uid: number; size: number }>;
  /**
   * The pass STOPPED at a read bound's `body_overrun`: the connection is retired, folders before it
   * carry their work and cursors, that folder and every later one keep their stored cursor. A folder
   * whose cursor names no live epoch (none yet, or one the server renumbered) gets one naming it and
   * no UID, which advances nothing; a renumbered folder's reset deletes go with it. With a UID, the
   * caller sets that message aside; without one (a batch total no single message decides) nothing
   * is. Either way it commits the batch and rethrows `breach`.
   */
  overrun?: (MessageSite & { breach: Error }) | { folder: string; breach: Error; uidValidity?: undefined; uid?: undefined };
  /** {@link ImapCursor.setAside} rows whose epoch the folder's live UIDVALIDITY contradicts. */
  setAsideStale?: readonly MessageSite[];
  /**
   * Remembered folders the server itself stated do not exist, asked by name after a LIST left
   * them out, empty folders included. Their instances are in {@link deletes} at the folder's
   * remembered epoch and the caller forgets them in ONE transaction; after the ingest it retires
   * the folder's row, so the folder leaves every folder list. Absent ⇒ none.
   */
  foldersGone?: readonly string[];
  /**
   * Deletes at a folder's PRIOR epoch that a UIDVALIDITY reset's whole re-read proved gone: the
   * Message-ID is in no UID the server now holds there and paired with no create this pass. Not in
   * {@link deletes}, whose epoch guard skips a prior epoch; forgotten per folder in one transaction.
   */
  resetGone?: readonly Change[];
  /**
   * Every folder this pass scanned was proved unchanged by the server's own keys, none was read in
   * full, and the batch is empty. A caller may skip work that only a change on the server can make
   * owed (the worker's reaper); `IMAP_QUIET_FULL_READ_MS` bounds how long. Absent reads as `false`.
   */
  unchanged?: boolean;
  /**
   * How many of the folders ohmail reads this pass did not look into to the end: it left them closed on
   * the LIST's word, stopped before them, left new letters for the next pass, or something arrived in
   * them behind its back. A letter may be called gone only by a
   * pass that says 0 here and that BEGAN after the letter was first missed ({@link ChangeBudget.lookAgain}):
   * until then it may lie in one of those folders. Absent on a pass that settles nothing of the kind
   * (a first import, a ranked one, an INBOX check), and from an adapter that cannot say.
   */
  notSeen?: number;
  /** Told the folder of each reported flag that changed the store; the folder skip checks itself by it. */
  flagApplied?: (folder: string) => void;
}

/**
 * An outbound sender or recipient: a bare address, or a name with its address. Never a
 * `"Name <addr>"` string: nodemailer's parser splits a name holding a comma into two recipients.
 */
export type OutboundAddress = string | { name: string; address: string };

export interface OutboundMessage {
  from: OutboundAddress; to: OutboundAddress | OutboundAddress[]; subject: string;
  /**
   * Carbon and blind-carbon recipients, both DELIVERED (nodemailer flattens to+cc+bcc into the
   * SMTP RCPT list). The difference is in the HEADERS of the built message, not here: `cc` is
   * written as a `Cc:` header on both the delivered message and the Sent-folder copy; `bcc` is
   * written into NEITHER (nodemailer's default `keepBcc: false`). That header asymmetry — not any
   * omission at this seam — is what makes a Bcc blind. See `imap.ts#send` / `outboundToMail`.
   */
  cc?: OutboundAddress | OutboundAddress[]; bcc?: OutboundAddress | OutboundAddress[];
  text: string; html?: string;
  messageId?: string; inReplyTo?: string; references?: string | string[];
  /**
   * Extra RFC 5322 header fields, written onto both the delivered message and the Sent-folder
   * copy (one `Mail.Options` builds both — `outboundToMail`). Exists for one caller and one
   * header: an automatic reply must carry `Auto-Submitted: auto-replied` (RFC 3834 §5), which
   * stops another responder answering ours; a hand-composed send never sets it. Names pass to
   * nodemailer's `headers` verbatim and may NOT restate a field this seam owns
   * (From/To/Cc/Bcc/Subject/Message-ID/In-Reply-To/References): MailComposer would emit it twice,
   * and a duplicated `Message-ID` breaks the verify-by-Sent probe the crash-safe send depends on.
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * Files to send — the reason ohmail can attach without storing a byte. `outboundToMail` maps
   * these onto nodemailer's `attachments`, so one compiled message drives both the SMTP delivery
   * and the raw bytes appended to Sent (`imap.ts#send` → `buildRaw`). The bytes exist only in
   * this in-memory object for the life of the send — never a row in `attachments`, `drafts` or
   * anywhere else (§13.2/§14). Two producers: the compose form's own files, and a forward's
   * original parts, streamed from IMAP via `fetchPart` at send time. `content` is decoded bytes;
   * `cid` (forwarded inline parts only) keeps a related image resolving against the quoted HTML.
   */
  attachments?: OutboundAttachment[];
  /**
   * The letter's calendar part: an answer to an invitation (`invitation-reply.ts`), as an iTIP
   * REPLY. It is an alternative of the body, never a file: `outboundToMail` maps it by literal
   * keys onto a `text/calendar` alternative, so the delivered letter and the Sent
   * copy carry the same part. Absent on every other letter.
   */
  calendar?: OutboundCalendar;
}
/** A calendar part as the send path carries it: the method, and the text the reply writer gave. */
export interface OutboundCalendar {
  method: "REPLY" | "COUNTER" | "DECLINECOUNTER";
  text: string;
}
export interface OutboundAttachment {
  filename: string;
  contentType: string;
  content: Uint8Array;
  /** A `related` inline part's Content-ID, carried so a forwarded body's `cid:` refs still resolve. */
  cid?: string;
}
export type SendResult = {
  providerMessageId: string;
  sentLocator: NativeLocator;
  /**
   * The exact bytes AT `sentLocator` — the ones this send appended, or the server's own copy where
   * the server files submissions itself. One consumer, and the reason is an identity rule:
   * `identity.ts#messageFingerprint` derives identity from content via `normalizeMime` over raw
   * source, so `sent-record.ts#recordSentMessage` must fingerprint THESE bytes. Rebuilding from
   * the `OutboundMessage` drifts by a byte — a boundary string, a header fold — which is a
   * different fingerprint and a second `messages` row when the Sent copy is observed, permanently.
   */
  raw: Buffer;
} | {
  providerMessageId: string;
  /** Delivered, and the server's own Sent copy was not found in time: no locator, no bytes. */
  sentLocator: null;
  raw: null;
  /** `copy: "caller"`: the copy's bytes, for the caller to file with `fileSentCopy`. */
  unfiledCopy?: Buffer;
};

/**
 * How one `send` treats its Sent copy and the end of its upload. `copy: "inline"` (the default)
 * appends on the send's own connection; `"caller"` appends nothing and hands the bytes back.
 * `beforeRelease` runs after the last byte of the message and before the end-of-data mark: while
 * it has not resolved, the server cannot accept the message, and its rejection is a refusal.
 */
export interface SendOptions {
  copy?: "inline" | "caller";
  /** Prepare the caller's exact Sent MIME at the release gate. */
  prepareSentCopy?: boolean;
  beforeRelease?: (sentCopy?: Buffer) => Promise<void>;
  /** Aborted while the upload runs: it is stopped before its end-of-data mark (a refusal). Ignored after. */
  signal?: AbortSignal;
}

/** One attachment BLOB fetched on-demand from IMAP — bytes are NEVER persisted (§13.2/§14). */
export interface FetchedPart { contentType: string; filename: string | null; body: Uint8Array; }

/** A part handed to a sink chunk by chunk instead of buffered: its size and the sha256 of the bytes written. */
export interface StreamedPart { contentType: string; filename: string | null; bytes: number; sha256: string }

/**
 * What a TARGETED re-read of named UIDs found — see {@link MailboxAdapter.fetchByUid}.
 *
 * The three outcomes are disjoint and every named UID lands in exactly one of them, because the
 * caller has to close a durable record for each and "nothing came back" is not an answer it can
 * act on.
 */
export interface TargetedFetch {
  /** The epoch the server is reporting for this folder RIGHT NOW, as a decimal string. */
  uidValidity: string;
  /** Ingestable creates, in the same shape `changesSince` emits, `ownAuthored` stamped alike. */
  creates: Change[];
  /** Named, and the server has no message there any more. Expunged, or moved by the user. */
  absent: number[];
  /**
   * Named, present, and REFUSED WITHOUT DOWNLOADING — `RFC822.SIZE` is over `opts.maxBytes`.
   *
   * The point of the pre-check is that the two reachable failures are deterministic in the bytes,
   * so re-pulling a body only to have `normalizeMime` refuse it again costs the whole transfer for
   * an answer the size already gave.
   */
  oversize: number[];
}

/** Per-call controls for {@link MailboxAdapter.fetchByUid}. */
export interface FetchByUidOptions {
  /**
   * Report a UID as `oversize` rather than fetching it, from `RFC822.SIZE` alone. Omitted ⇒ every
   * named UID is fetched.
   */
  maxBytes?: number;
  /**
   * A UID over `MAX_RAW_MESSAGE_BYTES` comes back as a header-only create ({@link
   * Change.oversizeBytes}) instead of on `oversize`, as `changesSince` emits it. Only the retry
   * that heals written-off messages asks; a UID whose block did not arrive stays on `oversize`.
   */
  oversizeHeads?: boolean;
}

/** Per-call controls for {@link MailboxAdapter.fetchRaw}. */
export interface FetchRawOptions {
  /**
   * Refuse a message larger than this many bytes, rather than return part of one.
   *
   * Unlike {@link FetchPartOptions.maxBytes} this does NOT abandon the stream, and the
   * difference is the whole reason the two options are separate types — see
   * {@link MailboxAdapter.fetchRaw}. Omitted ⇒ 8 MiB.
   */
  maxBytes?: number;
}

/** Per-call controls for {@link MailboxAdapter.fetchPart}. */
export interface FetchPartOptions {
  /**
   * Abandon the download and throw `AttachmentTooLargeError` once this many bytes have arrived.
   *
   * Omitted ⇒ unbounded, which is the ONLY safe setting on a connection the caller intends to
   * reuse: tripping the ceiling abandons the stream mid-literal and leaves the socket unusable.
   * Pass it from a caller that owns a per-request connection and closes it; never from one
   * fetching several parts down the same socket.
   */
  maxBytes?: number;
}

export interface MailboxAdapter {
  connect(): Promise<void>;
  close(): Promise<void>;
  /**
   * An IMAP NOOP: ask this connection whether it still answers. A half-open link — socket up,
   * every command hanging, no `close`, no `error` — is invisible to {@link
   * ImapAdapterOpts.onConnectionError}, and the other detectors are clocks in minutes.
   * Deliberately unbounded: the caller owns the window, because a heartbeat's purpose is a
   * deadline shorter than every other command's. Abandoning the call leaves the command
   * outstanding, so pair it with {@link forceClose}. Optional: an adapter without it cannot be
   * probed, which is not the same fact as a connection that failed to answer.
   */
  noop?(): Promise<void>;
  /**
   * End this connection now, without a LOGOUT. IMAP commands are serialized, so {@link close}
   * queues its LOGOUT behind a hung command and waits out the hang it was escaping; destroying
   * the socket is also the only thing that ends that command. Optional, like {@link noop}.
   */
  forceClose?(): void;
  /**
   * The last moment this connection was heard from — the server's own bytes, not our writes. A
   * heartbeat alone cannot tell a busy link from a dead one: imapflow writes one command at a
   * time, so a NOOP issued during a long FETCH is not on the wire yet. What tells them apart is
   * whether the server is still talking — a streaming FETCH answers continuously, a half-open
   * link answers nothing. `null` means nothing heard yet — unknown, not silence. Optional, like
   * {@link noop}.
   */
  lastServerActivityAt?(): Date | null;
  capabilities(): Promise<ImapCapabilities>;
  /** Creates the `ohmail/*` tree an organizer files into; every CREATE and RENAME asks `door`. */
  ensureFolders(door: WriteDoor): Promise<void>;
  /** A helper folder was refused and still needs a successful probe. */
  organizerFoldersNeedCheck?(): boolean;
  organizerFolderRefused?(folder: string): boolean;
  /** Decline organizer work during the current folder retry delay. */
  checkOrganizerFolders?(): void;
  /**
   * Makes ONE of {@link OHMAIL_FOLDERS} again after a filing found it gone: `made`, or `exists`
   * when it is there. Throws for any other name before a command; CREATE only, asked at `door`.
   * Optional; an adapter without it never re-makes.
   */
  ensureOwnFolder?(canonical: string, door: WriteDoor): Promise<"made" | "exists">;
  /**
   * A legacy `ohmail/Reads` the last LIST named beside `ohmail/News`, which no read reaches, else
   * null. Optional, like {@link foldLegacyNews}; fakes keep compiling.
   */
  legacyNewsBeside?(): string | null;
  /** Sweep that folder into News (never DELETE it): the organizer's, under the lease; every write asks `door`. */
  foldLegacyNews?(door: WriteDoor): Promise<{ moved: number; acted: "merged" | "none"; refused: string | null }>;
  /**
   * Whether the legacy News locator repair may run (the pile at `ohmail/News`, no `ohmail/Reads`
   * listed beside it), with the attach it was read under; `null` otherwise. Optional: a fake that
   * lacks it never repairs.
   */
  legacyNewsRepairGate?(): { attach: number } | null;
  /** `budget` can only lower this call's bounds; a call it truncates is an ordinary truncated batch. */
  changesSince(cursor: ImapCursor, budget?: ChangeBudget): Promise<ChangeBatch>;
  /** `door` is asked before the MOVE, or once before a COPY-then-DELETE pair — see {@link WriteDoor}. */
  move(locator: NativeLocator, toFolder: string, door: WriteDoor): Promise<NativeLocator>;
  /**
   * File a group of messages sharing a source folder and destination in a handful of round trips
   * instead of a handful per message. `outcome: "batched"` means the folders end in the state
   * per-member {@link move} would have produced, `moved` naming where each landed; `"declined"`
   * means NOTHING WAS WRITTEN and the caller owes the whole group to `move`; `"moved_unmapped"`
   * means the server moved the mail and would not say where, so nothing was written and the
   * caller may NOT move it again. `gone` carries members whose UID the source no longer holds
   * ({@link MessageGoneError} reported, not thrown), so one vanished message does not cost the
   * group. A destination the server says is not there throws `DestinationMissingError`, nothing
   * written. At most {@link FILING_BATCH_MAX}. Optional; fakes keep compiling.
   */
  moveMany?(locators: readonly NativeLocator[], toFolder: string, door: WriteDoor): Promise<MoveManyResult>;
  /** The server path a canonical folder name addresses; both News spellings resolve to one folder. Optional. */
  toServerPath?(canonical: string): string;
  /* ── The USER-COMMANDED folder verbs (FOLDERS-SPEC.md stage 2) — executed only by the
   * worker's `folderOpsPass`, only from a recorded `folder_ops` command, under the organizer
   * lease. ohmail never creates, renames or deletes a folder on its own initiative. All four
   * OPTIONAL on `scanSentRecipients`' rule: an adapter without them simply cannot execute the
   * verbs (the pass fails the command honestly), and every fake keeps compiling. Canonical
   * `/`-joined paths throughout; the adapter owns the delimiter translation. */
  /** The mailbox's real hierarchy delimiter, discovered at connect — the folder-op pass's last name check. */
  hierarchyDelimiter?(): string;
  /**
   * IMAP CREATE, answering the canonical path that now EXISTS — a personal-namespace server
   * files a root-named CREATE under INBOX, and the caller must record where it landed.
   * Idempotent: "already exists" is the asked-for state.
   */
  createFolder?(canonical: string, door: WriteDoor): Promise<string>;
  /**
   * IMAP RENAME with the idempotent-completion arm: `"already"` when the source is gone AND the
   * target exists (a crash between the RENAME and the database swap, or the user's own client
   * did it) — the caller proceeds to the swap. `"conflict"`/`"gone"` are the honest refusals.
   */
  renameFolder?(from: string, to: string, door: WriteDoor): Promise<"renamed" | "already" | "conflict" | "gone">;
  /**
   * IMAP DELETE of a folder VERIFIED EMPTY SINCE THE SWEEP — `fence` is what {@link moveAll}
   * left behind, and the delete re-reads the folder immediately before issuing. RFC 3501's
   * DELETE takes messages with it, and never-expunge is the product rule, not a convention, so
   * everything but an unchanged, empty reading refuses. `"unverified"` fails closed (no fence,
   * or a server that will not answer); `"already"` is a folder somebody else removed.
   */
  deleteFolder?(
    canonical: string, fence: FolderSweepFence | null, door: WriteDoor,
  ): Promise<FolderDeleteOutcome>;
  /** A fresh EXAMINE on resumption. Null means the server did not answer. */
  readSweepFence?(folder: string): Promise<FolderSweepFence | "absent" | null>;
  /** The folder delete's sweep: move EVERYTHING in `folder` to `toFolder` (native \Trash). */
  moveAll?(folder: string, toFolder: string, door: WriteDoor): Promise<FolderSweepResult>;
  /**
   * Write the `\Seen` flag on one message — the other half of organize-in-place; without it
   * read-state never reached the mailbox in either direction. Called only by the worker's
   * `reconcileMailbox`, from a pending `flag_state` row, outside any transaction — the API never
   * opens IMAP. Idempotent by construction: STORE +FLAGS/-FLAGS on a message already carrying the
   * flag is a no-op on every server, so a crash between the IMAP write and the `observed_seen`
   * update costs one redundant STORE. `{ seen }` rather than a flag bag: `\Seen` is the only flag
   * the product has an opinion about. Throws {@link MessageGoneError} when the locator no longer
   * resolves — the same signal `move` raises. Once the STORE has left: `StoreRefusedError` when the
   * server answered and did not apply it, `StoreUnansweredError` when the answer was lost and it may
   * have landed. Any other throw means the STORE never left.
   */
  setFlags(locator: NativeLocator, flags: { seen: boolean }, door: WriteDoor): Promise<void>;
  /**
   * Distinct recipient addresses of the newest `limit` messages in the resolved Sent folder — the
   * raw material of the connect-time kickstart. People you have written to are people you know,
   * and `contacts` IS `knownSenders` (`drizzle-repo.ts`); importing them is the single move that
   * stops a virgin mailbox screening every thread reply. Read-only and non-creating, both
   * deliberately: it fetches envelopes under a mailbox lock, never moves, flags or appends, and
   * unlike the send path's `resolveSentFolder` it will NOT create a Sent folder — a mailbox
   * without one yields an empty list. Optional: the worker treats absence as no kickstart
   * available.
   */
  scanSentRecipients?(limit?: number): Promise<string[]>;
  /**
   * The newest Sent letters by their header lines and their parts' types, newest first: whom the
   * person wrote to, read once as an install starts to organize a mailbox, so the gate knows these
   * people before it judges their mail. Reads only, and creates no folder. Ends at `limit` letters or
   * after about `forMs`, with what it has: each page is as long as the line has shown it can carry in
   * the time left. Optional: without it they are learned as the Sent folder is imported.
   */
  recentSentHeads?(limit: number, forMs: number): Promise<SentHead[]>;
  /**
   * Re-read named UIDs of one folder — the targeted retry of the durable failure ledger. Not a
   * rescan, and it cannot be: a written-off UID is behind the Sent watermark, and holding the
   * watermark below it for ever grows the enumeration range without bound, pulling the poison
   * body every cycle. Naming the UID makes the retry cost one fetch and lets the watermark
   * advance. Not {@link fetchRaw}: the ingest path needs the bytes AND the server's `\Seen` —
   * guess `false` on the user's own sent mail and it comes back unread. Returns the same {@link
   * Change} the create path carries, so a retried message runs `planChange`/`commitChange`
   * byte-identically. Read-only (`BODY.PEEK[]`). Optional; absence degrades, never errors.
   */
  fetchByUid?(
    folder: string, uids: readonly number[], opts?: FetchByUidOptions,
  ): Promise<TargetedFetch>;
  /**
   * Resolve the provider's native `\Junk` and `\Trash` for the three user-commanded writes — see
   * the product rule above {@link PASSIVE_EXCLUDED_SPECIAL_USE}. SPECIAL-USE first, then the
   * {@link JUNK_BY_NAME}/{@link TRASH_BY_NAME} belts on the canonical leaf, `\Noselect` and the
   * `ohmail` namespace excluded, and nothing is ever created — see {@link SpecialFolders} for why
   * a null answer is the honest one. Read-only: one LIST and no other command. Optional; a caller
   * treats absence as both null, the documented fallbacks.
   */
  findSpecialFolders?(): Promise<SpecialFolders>;
  /**
   * The folder's UIDVALIDITY, UIDNEXT and EXISTS: this pass's LIST-STATUS reading when the server
   * gave one, else one STATUS. Request fresh keys to bypass the LIST snapshot. Read-only.
   * Optional; absence reads as `unanswered`.
   */
  folderKeys?(folder: string, opts?: { fresh?: boolean }): Promise<FolderKeysAnswer>;
  /**
   * Which of `uids` the folder still holds under `uidValidity`: bounded `UID SEARCH UID <set>` under
   * one lock, never ALL, never a FETCH, never a write. A refused or partial read, a changed epoch
   * or a lost selection answers `unanswered`; a re-numbered folder `renumbered`. Optional.
   */
  uidsHeld?(folder: string, uidValidity: string, uids: readonly number[]): Promise<UidsHeldAnswer>;
  /**
   * Which of `messageIds` no letter in the folder carries under `uidValidity`: bounded `UID SEARCH`
   * (an OR of `HEADER Message-ID`) per group, then the hits' envelopes, never a write. A letter
   * counts as carrying an id as the server matches it, a substring in any case, so a near or forged
   * id only keeps one; an id it cannot search for is never named. A refused or partial read, a
   * changed epoch or a lost selection answers `unanswered`. Optional.
   */
  messageIdsGone?(folder: string, uidValidity: string, messageIds: readonly string[]): Promise<MessageIdsGoneAnswer>;
  /**
   * Where in `folder` each asked letter is, proved by its own bytes: a Message-ID only nominates
   * (an OR of `HEADER Message-ID` per group, then the hits' envelopes), and a candidate is the letter
   * when its bytes give the stored dedup key (a legacy key is verified as ingest verifies it). One
   * proven copy is `found`; no letter carrying the id is `absent`; anything else (none or two proven,
   * a nameless or unreadable hit, a bound reached, no Message-ID) is `undecided`. Read-only, one
   * lock; a refused or partial read, or an epoch that moved under it, answers `unanswered`. Optional.
   */
  findLetters?(folder: string, asks: readonly LetterAsk[]): Promise<FindLettersAnswer>;
  watch(onSignal: () => void): Promise<() => Promise<void>>;
  /**
   * Re-establish what {@link watch} set up — INBOX selected, IDLE running — after other
   * operations moved the selection. The worker calls this at the end of every cycle visit;
   * without it the IDLE sits on whichever folder the last SELECT landed on and an INBOX arrival
   * emits nothing — a dead push channel that looks exactly like a slow one (measured: p50 194 s
   * arrival to mirror while watching). Optional; a backend without it relies on its own `watch`
   * semantics. A no-op before `watch` and after its unwatch.
   */
  rearmWatch?(): Promise<void>;
  send(msg: OutboundMessage, opts?: SendOptions): Promise<SendResult>;
  /**
   * Fetch a single MIME part's BLOB on-demand. Bytes are NEVER persisted.
   *
   * `opts.maxBytes` aborts the transfer mid-stream and POISONS THE CONNECTION — see
   * {@link FetchPartOptions.maxBytes}. Optional third parameter so existing fakes keep compiling.
   */
  fetchPart(locator: NativeLocator, partId: string | null, opts?: FetchPartOptions): Promise<FetchedPart>;
  /**
   * The message's MIME tree as the server declares it (BODYSTRUCTURE), for the attachment door's
   * repair of an older row's section. Read-only, under the same epoch guard as {@link fetchPart}.
   * `null` when the server holds no such message or answered no structure. Optional; a door
   * without it cannot repair and refuses as it always has.
   */
  fetchStructure?(locator: NativeLocator): Promise<MimeStructure | null>;
  /**
   * The whole RFC822 message, exactly as the server holds it. Read-only, never persisted. Its own
   * method because {@link fetchPart} is per-MIME-part; `download(uid, "")` reaches the right
   * branch only through an undocumented property of imapflow's internals. Never marks anything
   * read: imapflow emits `BODY.PEEK[]` for a source fetch, the only wire form it can produce. The
   * ceiling REFUSES — a short read is never returned; a message missing its tail biases a
   * sensitivity decision toward nothing-to-see-here. The connection survives: unlike {@link
   * FetchPartOptions.maxBytes}, this stops at a chunk boundary, safe on the worker's IDLE
   * connection. Optional; absence means the backend cannot re-read a message.
   */
  fetchRaw?(locator: NativeLocator, opts?: FetchRawOptions): Promise<Uint8Array>;
}

/** A folder's keys: equal keys under one epoch mean no arrival and no expunge since. */
export interface FolderKeys { uidValidity: string; uidNext: number; messages: number }
export type FolderKeysAnswer = { k: "keys"; keys: FolderKeys } | { k: "absent" } | { k: "unanswered" };
/** {@link MailboxAdapter.uidsHeld}'s answer; `present` holds only UIDs that were asked. */
export type UidsHeldAnswer = { k: "held"; uidValidity: string; present: ReadonlySet<number> }
  | { k: "renumbered"; uidValidity: string } | { k: "absent" } | { k: "unanswered" };
/** {@link MailboxAdapter.messageIdsGone}'s answer: the asked Message-IDs, spelled as asked, that no letter there carries. */
export type MessageIdsGoneAnswer = { k: "read"; uidValidity: string; gone: ReadonlySet<string> }
  | { k: "renumbered"; uidValidity: string } | { k: "absent" } | { k: "unanswered" };
/** One letter {@link MailboxAdapter.findLetters} looks for: the stored identity a copy must prove. */
export interface LetterAsk {
  /** The caller's key for its verdict. */
  key: string;
  messageIdHeader: string | null;
  /** `messages.dedup_key` as stored. */
  dedupKey: string;
  /** The columns a legacy key is verified against. */
  legacy: LegacyIdentityColumns;
}
export type LetterVerdict = { k: "found"; locator: NativeLocator } | { k: "absent" } | { k: "undecided" };
/** {@link MailboxAdapter.findLetters}'s answer: a verdict per asked key, under the folder's epoch. */
export type FindLettersAnswer = { k: "read"; uidValidity: string; verdicts: ReadonlyMap<string, LetterVerdict> }
  | { k: "absent" } | { k: "unanswered" };
