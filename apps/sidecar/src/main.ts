import { realpathSync } from "node:fs";
import { type Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isMainThread, workerData } from "node:worker_threads";
import { blankRepairModeFrom } from "@trafficflow/core/mail";
import { makeDnsDkimKeys } from "@trafficflow/core/adapters/dkim-keys";
import type { QuitReport, Sidecar, SidecarConfig } from "./engine.js";
import { isTailnetOrigin } from "./cloud-origin.js";
import { armFirstPageGate } from "./first-page-gate.js";
import type { CloudSidecar, CloudSidecarConfig } from "./cloud-engine.js";
import {
  createAdmission, maybeHoldStoodDownPort, maybeStartHostListener, type HostListener,
} from "./host-listener.js";
import { maybeStartLanListener, type LanListener } from "./host-lan.js";
import { draftFilesHere } from "./draft-files-here.js";
import { createHostPower } from "./host-power.js";
import { nodeLoopDelay } from "./loop-delay.js";
import { encodeFrame, PROTOCOL_VERSION } from "./frame.js";
import { serveOverStdio, type StdioHost } from "./host.js";
import { createSidecarLog, createSidecarLogger, diagnosticFor, type Diagnostic } from "./log.js";
import { resolveVitalsIntervalMs } from "./vitals.js";
import type { PhaseHeader } from "./protocol.js";
import { BAKED_ENGINE_VERSION } from "./release-version.js";

/**
 * The runnable sidecar — the process the desktop shell spawns (`node --import tsx src/main.ts` in
 * dev, `node dist/main.js` packaged). stdin/stdout are the transport; stderr is the only place
 * anything may be said out loud. STDOUT PURITY IS A MECHANISM, not a convention: one stray
 * `console.log` injects bytes into the middle of a length-prefixed frame with no resync point — the
 * peer reads the next header as a preamble and the connection is finished, its symptom pointing
 * nowhere near the cause. So {@link claimStdout} takes the real `write` for the frame writer and
 * REPLACES `process.stdout.write` with one forwarding to stderr; it cannot cover a direct write to
 * fd 1 (nothing here does — imapflow is `logger: false`), and the redirect is pinned by tests.
 */

/**
 * Capture the real stdout for the frame stream, then point `process.stdout` at stderr. The sink is a
 * genuine `Writable` that delegates to the captured `write` and PROPAGATES BACKPRESSURE: `_write`'s
 * callback is withheld until the underlying stream drains, so `write()` returns false exactly when
 * the real one does — `FrameWriter` depends on it, or a 32 MB response buffers in userland. Two
 * shapes were wrong and are recorded so they are not retried: a prototype clone overriding only
 * `write` (the `on("drain")` listener registers on the CLONE, so the writer waits for a drain that
 * never arrives and the sidecar hangs), and `fs.createWriteStream("", { fd: 1 })` (`destroy()`
 * closes fd 1 even with `autoClose: false`). Delegating to `process.stdout` reuses Node's pipe handling.
 */
export function claimStdout(): Writable {
  const real = process.stdout;
  const realWrite = real.write.bind(real);

  const sink = new Writable({
    // Small, so backpressure is felt promptly rather than after a megabyte of slack.
    highWaterMark: 64 * 1024,
    write(chunk: Buffer, _enc, cb) {
      const flushed = realWrite(chunk, (err) => {
        if (err) cb(err);
        else if (flushed) cb();
      });
      if (!flushed) real.once("drain", () => cb());
    },
  });
  real.on("error", (err) => sink.destroy(err));
  ignoreEpipe(sink);

  const toStderr = ((chunk: unknown, encoding?: unknown, cb?: unknown): boolean => {
    const done = typeof encoding === "function" ? encoding : cb;
    process.stderr.write(
      chunk as string | Uint8Array,
      typeof encoding === "string" ? (encoding as BufferEncoding) : undefined,
    );
    if (typeof done === "function") (done as () => void)();
    return true;
  }) as typeof real.write;
  real.write = toStderr;

  return sink;
}

/**
 * Narrate the boot down the wire — `phase` frames, so the window can say what the wait is. The
 * engine's constructor runs BEFORE `serveOverStdio` exists, exactly the stretch these describe, so
 * they are written straight to the claimed stdout. The invariant that makes that safe: a phase frame
 * may be written only while this process is SINGLE-VOICED — after `claimStdout` and before
 * `serveOverStdio` attaches. `encodeFrame` produces one buffer and a phase frame carries no body, so
 * each write is atomic; once the host's `FrameWriter` interleaves multi-write frames a second writer
 * would corrupt the stream. The emitter is handed only to the constructors, which return before the
 * host is built. Best-effort both ways — a write failure means the parent is gone, an old shell skips it.
 */
export function bootPhaseEmitter(
  stdout: Writable,
): (phase: string, progress?: { applied: number; pending: number }) => void {
  return (phase: string, progress?: { applied: number; pending: number }): void => {
    // The counts ride the frame only when the phase has them (`migrating`), so an ordinary
    // phase's bytes are what they were and a shell that skips them loses nothing.
    const header: PhaseHeader = progress
      ? { v: PROTOCOL_VERSION, t: "phase", phase, applied: progress.applied, pending: progress.pending }
      : { v: PROTOCOL_VERSION, t: "phase", phase };
    try {
      stdout.write(encodeFrame(header));
    } catch {
      /* the pipe is gone; the transport reports that, not the narration */
    }
  };
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(`${name} is required. The shell passes the mailbox it owns; the sidecar invents nothing.`);
  }
  return v;
}

/** `OHMAIL_KEK_V<n>`, n >= 1, no leading zeros. `OHMAIL_KEK` is the unversioned spelling of v1. */
const KEK_VAR_RE = /^OHMAIL_KEK_V([1-9][0-9]*)$/;
const KEK_HEX_RE = /^[0-9a-f]{64}$/i;

