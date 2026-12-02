/**
 * Opening a mailbox on this phone: the form's fields in, a running engine and a client bound
 * to it out. Providers, ports and TLS are decided before this module; mail is decided by the
 * engine — what is here is the composition and its two honest refusals. The engine is a
 * pre-bundled artifact (`local-engine.ts` states the rule), so `startEngine` is a parameter:
 * importing the engine's source would undo the bundling, and the door is offered exactly
 * where the artifact resolves ({@link standaloneAvailable}) — never a dead control. The
 * password passes through into `imap.auth.pass` and nowhere else — no log, no refusal
 * argument, no mirror; only the engine may keep it, sealed under `kek.ts`'s key ring.
 */
import { asAuthHint, authHintPreset, portMeansImplicitTls, type AuthHint } from "@ohmail/client-engine";
import { LOCAL_ENGINE_ORIGIN } from "./boot";
import { faultDetail, refuse, type Refusal } from "../refusal";
import type { EngineLogSink } from "./engine-log";
import { portRefusal, senderNameOf, type GateBlock, type StandaloneFields } from "../ui/standalone-form";

/**
 * WHAT ASKING FOR THIS PHONE ANSWERED — four states, named, and no `null` among them.
 *
 * `held` and `refused` are separate because only one is worth a sentence: a live foreign holder is
 * the ordinary state of a phone whose mailbox a laptop organizes, and collapsed, the claim watch
 * would write "we could not start organizing" under that chip once a minute. `unreadable` is the
 * fourth and is not `refused` either — the door says it exactly where it could not see whether
 * anybody holds the mailbox, and the sentence there is "try again". It must never arrive as
 * `claimed`. `refused` is what is left: everything else the door said.
 */
export type ClaimHereOutcome =
  | "claimed" | "held" | "unreadable"
  /** Held, and this person's consent was recorded without a claim: their next Start takes it. */
  | "held_consented"
  /** Held, over a mailbox this install organized: its claim watch takes it back by itself. */
  | "held_returns"
  /** The gate refused for a reason fixed on the mail server or the phone's clock — the desktop row's sentence. */
  | GateBlock
  | "refused";

/**
 * WHO IS ASKING — the engine's own word, mirrored. A person's `press` (Settings' Start) carries
 * their consent; the claim `watch` carries none, and over a mailbox nobody consented to on this
 * phone the engine answers `refused` and writes nothing.
 */
export type ClaimHereBy = "press" | "watch";

/**
 * WHAT THE PERSON'S STOP SETTLED — the engine's own three answers, mirrored here.
 *
 * `released` is the only one a caller may act on as "the mailbox has been let go": the claim is
 * out of the mail server's records and the row has recorded the stop. `not_organizing` is a
 * mailbox with nothing to give up, and `refused` covers both a route that said no and a cycle
 * that could not confirm the claim left. A boolean collapsed the last two into the first, so the
 * notification came down over a phone that was still organizing.
 */
export type StopOrganizingOutcome = "released" | "not_organizing" | "refused";

/**
 * The running engine, as this app uses it. Structural, because the bundle is not typed — every
 * member here is a claim about the artifact, and `test/engine-bundle-loads.test.ts` reads them
 * off a real booted one rather than off this declaration. The first three are the client's
 * seam and the next two name the mailbox it serves. The last three are the background half's:
 * `handBack` and `resume` are the acts `background.ts` drives at every app-state edge, and
 * `runtimes` is the three-answer read the claim watch and the reader check both ask.
 */