/**
 * The key ring the host hands over, from the environment it spawned this process with. `OHMAIL_KEK`
 * is one key, version 1 — the spelling a shell that never rotated passes; `OHMAIL_KEK_V1 …
 * OHMAIL_KEK_Vn` lets a SECOND key exist beside it, which is what rotation is. Three rules, each a
 * failure otherwise debugged at length: versions are CONTIGUOUS from 1 (a gap is the version some
 * stored row needs, so accepting it defers a startup failure into an unopenable mailbox); `OHMAIL_KEK`
 * and `OHMAIL_KEK_V1` may not DISAGREE (a host that does not know its own key); and EMPTY is absent
 * (a launcher materializing every variable as `""` must not look like a broken key). A value is
 * validated and converted, never echoed.
 */
function keksFromEnv(env: NodeJS.ProcessEnv): Record<number, Buffer> {
  const hex = new Map<number, string>();
  const set = (version: number, value: string, name: string): void => {
    if (!KEK_HEX_RE.test(value)) {
      throw new Error(`${name} must be 64 hex characters (a 32-byte AES-256 key)`);
    }
    const seen = hex.get(version);
    if (seen !== undefined && seen.toLowerCase() !== value.toLowerCase()) {
      throw new Error(
        `OHMAIL_KEK and OHMAIL_KEK_V${version} are both set and differ. Pass one spelling of ` +
          "each key version; two different values for one version is a host that cannot know " +
          "which key its stored credentials were sealed under",
      );
    }
    hex.set(version, value);
  };

  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.trim() === "") continue;    // "" counts as absent
    if (name === "OHMAIL_KEK") set(1, value.trim(), name);
    else {
      const m = KEK_VAR_RE.exec(name);
      if (m) set(Number(m[1]), value.trim(), name);
    }
  }
  if (hex.size === 0) return {};

  const versions = [...hex.keys()].sort((a, b) => a - b);
  for (let i = 0; i < versions.length; i++) {
    if (versions[i] !== i + 1) {
      throw new Error(
        `key versions must be contiguous from 1: OHMAIL_KEK_V${i + 1} is missing ` +
          `(found ${versions.map((v) => `V${v}`).join(", ")}). The missing version is the one ` +
          "some stored credential needs, so this is refused at startup rather than at the mailbox",
      );
    }
  }
  return Object.fromEntries(versions.map((v) => [v, Buffer.from(hex.get(v)!, "hex")]));
}

/** Build the configuration from the environment the shell sets; the key lookup is the entry's own. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<SidecarConfig, "dkimKeys"> {
  const user = env.OHMAIL_IMAP_USER ?? required("OHMAIL_IMAP_USER");
  const keks = keksFromEnv(env);
  // NOT `required`, and this is the change that makes a restart survivable: after the launch on
  // which the user types it, the password lives encrypted in the local store and the environment
  // carries only the key. A launch with neither is not an error either — the engine serves the
  // mirror and the shell asks for a password.
  const pass = env.OHMAIL_IMAP_PASS;
  // THE BLANK REPAIR'S MODE, the hosted worker's variable and parser: an unknown value refuses the
  // boot by name, because a mistyped `off` read as the default would repair.
  const blankRepair = blankRepairModeFrom(env.OHMAIL_BLANK_REPAIR);
  if (blankRepair === null) {
    throw new Error("OHMAIL_BLANK_REPAIR must be off, dry or apply; unset it to repair");
  }
  return {
    dataDir: env.OHMAIL_DATA_DIR ?? required("OHMAIL_DATA_DIR"),
    ...(env.OHMAIL_ATTACHMENT_STAGING_DIR ? { attachmentStagingDir: env.OHMAIL_ATTACHMENT_STAGING_DIR } : {}),
    // The files of drafts, kept beside the store. `open` turns them on, as a server's own variable does for its accounts;
    // `closed` is the way out of it, as there: no new file, and what is here is still sent, read, taken off and cleaned up.
    ...(env.OHMAIL_DRAFT_FILES === "open" || env.OHMAIL_DRAFT_FILES === "closed"
      ? { draftFiles: draftFilesHere(env.OHMAIL_DATA_DIR ?? required("OHMAIL_DATA_DIR"), env.OHMAIL_DRAFT_FILES === "open") } : {}),
    imap: {
      host: env.OHMAIL_IMAP_HOST ?? required("OHMAIL_IMAP_HOST"),
      port: Number(env.OHMAIL_IMAP_PORT ?? 993),
      secure: env.OHMAIL_IMAP_SECURE !== "0",
      auth: { user, ...(pass ? { pass } : {}) },
      // The send server — host, port and TLS from the shell, authenticated with the SAME login. One
      // credential per mailbox: `user`/`pass` are the IMAP login's, not a second SMTP secret, so
      // there is deliberately no `OHMAIL_SMTP_USER`/`_PASS`; the password is sealed once (the KEK
      // ring above, the stored-login block in `engine.ts`). `pass` is present only on the launch the
      // user types it — after that the send adapter reads the sealed credential from the store, the
      // same precedence the IMAP side follows. `secure` is implicit TLS: `true` for 465, `false` for
      // 587 STARTTLS, and the shell spells the false case "0" exactly, so unset means secure.
      ...(env.OHMAIL_SMTP_HOST
        ? {
            smtp: {
              host: env.OHMAIL_SMTP_HOST,
              port: Number(env.OHMAIL_SMTP_PORT ?? 587),
              secure: env.OHMAIL_SMTP_SECURE !== "0",
              ...(pass ? { auth: { user, pass } } : {}),
            },
          }
        : {}),
    },
    ...(env.OHMAIL_MAILBOX_ADDRESS ? { address: env.OHMAIL_MAILBOX_ADDRESS } : {}),
    // The shell's first door before it is saved, and the launch that saves it (`first-door.ts`):
    // each exactly `1`, as host mode's knob.
    ...(env.OHMAIL_DOOR_PENDING === "1" ? { doorPending: true } : {}),
    ...(env.OHMAIL_DOOR_SAVE === "1" ? { doorSave: true } : {}),
    ...(env.OHMAIL_POLL_MS ? { pollIntervalMs: Number(env.OHMAIL_POLL_MS) } : {}),
    // The operator's authority path, for the link and server check this engine answers too.
    ...(env.OHMAIL_OPERATOR_CA_FILE?.trim()
      ? { operatorCaFile: env.OHMAIL_OPERATOR_CA_FILE.trim() }
      : {}),
    // The heartbeat window, on `OHMAIL_POLL_MS`'s idiom: absent means the product default, and
    // the ENGINE rules on the value. Unlike the host knobs below, a garbage value here REFUSES
    // the boot (`resolveHeartbeatTimeoutMs`) — `Number("garbage")` is NaN, and a NaN window would
    // declare every mailbox unreachable on every poll, which is a misconfiguration wearing an
    // outage's clothes rather than a degraded feature.
    ...(env.OHMAIL_HEARTBEAT_MS ? { heartbeatTimeoutMs: Number(env.OHMAIL_HEARTBEAT_MS) } : {}),
    // Composed only when set: an ordinary launch passes nothing and the engine's apply stands.
    ...(env.OHMAIL_BLANK_REPAIR?.trim() ? { blankRepair } : {}),
    /* HOW OFTEN THE ENGINE WRITES ITS OWN MEMORY DOWN. Absent is the shipped five minutes, and
       a measurement run shorter than that reads no figure of the engine's own — which is why
       every recorded reading of this app so far came from an external sampler. The value is
       ruled on by `resolveVitalsIntervalMs`, which refuses a garbage or out-of-range one by
       name at boot: a knob that quietly fell back to the default would have a short run report
       the default's silence as the app's own reading. */
    ...(env.OHMAIL_ENGINE_VITALS_MS?.trim()
      ? {
          vitalsIntervalMs: resolveVitalsIntervalMs(
            "OHMAIL_ENGINE_VITALS_MS",
            env.OHMAIL_ENGINE_VITALS_MS,
          ),
        }
      : {}),
    ...(Object.keys(keks).length > 0 ? { keks } : {}),
    // ── HOST MODE (Phase 3) — three knobs, all of them the shell's, none of them required ────
    //
    // `OHMAIL_HOST_MODE` arms on the EXACT string "1" and nothing else: the same
    // absent-must-not-select-the-dangerous-branch rule as `SidecarConfig.hostMode`, spelled for
    // an environment where every value is a string. `OHMAIL_HOST_ORIGIN` is the served MagicDNS
    // origin and `OHMAIL_HOST_PORT` the loopback port `tailscale serve` targets. Deliberately NO
    // validation here beyond "present": a garbage value must degrade host mode with a surfaced
    // reason, never kill the stdio door, and `resolveHostConfig` (engine-side) is the one place
    // that rules on the values — `Number("garbage")` is NaN, which it refuses by name.
    ...(env.OHMAIL_HOST_MODE === "1" ? { hostMode: true } : {}),
    ...(env.OHMAIL_HOST_ORIGIN?.trim() ? { hostOrigin: env.OHMAIL_HOST_ORIGIN.trim() } : {}),
    ...(env.OHMAIL_HOST_PORT?.trim() ? { hostPort: Number(env.OHMAIL_HOST_PORT) } : {}),
    // The packaged host-client build this door serves to a phone — the fourth knob, resolved by
    // the shell from its own bundle resources (`OHMAIL_DATA_DIR`'s idiom: a path the shell
    // knows, handed at spawn). Same no-validation rule as the three above: `host-static.ts`
    // probes it once and a missing build degrades to API-only with a logged reason.
    ...(env.OHMAIL_HOST_ASSETS?.trim() ? { hostAssetsDir: env.OHMAIL_HOST_ASSETS.trim() } : {}),
    // The LAN fallback's one knob — the operator-chosen interface address. Same
    // no-validation rule again: `resolveLanBind` (engine-side) is the one place that rules on
    // the value, and a refusal degrades the LAN half alone with `host_lan_config_invalid`.
    ...(env.OHMAIL_LAN_BIND?.trim() ? { lanBind: env.OHMAIL_LAN_BIND.trim() } : {}),
    // WHICH BUILD THE SHELL THAT SPAWNED THIS IS. Not validated here either: `/health` publishes
    // it as it stands, including the literal `unknown` a shell built from an identity-less tree
    // bakes, because a build that cannot name itself and a launch that was never told are
    // different answers and the reader of `/health` is owed both.
    ...(env.OHMAIL_BUILD_COMMIT?.trim() ? { buildCommit: env.OHMAIL_BUILD_COMMIT.trim() } : {}),
  };
}

/**
 * The stand-down knob, read APART from `configFromEnv` because it composes nothing: no route, no
 * handler and no state of the engine changes. `OHMAIL_HOST_STAND_DOWN=<port>` says no door opens
 * on this port and it must stay held; `resolveStandDownPort` is the one place that rules on the
 * value, and it refuses the knob outright on a launch that serves an origin from that port.
 */
export function standDownFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { loopbackDoor?: boolean; standDownPort?: number } {
  return {
    ...(env.OHMAIL_HOST_MODE === "1" && env.OHMAIL_HOST_ORIGIN?.trim() ? { loopbackDoor: true } : {}),
    ...(env.OHMAIL_HOST_STAND_DOWN?.trim()
      ? { standDownPort: Number(env.OHMAIL_HOST_STAND_DOWN) }
      : {}),
  };
}