export interface StandaloneEngine {
  handle(req: Request): Promise<Response>;
  sessionToken: string;
  stop(): Promise<void>;
  /**
   * WHOSE MAILBOX THIS IS, in the engine's own words — half of the mirror's owner key.
   *
   * Read off the booted engine and never composed here, for `boot.ts`'s reason: the mirror is named
   * `(origin, accountId)`, so an id this app invented would key a SECOND copy of the one mailbox
   * this phone holds. This door mounts no `/auth/session`, which is where every paired door's
   * client reads the same fact.
   */
  accountId: string;
  /** The mailbox this install serves. The notification names it; nothing logs it. */
  address: string;
  /** Remove this install's claim on every mailbox and leave the rows alone. */
  handBack(): Promise<readonly { mailboxId: string; released: number | null }[]>;
  /** The hand-back's latch alone: drains stop at their next cycle edge, nothing is released. */
  leave(): void;
  /**
   * DISCARD THE PASSWORD THIS ENGINE SEALED FOR ITSELF — the refused launch's second effect.
   *
   * The seal is written at attach, before anything dials, and `resolveLogin` lets the STORE win:
   * a launch the app could not record leaves a credential that beats the next press's corrected
   * form. The engine already removes it on the refusals IT decides (`mailbox_open_seal_discarded`);
   * this is the same act for the one the APP decides, and the only caller is that refusal.
   */
  forgetStoredLogin(): Promise<boolean>;
  /**
   * WHERE THE MAILBOX'S SERVERS ARE, as its stored credentials record them — host, port and TLS
   * mode for each, never a password. `smtp: null` is no outgoing server; `null` is none stored.
   */
  serverSettings(): Promise<PhoneServerSettings | null>;
  /** Force one gated cycle per mailbox, so the lease is re-read now. */
  resume(): Promise<readonly { mailboxId: string; served: number }[]>;
  /**
   * ASK FOR THIS PHONE — the consent, recorded, and the gate asked now.
   *
   * A METHOD on the engine and not a request this app composes, and that is structural: the
   * privacy census admits a transport and a URL in six named files, and the organizer session is
   * not one of them. The app presses a verb; the engine's own door presses its own route.
   *
   * `held` is the refusal that matters and it is the ORDINARY answer for a phone whose mailbox
   * another machine organizes — see {@link ClaimHereOutcome}. `by` is required: {@link ClaimHereBy}.
   */
  claimHere(opts: { by: ClaimHereBy }): Promise<ClaimHereOutcome>;
  /** The row's own answer to "does a live foreign claim hold this mailbox" — no press. */
  heldElsewhere(): Promise<boolean | null>;
  /**
   * What Stop and remove would drop from the store: decisions waiting for the settings question
   * (`answer`), behind a newer ohmail's copy (`newer`), or `none`; `null` where it cannot say. Optional:
   * an engine bundle without it answers nothing, and the confirm asks. `leaving`: the removal's read after
   * its hand-back, the store against the last copy written, with no shortcut.
   */
  settingsLeftOnlyHere?(opts?: { leaving?: boolean }): Promise<"answer" | "newer" | "none" | null>;
  /**
   * THE PERSON'S STOP, WHERE A RELAUNCH CAN STILL READ IT.
   *
   * NOT {@link handBack}, and the difference is the whole of rows 1 and 3 of the device run.
   * `handBack` removes the claim and leaves the row saying organizer, because it serves an app
   * leaving the foreground and the next resume must take the mailbox back with no press. A
   * person's stop is the opposite instruction, so it goes through the release the ROW records —
   * and a reader with no press never re-enters the gate, on this launch or any later one.
   */
  stopOrganizing(): Promise<StopOrganizingOutcome>;
  /**
   * THE ENGINE'S OWN HARDENED LOGGER, FOR THE APP'S BACKGROUND HALF — the sink's return trip.
   *
   * The app hands a DESTINATION at launch ({@link StandaloneDeps.logSink}) and may never build a
   * logger; this is the other end of that seam. `background.ts` decides what happens to the
   * mailbox at every app-state edge and had no channel at all, so every decline was invisible in
   * `adb logcat` and was read off the mail server's wire instead. The caller names the event and
   * the fields; the ENGINE decides what may be in the line. Never an address.
   */
  readonly log: (event: string, detail: Record<string, unknown>) => void;
  /**
   * What each mailbox reports — the row's answer, not the gate's optimism.
   *
   * `heldBy` is the OTHER install's name when this one has stood down, and `reason` is WHY it stood
   * down (`organized_elsewhere:<kind>`). Both are needed and neither replaces the other: a claim
   * that named nothing leaves `heldBy` null, and so does a relaunch reading the stand-down off its
   * own row — so a panel branching on the name alone calls both of those a free mailbox and says
   * `Nothing organizes this mailbox` about a mailbox another machine holds. `reason` is the fact
   * "somebody else has it"; `heldBy` is who, where the claim said.
   */
  runtimes(): {
    organizer: Record<string, {
      organizing: boolean;
      heldBy: string | null;
      reason: string | null;
      /**
       * THE PERSON'S STOP STILL STANDING ON THE ROW — ISO 8601, or `null`.
       *
       * `organizing` answers what the engine's pass may ARRANGE, and a pass carrying out a release
       * arranges nothing whether or not the claim actually left the mailbox. So this is the only
       * field that separates a stop the mail server honoured from one it refused, and the panel
       * and the press both read it rather than inferring a stop from `organizing: false`.
       */
      releaseRequestedAt: string | null;
      /**
       * IS THIS MAILBOX CLAIMED BY THIS INSTALL — the instruction, not the pass's progress.
       *
       * `organizing` flips one IMAP round trip after the claim is already standing in
       * `ohmail/_meta`, so in that window it reads exactly as a mailbox nobody has consented to.
       * This is the fact the background arm decides on: true from the moment the gate is entitled
       * to the lease, false once the claim leaves or where it was never ours.
       */
      claimed: boolean;
      /** `sibling_lapse`: a copy of this install holds the claim and the stop waits for it to lapse. */
      releaseRefusal?: "sibling_lapse" | null;
      /** Why the gate last refused to read the lease (`meta_folder_full`, …), or `null`; absent on older engines. */
      unreadableReason?: string | null;
      /**
       * The last look at the claims: `none` read no holder, `null` (or absent) did not look. Absent
       * reads as not looked, so an engine that predates the field keeps the stand-down's sentence.
       */
      holderState?: "held" | "stopped" | "none" | null;
      /**
       * WHAT LETTING THE MAILBOX GO LEFT IN ITS SETTINGS DOCUMENT — on the stop's own record only.
       * `kept_other`: a newer ohmail's document stands; `not_saved`: the write failed.
       */
      settingsLeft?: "saved" | "kept_other" | "not_saved";
      /**
       * A PERSON'S REFUSED PRESS WAITS: once the claims it was refused over lapse unrenewed, the claim
       * watch's next press carries it out. Absent on an engine older than the field.
       */
      joinWaits?: boolean;
    }>;
    /**
     * CAN THIS INSTALL REACH THE MAIL SERVER RIGHT NOW — the engine's own connection facts, which
     * this type did not carry while the engine had been serving them all along.
     *
     * `organizer` answers who files the mailbox; this answers whether anything can. The two are
     * different questions with different remedies, and dropping this half is why the phone's only
     * sentence through a measured two-and-a-half-minute outage was the freshness stamp — true,
     * and useless. `unreachableSince` is the FIRST observation of the current outage, never the
     * latest attempt.
     */
    connection: Record<string, {
      reachable: boolean;
      unreachableSince: Date | null;
      signInRefused: boolean;
      /**
       * NO PASSWORD ON THIS PHONE FOR THIS MAILBOX — the state a runtime that never dialled has,
       * which is neither reachable nor an outage. Optional because this declaration is a claim
       * about an UNTYPED artifact: an engine bundle older than the field carries none, and
       * absent must read as "the engine did not say" rather than as a password to ask for.
       */
      needsCredential?: boolean;
      /**
       * NOTHING HAS DIALLED THIS RUNTIME ON THIS LAUNCH — a password sealed onto a skipped launch
       * is dialled by the next one. Optional for `needsCredential`'s reason; absent reads as dialled.
       */
      dialled?: boolean;
      /** THE SERVER'S CERTIFICATE WAS REFUSED — optional for `needsCredential`'s reason. */
      certificateRefused?: boolean;
      /**
       * SINCE WHEN THE ENGINE HOLDS ITS WRITE-OFFS: mail kept failing to save on this phone, so it
       * stopped setting messages aside and the folder waits. Optional for `needsCredential`'s
       * reason; absent or null reads as not held.
       */
      writeOffsHeldSince?: Date | null;
      /** SINCE WHEN THIS PHONE'S OWN STORE HAS REFUSED THE MAIL; read with the hold. Absent reads as answering. */
      storeFaultSince?: Date | null;
      /** HOW MANY MESSAGES THIS PHONE SET ASIDE and has not read since. Absent reads as none. */
      setAside?: number;
      /** THE SETTINGS DOCUMENT CANNOT BE KEPT (a read or a write keeps failing); absent or unconfirmed reads as none. */
      profileBlocked?: { code: string | null; confirmed: boolean } | null;
      /**
       * AND WHAT THE FIRST SYNC OF THIS MAILBOX PRODUCED — `pending`, `finished`, or
       * `produced_nothing_readable`. The third is the one no surface could report: a drain came
       * back, not one message reached the mirror, and every other field here says the install is
       * fine. Typed as a string rather than the engine's union because this declaration is a
       * claim about an UNTYPED artifact — `test/engine-bundle-loads.test.ts` reads the members off
       * a booted one — and a union here would be this app asserting the engine's closed set.
       */
      firstSync: string;
    }>;
  };
}