/**
 * The Cloud configuration — and the refusal that makes the safe branch STRUCTURAL. Cloud mode
 * mirrors a hosted account and never opens IMAP, not enforced by the ABSENCE of IMAP settings: the
 * presence of ANY non-empty `OHMAIL_IMAP_*` is a hard refusal, so a launcher materializing every
 * variable, or a stale IMAP block, cannot quietly hand this process a mailbox to organize. With the
 * import census over `cloud-engine.ts`, an install in this mode cannot become a second organizer.
 * `OHMAIL_CLOUD_ACCESS_TOKEN`/`_REFRESH_TOKEN` are optional (tests, headless); in steady state the
 * pair lives sealed on disk and only `OHMAIL_KEK` is in the environment, and a launch with neither
 * is not a refusal — the engine serves the sign-in surface, so this requires a URL and address only.
 */
export function cloudConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CloudSidecarConfig {
  const imapPresent = Object.entries(env)
    .filter(([name, value]) => name.startsWith("OHMAIL_IMAP_") && (value ?? "").trim() !== "")
    .map(([name]) => name);
  if (imapPresent.length > 0) {
    throw new Error(
      `OHMAIL_MODE=cloud refuses to start because ${imapPresent.sort().join(", ")} is set. Cloud ` +
        "mode mirrors a hosted account and never opens IMAP; the safe branch is chosen by " +
        "construction, not by the absence of a value, so an IMAP setting present here is a " +
        "misconfiguration rather than an instruction.",
    );
  }
  const access = env.OHMAIL_CLOUD_ACCESS_TOKEN;
  const refresh = env.OHMAIL_CLOUD_REFRESH_TOKEN;
  const keks = keksFromEnv(env);
  // Which door this is, and it is the PIN that says so. A paired door is configured with NO mailbox
  // address (a pairing link names a computer, and which mailboxes it reads is the host's answer),
  // while every other cloud door names a mailbox and an absent address there is a mirror belonging
  // to nobody — a hard refusal, since `enforceMirrorOwner` rests on that value. The discriminator is
  // `OHMAIL_HOST_PIN`, NOT the absence of the address: reading "no address" as "the paired door"
  // would turn a hosted launch that lost its address into a silently address-less mirror. The pin is
  // a POSITIVE fact the shell writes only for this door and refuses without the flavor (`config.rs`),
  // so a door carrying one is paired by construction, not by inference.
  // The one paired door with no pin is a tailnet name, and the shell says that one by its own flag.
  const tailnetDoor = env.OHMAIL_TAILNET_DOOR === "1";
  if (tailnetDoor && !isTailnetOrigin(env.OHMAIL_CLOUD_URL ?? "")) {
    throw new Error("OHMAIL_TAILNET_DOOR is for a computer on a tailnet, an https address ending in .ts.net.");
  }
  const pairedDoor = tailnetDoor || (env.OHMAIL_HOST_PIN ?? "").trim() !== "";
  const address = env.OHMAIL_MAILBOX_ADDRESS?.trim();
  /* THE PENDING DOOR is the other positive fact that admits no address: the hosted door booted for
     the browser approval, whose first claim adopts the account and writes `OHMAIL_DOOR_FILE`. Exactly
     `1`, and never beside an address or a pin — one of the two would be stale. */
  const pendingDoor = env.OHMAIL_IDENTITY_PENDING === "1";
  const doorFile = env.OHMAIL_DOOR_FILE?.trim() ?? "";
  if (pendingDoor && (address || pairedDoor)) {
    throw new Error(
      "OHMAIL_IDENTITY_PENDING names a door waiting for its account, and an address or a pin is " +
        "set beside it; one of the two is stale, so this launch refuses rather than guess.",
    );
  }
  if (pendingDoor && doorFile === "") {
    throw new Error("OHMAIL_IDENTITY_PENDING needs OHMAIL_DOOR_FILE, where its claim writes the door.");
  }
  return {
    dataDir: env.OHMAIL_DATA_DIR ?? required("OHMAIL_DATA_DIR"),
    ...(env.OHMAIL_ATTACHMENT_STAGING_DIR ? { attachmentStagingDir: env.OHMAIL_ATTACHMENT_STAGING_DIR } : {}),
    cloudUrl: env.OHMAIL_CLOUD_URL ?? required("OHMAIL_CLOUD_URL"),
    /* `null` AND NEVER `""`. An empty string is an address that was configured and is blank, which
       `sameOwner` matches against nothing — a mirror recorded that way is discarded on every
       launch, which is the failure this whole change exists to avoid. */
    address: pendingDoor ? null : pairedDoor ? address ?? null : address || required("OHMAIL_MAILBOX_ADDRESS"),
    ...(pendingDoor ? { identityPending: { doorFile } } : {}),
    ...(env.OHMAIL_MAILBOX_DISPLAY_NAME ? { displayName: env.OHMAIL_MAILBOX_DISPLAY_NAME } : {}),
    ...(access && refresh ? { tokens: { accessToken: access, refreshToken: refresh } } : {}),
    ...(env.OHMAIL_POLL_MS ? { pollIntervalMs: Number(env.OHMAIL_POLL_MS) } : {}),
    ...(Object.keys(keks).length > 0 ? { keks } : {}),
    // The paired desktop's fingerprint — the door that opens another machine's mailbox. Present only
    // when the shell wrote a desktop-host door, and what makes every connection this engine opens a
    // pinned one (`CloudSidecarConfig.hostPin`). ABSENT means unpinned, right for the hosted and
    // self-hosted doors and never a fallback for this one: a desktop-host door with no pin cannot
    // authenticate what answers, so the shell writes the two together and the door refuses a link
    // with no fingerprint. NO VALIDATION here beyond "present and not blank" — the value's shape is
    // `host-pin-probe.ts`'s to rule on, and a mismatch refuses the connection with an actionable
    // sentence, better than a launch dying here with a parse error.
    ...(env.OHMAIL_HOST_PIN?.trim() ? { hostPin: env.OHMAIL_HOST_PIN.trim() } : {}),
    ...(tailnetDoor ? { tailnetDoor } : {}),
    // WHERE THE OPERATOR'S CERTIFICATE AUTHORITY IS — the shell's one path, the file its launch
    // composes, so the probe and the refusal read and name that file (`operator-ca-fetch.ts`).
    ...(env.OHMAIL_OPERATOR_CA_FILE?.trim()
      ? { operatorCaFile: env.OHMAIL_OPERATOR_CA_FILE.trim() }
      : {}),
  };
}