/**
 * WHERE THE ENGINE'S OWN DIAGNOSTIC LINES GO — a sink, on both entries.
 *
 * The engine writes one finished JSON line per event and this is where it goes; `engine-log.ts`
 * holds the whole argument for why the app supplies a DESTINATION and never a `Diagnostic` it
 * would have to compose fields for. Without it a phone's engine wrote nothing anywhere, so every
 * device-only defect had to be read off the mail server's wire and the ones that never reach the
 * wire could not be read at all.
 */
export type StartPhoneEngineLogging = { logSink?: EngineLogSink };

/** One server's coordinates, as {@link StandaloneEngine.serverSettings} answers them. */
export interface PhoneServer { readonly host: string; readonly port: number; readonly secure: boolean }
export interface PhoneServerSettings { readonly imap: PhoneServer; readonly smtp: PhoneServer | null }

/** The engine's composition root, as the artifact exports it. */
export type StartPhoneEngine = (deps: {
  exec: unknown;
  imap: {
    host: string;
    port: number;
    secure: boolean;
    auth: { user: string; pass: string };
    smtp?: { host: string; port: number; secure: boolean };
  };
  address: string;
  /** The name the mailbox's letters carry; seeds its row on first open. Absent: the bare address. */
  displayName?: string;
  machineName: string;
  installId: string;
  keks?: Record<number, string>;
  /** This build's commit, the engine's version label — see {@link StandaloneDeps.buildCommit}. */
  buildCommit?: string;
} & StartPhoneEngineLogging) => Promise<StandaloneEngine>;

/**
 * THE ENGINE STORE'S UPGRADE AS IT GOES — before each owed entry, how many of this open's owed
 * entries are done of how many, and whether the store is fresh. The artifact's `onMigrating`.
 */
export interface StoreMigrating { readonly applied: number; readonly pending: number; readonly fresh: boolean }

/**
 * The relaunch's entry — the same engine, started from what it sealed for itself. No `imap`
 * and no `address`: a phone's credential form exists once, and every later launch has only the
 * store — the first launch seals the typed password beside the coordinates it was proved
 * against, and a launch given neither dials with both. So this app keeps no mailbox password
 * anywhere; the one copy is the engine's own sealed row, under the key ring `kek.ts` holds in
 * the keystore. `no-credential` is a state, not a failure: a store with nothing sealed has no
 * mailbox to open, and the door that renders this says so.
 */
export type StartPhoneEngineFromSealed = (deps: {
  exec: unknown;
  machineName: string;
  installId: string;
  keks?: Record<number, string>;
  onMigrating?: (progress: StoreMigrating) => void;
  buildCommit?: string;
  /** The copy of the store taken before it crosses into 2.0 (`store-copy.ts`); a throw refuses the open. */
  beforeMajorUpgrade?: () => Promise<void>;
} & StartPhoneEngineLogging) => Promise<
  | { kind: "started"; engine: StandaloneEngine } | { kind: "no-credential" }
  /** The store holds more than one mailbox: none was opened, none removed. */
  | { kind: "several-mailboxes" }
>;

/**
 * WHAT OPENING THE PLATFORM ANSWERED, AS THIS DOOR TAKES IT — the verdict, never the ready half.
 *
 * `openLocalEnginePlatform` has always returned both arms, and this seam was typed as the pair
 * alone while the dynamic import cast the module to that shape. So a platform that REFUSED — an
 * unreadable key ring, a removal still owed — handed back `exec: undefined`, the engine threw on
 * it, and a refusal already carrying a deck key reached the screen as "opening the mailbox
 * stopped". A refusal is only as real as the pipeline it runs through. `exec` stays `unknown`:
 * this module names none of the engine's types and the wider store type is assignable to it.
 */
export type StandalonePlatform =
  | { kind: "ready"; exec: unknown; keks: Record<number, string> }
  | { kind: "refused"; reason: Refusal };

/** What this module needs of the app. Each one is a seam the suite drives directly. */
export interface StandaloneDeps {
  /** The artifact's composition root, or `null` where this build carries no engine. */
  startEngine: StartPhoneEngine | null;
  /** The engine's own store and key ring — `openLocalEnginePlatform`'s answer. {@link StandalonePlatform}. */
  platform: () => Promise<StandalonePlatform>;
  /** How this phone names itself in the claim. The holder line on somebody's desktop reads it. */
  machineName: () => string;
  /** This install's durable id, from the app's install marker. Never the store's account id. */
  installId: () => Promise<string>;
  /**
   * WHERE THE ENGINE'S LINES GO. `undefined` and it writes nothing, which is what a phone did.
   *
   * A seam like every other member here, so a case can read the exact lines a dial produced
   * instead of asserting that a channel was passed.
   */
  logSink?: EngineLogSink;
  /**
   * THIS BUILD'S COMMIT (`EXPO_PUBLIC_COMMIT`, the same one the engine artifact carries), handed
   * to the engine as its build identity. The sync loop labels a written-off message with it, and
   * a message the device could not store is read again by the next build only where the label
   * changes. Absent: the engine's own `dev`, the same on every build.
   */
  buildCommit?: string;
  /** The platform's network reading (`net/network-door.ts#networkNow`): an offline phone is told so. */
  network?: () => "online" | "offline" | "unknown";
  /**
   * LIST THE STORE A REFUSED CONNECT FOUND HOLDING ANOTHER MAILBOX, under its account, where no row
   * names it — so the refusal's "in Servers" is true. Listed, never opened and never deleted.
   */
  listHeld?: (accountId: string) => Promise<void>;
}

/**
 * IS THERE A FOURTH DOOR IN THIS BUILD? The artifact decides, and nothing else does.
 *
 * A `false` here is what makes the chooser show three doors. It is deliberately not a capability
 * flag somebody can set: a build whose engine is absent cannot organize whatever a flag says.
 */