/**
 * A GONE SHELL DOES NOT END THE ENGINE MID-CLOSE. Its input ending answers the window's held
 * session wait, and that frame meets a closed pipe; so does the next log line. Node reports each
 * EPIPE as an `error` event, and with nobody listening the process died before its store was
 * closed. Both are dropped here — the frame writer still sees its failed write, and the shutdown
 * already under way finishes. Anything that is not EPIPE still ends the process, as it did.
 * Measured on Linux; which error Windows reports for a pipe nobody reads is not.
 */
export function ignoreEpipe(stream: NodeJS.EventEmitter): void {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") throw err;
  });
}

/**
 * HOW LONG THE ENGINE TAKES TO LEAVE, AT MOST, ONCE ASKED — the shell's own grace (`STOP_GRACE`,
 * `engine.rs`). With the shell alive nothing changes: it kills at the same moment. With it gone,
 * nothing else bounded a stuck close, and that engine kept its data-directory lock and its renewal
 * clock past the next launch.
 */
export const SHUTDOWN_DEADLINE_MS = 5_000;

/**
 * THE QUIT'S PLAN, inside that grace (`Sidecar.stop`). The passes and the search backfill get
 * `QUIT_PASS_MS`, then the store closes: its wait for running calls ends at `QUIT_STORE_WAIT_MS`
 * and Postgres' shutdown gets `QUIT_STORE_CLOSE_RESERVE_MS` after that. The claim releases and
 * LOGOUTs run beside it until `QUIT_GOODBYE_MS`. Held: store wait + reserve <= goodbye <= deadline
 * - 500 ms. A clean close on a slow server measured 15 s when every goodbye ran before the store
 * close. The reserve is measured: Postgres' shutdown on a large seeded test store took 1.5 to 3.7 s
 * with a thousand messages written since the open, 0.2 to 0.55 s with none, so the passes get 1 s
 * rather than the grace growing.
 */
export const QUIT_PASS_MS = 1_000;
export const QUIT_STORE_WAIT_MS = 1_500;
export const QUIT_STORE_CLOSE_RESERVE_MS = 3_000;
export const QUIT_GOODBYE_MS = 4_500;
/**
 * …AND THE DOORS' REQUESTS keep the store until they end or this instant: the deadline less the
 * measured close reserve. A request is what the person pressed — a send whose finalize records it
 * `sent`, a removal whose wipe takes the mail off this computer — and one cut at `QUIT_PASS_MS`
 * delivered the message and recorded it pending, or answered a removal 503 with its mail left on
 * disk. Only a request still running holds the close; with none in flight the store closes as the
 * passes let go. Past this the request is a goodbye until `QUIT_GOODBYE_MS`, and the store records
 * nothing more for it.
 */
export const QUIT_REQUESTS_MS = SHUTDOWN_DEADLINE_MS - QUIT_STORE_CLOSE_RESERVE_MS;

let shutdownDeadline: ReturnType<typeof setTimeout> | null = null;

/**
 * Start the shutdown's clock, once. Armed when the input ENDS — a request still in flight holds
 * `host.finished()`, so a clock started inside `shutdown` might never start — and by every other way
 * in. Not unref'd: it is the one thing that must still fire when nothing else keeps this process up.
 */
function armShutdownDeadline(log: Diagnostic, reason: string, inFlight: () => number): void {
  if (shutdownDeadline !== null) return;
  shutdownDeadline = setTimeout(() => {
    log("shutdown_deadline", {
      reason: `${reason}: the close had not finished, so the engine leaves without it`,
      boundMs: SHUTDOWN_DEADLINE_MS,
      inFlight: inFlight(),
    });
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);
}

/** The code a store whose database ended leaves with; the shell restarts an engine that exits with it. */
const STORE_FATAL_EXIT = 1;

/**
 * A STORE WHOSE DATABASE ENDED ENDS THE ENGINE ON THE SPOT. Both doors' `onStoreFatal`: `db.ts`
 * calls it at the trap itself, after its one `local_db_fatal` line. Nothing is awaited, because an
 * awaited close lets a statement queued behind the failed one reach the dead database, where it
 * spun at full CPU or answered an empty success. The shell restarts the engine and the open
 * recovers what was committed from the log.
 */
function exitOnStoreFatal(): never {
  process.exit(STORE_FATAL_EXIT);
}

/**
 * THE LOCAL ORGANIZER'S BRIDGE: requests to the engine, and the shell's `leaving` frame to its
 * latch, so a stop the shell marks as a restart keeps the organizer claim. Exported so the restart
 * test drives this composition rather than a copy of it; the cloud engine wires no `onLeaving`.
 */
export function serveLocalBridge(
  sidecar: Pick<Sidecar, "handle" | "leaving">,
  io: { input: Readable; output: Writable; log: Diagnostic; onFatal: (err: unknown) => void },
): StdioHost {
  return serveOverStdio({
    handle: (req) => sidecar.handle(req),
    input: io.input,
    output: io.output,
    log: io.log,
    onFatal: io.onFatal,
    onLeaving: (header) => sidecar.leaving(header.reason),
  });
}

/** What {@link localShutdown} closes, read when the shutdown begins. */
export interface LocalShutdownDeps {
  sidecar: () => Pick<Sidecar, "stop"> | null;
  host: () => StdioHost | null;
  /** The network doors: they stop admitting and drain as the stdio door does. */
  listeners: () => ReadonlyArray<{ close(): Promise<void> } | null>;
  log: Diagnostic;
  exit: (code: number) => void;
}

/**
 * THE LOCAL ENGINE'S SHUTDOWN, for every way in: input end, SIGTERM/SIGINT, EPIPE, a fatal
 * transport. `arm` starts the deadline; `shutdown` arms it too and runs the quit plan at once.
 * The doors' requests are handed to the engine as writers until `QUIT_REQUESTS_MS` rather than
 * awaited first, so a request that cannot finish no longer holds the store close past the instant
 * that still leaves its measured reserve. Exported so tests drive this composition.
 */
export function localShutdown(deps: LocalShutdownDeps): {
  arm(reason: string): void;
  shutdown(reason: string, code: number): Promise<void>;
} {
  const log = deps.log;
  let armedAt = 0;
  let deadline: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  const inFlight = (): number => deps.host()?.inFlight ?? 0;
  const arm = (reason: string): void => {
    if (deadline !== null) return;
    armedAt = performance.now();
    deadline = setTimeout(() => {
      log("shutdown_deadline", {
        reason: `${reason}: the close had not finished, so the engine leaves without it`,
        boundMs: SHUTDOWN_DEADLINE_MS,
        inFlight: inFlight(),
      });
      deps.exit(1);
    }, SHUTDOWN_DEADLINE_MS);
  };
  const shutdown = (reason: string, code: number): Promise<void> => {
    running ??= (async () => {
      arm(reason);
      const left = (ms: number): number => Math.max(0, ms - (performance.now() - armedAt));
      log("shutdown", { reason, inFlight: inFlight() });
      const host = deps.host();
      // Both network doors stop admitting and drain, the LAN socket included: it reads the same store.
      const requests = (async () => {
        await Promise.all(deps.listeners().map((l) => l?.close()));
        if (host) {
          host.stop();
          await host.finished();
        }
      })();
      requests.catch(() => undefined);
      let outcome = "closed";
      let report: QuitReport | undefined;
      try {
        report = await deps.sidecar()?.stop({
          passMs: left(QUIT_PASS_MS),
          requestsMs: left(QUIT_REQUESTS_MS),
          storeWaitMs: left(QUIT_STORE_WAIT_MS),
          goodbyeMs: left(QUIT_GOODBYE_MS),
          requests,
        });
      } catch (err) {
        const { QuitLeftOpenError } = await import("./engine.js");
        if (err instanceof QuitLeftOpenError) report = err.report;
        log("shutdown_failed", { err: err instanceof QuitLeftOpenError ? err.cause : err });
        outcome = "left_open";
        code = 1;
      }
      /* ONE LINE SAYS HOW THE ENGINE LEFT, and where the time went. */
      log("engine_left", {
        reason,
        outcome,
        totalMs: Math.round(performance.now() - armedAt),
        requestsMs: report?.requestsMs ?? null,
        passesMs: report?.passesMs ?? null,
        storeWaitMs: report?.storeWaitMs ?? null,
        storeCloseMs: report?.storeCloseMs ?? null,
        goodbyesMs: report?.goodbyesMs ?? null,
        forced: report?.forced ?? null,
      });
      if (deadline !== null) clearTimeout(deadline);
      deps.exit(code);
    })();
    return running;
  };
  return { arm, shutdown };
}

export async function runSidecar(): Promise<void> {
  const stdout = claimStdout();
  ignoreEpipe(process.stderr);
  // The hardened logger from `packages/core`, on stderr. This used to be a hand-rolled
  // `JSON.stringify` whose comment claimed the worker's shape; `log.ts` in this package records
  // what that cost. Every `log(...)` below goes through the allowlist, the value patterns and the
  // `err` reduction.
  //
  // ONE construction, TWO faces, and the second one is the fix: `log` is the two-argument seam
  // this package and `readMailboxLease` write through, `logger` is the same object in the shape
  // `@ohmail/organizer/sync` speaks. The engine used to be handed only the first, so it built
  // its `syncDeps` with no `log` at all and the reconcile passes' diagnostics — every line that
  // reports a write the mail server did not accept — were discarded on the standalone door.
  const logger = createSidecarLogger();
  const log = diagnosticFor(logger);
  let sidecar: Sidecar | null = null;

  // EPIPE means the parent is gone. Nothing left to serve, and continuing would keep an IMAP
  // connection open on behalf of a UI that no longer exists.
  process.stdout.on?.("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") void shutdown("stdout_epipe", 0);
  });

  let host: StdioHost | null = null;
  let hostListener: HostListener | null = null;
  let lanListener: LanListener | null = null;
  /**
   * Order matters, and getting it wrong corrupts the local mirror. Stop accepting requests, give
   * the passes the quit plan's first stretch and the in-flight requests until they end or
   * `QUIT_REQUESTS_MS`, and only THEN close the database; IMAP says goodbye beside the close
   * (`localShutdown`, `Sidecar.stop`). A request that reaches the store after its close began is
   * refused unrun. The HOST-DOOR LISTENER stops
   * admitting first for the same reason one door over — a paired phone's request reads the same
   * store; its `close()` never throws, and the shell's process grace is the backstop.
   */
  const { arm, shutdown } = localShutdown({
    sidecar: () => sidecar,
    host: () => host,
    listeners: () => [hostListener, lanListener],
    log,
    exit: (code) => process.exit(code),
  });

  try {
    const [{ createSidecar }, { openDesktopLocalDb }] = await Promise.all([import("./engine.js"), import("./db.js")]);
    // The narration is only valid while nothing else writes frames — see `bootPhaseEmitter`.
    // The constructor returns before `serveOverStdio` below is built, which is that window.
    // The power reader and the DKIM key lookup are this entry's to supply: the engine is also the
    // phone's, and must not import either.
    sidecar = await createSidecar({
      ...configFromEnv(), log, logger, hostPower: createHostPower(), loopDelay: nodeLoopDelay, onPhase: bootPhaseEmitter(stdout),
      store: openDesktopLocalDb, onStoreFatal: exitOnStoreFatal, dkimKeys: makeDnsDkimKeys(),
    });
  } catch (err) {
    log("start_failed", { err });
    process.exit(1);
  }

  host = serveLocalBridge(sidecar, {
    input: process.stdin,
    output: stdout,
    log,
    onFatal: (err) => {
      log("transport_fatal", { err });
      void shutdown("transport_fatal", 1);
    },
  });
  /* The input ending starts the shutdown and its clock at once: a request still in flight is one
     of the quit's writers, and no longer something the store close waits behind. */
  process.stdin.once("end", () => {
    arm("stdin_closed");
    void shutdown("stdin_closed", 0);
  });

  await host.ready({
    baseUrl: "http://sidecar",
    sessionToken: sidecar.sessionToken,
    accountId: sidecar.world.accountId,
    userId: sidecar.world.userId,
    mailboxId: sidecar.world.mailboxId,
    // READ BEFORE `start()`, DELIBERATELY. `start()` is what would connect, and it is fired below
    // without being awaited; asking afterwards would race a first sync that takes minutes. What
    // the shell needs to know is what THIS launch was given, which is settled by the time the
    // sidecar was assembled.
    credentialState: await sidecar.credentialState(),
  });
  // `dataDir` used to be on this line and is deliberately gone. A data directory is a filesystem
  // path under the user's home, so it carries the OS account name and, on a portable install, the
  // volume — and the shell that set `OHMAIL_DATA_DIR` already knows it. `mailboxId` is what
  // correlates this line with everything after it.
  log("serving", { mailboxId: sidecar.world.mailboxId });
  // AND THE FIRST DRAIN'S GRACE STARTS HERE, because this is the first moment a window could ask
  // for its bootstrap page — see `first-page-gate.ts` for what the drain is being held off.
  armFirstPageGate();

  // THE HOST DOOR's loopback listener — bound iff host mode is armed AND the shell configured
  // both the port and the served origin, and a refusal to bind degrades to the stdio door with a
  // named line rather than a failed launch. After the bridge is serving, deliberately: the window
  // is the primary consumer and must not wait on a bind; a phone reconnects on its own schedule.
  // ONE admission budget for however many network doors this launch opens — the concurrency
  // bound is the ENGINE PROCESS's heap bound, so a second socket must draw on the same sixteen
  // rather than doubling it. See `createAdmission` in host-listener.ts.
  const admission = createAdmission();
  hostListener = await maybeStartHostListener(sidecar, log, admission);
  // …and when no door opens there, the port host mode published may still need HOLDING. A
  // `tailscale serve` registration outlives a withdrawal that refused, so a released port is a
  // published route to whatever binds it next; `OHMAIL_HOST_STAND_DOWN=<port>` is the shell
  // asking for the door to stay bound and say it has stopped. Never both: the knob is refused
  // by name beside a served origin, so this can only ever run where the mount above declined.
  hostListener ??= await maybeHoldStoodDownPort(standDownFromEnv(), log);
  // The LAN fallback's second bind — mounted iff the operator chose an interface, on the
  // same port. API-only; `host-lan.ts` carries the audit. A refusal degrades with a
  // named line and every other door keeps serving.
  lanListener = await maybeStartLanListener(sidecar, log, admission);

  // The mailbox comes up AFTER the bridge is serving. A first sync of a real mailbox takes
  // minutes, and a UI that cannot ask anything until it finishes is a UI that looks broken.
  //
  // LOGGING IS THE WHOLE HANDLER, AND THAT IS ONLY DEFENSIBLE BECAUSE `start()` CLEANS UP.
  // A rejection here used to leave an authenticated IMAP login open for the life of the process:
  // `connect()` logs in before any of the work that can fail, and this catch has no handle on the
  // adapter. `start()` now closes it on the way out (see the `catch` in `engine.ts`), so what is
  // left to decide here is genuinely a product question — and the answer is to keep serving the
  // mirror, because offline is a property of this mode rather than a failure of it.
  void sidecar.start().catch((err: unknown) => {
    log("mailbox_start_failed", {
      err,
      reason: "the mailbox did not come up; the IMAP login was released and the bridge keeps " +
        "serving the local mirror",
    });
  });

  process.on("SIGINT", () => void shutdown("SIGINT", 0));
  process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

  // The parent closing our stdin is the ordinary way this process is asked to leave.
  await host.finished();
  await shutdown("stdin_closed", 0);
}