export const standaloneAvailable = (deps: Pick<StandaloneDeps, "startEngine">): boolean =>
  deps.startEngine !== null;

/**
 * THE IMAP CONFIG THE ENGINE IS GIVEN — `secure` from the PORT, never from the form's switch.
 *
 * This is the same derivation `enterLocalDoor` makes on the desktop, and it is the reason the
 * form's TLS control sets the port rather than a flag of its own: two places deciding whether a
 * socket starts encrypted is one place too many for a password.
 */
export function imapConfigFor(fields: StandaloneFields): {
  host: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string };
  smtp?: { host: string; port: number; secure: boolean };
} {
  const imapPort = Number(fields.imapPort);
  const smtpPort = Number(fields.smtpPort);
  const base = {
    host: fields.imapHost.trim(),
    port: imapPort,
    secure: portMeansImplicitTls(imapPort),
    /* The login is the address. The desktop's form offers a separate username for the mailboxes
       whose login differs; this one does not, so there is nothing here that could disagree. */
    auth: { user: fields.address.trim(), pass: fields.password },
  };
  return fields.smtpHost.trim().length > 0 && Number.isFinite(smtpPort)
    ? {
        ...base,
        smtp: { host: fields.smtpHost.trim(), port: smtpPort, secure: portMeansImplicitTls(smtpPort) },
      }
    : base;
}

/**
 * How this phone names itself in the claim — a constant, deliberately not a deck string. The
 * value is written into the organizer claim in the mailbox, read back by every install, and
 * rendered on somebody else's desktop as the holder line. It must not depend on the language:
 * `claimFrom` recognises this install's own claim by name, so a deck-read name would change on
 * a language switch and the phone would stop recognising its own claim. And it is data leaving
 * this app, like an address — the reader sees the other client's `readerLabel("<name>")`
 * around it, in the reader's own language.
 */
export const PHONE_CLAIM_NAME = "ohmail on a phone";

/**
 * HOW LONG A CLAIM THIS PHONE COULD NOT GIVE BACK GOES ON BLOCKING THE MAILBOX.
 *
 * Every install honours one staleness window and the desktop's is the fleet's
 * (`DEFAULT_STALE_AFTER_MS`, and the invariant is that no tier configures its own). The app may
 * not import the lease — the privacy census holds the engine behind the connection layer — so the
 * number is spelled here and PINNED against the lease's own constant by
 * `test/phone-claim-lapse-minutes.test.ts`, which is what keeps it from becoming a second answer
 * to "when can my laptop have the mailbox".
 */
export const CLAIM_LAPSES_AFTER_MINUTES = 10;

/**
 * IS THIS PROFILE ROW THE MAILBOX THIS PHONE OPENED ITSELF? The ORIGIN decides, and nothing else.
 *
 * Answered here rather than in the screen that asks, because a screen may not reach `engine/boot.ts`
 * — the privacy census holds the connection layer as the one door to the engine seam, and the
 * chooser importing the origin would have been a screen naming the engine's address. Both readings
 * that depend on it (the row's name, and whether a token-less row means "re-pair") are one question.
 */
export const organizesHere = (profile: { origin: string }): boolean =>
  profile.origin === LOCAL_ENGINE_ORIGIN;

/** What the form does next. A refusal carries the engine's own words, or the missing-field one. */
export type StandaloneOutcome =
  | { ok: true; door: StandaloneEngine }
  | { ok: false; reason: Refusal };

/**
 * Why a dial failed, as far as this app may judge it. The engine refuses a launch the mail
 * server answered with a no and rethrows the server's own error, carrying imapflow's two
 * flags; these predicates read them, and they are the whole of what this app decides about a
 * dial. Not imports: the engine arrives pre-bundled, so `credentialsRefused`/`tlsRefused`
 * cannot be named from here — a second reading of a published flag is not a second decision.
 * `test/standalone-door.test.ts` pins the pair by behaviour against a refusing server. The
 * `cause` walk and hop bound are the engine's: the adapter wraps, and reading only the
 * outermost error would answer `false` for the wrapped shape this exists to recognise.
 */
const flagged = (err: unknown, flag: "authenticationFailed" | "tlsFailed" | "certificateRefused" | "upgradeFailed"): boolean => {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    if ((e as Record<string, unknown>)[flag] === true) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
};

/** The server answered and rejected the sign-in. A password, not a network. */
export const signInRefused = (err: unknown): boolean => flagged(err, "authenticationFailed");

/** The server offered no encrypted way in on that port, or one that could not be trusted. */
export const encryptionRefused = (err: unknown): boolean => flagged(err, "tlsFailed");

/** The narrower half of the one above: this phone would not accept the server's certificate. */
export const certificateRefused = (err: unknown): boolean => flagged(err, "certificateRefused");

/**
 * THE OUTGOING SERVER'S ANSWER AT CONNECT — the engine's `submissionRefused` property, read
 * the way the two flags above are read (cause walk, hop bound). Its own property rather than a
 * flag, so an SMTP sign-in refusal is never worded as the incoming one.
 */
export function submissionRefused(err: unknown): "auth" | "tls" | "unreachable" | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const why = (e as Record<string, unknown>).submissionRefused;
    if (why === "auth" || why === "tls" || why === "unreachable") return why;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Which certificate refusal the TLS shim read (`certificateKind`), in the desktop probe's words. */
export type CertificateKind = "untrusted" | "hostname_mismatch" | "expired" | "not_yet_valid";
const CERTIFICATE_KINDS: ReadonlySet<unknown> = new Set(["untrusted", "hostname_mismatch", "expired", "not_yet_valid"]);

/** The shim's `certificateKind`, read like the flags (cause walk, hop bound); `null` where it said none. */
export function certificateKindOf(err: unknown): CertificateKind | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const kind = (e as Record<string, unknown>).certificateKind;
    if (CERTIFICATE_KINDS.has(kind)) return kind as CertificateKind;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * WHY THE PROVIDER REFUSED THE SIGN-IN — the engine's `authHint` stamp (a closed word, on a refused
 * sign-in at a host whose provider says why), read like the flags (cause walk, hop bound); `null`
 * where it stamped none or a word outside the set.
 */
export function authHintOf(err: unknown): AuthHint | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const hint = asAuthHint((e as Record<string, unknown>).authHint);
    if (hint !== null) return hint;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** A hinted refusal's sentence, its provider's names from the table and never from this file. */
function authHintRefusal(hint: AuthHint): Refusal {
  const preset = authHintPreset();
  const account = preset.account ?? preset.label;
  switch (hint) {
    case "app_password_required": return refuse("standaloneAuthAppOnly", preset.label, account);
    case "invalid": return refuse("standaloneAuthInvalid", preset.label, account);
    case "web_login": return refuse("standaloneAuthWebLogin", preset.label, account);
    case "imap_disabled": return refuse("standaloneAuthImapDisabled", preset.label, account);
    case "workspace_blocked": return refuse("standaloneAuthWorkspaceBlocked", preset.label, account);
  }
}

/**
 * THE INCOMING SERVER CONNECT COULD NOT SIGN IN TO — the engine's `incomingUnreachable` property:
 * a dial that failed for a reason other than a refused password or encryption, or no answer in time.
 */
export function incomingUnreachable(err: unknown): "unreachable" | "timeout" | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const why = (e as Record<string, unknown>).incomingUnreachable;
    if (why === "unreachable" || why === "timeout") return why;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * THIS PHONE'S STORE HOLDS ANOTHER MAILBOX — the engine's `anotherMailboxHeld` property, read like the
 * flags (cause walk, hop bound), with the store's account id; `null` where the engine said no such thing.
 */
export function anotherMailboxHeld(err: unknown): { heldAccountId: string } | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const r = e as Record<string, unknown>;
    if (r.anotherMailboxHeld === true) return { heldAccountId: typeof r.heldAccountId === "string" ? r.heldAccountId : "" };
    e = r.cause;
  }
  return null;
}

/**
 * THE OUTGOING SERVER'S REFUSED CERTIFICATE — the engine's `submissionCertificate` property (the
 * probe's certificate kind, or `refused` where it read none), cause walk and hop bound as above.
 */