/**
 * THE RUNNABLE CLOUD SIDECAR — `OHMAIL_MODE=cloud`.
 *
 * Structurally the same process as {@link runSidecar}: `claimStdout`, the hardened logger on
 * stderr, the stdio bridge, and the same shutdown ordering. What differs is the engine — a
 * read-only mirror of a hosted account ({@link createCloudSidecar}) rather than the local
 * organizer — and it is the difference the whole mode exists for: this branch reaches no IMAP
 * adapter, no organizer lease and no sync loop, so an install here cannot become a second organizer
 * of a mailbox the hosted worker already holds.
 */
export async function runCloudSidecar(): Promise<void> {
  const stdout = claimStdout();
  ignoreEpipe(process.stderr);
  const log = createSidecarLog();
  let cloud: CloudSidecar | null = null;

  process.stdout.on?.("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") void shutdown("stdout_epipe", 0);
  });

  let host: StdioHost | null = null;
  let held: HostListener | null = null;
  let shuttingDown: Promise<void> | null = null;
  const shutdown = (reason: string, code: number): Promise<void> => {
    shuttingDown ??= (async () => {
      // TWO NUMBERS, BECAUSE ONE OF THEM WAS ANSWERING A DIFFERENT QUESTION. `inFlight` counts
      // stdio requests, and it is zero exactly when the mirror's own pull is what a quit is waiting
      // for — so a line carrying only that reported an idle process while a drain held the database
      // open past the grace period. `mirrorDraining` names the state that was actually blocking.
      armShutdownDeadline(log, reason, () => host?.inFlight ?? 0);
      log("shutdown", {
        reason,
        inFlight: host?.inFlight ?? 0,
        mirrorDraining: cloud?.mirrorDraining() ?? false,
      });
      try {
        // A held `/cloud/session/wait` is an in-flight request `finished()` would wait out.
        cloud?.releaseHeld();
        if (host) {
          host.stop();
          await host.finished();
        }
        await held?.close();
        await cloud?.stop();
      } catch (err) {
        log("shutdown_failed", { err });
        code = 1;
      }
      process.exit(code);
    })();
    return shuttingDown;
  };

  try {
    const [{ createCloudSidecar }, { openDesktopLocalDb }] = await Promise.all([import("./cloud-engine.js"), import("./db.js")]);
    // Same single-voiced window as the local door's — see `bootPhaseEmitter`.
    cloud = await createCloudSidecar({
      ...cloudConfigFromEnv(), log, onPhase: bootPhaseEmitter(stdout),
      ...(BAKED_ENGINE_VERSION ? { engineRelease: BAKED_ENGINE_VERSION } : {}),
      store: openDesktopLocalDb, onStoreFatal: exitOnStoreFatal,
      // The mirror starts after `ready`, so the host exists by the time a mailbox can be named.
      onSignedIn: (signedIn) => {
        void host?.hostedSession(signedIn).catch(() => { void shutdown("transport_fatal", 1); });
      },
      onServedMailbox: (mailboxId) => host?.mailbox(mailboxId) ?? Promise.resolve(),
    });
  } catch (err) {
    // A refused IMAP setting, a missing URL or address, or a locked data directory — all report the
    // same way the local engine's start failure does: a structured line and a non-zero exit, so the
    // shell sees a refusal rather than a process that served nothing in silence. A missing SESSION
    // is deliberately not on that list any more; it is a state this engine serves.
    log("cloud_start_failed", { err });
    process.exit(1);
  }

  /* The shell closing stdin is a quit too: the held session questions are answered first, or
     `host.finished()` below would wait out their hold before this process could leave. */
  process.stdin.once("end", () => cloud?.releaseHeld());
  process.stdin.once("end", () => armShutdownDeadline(log, "stdin_closed", () => host?.inFlight ?? 0));
  host = serveOverStdio({
    handle: (req) => cloud!.handle(req),
    input: process.stdin,
    output: stdout,
    log,
    onFatal: (err) => {
      log("transport_fatal", { err });
      void shutdown("transport_fatal", 1);
    },
  });

  await host.ready({
    baseUrl: "http://sidecar",
    sessionToken: cloud.sessionToken,
    accountId: cloud.world.accountId,
    userId: cloud.world.userId,
    mailboxId: cloud.servedMailboxId(),
    // There is no mailbox password on this transport — the credential is a hosted session — so the
    // field says whether this launch HAS one. `ready` with a sealed pair; `absent` on a pre-auth
    // launch, which is the same word the local engine uses for "ask for it", and the shell renders
    // a sign-in surface off exactly that.
    credentialState: cloud.signedIn() ? "ready" : "absent",
    // The launch snapshot of reachability; `/health.online` is the live value thereafter.
    online: cloud.online(),
  });
  await host.hostedSession(cloud.signedIn());
  log("cloud_serving", {
    mailboxId: cloud.servedMailboxId(),
    state: cloud.signedIn() ? "signed_in" : "signed_out",
  });

  // This door serves no other device. An entry on the tailnet that this install could not take away
  // may still lead to the port its local door published, so the port stays held here too.
  held = await maybeHoldStoodDownPort(standDownFromEnv(), log);

  // The mirror comes up AFTER the bridge is serving: a first pull of a real account takes a while,
  // and a UI that can ask nothing until it finishes looks broken. A failed first pull is logged and
  // the poll keeps trying; the bridge serves the mirror throughout. A pre-auth launch has nothing
  // to pull and `start()` is a no-op — the sign-in starts its own first pull.
  void cloud.start().catch((err: unknown) => {
    log("cloud_pull_failed", {
      err,
      reason: "the mirror did not start pulling; the bridge keeps serving what it holds and the poll retries",
    });
  });

  process.on("SIGINT", () => void shutdown("SIGINT", 0));
  process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

  await host.finished();
  await shutdown("stdin_closed", 0);
}

/**
 * Is this process running the bundle, rather than importing it? `@ohmail/organizer/entry`'s
 * `isCliEntry` compares `import.meta.url` to `process.argv[1]` as literal strings — right for the
 * worker, WRONG for the desktop engine, and the failure is silent: the shell spawns this bundle by
 * path, the kernel's shebang hands node an `argv[1]` with `/private` STRIPPED (a `/var` temp
 * install, a mounted image) while node resolves the symlink INSIDE `import.meta.url`, so the two
 * differ by exactly `/private`, `runSidecar` never runs, and the engine serves nothing — reported as
 * a start failure. Resolving BOTH sides to their real path is the fix; on an IMPORT the two still
 * differ (argv[1] is the runner) so nothing auto-runs. Measured against a packaged `.app` from `/var`.
 */
function isRunAsProgram(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

/**
 * THE BRANCH THAT SELECTS THE ENGINE. `OHMAIL_MODE=cloud` runs the read-only hosted mirror;
 * anything else runs the local organizer. The choice is made here, once, from one variable — and
 * `cloudConfigFromEnv` refuses to proceed in Cloud mode if any `OHMAIL_IMAP_*` is present, so the
 * two branches cannot be conflated by configuration.
 */
async function main(): Promise<void> {
  if ((process.env.OHMAIL_MODE ?? "").trim().toLowerCase() === "cloud") {
    await runCloudSidecar();
  } else {
    await runSidecar();
  }
}

if (!isMainThread && workerData?.localStoreThread === true) {
  // In the packaged engine the worker starts the same bundle under its own entry.
  void import("./store-thread.js").then(({ serveStoreThread }) => serveStoreThread()).catch((err: unknown) => {
    setImmediate(() => { throw err; });
  });
} else if (isMainThread && isRunAsProgram()) {
  void main();
}