export function submissionCertificateOf(err: unknown): CertificateKind | "refused" | null {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    const kind = (e as Record<string, unknown>).submissionCertificate;
    if (kind === "refused" || CERTIFICATE_KINDS.has(kind)) return kind as CertificateKind | "refused";
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** An imapflow error code anywhere on the cause chain: `STARTTLS_INJECTION`, `UPGRADE_TIMEOUT`. */
function codeIn(err: unknown, code: string): boolean {
  for (let e: unknown = err, hops = 0; e !== null && e !== undefined && hops < 8; hops++) {
    if ((e as Record<string, unknown>).code === code) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** The outgoing server's certificate: a name to fix is the SMTP host's; the server's own faults read as the incoming ones. */
function smtpCertificateRefusal(kind: CertificateKind | "refused"): Refusal {
  if (kind === "hostname_mismatch") return refuse("standaloneSmtpCertificateName");
  return kind === "refused" ? refuse("standaloneSmtpCertificateRefused") : certificateRefusal(kind);
}

/** A refused certificate's sentence by kind — the desktop's (`mailbox-service.ts`); none read is the generic one. */
function certificateRefusal(kind: CertificateKind | null): Refusal {
  switch (kind) {
    case "untrusted": return refuse("standaloneCertificateUntrusted");
    case "hostname_mismatch": return refuse("standaloneCertificateName");
    case "expired": return refuse("standaloneCertificateExpired");
    case "not_yet_valid": return refuse("standaloneCertificateNotYetValid");
    default: return refuse("standaloneCertificateRefused");
  }
}

/**
 * Open it. Two refusals before the engine is asked anything, and after that the engine's own.
 *
 * The host check is here rather than on the button because a refusal that names the missing field
 * is a better sentence than a control that will not press — see `mayConnect`'s note. Nothing is
 * retried and nothing is cached: a second press composes again from the fields as they now stand.
 */
export async function openStandaloneMailbox(
  fields: StandaloneFields,
  deps: StandaloneDeps,
): Promise<StandaloneOutcome> {
  const start = deps.startEngine;
  if (start === null) return { ok: false, reason: refuse("standaloneNoEngine") };
  const imap = imapConfigFor(fields);
  if (imap.host.length === 0) return { ok: false, reason: refuse("standaloneNoHost") };
  /* BOTH PORTS, before anything dials — the rule the fields wear while they are typed. */
  const port = portRefusal(fields);
  if (port !== null) return { ok: false, reason: port };
  const name = senderNameOf(fields.name ?? "");
  if (name === undefined) return { ok: false, reason: refuse("standaloneNameRefused") };
  try {
    const platform = await deps.platform();
    /* ITS OWN REASON, PASSED THROUGH. See {@link StandaloneDeps.platform}: the alternative is a
       keyed refusal rewritten as a driver's exception on an undefined store handle. */
    if (platform.kind === "refused") return { ok: false, reason: platform.reason };
    const engine = await start({
      exec: platform.exec,
      imap,
      address: imap.auth.user,
      ...(name !== null ? { displayName: name } : {}),
      machineName: deps.machineName(),
      installId: await deps.installId(),
      keks: platform.keks,
      /* ABSENT rather than `undefined` when this app has no sink: the engine spreads on presence
         (`exactOptionalPropertyTypes`), and an `undefined` member would read as a channel. */
      ...(deps.logSink !== undefined ? { logSink: deps.logSink } : {}),
      ...(deps.buildCommit !== undefined ? { buildCommit: deps.buildCommit } : {}),
    });
    return { ok: true, door: engine };
  } catch (err) {
    /* ── THE TWO ANSWERS A MAIL SERVER GAVE, WORDED AS THIS APP'S OWN SENTENCES ──────────────
     *
     * Both arrive as the server's own error, and neither may be shown as one: an English library
     * message inside a German screen is the defect `refusal.ts` exists for, and the sentence a
     * person needs here is about their password or their port, not about STARTTLS. So each becomes
     * a KEYED refusal with no arguments — which also means neither can carry the password. */
    /* NOT A SERVER'S ANSWER AND FIRST OF ALL: the store holds another mailbox, nothing was dialled. */
    const held = anotherMailboxHeld(err);
    if (held !== null) {
      await deps.listHeld?.(held.heldAccountId).catch(() => undefined);
      return { ok: false, reason: refuse("standaloneAlreadyOpen") };
    }
    /* The outgoing server FIRST: its refusal is its own error, and each answer names that field. */
    const outgoing = submissionRefused(err);
    if (outgoing === "auth") return { ok: false, reason: refuse("standaloneSmtpSignInRefused") };
    if (outgoing === "tls") {
      const certificate = submissionCertificateOf(err);
      return { ok: false, reason: certificate !== null ? smtpCertificateRefusal(certificate) : refuse("standaloneSmtpNoEncryption") };
    }
    /* Nothing below this line is a server's answer, so an offline phone hears that first. */
    const offline = deps.network?.() === "offline";
    if (outgoing === "unreachable") return { ok: false, reason: refuse(offline ? "standaloneOffline" : "standaloneSmtpUnreachable") };
    if (signInRefused(err)) {
      /* The provider said why (`authHint`): its own sentence; else the generic one. */
      const hint = authHintOf(err);
      return { ok: false, reason: hint !== null ? authHintRefusal(hint) : refuse("standaloneSignInRefused") };
    }
    /* Before the encryption arm: a refused certificate is encrypted, and "try port 993" is false.
       By kind where the platform said which, as the desktop says it. */
    if (certificateRefused(err)) return { ok: false, reason: certificateRefusal(certificateKindOf(err)) };
    /* An upgrade the server offered and that went wrong is not a server without encryption. */
    if (codeIn(err, "STARTTLS_INJECTION")) return { ok: false, reason: refuse("standaloneStarttlsInjected") };
    if (codeIn(err, "UPGRADE_TIMEOUT")) return { ok: false, reason: refuse("standaloneStarttlsTimeout") };
    /* The TLS shim's stamp: the switch broke after the server offered it (`shims/tls.js`). */
    if (flagged(err, "upgradeFailed")) return { ok: false, reason: refuse("standaloneStarttlsFailed") };
    if (encryptionRefused(err)) return { ok: false, reason: refuse("standaloneNoEncryption") };
    if (offline) return { ok: false, reason: refuse("standaloneOffline") };
    /* A server Connect could not sign in to: the address and port, never the password's sentence. */
    if (incomingUnreachable(err) !== null) return { ok: false, reason: refuse("standaloneImapUnreachable") };
    /* `faultDetail`, never `String(err)`: it words a fault THIS APP authored (a store fault
       becomes a keyed refusal, rendered in the reader's language at the moment it is shown) and
       quotes anybody else's verbatim. The password is in neither — it is not in any argument this
       module builds. */
    return { ok: false, reason: refuse("standaloneRefused", faultDetail(err)) };
  }
}

/* ══ OPENING IT AGAIN, AFTER THE APP WAS KILLED ════════════════════════════════════════════════
 *
 * The door above runs once, behind a form. This runs on every launch after it, from the connection
 * layer, over a stored profile row — and it composes the same three things in the same order, with
 * the credential coming from the engine's own sealed row instead of from a field.
 */

/** What the relaunch needs of the app. The same shape {@link StandaloneDeps} has, minus the form. */
export interface ReopenDeps {
  /** The artifact's relaunch entry, or `null` where this build carries no engine. */
  startFromSealed: StartPhoneEngineFromSealed | null;
  /** The engine's own store and key ring — `openLocalEnginePlatform`'s answer. {@link StandalonePlatform}. */
  platform: () => Promise<StandalonePlatform>;
  machineName: () => string;
  /** This install's durable id, from the app's install marker. Never the store's account id. */
  installId: () => Promise<string>;
  /** See {@link StandaloneDeps.logSink}. A relaunch has no screen, so it needs it more. */
  logSink?: EngineLogSink;
  /** The store's upgrade, handed through to the screen that waits on it. See {@link StoreMigrating}. */
  onMigrating?: (progress: StoreMigrating) => void;
  /** See {@link StandaloneDeps.buildCommit}: the relaunch hands the same identity. */
  buildCommit?: string;
  /**
   * The copy of the store a relaunch takes before the store crosses into 2.0, over the platform's
   * own store handle. Only a relaunch can owe it: a first open has no store to copy.
   */
  beforeMajorUpgrade?: (exec: unknown) => Promise<void>;
}

/** The relaunch's answer. A refusal is a keyed sentence, never a fall-through to the chooser. */
export type ReopenOutcome =
  | { ok: true; door: StandaloneEngine }
  | { ok: false; reason: Refusal };

/**
 * OPEN THE MAILBOX THIS PHONE ALREADY HOLDS. Three refusals, each naming a different absence.
 *
 * The engine's own `no-credential` is the one worth a sentence of its own: it means the profile row
 * says this phone organizes a mailbox and the engine's store says nothing was ever sealed — a
 * disagreement between the two stores, which the person resolves by taking the door again.
 */
export async function reopenStandaloneMailbox(deps: ReopenDeps): Promise<ReopenOutcome> {
  const start = deps.startFromSealed;
  if (start === null) return { ok: false, reason: refuse("standaloneNoEngine") };
  try {
    const platform = await deps.platform();
    // Same pass-through as the door press — a relaunch has no screen to ask again, so it needs it more.
    if (platform.kind === "refused") return { ok: false, reason: platform.reason };
    const started = await start({
      exec: platform.exec,
      machineName: deps.machineName(),
      installId: await deps.installId(),
      keks: platform.keks,
      ...(deps.logSink !== undefined ? { logSink: deps.logSink } : {}),
      ...(deps.onMigrating !== undefined ? { onMigrating: deps.onMigrating } : {}),
      ...(deps.buildCommit !== undefined ? { buildCommit: deps.buildCommit } : {}),
      ...(deps.beforeMajorUpgrade !== undefined
        ? { beforeMajorUpgrade: () => deps.beforeMajorUpgrade!(platform.exec) } : {}),
    });
    if (started.kind === "no-credential") {
      return { ok: false, reason: refuse("standaloneNoSealedCredential") };
    }
    if (started.kind === "several-mailboxes") {
      return { ok: false, reason: refuse("standaloneSeveralMailboxes") };
    }
    return { ok: true, door: started.engine };
  } catch (err) {
    /* `faultDetail` for `openStandaloneMailbox`'s reason: it words a fault this app authored as a
       keyed refusal and quotes anybody else's verbatim. No password is in any argument this
       function builds — it never has one. */
    return { ok: false, reason: refuse("standaloneRefused", faultDetail(err)) };
  }
}
