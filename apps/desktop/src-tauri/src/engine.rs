//! THE LOCAL ENGINE'S LIFECYCLE — start it with the app, watch it while it runs, and make
//! certain it is gone when the app is.
//!
//! Compiled only under the `local-engine` feature, which is OFF by default. The shell that ships
//! today is an interface preview with no engine in the bundle, and a dormant spawn path inside it
//! would be a capability the preview carries without using. The feature is the artifact boundary:
//! with it off this file is not in the binary at all, so the preview's "it talks to nobody" is a
//! property of the build rather than of a runtime branch that happened not to be taken.
//!
//! ── THE CONTRACT, WHICH IS THE ENGINE'S AND NOT INVENTED HERE ──────────────────────────────
//!
//! The engine is a Node process that speaks **length-prefixed frames over its own stdin and
//! stdout**. The frame stream has no TCP listener, no port and no socket: the only party that can
//! speak it is the process holding the pipe, which is this one. (With host mode armed the engine
//! ADDITIONALLY binds a loopback-only HTTP listener for the user's own paired devices — the
//! engine's own door, configured through the environment in `host.rs` and absent by default;
//! nothing about it changes the pipe contract below.) Four consequences shape everything below.
//!
//!  1. **stdout is the wire.** Diagnostics go to stderr; the engine goes as far as replacing its
//!     own `process.stdout.write` so that a stray `console.log` cannot inject bytes into a frame.
//!     A length-prefixed stream has no resync point, so a malformed frame is unrecoverable by
//!     construction and the only correct response is to tear the process down.
//!  2. **Closing its stdin is how you ask it to leave.** The engine answers EOF on stdin by
//!     refusing new requests, letting in-flight ones finish, closing IMAP and closing its
//!     database — in that order, because closing the database under a live handler is what
//!     corrupts the local mirror. So the graceful stop here is a `drop`, not a signal.
//!  3. **That same EOF is the orphan defence, and it works even when this process is killed.**
//!     Nothing else holds the write end of that pipe. If the shell dies — cleanly, by panic, or
//!     by `kill -9` — the kernel closes it, the engine reads EOF and shuts itself down. A stray
//!     engine holding an authenticated IMAP connection is therefore not merely handled on the
//!     quit path; it is structurally impossible while the pipe stays private to this process.
//!     **Never hand that stdin to a second child, and never leak the handle.**
//!  4. **Configuration travels in the environment**, and the engine invents nothing: it needs a
//!     data directory and a mailbox to open. The mailbox PASSWORD does not travel that way — it is
//!     typed once and sealed into the engine's own store under a per-install key, and the
//!     environment carries the key instead. See {@link REQUIRED_ENGINE_VARS}.
//!
//! ── THE TWO THINGS THIS SHELL OWNS BESIDES THE PROCESS ─────────────────────────────────────
//!
//! **One item in the operating system's keystore**, and one only: the per-install key the engine
//! seals the mailbox password under. It is minted on first run and handed over at spawn, so the
//! password is typed once and the environment carries a key rather than a secret. See the
//! "one per-install key" section near the bottom of this file.
//!
//! **One log file.** The engine writes its diagnostics to its stderr, and a packaged app has no
//! stderr anybody can read — a double-clicked `.app`, `.exe` or `.desktop` entry has its standard
//! streams pointed at nothing, so every line this shell and its engine produce is discarded
//! exactly when somebody most needs to read one. Both therefore also go to a size-capped file
//! under the platform's own log directory. See [`LogFile`].
//!
//! ── WHAT "RUNNING" MEANS ───────────────────────────────────────────────────────────────────
//!
//! A live pid is not a running engine. The engine announces itself with a single unsolicited
//! `ready` frame once it is serving, and everything that can go wrong at start — a data directory
//! another copy already holds, a credential the keystore did not supply, a schema migration that
//! failed — produces a process that exists and will never serve. So {@link EngineState::Serving}
//! is reached by reading that frame, never by observing that the spawn succeeded.
//!
//! ── EXACTLY ONE ENGINE PER MAILBOX ─────────────────────────────────────────────────────────
//!
//! Two copies of the app launched at once do not produce two engines, and the defence is not in
//! this file. The engine takes an exclusive `O_CREAT|O_EXCL` lock on its data directory before it
//! dials anything, so the second one fails while starting and exits — before an IMAP socket is
//! opened and before any claim is written to the mailbox. The supervisor's part is only to not
//! make that worse: it retries a bounded number of times and then stays down with a reason,
//! rather than hammering a directory another process legitimately owns.

use crate::config::{self, Config, Mode};
use crate::updater::InstallFence;
use std::collections::HashMap;
use std::ffi::OsString;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(test)]
#[path = "engine_tests.rs"]
pub(crate) mod tests;

/// THE NEXT PLAN A TEST'S SHELL MAKES, per test thread and once: what lets a resume or a retry in a
/// test start a real engine where a shell with no configuration would start none. The closure runs
/// at the moment the plan is made, which is the instant a test asks what was still running.
#[cfg(test)]
pub(crate) mod plan_double {
    use std::cell::RefCell;
    thread_local! {
        static NEXT: RefCell<Option<Box<dyn FnOnce() -> super::Plan>>> = const { RefCell::new(None) };
    }
    pub(crate) fn next(plan: impl FnOnce() -> super::Plan + 'static) {
        NEXT.with(|n| *n.borrow_mut() = Some(Box::new(plan)));
    }
    pub(super) fn take() -> Option<super::Plan> {
        NEXT.with(|n| n.borrow_mut().take()).map(|plan| plan())
    }
}

/// A KEYSTORE THAT REFUSES AND THEN ANSWERS, for the key card's press — per test thread, ahead of
/// the environment key the other cases set, and absent from every build that is not a test.
#[cfg(test)]
pub(crate) mod keystore_double {
    use std::cell::RefCell;
    thread_local! {
        static ANSWERS: RefCell<Vec<Result<String, String>>> = const { RefCell::new(Vec::new()) };
    }
    /// The answers the next plans take, in order; an empty queue is no double at all.
    pub(crate) fn queue(answers: Vec<Result<String, String>>) {
        ANSWERS.with(|a| *a.borrow_mut() = answers);
    }
    pub(super) fn answer() -> Option<Result<super::Resolved, String>> {
        ANSWERS.with(|a| {
            let mut a = a.borrow_mut();
            if a.is_empty() { return None; }
            Some(a.remove(0).map(|key| super::Resolved { key, from: super::KeySource::Env }))
        })
    }
}

// ── The frame codec's constants. Mirrored from the engine's own codec ─────────────────────────
//
// These four numbers are the engine's, and a disagreement is a stream that cannot be read. They
// are duplicated here because the shell is Rust and the engine is TypeScript; there is no shared
// artifact to import. `frame_contract_is_the_engines` in the test module records the source, and
// the honest limitation is that it can only assert what this file says, not what the engine says
// — the engine is not published to this repository, so nothing here can compare the two.
const PROTOCOL_VERSION: u64 = 1;
const PREAMBLE_BYTES: usize = 8;
const MAX_HEADER_BYTES: u32 = 64 * 1024;
const MAX_BODY_BYTES: u32 = 64 * 1024 * 1024;

/// The engine's file name inside the app's own resources.
///
/// **`.mjs`, and the extension is load-bearing rather than cosmetic.** The bundle is ESM, and it
/// used to be extensionless — which worked only because it was executed through its own
/// `#!/usr/bin/env node` line and because Node 22.7+ enables module-syntax DETECTION by default.
/// Handed to a runtime by name, an extensionless file's module type is a heuristic over its
/// contents; `.mjs` makes it a fact, on every Node that will ever run this and regardless of what
/// `package.json` happens to sit above it. The bundle still carries its shebang and its execute bit,
/// because running it straight off a checkout is a real thing people do — but nothing SHIPPED
/// depends on the kernel knowing how to run a text file, which is what lets one launch shape work
/// on all three platforms.
pub const ENGINE_FILE_NAME: &str = "ohmail-engine.mjs";

/// Where the packaged engine sits under the app's resource directory: `engine/bin/`, with its
/// migration journal one level up at `engine/drizzle/`.
///
/// **THE TWO HALVES ARE NOT INDEPENDENT, AND THE RELATIONSHIP IS THE ENGINE'S, NOT OURS.** The
/// bundle composes its journal path as `dirname(import.meta.url)/../drizzle`, and esbuild rewrites
/// `import.meta.url` to the OUTPUT file's own URL — so the journal must sit exactly one directory
/// above the bundle or the engine dies in `migrate()` with `ENOENT`, after a successful spawn and a
/// successful start. `scripts/stage-desktop-resources.mjs` is what lays this out and
/// `scripts/verify-engine-boot.mjs` is what watches it fail when it is wrong.
const ENGINE_RESOURCE_DIR: [&str; 2] = ["engine", "bin"];

/// Where the vendored Node runtime sits under the app's resource directory.
const RUNTIME_RESOURCE_DIR: &str = "runtime";

/// An explicit path to the engine bundle, which overrides looking in the app's resources.
pub const ENGINE_PATH_VAR: &str = "OHMAIL_ENGINE";

/// An explicit path to the Node runtime the engine is run with. An operator's override, and the
/// first thing [`resolve_node`] consults.
pub const NODE_PATH_VAR: &str = "OHMAIL_NODE";

/// Where the local mirror lives. Supplied by the shell when the environment does not name one.
pub const DATA_DIR_VAR: &str = "OHMAIL_DATA_DIR";

/// The commit this build was made from, handed to the engine so its `/health` can say which
/// build is serving. See [`build_commit`] and `config::env_for`.
pub const BUILD_COMMIT_VAR: &str = "OHMAIL_BUILD_COMMIT";

/// The value baked by `build.rs` — a 40-hex commit, or the literal `unknown` where the build had
/// no way to know (a source tree with no `.git` and nothing in the environment). Never empty: an
/// absent value and an unidentifiable build are different answers and both get said.
pub fn build_commit() -> &'static str {
    env!("OHMAIL_BUILD_COMMIT")
}

/// What the shell refuses to spawn the engine without. Naming them beats starting a process whose
/// only outcome is a failed start or an install that can never store a credential.
///
/// The first two are the engine's own requirement: it refuses to start without a mailbox to open,
/// and it invents neither. The third is this shell's, and the distinction matters —
///
/// **The key is the shell's, and the password is not.** The engine seals the mailbox password into
/// its local store under a per-install key-encryption key and reads it back on every later launch,
/// so the environment carries the key and the password is typed once, over the bridge. An engine
/// started WITHOUT a key still runs and still serves the mirror; what it cannot do is store a
/// password, so the user types one into a field that answers 503. That is a worse failure than not
/// starting, because it looks like the product working right up until it does not — which is why
/// the key is on this list even though the engine does not demand it.
///
/// `OHMAIL_IMAP_PASS` was on this list and is deliberately gone: requiring it would mean the
/// password travelled in process state on every launch, which is exactly what sealing it removed.
/// The engine still accepts one if the environment happens to carry it, and this shell never
/// composes it.
pub const REQUIRED_ENGINE_VARS: [&str; 3] = ["OHMAIL_IMAP_HOST", "OHMAIL_IMAP_USER", "OHMAIL_KEK"];

/// The same list for the CLOUD door, where none of the IMAP settings exists.
///
/// A hosted mirror has no mail server to name and no username to log in with — it has an account,
/// reached at a URL, and the shell knows both because the person who signed in told it. The KEK is
/// on this list for exactly the reason it is on the local one: without it the engine comes up,
/// serves, accepts a sign-in and then cannot seal the session, so the next launch is signed out
/// again with nothing on screen able to say why.
///
/// The hosted SESSION is deliberately absent, and that is the whole shape of the cloud door: the
/// engine establishes it itself over the bridge, and the shell holds no credential of any kind.
pub const REQUIRED_CLOUD_VARS: [&str; 3] =
    ["OHMAIL_CLOUD_URL", "OHMAIL_MAILBOX_ADDRESS", "OHMAIL_KEK"];

/// The same list for the PAIRED-COMPUTER door, where the address is nobody's to know yet.
///
/// A pairing link names a COMPUTER, and which mailbox this install ends up reading is the host's
/// answer at the redeem — so demanding `OHMAIL_MAILBOX_ADDRESS` here refused the only door shape
/// `config::parse` admits for this flavor, and the door could not be walked from a fresh install
/// at all. The PIN takes the address's place rather than merely being removed: it is the positive
/// fact the shell writes for this door and no other, so the list is the same length and the same
/// strength, and an install whose pin went missing is still refused instead of launching unpinned.
pub const REQUIRED_PAIRED_CLOUD_VARS: [&str; 3] =
    ["OHMAIL_CLOUD_URL", "OHMAIL_HOST_PIN", "OHMAIL_KEK"];

/// The same list for a paired computer reached by its TAILNET NAME, whose link carries no pin: the
/// flag takes the pin's place as the positive fact, and `config::parse` admits no other such door.
pub const REQUIRED_TAILNET_CLOUD_VARS: [&str; 3] =
    ["OHMAIL_CLOUD_URL", config::TAILNET_DOOR_VAR, "OHMAIL_KEK"];

/// What the "missing" report calls the paired door, in the vocabulary `config::parse` already
/// refuses in, so one ceremony is described by one phrase on both sides of the bridge.
pub const PAIRED_DOOR_LABEL: &str = "the door that opens another computer";

/// The same list for the HOSTED door booted before its account is known — the browser approval's
/// first boot. The flag takes the address's place, the paired door's pin rule: a positive fact the
/// shell writes for this door alone, so a launch that lost it is refused rather than started as a
/// mirror of nobody. The door file is where the claim writes the account it adopts.
pub const REQUIRED_PENDING_CLOUD_VARS: [&str; 4] = [
    "OHMAIL_CLOUD_URL",
    config::IDENTITY_PENDING_VAR,
    config::DOOR_FILE_VAR,
    "OHMAIL_KEK",
];

/// What the "missing" report calls the pending door.
pub const PENDING_DOOR_LABEL: &str = "the ohmail Cloud door waiting for your browser";

/// Which list a door cannot start without — ONE place, so a `match` somebody extends later cannot
/// leave the paired door on the list that demands an address it structurally does not have.
pub fn required_vars_for(config: &Config) -> &'static [&'static str] {
    match config.mode() {
        Mode::Local => &REQUIRED_ENGINE_VARS,
        Mode::Cloud if config.is_identity_pending() => &REQUIRED_PENDING_CLOUD_VARS,
        Mode::Cloud if config.is_tailnet_door() => &REQUIRED_TAILNET_CLOUD_VARS,
        Mode::Cloud if config.is_desktop_host() => &REQUIRED_PAIRED_CLOUD_VARS,
        Mode::Cloud => &REQUIRED_CLOUD_VARS,
    }
}

/// The door a "missing" report is about, or `None` where the variable names say it themselves.
pub fn door_label_for(config: &Config) -> Option<&'static str> {
    if config.is_identity_pending() {
        Some(PENDING_DOOR_LABEL)
    } else if config.is_desktop_host() {
        Some(PAIRED_DOOR_LABEL)
    } else {
        None
    }
}

/// How many times the engine may be started before the shell gives up: one start and three
/// restarts.
///
/// A restart loop against an engine that cannot start is worse than staying down. Every failure
/// mode that is worth restarting for is transient (a crash, a killed process); every one that is
/// not — a locked data directory, a missing credential, a corrupt mirror — fails identically on
/// every attempt, and retrying it forever burns CPU, fills the log and hides the cause.
pub const MAX_STARTS: u32 = 4;

/// How often the candidate walk looks to see whether its engine is serving yet.
const CANDIDATE_POLL: Duration = Duration::from_millis(50);

/// What an install that already HAS a door is told when it asks for a candidate walk.
///
/// A refusal and not a fallback: there the engine is already running and answers the same question
/// through the same route, and starting a second one against an unproven address is the hazard the
/// probe-before-configure order exists to prevent.
pub const CANDIDATE_HAS_A_DOOR: &str =
    "this install already has a door, so the engine it is running is what answers about another \
     computer — a candidate is only started where there is none";

/// The refusal a walk that ran out of time gives, naming the segment it ran out in.
///
/// ONE BUDGET, entered at the top of the walk and spent down through launching, checking and
/// redeeming. A ceiling per segment is no ceiling: four segments with a clock each left a press
/// pending at two minutes of virtual time with nothing it awaited carrying an end-to-end bound.
/// And the segment is named because "it took too long" sends somebody to check a network when what
/// ran out was a database opening on their own machine.
/// The three segments the walk's one budget is spent in, named in the refusal. Constants because
/// the window renders the same three words and a second spelling would name a segment that is not
/// the one that ran out.
pub const SEGMENT_LAUNCH: &str = "starting up";
pub const SEGMENT_PROBE: &str = "checking that computer";
pub const SEGMENT_REDEEM: &str = "finishing the pairing";

pub fn out_of_time(segment: &str) -> String {
    format!("ohmail ran out of time {segment}. Try the pairing link again.")
}

/// A run that served for at least this long, and actually served, is treated as healthy: the
/// restart budget resets. Without this an app left open for a week would spend its fourth restart
/// on the fourth unrelated crash and then refuse to come back.
pub const HEALTHY_FOR: Duration = Duration::from_secs(60);

const RESTART_BACKOFF_BASE: Duration = Duration::from_secs(1);
const RESTART_BACKOFF_CAP: Duration = Duration::from_secs(8);

/// The four durations the supervisor's behaviour is defined by, in one place so a test can watch
/// a five-second grace period expire without taking five seconds.
///
/// A parameter and not an environment variable: a knob read from the environment is a knob a
/// shipped app has, and the shipped app has exactly one set of timings — [`Timings::default`],
/// which is the constants above and is asserted to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timings {
    pub stop_grace: Duration,
    pub healthy_for: Duration,
    pub backoff_base: Duration,
    pub backoff_cap: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Timings {
            stop_grace: STOP_GRACE,
            healthy_for: HEALTHY_FOR,
            backoff_base: RESTART_BACKOFF_BASE,
            backoff_cap: RESTART_BACKOFF_CAP,
        }
    }
}

/// How long the engine gets to finish leaving after its stdin is closed, before it is killed.
///
/// A judgement, not a measurement. What it has to cover is the engine's documented shutdown
/// order — finish in-flight requests, close IMAP, close the database. Long enough that an ordinary
/// quit is never killed; short enough that quitting the app is not something a user waits on. The
/// escalation is a hard kill of a process that may be mid-write, which is the whole reason there is
/// a grace period at all.
///
/// This used to name "a sync cycle already in progress, which the engine stops re-entering but does
/// not cancel" as the one unbounded term, and on the hosted door that term is gone: the cloud
/// mirror's pull is now cancellable, checks the ask between pages, and the engine waits for it to be
/// out of the database before closing it — so what a quit waits for there is one request and one
/// page. The database close itself takes Postgres' shutdown checkpoint, which the engine's periodic
/// checkpointing keeps small; measured at well under a tenth of a second for a bounded log.
///
/// The term SURVIVES on the standalone door, whose IMAP sync cycle is still only stopped from being
/// re-entered. Five seconds is not chosen to cover that cycle and never was — it is chosen so an
/// ordinary quit is never killed, and a quit that lands mid-cycle there is still the case this
/// escalation exists for.
pub const STOP_GRACE: Duration = Duration::from_secs(5);

/// The longest a quit holds this process open, AFTER its window has already gone, for the engine
/// to finish leaving.
///
/// [`STOP_GRACE`] plus a second for the kill and the reap: the supervisor asks, waits that long,
/// kills, and the kernel hands back a status. It is a bound on the whole of it rather than a
/// second grace period, so a supervisor that is itself stuck cannot keep a windowless process
/// alive for ever — and the engine loses its stdin when this process exits either way, which is
/// the same EOF it was already asked to leave on.
pub const SHUTDOWN_BOUND: Duration = Duration::from_secs(6);

/// How long the supervisor sleeps when NOTHING can wake it. A backstop, not a poll.
///
/// Everything this shell has to react to now wakes the supervisor: a quit and a protocol fault
/// notify it, and a child going away closes both its pipes, which the readers report (see
/// [`Shared::readers`]). What is left is the one case neither covers — a child that hands its
/// pipes to something outliving it, so EOF never arrives — and a process that has already died is
/// not in a hurry. This used to be an unconditional 25 ms `try_wait` loop: forty wake-ups a second
/// for as long as the app was open, to learn that nothing had happened.
const LIVENESS_BACKSTOP: Duration = Duration::from_secs(30);

/// A string that must never reach a log, a panic message or a `Debug` derive.
///
/// The engine's `ready` frame carries the per-launch session token — the credential the UI will
/// authenticate with. It travels in-band on a pipe nobody else holds, and it stays that way only
/// if nothing prints it. A newtype makes that a property of the type rather than of every author
/// who ever formats an `EngineState`.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    /// The only way to read it. Deliberately noisy at the call site.
    ///
    /// Unused outside the tests today, and allowed rather than deleted: the UI wiring slice is
    /// what calls it, and a redaction type that only exists once there is something to redact is
    /// a redaction type that gets added after the first leak.
    #[allow(dead_code)]
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(<redacted>)")
    }
}

/// Whether the engine has a mailbox password it can use. Straight off the `ready` frame.
///
/// Serving is not the same as connected, and the difference is the whole reason this travels: the
/// engine comes up and serves the local mirror whether or not it can log in, because a missing
/// password is a prompt rather than a broken app. Without this the shell's only evidence would be
/// that nothing ever syncs, which looks identical to a slow first sync and to an unreachable
/// server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialState {
    /// There is a password to log in with.
    Ready,
    /// Nothing stored and nothing supplied. Ask for one; nothing is broken and nothing is lost.
    Absent,
    /// A password is stored and this install's key does not open it. Re-entering it re-seals it.
    Unreadable,
    /// A password is stored and it was proved against a DIFFERENT server than the engine is
    /// configured for, so the engine withheld it and dialled nothing.
    ///
    /// Says nothing about whether the row is readable: the engine compares the servers BEFORE it
    /// decrypts, so this takes precedence over [`CredentialState::Unreadable`] rather than ruling
    /// it out.
    ///
    /// THE BOOT CONTRACT (`apps/sidecar/src/credential-host.ts`). This variant exists for the
    /// SENTENCE, not for the refusal: the refusal happens in the engine whether or not this shell
    /// can name it, but without a variant here `parse` would fold `foreign-host` into `Unknown`,
    /// whose surface treatment is "carry on, nothing is wrong" — a mailbox that has stopped
    /// syncing, described to its owner as fine. It is the reason this closure is not entirely
    /// TypeScript.
    ForeignHost,
    /// The engine sent a value this shell does not know. Newer engine, older shell.
    Unknown,
}

impl CredentialState {
    fn parse(value: Option<&str>) -> CredentialState {
        match value {
            Some("ready") => CredentialState::Ready,
            Some("absent") => CredentialState::Absent,
            Some("unreadable") => CredentialState::Unreadable,
            Some("foreign-host") => CredentialState::ForeignHost,
            // ABSENT IS NOT THE FALLBACK, AND THAT IS DELIBERATE. An engine built before this field
            // existed sends nothing, and reading that as "no password" would put a password prompt
            // in front of somebody whose mailbox is working. Unknown says what is true — the shell
            // does not know — and the surface treats it as "carry on".
            _ => CredentialState::Unknown,
        }
    }

    /// The word that goes on screen and in a log line.
    pub fn as_str(self) -> &'static str {
        match self {
            CredentialState::Ready => "ready",
            CredentialState::Absent => "absent",
            CredentialState::Unreadable => "unreadable",
            // The wire spelling the engine sends and the window switches on, character for
            // character. A mismatch here is invisible to both compilers: the engine's value would
            // parse to `ForeignHost`, be re-emitted under a name the window has no case for, and
            // fall to its "nothing is wrong" default.
            CredentialState::ForeignHost => "foreign-host",
            CredentialState::Unknown => "unknown",
        }
    }
}

/// What the engine said when it started serving.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ready {
    pub base_url: String,
    pub account_id: String,
    pub user_id: String,
    pub mailbox_id: String,
    /// The per-launch bearer token. Never persisted by the engine, never logged by this shell.
    pub session_token: Secret,
    /// See [`CredentialState`]. The value at launch; a password entered later takes effect on the
    /// next one, which is the engine's own rule about its IMAP credentials.
    pub credential_state: CredentialState,
}

/// How a run of the engine ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exit {
    /// `None` on Unix when a signal ended it — which includes this shell's own kill.
    pub code: Option<i32>,
    /// Whether it ever reached `ready`. A process that exits without serving is a start failure,
    /// not a crash, and the two want different words in the log.
    pub served: bool,
    pub ran: Duration,
}

/// Why the shell is not restarting the engine.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EngineState {
    /// There is no engine to run. The window is the interface preview, which is what the shell
    /// has always been; this is not an error and nothing retries.
    Absent { looked_for: String },
    /// There is an engine, and nothing to point it at — or no key to seal a credential under.
    /// Naming the variables beats starting a process that fails, or one that runs and then
    /// refuses to remember the password somebody just typed.
    NotConfigured {
        missing: Vec<String>,
        /// Which door the list is about. `Some` only where the variable names alone would not
        /// say — a pin is owed by exactly one door, and a URL and a key are owed by three.
        door: Option<String>,
    },
    /// The operating system's keystore would not give up this install's key, or take a new one.
    ///
    /// Distinct from every other refusal because the recovery is the user's rather than ours —
    /// unlocking a keychain, granting an app access it was denied. Nothing is started: an engine
    /// without a key serves the mirror and then refuses to remember a password somebody typed,
    /// which is a worse failure than a window that says what is wrong.
    NoKey { reason: String },
    Starting { attempt: u32 },
    /// Serving: the `ready` frame arrived.
    Serving { mailbox_id: String },
    Restarting { attempt: u32, delay: Duration, last: Exit },
    /// Asked to leave, and gone.
    Stopped,
    /// Down and staying down. `reason` is a sentence, because it is the only thing anyone will
    /// have to work from.
    Failed { reason: String, last: Option<Exit> },
}

/// Everything needed to start the engine once.
#[derive(Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    /// Overlaid on the shell's own environment, which the engine otherwise inherits.
    pub env: Vec<(OsString, OsString)>,
    /// Variables REMOVED from what the child would otherwise inherit.
    ///
    /// Inheritance is the default and is right for almost everything. It is wrong for one case:
    /// the cloud door, where an `OHMAIL_IMAP_*` left in this process's environment is a variable
    /// the engine refuses to start with — and correctly so, since a cloud install must have no
    /// path to a mailbox at all. Overwriting with an empty string would also work, because the
    /// engine reads empty as absent; removing says what is meant. See `config::unset_for`.
    pub unset: Vec<OsString>,
}

impl fmt::Debug for Launch {
    /// Names its environment and prints no value.
    ///
    /// Nothing composed here is secret TODAY — it is one data directory — and this is written
    /// before it is needed rather than after: the keystore slice's whole job is to put a key in
    /// this field, and a derived `Debug` would put that key in the first panic message that
    /// formats a `Plan`. The seam is known, so the redaction goes in with the seam.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Launch")
            .field("program", &self.program)
            .field("args", &self.args)
            .field("env", &self.env.iter().map(|(k, _)| k).collect::<Vec<_>>())
            .field("unset", &self.unset)
            .finish()
    }
}

/// What the shell decided to do about the engine, before doing any of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Plan {
    Spawn(Launch),
    /// Nothing to run, and a state that says why.
    Inert(EngineState),
}

/// What one look at a path found.
///
/// Three answers and not two, because the engine and the runtime are held to DIFFERENT bars and
/// collapsing them gets one of the two wrong. The engine bundle is handed to Node by name, so a
/// readable regular file is all it has to be. The runtime is executed, so it has to be executable —
/// **runnable, not merely present**: a directory at that path, or a file without the execute bit,
/// would fail the spawn with a permission error rather than `NotFound`, which is a *different
/// sentence* for the same absence and sends whoever reads it looking for the wrong thing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Found {
    /// Nothing there, or a directory. Neither an engine nor a runtime.
    Nothing,
    /// A regular file. Enough to hand to a Node runtime by name.
    File,
    /// A regular file this process could execute. On Windows every regular file is this, which is
    /// the honest answer on a platform where executability is the loader's decision and not a bit.
    Runnable,
}

/// One look at one path, against the real filesystem. The shipped shell's probe; the tests pass
/// their own so every branch of [`plan_with`] is reachable without a temp directory.
pub fn look(path: &Path) -> Found {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            if executable(&meta) {
                Found::Runnable
            } else {
                Found::File
            }
        }
        _ => Found::Nothing,
    }
}

#[cfg(unix)]
fn executable(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn executable(_meta: &fs::Metadata) -> bool {
    true
}

/// `node` on Unix, `node.exe` on Windows.
fn node_file_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// The Node runtime the engine will be run with, or `None` when this machine has none.
///
/// ── THE SHIPPED APP CARRIES ITS OWN NODE, AND THAT IS THE POINT ─────────────────────────────
///
/// The engine is a Node program. Until this shell resolved a runtime it relied on the bundle's
/// `#!/usr/bin/env node` line and on `node` being on the child's `PATH` — which is true in a
/// terminal and false everywhere a shipped app is actually opened. A Finder or launchd launch on
/// macOS has a `PATH` of `/usr/bin:/bin:/usr/sbin:/sbin`: no Homebrew, no nvm, no node. A Windows
/// shell has no shebang mechanism at all, so a text file with a `#!` line is not executable by any
/// means — the spawn fails with a format error whatever `PATH` says. So the runtime is resolved
/// HERE, explicitly, and passed to the child as `<node> <engine.js>`.
///
/// Order, most specific first:
///
///  1. [`NODE_PATH_VAR`] — an operator's exact override, and the escape hatch the failure message
///     names.
///  2. The **vendored** runtime in the app's own resources. This is the one that must win on a
///     normal machine: it is what makes the download standalone, and it is a known-good version
///     rather than whatever the user happens to have.
///  3. The platform's usual package locations — Homebrew on Apple silicon and then the Intel/older
///     prefix on macOS, `/usr/local/bin` then `/usr/bin` on Linux, the default installer directory
///     on Windows. A development checkout has no vendored runtime and this is what covers it.
///  4. Whatever the inherited `PATH` already carries.
///
/// Every candidate has to come back [`Found::Runnable`].
pub fn resolve_node(
    get: &dyn Fn(&str) -> Option<String>,
    vendored: Option<&Path>,
    look: &dyn Fn(&Path) -> Found,
) -> Option<PathBuf> {
    let consider = |path: PathBuf| -> Option<PathBuf> { (look(&path) == Found::Runnable).then_some(path) };

    if let Some(explicit) = get(NODE_PATH_VAR).filter(|v| !v.trim().is_empty()) {
        if let Some(found) = consider(PathBuf::from(explicit)) {
            return Some(found);
        }
    }
    if let Some(found) = vendored.and_then(|p| consider(p.to_path_buf())) {
        return Some(found);
    }
    for candidate in DEFAULT_NODE_LOCATIONS {
        if let Some(found) = consider(PathBuf::from(candidate)) {
            return Some(found);
        }
    }
    // `PATH` last, and split with the platform's own separator — `;` on Windows, where a `:` split
    // would cut every entry in half at its drive letter.
    let separator = if cfg!(windows) { ';' } else { ':' };
    for dir in get("PATH").unwrap_or_default().split(separator) {
        if dir.trim().is_empty() {
            continue;
        }
        if let Some(found) = consider(Path::new(dir).join(node_file_name())) {
            return Some(found);
        }
    }
    None
}

#[cfg(target_os = "macos")]
const DEFAULT_NODE_LOCATIONS: &[&str] = &["/opt/homebrew/bin/node", "/usr/local/bin/node"];
#[cfg(target_os = "windows")]
const DEFAULT_NODE_LOCATIONS: &[&str] = &[r"C:\Program Files\nodejs\node.exe"];
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const DEFAULT_NODE_LOCATIONS: &[&str] = &["/usr/local/bin/node", "/usr/bin/node"];

/// Decide whether there is an engine to start, and how.
///
/// `look` is the ONLY way this function touches the filesystem, and it is a parameter so the whole
/// decision stays a function of its arguments — the tests drive every branch without a temp
/// directory, and the shipped shell passes [`look`].
///
/// It used to touch nothing at all: whether the engine existed was answered by trying to start it
/// and reading `NotFound` back. **That stopped working when the spawn stopped being the engine.**
/// What is spawned now is the Node runtime, which exists; a missing engine would come back as a
/// module error on the child's stderr and a non-zero exit — i.e. as a crash loop rather than as the
/// interface preview it actually is. So presence is asked before the spawn, once, and the preview's
/// honest state survives the change.
///
/// ── WHY THE PROBE IS INJECTED RATHER THAN THIS LIVING ONE LAYER UP ──────────────────────────
///
/// The obvious alternative is to keep this function literally filesystem-free and resolve the
/// engine and the runtime in [`ShellPaths::plan_now`], which already reads a file and a keystore.
/// It was refused for two reasons. The decision is ONE decision — is there an engine, is there
/// something to run it with, is it configured — and splitting it would leave `plan_now`
/// post-processing a `Plan::Spawn` to swap its own `program` and `args` back in, which is a second
/// place for the launch shape to drift from the first. And `plan_now` is the layer the tests cannot
/// reach: it opens the real keystore. Injecting the probe keeps every branch below reachable from a
/// test — including the two that only exist on a broken install — where moving it up would make the
/// real filesystem the only implementation any of them ever ran against.
///
/// ── ONE RESIDUAL, NAMED RATHER THAN LEFT TO BE FOUND ────────────────────────────────────────
///
/// The runtime is resolved ONCE, here, and the resulting [`Launch`] is what the supervisor restarts
/// from. A Node that disappears mid-run — a Homebrew upgrade under a development build using the
/// PATH fallback — therefore fails all remaining restarts identically instead of re-resolving. It
/// cannot happen to a shipped install, whose runtime is inside its own bundle and goes away only
/// with the app.
pub fn plan(
    get: &dyn Fn(&str) -> Option<String>,
    resources: Option<&Path>,
    data_dir_fallback: Option<&Path>,
    look: &dyn Fn(&Path) -> Found,
) -> Plan {
    plan_with(get, resources, data_dir_fallback, &REQUIRED_ENGINE_VARS, None, look)
}

/// [`plan`], with the list of variables the door in question cannot start without.
///
/// The list is a parameter because the two doors need different ones and everything else about the
/// decision is identical: where the engine is, whether the data directory is known, and what to
/// report when something is missing. A second copy of this function per door would be two places
/// for the resource-layout rule to drift.
pub fn plan_with(
    get: &dyn Fn(&str) -> Option<String>,
    resources: Option<&Path>,
    data_dir_fallback: Option<&Path>,
    required: &[&str],
    // The door the list belongs to, named in the refusal — see `door_label_for`.
    door: Option<&str>,
    look: &dyn Fn(&Path) -> Found,
) -> Plan {
    let engine = match get(ENGINE_PATH_VAR).filter(|v| !v.trim().is_empty()) {
        Some(explicit) => PathBuf::from(explicit),
        None => match resources {
            Some(dir) => engine_path_in(dir),
            None => {
                return Plan::Inert(EngineState::Absent {
                    looked_for: format!(
                        "{ENGINE_PATH_VAR} is not set and this app's resource directory could not be resolved"
                    ),
                })
            }
        },
    };

    // NO ENGINE IS NOT AN ERROR — it is the interface preview, which is what this shell shipped for
    // its whole life before the engine was packaged with it. A regular file is the whole bar: the
    // bundle is handed to Node by name, so it does not need the execute bit and refusing one that
    // lacks it would report "no engine" about an engine that is right there.
    if look(&engine) == Found::Nothing {
        return Plan::Inert(EngineState::Absent { looked_for: engine.display().to_string() });
    }

    // THE RUNTIME AFTER THE ENGINE AND BEFORE THE CONFIGURATION. A build with no engine has nothing
    // to say about Node; a build WITH one and no runtime is broken in a way no amount of correct
    // configuration fixes, and saying so beats naming three environment variables at somebody whose
    // real problem is a stripped install.
    let vendored = resources.map(vendored_node_in);
    let Some(node) = resolve_node(get, vendored.as_deref(), look) else {
        return Plan::Inert(EngineState::Failed {
            reason: format!(
                "ohmail could not find the Node runtime its mail engine runs on. This build should \
                 carry its own; if it was modified, reinstall ohmail — or set {NODE_PATH_VAR} to a \
                 Node 20+ binary and open ohmail again."
            ),
            last: None,
        });
    };

    let mut missing: Vec<String> = required
        .iter()
        .filter(|name| get(name).filter(|v| !v.trim().is_empty()).is_none())
        .map(|name| (*name).to_string())
        .collect();

    let data_dir = match get(DATA_DIR_VAR).filter(|v| !v.trim().is_empty()) {
        Some(explicit) => Some(OsString::from(explicit)),
        None => data_dir_fallback.map(|p| p.as_os_str().to_os_string()),
    };
    if data_dir.is_none() {
        missing.push(DATA_DIR_VAR.to_string());
    }

    if !missing.is_empty() {
        return Plan::Inert(EngineState::NotConfigured {
            missing,
            door: door.map(str::to_string),
        });
    }

    // THE PROGRAM IS THE RUNTIME AND THE ENGINE IS ITS ARGUMENT — on every platform, deliberately.
    //
    // The obvious alternative is to exec the bundle directly and let its `#!` line find Node, which
    // is what this shell did and what the macOS client did before it. It cannot be made to work on
    // Windows at all: there is no shebang mechanism, so a text file is not executable by any means
    // the loader has, and `plan` used to compose `ohmail-engine.exe` — a name the bundler has never
    // emitted. Keeping the direct-exec shape on the two platforms where it CAN work and a second
    // shape on the third would have meant two launch paths, of which only one was ever exercised.
    // One shape, everywhere, and the shebang stays in the file for the developer who runs it by hand.
    Plan::Spawn(Launch {
        program: node,
        args: vec![engine.into_os_string()],
        // ONLY THE DATA DIRECTORY, AND THAT INCLUDES NOT COMPOSING A PASSWORD.
        //
        // Everything else the engine reads is already in the environment this process was given
        // and the child inherits it, so re-listing the variables here would be a second copy of
        // the engine's configuration contract, drifting from the first. The data directory is the
        // exception because it is the one value the shell KNOWS rather than reads: it is derived
        // from the app's own identifier.
        //
        // A first launch looks exactly like every later one. The shell hands over a key, never a
        // password; the password is typed once into the running app and sealed into the engine's
        // store, and the launch after that opens the mailbox from the store. There is no
        // first-run special case to get wrong, and no launch on which a password sits in process
        // state that anything running as this user could read.
        env: vec![(OsString::from(DATA_DIR_VAR), data_dir.expect("checked above"))],
        unset: Vec::new(),
    })
}

/// What a launch with no stored door reads from the environment for `name`.
///
/// A preview reads everything but the data directory, which is then the app's own and nothing
/// else. `OHMAIL_DATA_DIR` left in a shell could name the released install's folder, and a newer
/// build that opened that store would migrate it for good.
fn launch_env(name: &str, preview: bool, read: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if preview && name == DATA_DIR_VAR {
        return None;
    }
    read(name)
}

/// Where the packaged engine bundle is, given the app's resource directory. One spelling, so the
/// plan and anything that wants to report the layout cannot disagree about it.
///
/// **These two functions produce the exact strings that become the child's program and `argv[1]`,
/// so each ends in [`without_verbatim_prefix`] — the guarantee belongs where the value is made.**
/// [`Shell::paths`] already normalises the directory on the way in, which makes this a second
/// application to an ordinary path; that is a no-op, held by
/// `simplifying_an_ordinary_path_changes_nothing`. It is here anyway because it is what makes the
/// property TESTABLE: the boundary needs a live Tauri app and CI has none, while these take a path
/// and return a path, so `the_windows_engine_path_is_one_node_can_resolve` runs on Linux and goes
/// red the moment the call is removed.
pub fn engine_path_in(resources: &Path) -> PathBuf {
    let composed =
        resources.join(ENGINE_RESOURCE_DIR.iter().collect::<PathBuf>()).join(ENGINE_FILE_NAME);
    without_verbatim_prefix(&composed)
}

/// Where the vendored runtime is, given the app's resource directory. See [`engine_path_in`] for
/// why this ends in [`without_verbatim_prefix`].
pub fn vendored_node_in(resources: &Path) -> PathBuf {
    without_verbatim_prefix(&resources.join(RUNTIME_RESOURCE_DIR).join(node_file_name()))
}

/// A path with Windows' extended-length `\\?\` prefix taken off, so it can be handed to another
/// program. Everything else — every POSIX path, and every Windows path that is already ordinary —
/// comes back byte-identical.
///
/// ── WHY THIS EXISTS: IT IS THE WHOLE WINDOWS PLATFORM, NOT A TIDINESS ───────────────────────
///
/// ohmail 0.13.0 and 0.13.1 could not start their mail engine on Windows AT ALL — no mailbox could
/// be connected in any mode — and this function is the fix. The chain, measured in a Windows 11
/// guest rather than read:
///
///  1. `tauri-utils`' `StartingBinary` caches `std::env::current_exe()?.canonicalize()` in a
///     `#[ctor]` static, before `main`. **`Path::canonicalize` on Windows is
///     `GetFinalPathNameByHandleW`, which ALWAYS returns the extended-length form** — there is no
///     flag to ask it for an ordinary path.
///  2. `resource_dir()` is that path's parent, returned unchanged on Windows.
///  3. `Path::join` PRESERVES a verbatim prefix, so `engine_path_in` composes
///     `\\?\C:\…\engine\bin\ohmail-engine.mjs`, and `resolve_node` the matching `\\?\C:\…\node.exe`.
///  4. Rust is perfectly happy with that — the probe's metadata call resolves it, `CreateProcess`
///     accepts it as the program — so [`look`] returns `Found::File`, the plan says Spawn, and
///     **every guard in this file passes**. The observed command line was
///     `"\\?\C:\…\node.exe" \\?\C:\…\ohmail-engine.mjs`.
///  5. **Node is not.** Resolving its main module it reaches `fs.realpathSync`, which splits the
///     root off the path to check it exists; `\\?\C:\…` splits as the two characters `C:`, and
///     `lstat('C:')` fails `EISDIR`. Four attempts, four identical deaths, then the shell gave up.
///
/// Nothing about macOS or Linux changes: `canonicalize` there returns an ordinary absolute path,
/// which is exactly why this shipped twice.
///
/// ── WHY IT IS PLATFORM-INDEPENDENT, WHICH LOOKS WRONG AND IS THE POINT ──────────────────────
///
/// The obvious spelling is `#[cfg(windows)]` — or `dunce::simplified`, which is already in the
/// dependency tree and does this correctly. Both were refused for ONE reason: they are inert on
/// Linux, so a test that feeds them `\\?\C:\Users\…` on CI would pass whether or not the fix
/// works. That is a guard nobody can watch fail. This function is a pure transformation of the
/// path's text, so `windows_verbatim_paths_lose_their_prefix` runs on the CI that exists and
/// reddens when the transformation is removed.
///
/// The cost of that choice is a POSIX path whose first four characters are literally `\\?\` —
/// backslashes are legal in Unix filenames — being rewritten. It is not reachable: the only
/// callers are the app's own resource and data directories, which come from the platform.
///
/// Two residuals, named rather than left to be found:
///  · **Only the two prefixes that HAVE an ordinary spelling are removed** — `\\?\C:\` and
///    `\\?\UNC\server\share\`. A volume-GUID or device path (`\\?\Volume{…}`) has none, so it is
///    left exactly as it is and Node would still refuse it. That install shape does not exist for
///    a per-user or Program Files install.
///  · **A path longer than `MAX_PATH` needs the verbatim form to be usable by non-Unicode-aware
///    APIs**, and this takes it off. That is the right trade here: Node cannot use the verbatim
///    form at all, so such an install is broken either way, and Rust's own std re-adds the prefix
///    internally when it needs to.
pub fn without_verbatim_prefix(path: &Path) -> PathBuf {
    // A path that is not valid Unicode is left alone. It could not have survived the trip to Node
    // in any spelling, and re-encoding one here would be a second way to get it wrong.
    let Some(text) = path.to_str() else { return path.to_path_buf() };
    let Some(rest) = text.strip_prefix(r"\\?\") else { return path.to_path_buf() };

    // `\\?\UNC\server\share\…` is the verbatim spelling of `\\server\share\…`.
    if let Some(share) = rest.strip_prefix(r"UNC\") {
        return PathBuf::from(format!(r"\\{share}"));
    }

    // `\\?\C:\…` is the verbatim spelling of `C:\…`. The trailing separator is part of the test:
    // `\\?\C:relative` is not a form `canonicalize` produces and is not one to invent a
    // simplification for.
    let mut chars = rest.chars();
    match (chars.next(), chars.next(), chars.next()) {
        (Some(drive), Some(':'), Some('\\')) if drive.is_ascii_alphabetic() => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// The app's resource directory, as a path another program can be handed.
///
/// ONE spelling for both readers — this file's plan and `host.rs`'s packaged host client — because
/// they resolve the same directory independently and both hand what they find to the same Node
/// child. Two copies of [`without_verbatim_prefix`] applied by hand is one copy that eventually
/// is not.
pub fn resource_dir_of<R: tauri::Runtime, M: tauri::Manager<R>>(app: &M) -> Option<PathBuf> {
    app.path().resource_dir().ok().map(|dir| without_verbatim_prefix(&dir))
}

// ── The supervisor ───────────────────────────────────────────────────────────────────────────

struct Shared {
    state: EngineState,
    /// The way into the engine's stdin, and the only one that exists.
    ///
    /// The pipe itself belongs to a writer thread; this is the channel that feeds it. Dropping
    /// this is still the graceful stop — the thread's receiver ends, the thread returns, the
    /// `ChildStdin` it owns is dropped, and the engine reads EOF. Every property the module header
    /// claims for the raw handle therefore still holds, including the orphan defence: nothing else
    /// in this process or any other holds the write end.
    ///
    /// It is a channel rather than the handle because of what a WRITE does. A 32 MB request would
    /// otherwise be written while holding the state mutex — the same mutex the supervisor takes on
    /// every poll to check the kill deadline — so a full pipe would stall the one loop whose job is
    /// to notice that the engine has stopped reading.
    stdin: Option<SyncSender<Vec<u8>>>,
    /// The current child, while there is one. Test-visible so a test can prove a process is gone
    /// rather than trust that this file reaped it.
    pid: Option<u32>,
    ready: Option<Ready>,
    /// What a still-starting engine last said it was doing — its `phase` frame, verbatim.
    ///
    /// Meaningful only before `ready`: set by the frame reader, cleared when `ready` arrives and
    /// when a new run starts, and surfaced by [`status_json`] on the `starting`/`restarting`
    /// states so the window can name the wait ("replaying the log") instead of guessing at it.
    /// An identifier the UI maps to a sentence, never prose rendered as-is.
    boot_phase: Option<String>,
    /// How far the phase above has got — `(applied, pending)`, as the engine announced it with the
    /// phase, or `None` for a phase that counts nothing (every one but the schema upgrade) and for
    /// an engine built before the frame carried numbers. Belongs to the phase it arrived with:
    /// written and cleared on exactly the lines `boot_phase` is, so a count can never outlive the
    /// sentence it qualifies.
    boot_progress: Option<(u64, u64)>,
    /// How the last run ended, as the operating system reported it. An exit status exists only
    /// for a process that has terminated and been reaped, which makes this the one piece of
    /// evidence about a dead engine that does not come from this file's own bookkeeping.
    last_exit: Option<Exit>,
    /// Set by the frame reader when the stream stops being readable as frames. Unrecoverable.
    fault: Option<String>,
    /// The FIRST and the LATEST line of this run's diagnostics that named an error, bounded — the
    /// child's own account of why it is about to die.
    ///
    /// **They exist so the give-up message can stop guessing.** For its whole life that sentence
    /// asserted that another running copy of ohmail *was* the cause, which is a claim this file
    /// has never had evidence for and which was flatly wrong for the one failure that took the
    /// whole Windows platform down: the engine's stderr said
    /// `Error: EISDIR: illegal operation on a directory, lstat 'C:'` on all four attempts, the log
    /// file had it, and the sentence the user got named a second copy instead.
    ///
    /// ── WHY BOTH, RATHER THAN ONE SLOT AND A RULE ───────────────────────────────────────────
    ///
    /// Which one is the diagnosis depends on whether the run ever SERVED. A run that never started
    /// is diagnosed by its first error — a runtime that cannot resolve its main module prints the
    /// cause, then a stack trace, then its own version banner, and quoting the last line would
    /// report `Node.js v22.23.4`. A run that served and later died is diagnosed by its latest —
    /// an earlier `request_failed` is something the run SURVIVED, and reporting it as the cause of
    /// a crash eight hours later is the same species of wrong diagnosis as blaming a second copy.
    ///
    /// The first draft chose between them HERE, by reading `ready` as each line arrived. That is a
    /// race and a review caught it: `ready` is set by the frame reader off **stdout** while this
    /// is written by the forwarder off **stderr**, two threads on two pipes, so which one wins is
    /// the scheduler's answer rather than the child's emission order. An engine that announced
    /// itself and then failed a request could have both lines classified as "still starting".
    ///
    /// So both are kept and NEITHER is interpreted here. The supervisor chooses after it has
    /// joined both readers and knows what the run actually did.
    ///
    /// Per RUN, like `ready` and the host signals — an error belongs to the child that wrote it.
    /// Nothing new reaches a person that was not already going to this process's stderr and the
    /// log file verbatim; what changes is that one line of it is also put where the failure is
    /// read.
    first_error: Option<String>,
    latest_error: Option<String>,
    /// The engine's own account of its host-mode listener, read off its diagnostic stream —
    /// `host_listening`, `host_listener_skipped`, `host_listen_failed`, `host_config_invalid`.
    /// Per RUN, like `ready`: cleared when a new child starts, because a signal belongs to the
    /// launch that produced it. `None` on every disarmed launch, and until an armed one speaks.
    host_signal: Option<crate::host::HostSignal>,
    /// None until this run reports. Zero is signed out, positive identifies one signed-in session.
    hosted_session: Option<u64>,
    local_session: u64,
    /// The LAN door's own slot — `host_lan_*` lines. A SEPARATE slot, not a widened vocabulary:
    /// one launch can hold both listeners, and the LAN door's later line must not overwrite
    /// what the loopback listener said (the tailnet publication gates on THAT). Same per-run
    /// lifetime as `host_signal`.
    lan_signal: Option<crate::host::LanSignal>,
    /// The data directory whose witness this run was handed at its spawn ([`witness`]), and the
    /// start time read for it then, so the record it writes is remembered once it serves. Per run.
    witness: Option<(PathBuf, Option<u64>)>,
    stop: bool,
    /// How many of this run's two pipe readers are still reading.
    ///
    /// THE SUPERVISOR'S WAY OF BEING TOLD THAT THE CHILD HAS GONE. A process exit closes every
    /// descriptor the process holds, so both of the engine's pipes reach EOF and both readers
    /// return; this reaching zero is that fact, portably, with no signal handler and no timer.
    /// It is what lets `wait_for_exit` sleep instead of asking the kernel forty times a second.
    /// Set to two when the readers are spawned, under the same lock, so it can never read zero
    /// while the child is alive.
    readers: u8,
    /// When the current child must be killed if it has not left by itself.
    deadline: Option<Instant>,
    finished: bool,
    /// The next correlation id. Minted here rather than in the webview, so a page cannot collide
    /// two requests onto one id and read somebody else's answer.
    next_id: u64,
    /// Requests sent and not yet answered.
    ///
    /// EMPTIED ON EVERY RUN END, and that is the bridge's liveness mechanism rather than a timer.
    /// A promise that never settles is the worst failure a bridge can have — the UI shows a
    /// spinner for ever and no log says why — so when the engine goes away, every waiter is failed
    /// with a transport error. `HttpAdapter` turns a thrown fetch into a retryable
    /// `MutationRejectedError`, which is the shape it already handles.
    ///
    /// A per-request DEADLINE was considered and refused. The one 12 s bound this product does
    /// have is confined to the attachment LIST on purpose, because aborting a mutation and
    /// retrying it is how one send becomes two. The failure a timer would catch here — an
    /// engine alive but wedged — is a residual this file accepts and the sync surface reports.
    waiting: HashMap<u64, Sender<Result<EngineResponse, String>>>,
}

struct Inner {
    shared: Mutex<Shared>,
    cv: Condvar,
    timings: Timings,
    /// Every turn of [`wait_for_exit`], counted, because the invariant is otherwise invisible.
    ///
    /// "The supervisor does not wake while the engine is idle" cannot be read off a clock — a
    /// test can only watch time pass. This is the thread saying how many times it came round,
    /// and `the_supervisor_sleeps_through_an_idle_engine` is what reads it. Per ENGINE rather
    /// than per process: the test suite runs several supervisors at once.
    turns: AtomicU64,
    /// The turns of [`wait_for_exit`] that ended on their timeout rather than on a notify. A child
    /// that leaves wakes the supervisor through its pipes; this is how a test sees that no timer did.
    timer_wakes: AtomicU64,
}

fn next_notice_session() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn new_shared(state: EngineState, finished: bool) -> Shared {
    Shared {
        state,
        stdin: None,
        pid: None,
        ready: None,
        boot_phase: None,
        boot_progress: None,
        last_exit: None,
        fault: None,
        first_error: None,
        latest_error: None,
        host_signal: None,
        hosted_session: None,
        local_session: next_notice_session(),
        lan_signal: None,
        witness: None,
        stop: false,
        readers: 0,
        deadline: None,
        finished,
        next_id: 1,
        waiting: HashMap::new(),
    }
}

/// The engine, its supervisor thread, and the handle that stops both.
pub struct Engine {
    inner: Arc<Inner>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Engine {
    /// An engine that was never going to run: no binary, or nothing to configure it with.
    pub fn inert(state: EngineState) -> Engine {
        log_state(&state);
        Engine {
            inner: Arc::new(Inner {
                shared: Mutex::new(new_shared(state, true)),
                cv: Condvar::new(),
                timings: Timings::default(),
                turns: AtomicU64::new(0),
                timer_wakes: AtomicU64::new(0),
            }),
            thread: Mutex::new(None),
        }
    }

    /// Start the engine and supervise it until [`Engine::stop`] or the restart budget runs out.
    pub fn spawn(launch: Launch) -> Engine {
        Engine::spawn_with(launch, Timings::default())
    }

    pub fn spawn_with(launch: Launch, timings: Timings) -> Engine {
        let inner = Arc::new(Inner {
            shared: Mutex::new(new_shared(EngineState::Starting { attempt: 1 }, false)),
            cv: Condvar::new(),
            timings,
            turns: AtomicU64::new(0),
            timer_wakes: AtomicU64::new(0),
        });
        let worker = Arc::clone(&inner);
        let thread = thread::Builder::new()
            .name("ohmail-engine".into())
            .spawn(move || supervise(worker, launch))
            .expect("ohmail: failed to start the engine supervisor thread");
        Engine { inner, thread: Mutex::new(Some(thread)) }
    }

    /// ── THE THREE READERS, AND WHY THEY HAVE NO CALLER IN THE APP YET ────────────────────
    ///
    /// What the shell knows about the engine, and the seam the UI wiring slice takes:
    /// `base_url` and `session_token` are what a client over the bridge needs, and `state` is
    /// what a strip that says "the engine stopped" would render. That slice is where the webview
    /// gains a way to hear about any of it — which is a Tauri permission, and permissions are
    /// added by the slice that has a use for them, never in advance.
    ///
    /// Allowed rather than deleted because the tests are the caller: an accessor removed now
    /// comes back with the first surface, and the supervisor would ship untested in between.
    #[allow(dead_code)]
    pub fn state(&self) -> EngineState {
        self.inner.shared.lock().expect("engine state").state.clone()
    }

    #[allow(dead_code)]
    pub fn ready(&self) -> Option<Ready> {
        self.inner.shared.lock().expect("engine state").ready.clone()
    }

    /// The running engine's process id, while there is one.
    #[allow(dead_code)]
    pub fn pid(&self) -> Option<u32> {
        self.inner.shared.lock().expect("engine state").pid
    }

    /// How the last run ended, straight from the operating system's exit status.
    #[allow(dead_code)]
    /// How many times this engine's supervisor has come round its wait. See [`Inner::turns`].
    #[cfg(test)]
    pub fn supervisor_turns(&self) -> u64 {
        self.inner.turns.load(Ordering::Relaxed)
    }

    /// How many of those turns ended on their timeout. See [`Inner::timer_wakes`].
    #[cfg(test)]
    pub fn supervisor_timer_wakes(&self) -> u64 {
        self.inner.timer_wakes.load(Ordering::Relaxed)
    }

    pub fn last_exit(&self) -> Option<Exit> {
        self.inner.shared.lock().expect("engine state").last_exit
    }

    /// What this run's engine said about its host-mode listener, if anything yet. Read by the
    /// host module's tri-state; see `Shared::host_signal` for the per-run reset.
    pub fn host_signal(&self) -> Option<crate::host::HostSignal> {
        self.inner.shared.lock().expect("engine state").host_signal
    }

    /// What this run's engine said about its LAN door, if anything yet. Read by the host
    /// module's same-network state; see `Shared::lan_signal` for why it is a separate slot.
    pub fn lan_signal(&self) -> Option<crate::host::LanSignal> {
        self.inner.shared.lock().expect("engine state").lan_signal
    }

    /// Ask the engine to leave, wait for it, and kill it if it will not. Idempotent, and safe to
    /// call from a window-close and again from the app's exit. Only the FIRST call's `leaving`
    /// counts: a later one finds the input already closed.
    pub fn stop(&self, leaving: Leaving) {
        {
            let mut s = self.inner.shared.lock().expect("engine state");
            if !s.stop {
                s.stop = true;
                s.deadline = Some(Instant::now() + self.inner.timings.stop_grace);
                // A RESTART SAYS SO FIRST, on the same channel and under the same lock, so the frame
                // is the last thing the engine reads before the EOF. `try_send`: no ack and no wait;
                // a full or closed channel is the ordinary quit, which gives the claim back.
                if leaving == Leaving::Restart {
                    if let Some(writer) = s.stdin.as_ref() {
                        match writer.try_send(encode_leaving()) {
                            Ok(()) => log_line(format_args!(
                                "stopping for a restart — the engine keeps its organizer claim for the relaunch"
                            )),
                            Err(err) => log_line(format_args!(
                                "the restart could not be told to the engine ({}); it gives its claim back",
                                match err {
                                    TrySendError::Full(_) => "its input queue is full",
                                    TrySendError::Disconnected(_) => "it stopped reading its input",
                                }
                            )),
                        }
                    }
                }
                // ORDER: the stop flag is set before the pipe is closed, under the same lock the
                // supervisor takes to read it. The other order races — the child exits cleanly,
                // the supervisor sees an exit with no stop pending, and restarts the engine the
                // user just quit.
                if s.stdin.take().is_some() {
                    log_line(format_args!(
                        "stopping — closed its input; up to {}ms to finish",
                        self.inner.timings.stop_grace.as_millis()
                    ));
                }
            }
        }
        self.inner.cv.notify_all();
        if let Some(handle) = self.thread.lock().expect("engine thread").take() {
            let _ = handle.join();
        }
    }
}

impl Drop for Engine {
    /// Belt and braces. Tauri's run loop can end the process without unwinding, which is why the
    /// shell also calls [`Engine::stop`] explicitly — but an `Engine` dropped for any other
    /// reason must not leave a child behind either.
    fn drop(&mut self) {
        self.stop(Leaving::Quit);
    }
}

// ── The shell around the engine: which door, and the power to change it ──────────────────────
//
// ── WHY THIS EXISTS AND `Engine` DOES NOT DO IT ──────────────────────────────────────────────
//
// An `Engine` is one run of one child under one configuration, and that is the right shape for it:
// its supervisor thread owns a `Launch` and cannot be handed a different one. What the product
// needs on top is the ability to CHANGE the configuration while the app is open — a person picks a
// door, types their mail server, and expects the app to start working without quitting it. That is
// a lifetime one level up: stop this engine, write the new configuration down, start a different
// engine. `Shell` is that level, and it is also the thing the window's commands are given, so the
// engine underneath can be replaced without the commands holding a stale handle.
//
// ── THE PIECES IT OWNS ───────────────────────────────────────────────────────────────────────
//
//  · the app's own paths, so a spawn does not have to reach back into Tauri;
//  · the per-install key, resolved from the keystore once per plan (see `install_key`);
//  · the configuration file, which is the only durable answer to "which door";
//  · the current engine, behind a lock, replaced whole rather than mutated.

/// Where the person's Downloads folder is now; see [`ShellPaths::downloads`].
pub type DownloadsResolver = Arc<dyn Fn() -> Option<PathBuf> + Send + Sync>;

/// Where this install's things are. Resolved once from the Tauri app.
pub struct ShellPaths {
    /// The app's data directory. `config.json` sits in it and the per-mode mirrors under it.
    pub app_data: Option<PathBuf>,
    /// THE USER'S OWN DOWNLOADS DIRECTORY — the one place in this struct the app does not own.
    ///
    /// Resolved from the framework (`app.path().download_dir()`), because the three platforms
    /// disagree about where it is and one of them lets the person move it: Linux reads
    /// `XDG_DOWNLOAD_DIR`, Windows the `Downloads` known folder, macOS `~/Downloads`. Where the
    /// platform names none, `~/Downloads` ([`downloads_dir`]). A QUESTION asked at each save, not
    /// an answer kept from launch: a person who fixes their user-dirs needs no restart.
    pub downloads: Option<DownloadsResolver>,
    /// The app's RESOURCE directory — where the engine and its Node runtime are looked for when
    /// nothing names them explicitly.
    ///
    /// **Tauri's, and not derived from the executable's own directory, because the three platforms
    /// do not agree on the relationship.** A macOS bundle puts resources in `Contents/Resources/`
    /// while the binary is in `Contents/MacOS/`; a Linux `.deb` puts the binary in `/usr/bin` and
    /// its resources in `/usr/lib/ohmail/`; Windows puts both in the install directory. Composing
    /// that mapping here would be a second copy of something the framework already owns, and it is
    /// the copy that would be wrong on whichever platform nobody tested.
    pub resources: Option<PathBuf>,
}

impl ShellPaths {
    pub fn config_path(&self) -> Option<PathBuf> {
        self.app_data.as_ref().map(|d| d.join(config::CONFIG_FILE_NAME))
    }

    /// The configuration this install came in by, if it has one.
    pub fn config(&self) -> Option<Config> {
        self.config_path().as_deref().and_then(config::read)
    }

    /// Decide what to start, from the stored configuration or from the environment.
    ///
    /// ── THE PRECEDENCE, WHICH IS DELIBERATELY NOT "CONFIG WINS EVERYWHERE" ──────────────────
    ///
    /// A stored configuration composes the engine's environment ENTIRELY: its data directory, its
    /// mode and its settings, all derived from the door it names. Nothing inherited can contribute,
    /// which is the point — a stale `OHMAIL_DATA_DIR` left in somebody's shell must not silently
    /// point a cloud door at a local door's mirror.
    ///
    /// With NO stored configuration the shell falls back to reading the environment, which is the
    /// development path and the only way a launch is reproducible by hand. That fallback keeps its
    /// historic data directory — the app's data root, not a per-mode subdirectory — because
    /// changing it would move an existing developer's mirror out from under them for no gain.
    ///
    /// The KEY is resolved here in both cases and never comes from the file. The environment wins
    /// where it is set; otherwise the keystore answers, and a keystore that will not is
    /// [`EngineState::NoKey`] rather than a launch without a key — an engine with no key comes up,
    /// serves, accepts a password and then cannot store it, which is the failure that looks like
    /// the product working right up until it does not.
    pub fn plan_now(&self, config: Option<&Config>) -> Plan {
        self.plan_now_in(config, None)
    }

    /// [`ShellPaths::plan_now`], with the engine's data directory replaced.
    ///
    /// `Some(dir)` is the CANDIDATE walk and nothing else: an engine started to answer one question
    /// about an address somebody pasted, in a directory of its own, so a refusal is undone by
    /// removing that directory. Every other caller passes `None` and gets the door's own mirror.
    pub fn plan_now_in(&self, config: Option<&Config>, dir: Option<&Path>) -> Plan {
        let from_env = std::env::var(KEK_VAR).ok().filter(|v| !v.trim().is_empty());
        let key = match from_env {
            Some(key) => Ok(Resolved { key, from: KeySource::Env }),
            None => install_key(self.app_data.as_deref()),
        };
        #[cfg(test)]
        let key = keystore_double::answer().unwrap_or(key);
        let key = match key {
            Ok(Resolved { key, from }) => {
                // The launch line a support read starts from: which store served this key.
                log_line(format_args!("key source {from}"));
                key
            }
            Err(reason) => return Plan::Inert(EngineState::NoKey { reason }),
        };

        let stored;
        let config = match config {
            Some(c) => Some(c),
            None => {
                stored = self.config();
                stored.as_ref()
            }
        };

        let resources = self.resources.as_deref();
        match config {
            Some(config) => {
                let Some(root) = self.app_data.as_deref() else {
                    return Plan::Inert(EngineState::NotConfigured {
                        missing: vec![DATA_DIR_VAR.to_string()],
                        door: None,
                    });
                };
                let mut env = match dir {
                    Some(dir) => match config::env_for_in(config, root, dir) {
                        Ok(env) => env,
                        Err(reason) => return Plan::Inert(EngineState::Failed { reason, last: None }),
                    },
                    None => config::env_for(config, root),
                };
                env.push((OsString::from(KEK_VAR), OsString::from(key)));

                // The composed environment answers first and the process's own second, so the
                // "missing" report below is about what will ACTUALLY be handed over.
                let composed: Vec<(String, String)> = env
                    .iter()
                    .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
                    .collect();
                let get = move |name: &str| -> Option<String> {
                    composed
                        .iter()
                        .find(|(k, _)| k == name)
                        .map(|(_, v)| v.clone())
                        .or_else(|| std::env::var(name).ok())
                };
                match plan_with(
                    &get,
                    resources,
                    None,
                    required_vars_for(config),
                    door_label_for(config),
                    &look,
                ) {
                    Plan::Spawn(mut launch) => {
                        // `plan_with` decided WHETHER and WHERE; the environment is composed here,
                        // whole, replacing the single data-directory pair it put there.
                        launch.env = env;
                        launch.env.push(staging_dir_pair(root));
                        launch.unset = config::unset_for(config);
                        Plan::Spawn(launch)
                    }
                    inert => inert,
                }
            }
            None => {
                let resolved = key.clone();
                let get = move |name: &str| -> Option<String> {
                    if name == KEK_VAR {
                        Some(resolved.clone())
                    } else {
                        launch_env(name, crate::variant::PREVIEW, &|n| std::env::var(n).ok())
                    }
                };
                match plan(&get, resources, self.app_data.as_deref(), &look) {
                    Plan::Spawn(mut launch) => {
                        // Composed here rather than in `plan`, because `plan` touches nothing
                        // outside its arguments and the keystore is emphatically outside them.
                        // `Launch`'s `Debug` prints the NAMES of its environment and never the
                        // values — written before there was a value worth hiding, for this line.
                        launch.env.push((OsString::from(KEK_VAR), OsString::from(key)));
                        if let Some(root) = self.app_data.as_deref() {
                            launch.env.push(staging_dir_pair(root));
                        }
                        Plan::Spawn(launch)
                    }
                    inert => inert,
                }
            }
        }
    }
}

/// The version the window saw for an installed standalone door. The config and the engine
/// identity stay in this process; a window receives only the version number.
#[derive(Default)]
struct ObservedLocalDoor {
    version: u32,
    door: Option<(Config, std::sync::Weak<Engine>)>,
}

impl ObservedLocalDoor {
    fn matches(&self, config: Option<&Config>, engine: &Arc<Engine>) -> bool {
        self.door.as_ref().is_some_and(|(seen, running)| {
            Some(seen) == config && running.ptr_eq(&Arc::downgrade(engine))
        })
    }

    fn observe(&mut self, config: Option<&Config>, engine: &Arc<Engine>) -> Option<u32> {
        let Some(local @ Config::Local(_)) = config else {
            self.door = None;
            return None;
        };
        if !self.matches(Some(local), engine) {
            self.door = None;
            self.version = self.version.checked_add(1)?;
            self.door = Some((local.clone(), Arc::downgrade(engine)));
        }
        Some(self.version)
    }
}

/// The app's engine, its configuration, and the two actions that change either.
pub struct Shell {
    paths: ShellPaths,
    /// Replaced whole on a reconfigure. `Arc` because a command may be answering out of it while
    /// another is swapping it, and the answer must come from the engine it started against.
    engine: Mutex<Arc<Engine>>,
    /// The host-mode variables the NEXT spawn composes — `None` disarmed, which is every install
    /// that never turned host mode on. Held HERE because the shell owns every respawn: a
    /// reconfigure that replaced the engine without knowing about host mode would silently drop
    /// the host door on the relaunch, which is a phone losing its mail mid-read over a settings
    /// edit. `crate::host` decides the value; this struct only carries it into each plan.
    host_plan: Mutex<Option<crate::host::HostPlan>>,
    /// Serializes the two acts that change which door this install comes in by — a door switch
    /// ([`Shell::configure`]) and a sign-out ([`Shell::logout_matching`]).
    ///
    /// Both are `#[tauri::command(async)]`, so they genuinely overlap: a sign-out read the door
    /// ONCE and then acted on that snapshot, and a switch landing in the same second sent the
    /// clear at the other door's credential. Under this lock a sign-out re-reads the door it was
    /// pressed on and refuses if it moved. Nothing takes it while holding another of this struct's
    /// locks, which is what keeps the order trivial.
    door: Mutex<()>,
    observed_local: Mutex<ObservedLocalDoor>,
    /// How far this app is through leaving.
    ///
    /// ── WHY A QUIT NO LONGER RUNS ON THE THREAD THAT DRAWS ──────────────────────────────────
    ///
    /// [`Shell::stop`] is bounded — the engine gets [`STOP_GRACE`], then it is killed — but it is
    /// SECONDS of bound, and it used to be called straight out of the window's own close event.
    /// Measured on Omarchy: the press reached that call in 11 ms and it returned 3 004 ms later,
    /// with the window on screen the whole time, because a run loop can neither hide a window nor
    /// process its own destroy while a handler is blocked inside it. The waiting happens on a
    /// thread of its own now, and the process exits when it ends.
    leaving: Shutdown,
    /// THE ENGINE RUNNING NOW IS A PENDING DOOR'S, and which kind. The hosted door waiting for its
    /// account (`Mode::Cloud`): its claim writes `config.json`, so the file alone cannot say so, and
    /// the status reports `identityPending` until the next spawn. The first local door waiting for
    /// its password (`Mode::Local`): nothing is written until the door's own next configure, and the
    /// status reports `doorPending`. Either way the window keeps its chooser up.
    pending_door: Mutex<Option<Mode>>,
}

/// THE PAIRED COMPUTER A PAIRING WAS UNDONE AGAINST WHILE IT STILL HELD A SESSION THERE — this
/// install on that computer's Devices list with nothing here left to sign it out. Set by any undo
/// that says so (the launch's, or the window's when the other computer did not take it back) and
/// reported as `pairingLeftAt` for the run, keyed by data directory: one per app, one per case.
static PAIRING_LEFT_AT: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());

/// The three states a quit can be in. A plain flag would not do: the difference between "nobody
/// started one" and "one was started and its bound ran out" decides whether the last wait may call
/// [`Shell::stop`] again, and calling it on a supervisor that is already stuck would hang the exit
/// on a lock rather than bound it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LeaveStage {
    NotStarted,
    InFlight,
    Done,
}

/// What [`Shell::resume_after_failed_restart`] came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resume {
    /// The stop had completed and the engine was started again.
    Resumed,
    /// The person closed the app meanwhile: nothing was started, and the app goes.
    Quitting,
    /// The stop never completed inside the bound: nothing was started beside the engine.
    StillLeaving,
    /// Nothing was stopped, or a resume already ran: there is nothing to start again.
    NothingStopped,
}

/// WHY THE SHELL IS STOPPING THE ENGINE, required at every stop and replace so that the compiler is
/// the census of callers (no `Default`). `Restart` is the same local door coming back from the same
/// data directory: the engine is told with a `leaving` frame before its input closes and keeps its
/// organizer claim for the relaunch. Everything else is
/// `Quit`, which gives the claim back.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Leaving {
    Quit,
    Restart,
}

/// A quit's stage, and what every wait on one stop shares.
struct LeaveSlot {
    stage: LeaveStage,
    /// Bumped by every stop this shell starts, so a stop that ends late marks only its own run.
    run: u64,
    /// When every wait on this run gives up, and the bound that set it: the first wait's, so a
    /// second wait adds no second bound.
    ends_by: Option<(Instant, Duration)>,
    /// The engine left inside the bound: what a wait answers once the run is done.
    left: bool,
    /// The person closed the app. A restart that then does not happen ends it, instead of
    /// starting the engine again behind a window that is already gone.
    quitting: bool,
    /// Why this run stops the engine. A Quit pressed while it is in flight wins over a Restart,
    /// up to the moment the stop thread tells the engine; a Restart never overrides a Quit.
    leaving: Leaving,
}

/// [`LeaveSlot`] behind its lock, and the wake-up its waits sleep on. NO WAIT HOLDS THE LOCK: a
/// restart's stop used to wait inside it, so a close pressed meanwhile blocked the thread that
/// draws for the whole stop, up to [`SHUTDOWN_BOUND`], and was then dropped.
pub(crate) struct Shutdown {
    state: Mutex<LeaveSlot>,
    left: Condvar,
}

impl Shutdown {
    pub(crate) const fn new() -> Shutdown {
        Shutdown {
            state: Mutex::new(LeaveSlot {
                stage: LeaveStage::NotStarted,
                run: 0,
                ends_by: None,
                left: false,
                quitting: false,
                leaving: Leaving::Quit,
            }),
            left: Condvar::new(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, LeaveSlot> {
        self.state.lock().expect("shell shutdown")
    }
}

/// The last line of the app: wait, bounded, for the engine to finish leaving, start the app once more
/// where somebody opened it meanwhile (`reopen.rs`), then end the process with the loop's own exit code.
///
/// It is here rather than in `main.rs` because that file is compiled into EVERY build, the preview
/// included, and what it does NOT contain is a property of the shipped binary — no command, no
/// socket, no `std::process`. This module is not in the preview at all.
#[cfg(feature = "local-engine")]
pub fn leave_the_process(shell: &Arc<Shell>, code: i32) -> ! {
    shell.finish_stop(SHUTDOWN_BOUND);
    crate::reopen::start_again();
    std::process::exit(code)
}

/// THE RESTART'S HALF OF ONE PROFILE, ONE ENGINE. Tauri's restart starts the new copy and exits:
/// nothing stopped this engine or waited for it, so the new one met a lock a leaving engine still
/// held, and an engine that would not leave ran on beside it, renewing one saved session. Every
/// restart runs `then` through here: once an install still writing has returned (`fence`; nothing
/// can hold a restart's exit later), then once the engine has left or been killed —
/// [`SHUTDOWN_BOUND`] at most. The Windows install is not a `then`: the updater's hook stops the
/// engine itself, between preparing the installer and starting it.
pub fn restart_after<T>(shell: &Arc<Shell>, fence: &InstallFence, then: impl FnOnce() -> T) -> T {
    crate::updater::after_install(fence, || {
        let began = Instant::now();
        let left = shell.stop_for_restart();
        log_line(format_args!(
            "restart: the engine {} after {}ms",
            if left { "has left" } else { "had not left inside the bound; restarting anyway" },
            began.elapsed().as_millis()
        ));
        then()
    })
}

/// [`restart_after`] for the running app, whose shell is in Tauri's state. No shell, no engine:
/// only the install is waited for.
pub fn after_the_engine<R: tauri::Runtime, T>(
    app: &tauri::AppHandle<R>,
    fence: &InstallFence,
    then: impl FnOnce() -> T,
) -> T {
    use tauri::Manager;
    let shell = app.try_state::<Arc<Shell>>().map(|state| Arc::clone(state.inner()));
    match shell {
        Some(shell) => restart_after(&shell, fence, then),
        None => crate::updater::after_install(fence, then),
    }
}

/// Marks a sign-out refusal taken BEFORE the engine was stopped or any file moved, so nothing
/// about the install has changed. `engine_logout` reads it to decide whether host mode still has
/// a listener to stand down beside — a refusal after the stop leaves the door gone, and leaving
/// the tailnet registration pointing at a freed port is the hazard `host.rs` names in its own
/// words. Stripped before the sentence reaches a person.
pub const LOGOUT_UNCHANGED: &str = "\u{1}unchanged\u{1}";

/// The unlock press's two refusals the card words apart, leading the shell's sentence: a running
/// holder (the only one whose card may say another copy is using the store) and an inert plan.
/// Spelled again in `bridge-fetch.ts`, where `unlockRefusal` reads them.
pub const UNLOCK_HELD: &str = "held: ";
pub const UNLOCK_NO_ENGINE: &str = "no-engine: ";

#[cfg(test)]
impl Shell {
    /// An inert shell for tests one module over — no app, no keystore, nothing running. What the
    /// host module's publication tests need is only the TYPE: their engine answers come through
    /// an injected poll, never through this.
    pub(crate) fn inert_for_tests() -> Shell {
        Shell::around(Engine::inert(EngineState::Stopped))
    }

    /// The same inert shell, ROOTED at a real data directory — what the candidate walk's controls
    /// need, because every refusal it gives is about the configuration file it finds there and the
    /// directory it would put a candidate in.
    #[cfg(test)]
    pub(crate) fn rooted_for_tests(app_data: &Path) -> Shell {
        Shell {
            paths: ShellPaths {
                app_data: Some(app_data.to_path_buf()),
                resources: None,
                downloads: None,
            },
            engine: Mutex::new(Arc::new(Engine::inert(EngineState::Stopped))),
            host_plan: Mutex::new(None),
            door: Mutex::new(()),
            observed_local: Mutex::new(ObservedLocalDoor::default()),
            leaving: Shutdown::new(),
            pending_door: Mutex::new(None),
        }
    }

    /// The same shell around a RUNNING engine, for the quit tests: what `begin_stop` and
    /// `finish_stop` promise is about a child that takes time to leave, and an inert engine
    /// leaves instantly enough to pass either way.
    pub(crate) fn around(engine: Engine) -> Shell {
        Shell {
            paths: ShellPaths { app_data: None, resources: None, downloads: None },
            engine: Mutex::new(Arc::new(engine)),
            host_plan: Mutex::new(None),
            door: Mutex::new(()),
            observed_local: Mutex::new(ObservedLocalDoor::default()),
            leaving: Shutdown::new(),
            pending_door: Mutex::new(None),
        }
    }
}

impl Shell {
    /// THE LOG IS OPENED FIRST, because the states worth reading about are the ones the shell can
    /// reach before it has started anything: a keystore that would not answer, an engine that is
    /// not there, a variable nobody set. Opening it later would put exactly the lines a person
    /// needs on a stream a packaged app discards.
    ///
    /// The path comes from the platform rather than from this file — `~/Library/Logs/<id>` on
    /// macOS, `~/.local/share/<id>/logs` on Linux, `%LOCALAPPDATA%\<id>\logs` on Windows — so the
    /// file is where that platform's users and its crash reporters already look. A failure to open
    /// one is reported and is not fatal: an app that will not start because it could not open its
    /// log has turned a diagnostic into an outage.
    ///
    /// WINDOWS PUTS THE LOG AND THE SETTINGS UNDER DIFFERENT ROOTS, and this comment said
    /// otherwise for three releases. `app_log_dir` resolves to the LOCAL app-data folder
    /// (`%LOCALAPPDATA%`, which does not follow a roaming profile between machines) while
    /// `app_data_dir` — where `config.json` lives — resolves to the ROAMING one (`%APPDATA%`). A
    /// probe that read one root for both reported "no mailbox configured" for an install that had
    /// been configured the day before. Read each file at its own root.
    pub fn open_log(app: &tauri::App) {
        use tauri::Manager;
        // Idempotent, because the host-mode boot probe wants the log open BEFORE `start` runs
        // and `start` still opens it for every install that has no host mode. A second open
        // would re-seed the rotation size from the same file — harmless — but saying "once" here
        // is simpler than reasoning about it being harmless.
        if LOG.lock().map(|slot| slot.is_some()).unwrap_or(false) {
            return;
        }
        match app.path().app_log_dir() {
            Ok(dir) => {
                if let Err(reason) = install_log_file(dir.join(LOG_FILE_NAME)) {
                    log_line(format_args!("no log file — {reason}"));
                }
                crate::last_words::attach(Some(&dir));
            }
            Err(err) => {
                log_line(format_args!("no log file — this platform named no log directory ({err})"));
                crate::last_words::attach(None);
            }
        }
    }

    /// THE BOUNDARY WHERE THE FRAMEWORK'S PATHS BECOME ORDINARY ONES.
    ///
    /// Both of these end up as arguments or environment values of a Node child, and on Windows the
    /// resource directory arrives in the extended-length `\\?\` form that Node cannot resolve —
    /// see [`without_verbatim_prefix`] for the whole chain. Normalising HERE, once, is what keeps
    /// every consumer below from needing to know: the plan, the layout report, the host client's
    /// assets, and the data directory the engine opens its mirror in.
    ///
    /// The data directory is included even though it has never been observed in the verbatim form
    /// — it comes from `dirs`' known-folder lookup, which does not canonicalise. It is normalised
    /// anyway because it travels the same way and the cost of covering it is one call.
    ///
    /// `sandboxed` is a Flatpak, whose home is the sandbox's: a save there never falls back to it.
    pub fn paths(app: &tauri::App, sandboxed: bool) -> ShellPaths {
        use tauri::Manager;
        ShellPaths {
            app_data: app.path().app_data_dir().ok().map(|d| without_verbatim_prefix(&d)),
            resources: resource_dir_of(app),
            downloads: Some(downloads_resolver(app.handle().clone(), sandboxed)),
        }
    }

    /// Open the log, work out the plan, and start whatever it says.
    ///
    /// `host` is what the launch decided about host mode (`crate::host::HostBoot::plan`) — the
    /// armed spawn, or the port a previous stand-down published and this launch must hold, or
    /// `None` for every install that has not armed it. `None` composes the launch BYTE-IDENTICALLY
    /// to the builds that predate host mode, which `extend_plan`'s tests hold by equality.
    pub fn start(app: &tauri::App, host: Option<crate::host::HostPlan>, sandboxed: bool) -> Shell {
        Shell::open_log(app);
        let paths = Shell::paths(app, sandboxed);
        let stored = paths.config();
        let plan = crate::host::extend_plan(
            paths.plan_now(stored.as_ref()),
            stored.as_ref().map(Config::mode),
            host.as_ref(),
        );
        let engine = match plan {
            Plan::Spawn(launch) => Engine::spawn(launch),
            Plan::Inert(state) => Engine::inert(state),
        };
        Shell {
            paths,
            engine: Mutex::new(Arc::new(engine)),
            host_plan: Mutex::new(host),
            door: Mutex::new(()),
            observed_local: Mutex::new(ObservedLocalDoor::default()),
            leaving: Shutdown::new(),
            pending_door: Mutex::new(None),
        }
    }

    /// The plan, with the host-mode variables added when — and only when — they apply. Every
    /// spawn the shell makes goes through here, so a reconfigure keeps the host door and a
    /// disarm loses it, on the same launch shape either way.
    fn planned(&self, config: Option<&Config>) -> Plan {
        #[cfg(test)]
        if let Some(plan) = plan_double::take() {
            return plan;
        }
        let stored;
        let config = match config {
            Some(c) => Some(c),
            None => {
                stored = self.paths.config();
                stored.as_ref()
            }
        };
        crate::host::extend_plan(
            self.paths.plan_now(config),
            config.map(Config::mode),
            self.host_plan.lock().expect("host plan").as_ref(),
        )
    }

    /// Which door this install is configured for right now, if any. The host module refuses to
    /// arm on anything but the local door, and this is what it asks.
    pub fn config_mode(&self) -> Option<Mode> {
        self.paths.config().map(|c| c.mode())
    }

    /// Set the host-mode variables the NEXT spawn composes — armed, holding a stood-down port,
    /// or neither. Takes effect on [`Shell::replan`] or on any later reconfigure — never
    /// retroactively, because an engine's environment is fixed at its spawn.
    pub fn host_plan(&self) -> Option<crate::host::HostPlan> {
        self.host_plan.lock().expect("host plan").clone()
    }

    pub fn set_host_plan(&self, next: Option<crate::host::HostPlan>) {
        *self.host_plan.lock().expect("host plan") = next;
    }

    /// Restart the engine from the stored configuration and the current host-mode decision —
    /// what arming and disarming do once the setting is written, and what a shell transition does
    /// before it moves the door. The caller says which of the two it is.
    pub fn replan(&self, leaving: Leaving) {
        *self.pending_door.lock().expect("pending door") = None;
        self.replace(self.planned(None), leaving);
    }

    /// The failure card's "Unlock and retry" press: remove the engine's data-directory lock and
    /// start it again. See [`engine_unlock_retry`] for who may ask and why.
    ///
    /// The engine reclaims provably-stale locks on its own; what reaches this press is a record it
    /// cannot read (a torn file after a power cut) or a live process it cannot tell apart from a
    /// second engine. The press waits for the shell to GIVE UP on its own engine, and that says
    /// nothing about the holder: after a restart it is the previous copy's engine, still running
    /// with no window. So the engine's witness decides first ([`remove_unheld_lock`]), a record it
    /// never vouched for keeps the pid's rule, and the path comes from the shell's own plan.
    pub fn unlock_retry(&self) -> Result<serde_json::Value, String> {
        if !matches!(self.engine().state(), EngineState::Failed { .. }) {
            return Err(
                "the engine has not given up, so there is no stale lock to remove".to_string(),
            );
        }
        let plan = self.planned(None);
        let Plan::Spawn(launch) = &plan else {
            return Err(format!(
                "{UNLOCK_NO_ENGINE}this install has no engine to start; nothing was removed"
            ));
        };
        let dir = plan_data_dir(launch).ok_or_else(|| {
            "the engine's plan names no data directory; nothing was removed".to_string()
        })?;
        // The sidecar's own lock file name — `LOCK_FILE` in `apps/sidecar/src/db.ts`; a desktop
        // test holds the two literals together.
        let lock = dir.join("sidecar.lock");
        let witness = witness::read(&dir);
        remove_unheld_lock(&lock, process_is_running, &witness).map_err(|refused| {
            log_line(format_args!("unlock and retry: {refused}"));
            refused
        })?;
        // A free witness is held by its reading until here; the next engine takes it at its spawn.
        drop(witness);
        *self.pending_door.lock().expect("pending door") = None;
        // The same door from the same directory; the engine has already given up, so nothing is sent.
        self.replace(plan, Leaving::Restart);
        Ok(self.status())
    }

    /// The failure card's "Start over on this computer" press, for a store the engine could not
    /// open: move the store aside and start the engine again, which makes a new one and reads the
    /// mail again from its source. See [`set_store_aside`] for what moves and where.
    ///
    /// Refused unless the shell has GIVEN UP on the engine, as [`Shell::unlock_retry`] is: over a
    /// running engine this would move a live database out from under it. The directory comes from
    /// the shell's own plan; the window names none.
    pub fn start_over(&self) -> Result<serde_json::Value, String> {
        if !matches!(self.engine().state(), EngineState::Failed { .. }) {
            return Err("the engine has not given up, so its store was not moved".to_string());
        }
        let plan = self.planned(None);
        let Plan::Spawn(launch) = &plan else {
            return Err("this install has no engine to start; nothing was moved".to_string());
        };
        let dir = plan_data_dir(launch).ok_or_else(|| {
            "the engine's plan names no data directory; nothing was moved".to_string()
        })?;
        set_store_aside(&dir, &utc_stamp(std::time::SystemTime::now())).map_err(|err| {
            log_line(format_args!("start over: the store could not be moved aside ({err})"));
            format!("the store could not be moved aside ({err}); the engine was not restarted")
        })?;
        *self.pending_door.lock().expect("pending door") = None;
        // A new store, so a new install id: nothing of the old one's continues.
        self.replace(plan, Leaving::Quit);
        Ok(self.status())
    }

    /// The failure card's "Try again", for every class without a card of its own: start the
    /// engine again from the stored configuration and REMOVE NOTHING. The lock and the store keep
    /// their own presses, because removing either is the person's judgement on that card; the
    /// engine still reclaims a provably stale lock itself. Refused unless the shell has given up.
    ///
    /// AND THE KEY STORE'S CARD'S. From [`EngineState::NoKey`] every re-plan is taken: the plan
    /// reads the keystore again, so an unlocked one spawns, and one that still refuses is
    /// `Inert(NoKey)` again — the answer the card says, never an `Err`.
    pub fn retry(&self) -> Result<serde_json::Value, String> {
        let from_no_key = match self.engine().state() {
            EngineState::Failed { .. } => false,
            EngineState::NoKey { .. } => true,
            _ => return Err("the engine has not given up, so it was not restarted".to_string()),
        };
        let plan = self.planned(None);
        /* A PENDING DOOR'S ENGINE GAVE UP, and nothing of it is on disk: the plan the disk gives is
           the answer (no door, so the chooser), never a refusal a person cannot get past. */
        let pending = self.pending_door.lock().expect("pending door").is_some();
        if !from_no_key && !pending && !matches!(plan, Plan::Spawn(_)) {
            return Err("this install has no engine to start; nothing was restarted".to_string());
        }
        *self.pending_door.lock().expect("pending door") = None;
        // The same door from the same directory; the engine has already given up, so nothing is sent.
        self.replace(plan, Leaving::Restart);
        Ok(self.status())
    }

    /// For tests and for the commands: the engine as it is right now.
    pub fn engine(&self) -> Arc<Engine> {
        Arc::clone(&self.engine.lock().expect("shell engine"))
    }

    /// Ask the engine to leave. Idempotent, and safe from a window-close and again from the exit.
    pub fn stop(&self, leaving: Leaving) {
        self.engine().stop(leaving);
    }

    /// Start the engine leaving, and DO NOT WAIT for it. `true` if this call started it.
    ///
    /// What a close press runs, so that nothing between the press and an empty screen belongs to
    /// the engine. Everything [`Shell::stop`] does still happens, in the same order, with the same
    /// grace period and the same kill — on a thread nobody is drawing on.
    pub fn begin_stop(self: &Arc<Shell>, leaving: Leaving) -> bool {
        let mut slot = self.leaving.lock();
        self.start_stop(&mut slot, leaving)
    }

    /// [`Shell::begin_stop`] under the lock its caller holds. A stop already under way starts
    /// nothing, but a Quit pressed during it wins over its Restart if the engine has not been told.
    fn start_stop(self: &Arc<Shell>, slot: &mut LeaveSlot, leaving: Leaving) -> bool {
        if slot.stage != LeaveStage::NotStarted {
            if leaving == Leaving::Quit {
                slot.leaving = Leaving::Quit;
            }
            return false;
        }
        slot.run += 1;
        let run = slot.run;
        slot.stage = LeaveStage::InFlight;
        slot.ends_by = None;
        slot.left = false;
        slot.leaving = leaving;
        let shell = Arc::clone(self);
        thread::Builder::new()
            .name("ohmail-quit".into())
            .spawn(move || {
                // The reason is read as the engine is told, so a Quit pressed meanwhile is the one sent.
                let engine = shell.engine();
                let leaving = shell.leaving.lock().leaving;
                engine.stop(leaving);
                // This run's, and only while it is current: a restart that did not happen started
                // the engine again, and that engine is not the one this thread stopped.
                let mut slot = shell.leaving.lock();
                if slot.run == run && slot.stage != LeaveStage::NotStarted {
                    slot.stage = LeaveStage::Done;
                    slot.left = true;
                }
                drop(slot);
                shell.leaving.left.notify_all();
            })
            .expect("ohmail: failed to start the shutdown thread");
        true
    }

    /// Wait for a shutdown started by [`Shell::begin_stop`], bounded; start and wait for one if
    /// nothing did.
    ///
    /// The last thing the app does, and by then there is no window, so waiting here costs a person
    /// nothing. The bound is what stops a stuck supervisor from keeping a windowless process
    /// alive; `false` means it ran out, which is logged and then accepted — the engine loses its
    /// stdin when this process goes, which is the same EOF it was asked to leave on. A bound that
    /// runs out leaves the state DONE rather than started-again: a second wait must not hand the
    /// same engine a second bound, and [`Shell::stop`] on a supervisor that is already stuck would
    /// block on its lock instead of being bounded by anything.
    pub fn finish_stop(self: &Arc<Shell>, within: Duration) -> bool {
        let mut slot = self.leaving.lock();
        // Nothing started one — a platform that ends the app without a close request, or a quit
        // from the tray. The window is gone by now. Only then: this wait is no press, so it never
        // turns a restart under way into a quit.
        if slot.stage == LeaveStage::NotStarted {
            self.start_stop(&mut slot, Leaving::Quit);
        }
        // EVERY WAIT ON ONE STOP SHARES THE FIRST ONE'S BOUND, and sleeps with the lock released,
        // so a press on the thread that draws never waits behind a restart's stop.
        loop {
            match slot.stage {
                LeaveStage::Done => return slot.left,
                // A restart that did not happen began again while this waited: its stop is over.
                LeaveStage::NotStarted => return true,
                LeaveStage::InFlight => {}
            }
            let (ends_by, bound) = *slot.ends_by.get_or_insert_with(|| (Instant::now() + within, within));
            let now = Instant::now();
            if now >= ends_by {
                log_line(format_args!(
                    "the engine had not finished leaving {}ms after it was asked to; the \
                     app is going anyway, which closes its input",
                    bound.as_millis()
                ));
                slot.stage = LeaveStage::Done;
                return false;
            }
            slot = self.leaving.left.wait_timeout(slot, ends_by - now).expect("shell shutdown").0;
        }
    }

    /// Leave: start the engine's shutdown and end the app when it is done, or when the bound runs
    /// out.
    ///
    /// FOR THE PLATFORMS WHERE CLOSING THE WINDOW IS THE QUIT — Windows and Linux, where
    /// destroying the last window ends the app. The close is refused and the window hidden
    /// instead, which is the only way the window can actually go: a hide is a message to the run
    /// loop, and a loop that is on its way out never reads it. Measured on Omarchy, that is not a
    /// theory — with the close allowed to proceed the window stayed on screen for the whole
    /// shutdown however little the handlers did. So the loop is kept alive, with nothing on
    /// screen, until the engine has left; then this ends it.
    ///
    /// AN INSTALL STILL WRITING KEEPS THE WINDOW: the close waits for it, bounded, with the window
    /// saying so, and hides it after (the install fence, `updater.rs`). The exit is
    /// [`crate::updater::quit`], like every exit the app asks for.
    pub fn leave_then_exit<R: tauri::Runtime>(
        self: &Arc<Shell>,
        app: &tauri::AppHandle<R>,
        within: Duration,
    ) {
        use tauri::Manager;
        let hiding = app.clone();
        let leaving = app.clone();
        self.leave_with(
            &crate::updater::FENCE,
            within,
            || crate::updater::say_a_quit_waits(app),
            move || {
                if let Some(window) = hiding.get_webview_window("main") {
                    let _ = window.hide();
                }
            },
            move || crate::updater::quit(&leaving, 0),
        );
    }

    /// [`Shell::leave_then_exit`] with the app's three acts handed in: `waiting` tells the window
    /// that the install is finishing, `hide` takes the window off the screen, `exit` ends the app.
    /// With no install writing it is the close as it was: hidden at the press, gone once the
    /// engine has left.
    pub(crate) fn leave_with(
        self: &Arc<Shell>,
        fence: &'static InstallFence,
        within: Duration,
        waiting: impl FnOnce(),
        hide: impl FnOnce() + Send + 'static,
        exit: impl FnOnce() + Send + 'static,
    ) {
        let installing = fence.must_wait();
        let hide_later = if installing {
            Some(hide)
        } else {
            hide();
            None
        };
        // THE PRESS IS ANSWERED, NEVER QUEUED BEHIND A STOP. It starts the engine leaving, or a stop
        // is already under way (a restart's, or an earlier close's) and the app leaves with that
        // one, inside that one's bound. The close is recorded first, under the same lock, so a
        // restart that then does not happen ends the app.
        let owns = {
            let mut slot = self.leaving.lock();
            slot.quitting = true;
            self.start_stop(&mut slot, Leaving::Quit)
        };
        if installing {
            fence.quit_asked();
            waiting();
        }
        if !owns {
            if let Some(hide) = hide_later {
                thread::Builder::new()
                    .name("ohmail-leave".into())
                    .spawn(move || {
                        fence.wait();
                        hide();
                    })
                    .expect("ohmail: failed to start the shutdown thread");
            }
            return;
        }
        let shell = Arc::clone(self);
        thread::Builder::new()
            .name("ohmail-leave".into())
            .spawn(move || {
                if let Some(hide) = hide_later {
                    fence.wait();
                    hide();
                }
                shell.finish_stop(within);
                exit();
            })
            .expect("ohmail: failed to start the shutdown thread");
    }

    /// The person closed the app: recorded at the press, before the window's save, so a restart
    /// that fails meanwhile starts no engine behind a window that is going.
    pub fn note_quitting(&self) {
        self.leaving.lock().quitting = true;
    }

    /// Stop the engine and wait for it, bounded by [`SHUTDOWN_BOUND`]: what a restart owes the copy
    /// it starts. The quit's two halves back to back, because a restart leaves this process exactly
    /// as a quit does — the stop on a thread of its own, the wait bounded, the kill past the grace —
    /// with one difference: the engine is told it is a restart, and keeps its organizer claim.
    pub fn stop_for_restart(self: &Arc<Shell>) -> bool {
        self.begin_stop(Leaving::Restart);
        self.finish_stop(SHUTDOWN_BOUND)
    }

    /// A restart that did not happen after the engine was stopped for it: the Windows installer
    /// did not start. The engine comes back from the stored configuration, ONCE and only after
    /// the stop has completed, waiting up to `within` for a stop still killing its engine, so the
    /// spawn's witness and the engine's own lock meet a directory nobody holds. Nothing starts
    /// when the person closed the app meanwhile (its window is gone, so the app goes too), when
    /// the stop never completed (the stage starts over all the same), or when nothing was stopped.
    pub fn resume_after_failed_restart(&self, within: Duration) -> Resume {
        let mut slot = self.leaving.lock();
        let ends_by = Instant::now() + within;
        loop {
            if slot.quitting {
                return Resume::Quitting;
            }
            match (slot.stage, slot.left) {
                (LeaveStage::Done, true) => break,
                (LeaveStage::NotStarted, _) => return Resume::NothingStopped,
                _ => {}
            }
            let now = Instant::now();
            if now >= ends_by {
                log_line(format_args!(
                    "the engine had not left {}ms after a restart that did not happen; it was not started again",
                    within.as_millis()
                ));
                // The stage starts over, so a later close owns a stop of its own and ends the app.
                slot.run += 1;
                slot.stage = LeaveStage::NotStarted;
                slot.ends_by = None;
                slot.left = false;
                return Resume::StillLeaving;
            }
            slot = self.leaving.left.wait_timeout(slot, ends_by - now).expect("shell shutdown").0;
        }
        slot.run += 1;
        slot.stage = LeaveStage::NotStarted;
        slot.ends_by = None;
        slot.left = false;
        drop(slot);
        // The engine is already stopped, so this stop sends nothing; it is still the same door.
        self.replan(Leaving::Restart);
        Resume::Resumed
    }

    /// Replace the running engine with one started from `next`.
    ///
    /// STOP BEFORE SPAWN, ALWAYS. The engine takes an exclusive lock on its data directory, so a
    /// new one started before the old one has gone fails to start — and it fails in the way that
    /// looks worst, because "another copy already holds this directory" is also what a genuine
    /// second instance of the app reports.
    fn replace(&self, plan: Plan, leaving: Leaving) {
        self.replace_with(|| plan, leaving);
    }

    /// [`Shell::replace`] with a step between the stop and the spawn, under the same lock: a door
    /// switch moves the directory the stopped engine held, and nothing may read the slot or start
    /// an engine while it does. The step answers the plan to spawn.
    fn replace_with(&self, between: impl FnOnce() -> Plan, leaving: Leaving) {
        let mut slot = self.engine.lock().expect("shell engine");
        slot.stop(leaving);
        let plan = between();
        *slot = Arc::new(match plan {
            Plan::Spawn(launch) => Engine::spawn(launch),
            Plan::Inert(state) => Engine::inert(state),
        });
    }

    /// Ask the computer at a pasted address whether it is the one the link came from — from an
    /// install that has no door, and therefore no engine to ask.
    ///
    /// ── WHY THE ENGINE AND NOT THIS PROCESS ─────────────────────────────────────────────────
    ///
    /// The pin is a TLS fingerprint, and judging one means SEEING a certificate: one handshake
    /// with verification off that writes zero bytes, the key hashed, the leaf kept only if it
    /// matched, and the greeting then fetched over the verified connection. All of that exists,
    /// once, in the engine, and the hash has exactly one spelling in this repository on purpose —
    /// two would agree the day they were written and break the pairing the day either moved. So
    /// the shell does not learn to dial; it starts the engine that already knows how, in a
    /// directory of its own, and asks.
    ///
    /// ── AND NOTHING OF THIS INSTALL'S IS TOUCHED ────────────────────────────────────────────
    ///
    /// The candidate gets `engine-candidate`, never `engine-cloud`, and no `config.json` is
    /// written: a refused candidate is undone by removing one directory. This path is refused
    /// outright on an install that HAS a door — there the engine is already running and answers
    /// the same question through the same route.
    ///
    /// The budget is the WALK's, entered before the link was parsed and spent down through
    /// launching, probing and redeeming; what arrives here is what is left, and a refusal names
    /// the segment that ran out rather than reporting a machine that did not answer.
    pub fn probe_candidate(
        &self,
        origin: &str,
        pin: &str,
        token_hash: Option<&str>,
        left: Duration,
    ) -> Result<serde_json::Value, String> {
        if self.paths.config().is_some() {
            return Err(CANDIDATE_HAS_A_DOOR.to_string());
        }
        let root = self.paths.app_data.as_deref().ok_or_else(|| {
            "this computer named no place for the app to keep its settings".to_string()
        })?;
        let dir = config::candidate_data_dir(root);

        let candidate = candidate_door(origin, pin);

        let outcome = self.walk_candidate(&candidate, &dir, token_hash, left);

        // TORN DOWN EITHER WAY, and that is not tidiness. On a refusal the directory is the whole
        // of what the candidate wrote; on an admit the window configures the real door next, whose
        // engine opens `engine-cloud` — leaving this one would be a second mirror of the same
        // machine, growing beside the first with nothing ever reading it.
        self.replace(Plan::Inert(EngineState::NotConfigured {
            missing: vec![config::CONFIG_FILE_NAME.to_string()],
            door: None,
        }), Leaving::Quit);
        if let Err(reason) = clear_candidate_slot(root) {
            log_line(format_args!(
                "{reason}; it holds no door, and the next candidate replaces it"
            ));
        }
        outcome
    }

    /// The segments of the walk this process owns. Split out so the teardown above runs on every
    /// path out of it, including the early refusals.
    fn walk_candidate(
        &self,
        candidate: &Config,
        dir: &Path,
        token_hash: Option<&str>,
        left: Duration,
    ) -> Result<serde_json::Value, String> {
        let (origin, pin) = match candidate {
            Config::Cloud(c) => (c.cloud_url.clone(), c.host_pin.clone().unwrap_or_default()),
            Config::Local(_) => return Err("a candidate is a cloud door".to_string()),
        };
        if left == Duration::ZERO {
            return Err(out_of_time(SEGMENT_LAUNCH));
        }
        let started = Instant::now();
        self.replace(self.paths.plan_now_in(Some(candidate), Some(dir)), Leaving::Quit);

        // SEGMENT ONE — the launch. Polled rather than waited on a condition variable: the ready
        // announcement sets the state without notifying, and a one-off launch does not justify
        // changing how the supervisor wakes.
        let engine = self.engine();
        loop {
            match engine.state() {
                EngineState::Serving { .. } => break,
                EngineState::Failed { reason, .. } => return Err(reason),
                EngineState::Absent { looked_for } => {
                    return Err(format!("there is no local engine in this build ({looked_for})"))
                }
                EngineState::NotConfigured { missing, .. } => {
                    return Err(format!(
                        "the candidate could not be started: nothing set {}",
                        missing.join(", ")
                    ))
                }
                _ => {}
            }
            if started.elapsed() >= left {
                return Err(out_of_time(SEGMENT_LAUNCH));
            }
            thread::sleep(CANDIDATE_POLL);
        }

        // SEGMENT TWO — the question, on what the walk has left after the launch.
        if started.elapsed() >= left {
            return Err(out_of_time(SEGMENT_PROBE));
        }
        let body = candidate_probe_body(&origin, &pin, token_hash);
        let answer = engine.request(EngineRequest {
            method: "POST".to_string(),
            url: "/cloud/probe".to_string(),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: body.to_string().into_bytes(),
        })?;
        if started.elapsed() >= left {
            return Err(out_of_time(SEGMENT_PROBE));
        }

        // THE ENGINE'S OWN ANSWER, PASSED THROUGH. Every refusal it can give is a `kind` the window
        // already turns into a sentence, and a second classification here would describe something
        // this function did not observe.
        Ok(serde_json::json!({
            "status": answer.status,
            "body": serde_json::from_slice::<serde_json::Value>(&answer.body)
                .unwrap_or(serde_json::Value::Null),
            /* What the walk has left, so the REDEEM is bounded by the same clock rather than
               starting a fresh one — a ceiling composed per segment is no ceiling. */
            "leftMs": left.saturating_sub(started.elapsed()).as_millis() as u64,
        }))
    }

    /// Write down which door this install comes in by, and restart the engine behind it.
    ///
    /// The configuration is written BEFORE the engine is touched: a write that fails leaves a
    /// running engine and an unchanged file, which is the state somebody can retry from. The
    /// reverse order would take the app down to report a full disk.
    pub fn configure(&self, value: &serde_json::Value) -> Result<serde_json::Value, String> {
        self.switch_door(value, false)
    }

    /// THE ONE DOOR SWITCH. `provisional` REPLACES the door on disk rather than leaving it: the
    /// door is recorded before anything moves, the new door's directory is set aside whole with
    /// the engine stopped, and both are kept until [`Shell::commit_switch`] (the other computer
    /// accepted) or [`Shell::restore_switch`] (anything else, and the next launch after a kill).
    /// A switch arriving while one is provisional first puts that one's replaced door back, so the
    /// door a switch keeps is always the person's own and never another attempt's.
    pub fn switch_door(
        &self,
        value: &serde_json::Value,
        provisional: bool,
    ) -> Result<serde_json::Value, String> {
        self.switch_door_with(value, provisional, None)
    }

    /// [`Shell::switch_door`] carrying host mode as the caller found it before standing it down:
    /// a provisional switch writes it into the same record as the door, so the restore puts back
    /// both from one snapshot. Ignored on a plain switch, which keeps nothing to restore.
    pub fn switch_door_with(
        &self,
        value: &serde_json::Value,
        provisional: bool,
        host: Option<config::HostSnapshot>,
    ) -> Result<serde_json::Value, String> {
        self.switch_away_with(value, provisional, host, || {})
    }

    /// THE RECORD FIRST: a provisional switch writes `door-switch.json`, host mode's snapshot in
    /// it, BEFORE the first half it takes — the stand-down — so a kill at any later instant finds
    /// a record to undo from. Moves nothing. `None` where there is nothing to keep (no door) or a
    /// pending switch's record already carries the snapshot.
    pub fn stage_switch(
        &self,
        value: &serde_json::Value,
        host: Option<config::HostSnapshot>,
    ) -> Result<Option<config::DoorSwitch>, String> {
        let _door = self.door.lock().expect("shell door");
        self.stage_locked(value, host)
    }

    fn stage_locked(
        &self,
        value: &serde_json::Value,
        host: Option<config::HostSnapshot>,
    ) -> Result<Option<config::DoorSwitch>, String> {
        let next = config::parse(value)?;
        let (Some(root), Some(path)) = (self.paths.app_data.as_deref(), self.paths.config_path()) else {
            return Ok(None);
        };
        stage_on_disk(root, &path, &next, host.as_ref())
    }

    /// A SWITCH AWAY FROM THE LOCAL DOOR, whole, UNDER ONE HOLD OF THE DOOR LOCK: the record, the
    /// caller's stand-down, the switch. A restore arriving meanwhile (a reloaded window's first
    /// read) waits and undoes a finished switch, never a half-taken one; nothing in the stand-down
    /// takes this lock (its world step is the engine lock, its tailnet call `serve_ops`).
    pub fn switch_away_with(
        &self,
        value: &serde_json::Value,
        provisional: bool,
        host: Option<config::HostSnapshot>,
        stand_down: impl FnOnce(),
    ) -> Result<serde_json::Value, String> {
        let _door = self.door.lock().expect("shell door");
        self.keeps_a_paired_key(&config::parse(value)?)?;
        switch_in_order(
            || if provisional { self.stage_locked(value, host.clone()) } else { Ok(None) },
            stand_down,
            |staged| self.switch_staged_locked(value, provisional, staged, host.clone()),
        )
    }

    /// The refusal of [`Config::gives_up_its_key_for`], for the door on disk and for the one a
    /// pairing not yet settled replaced. Before the record and the stand-down: nothing is moved.
    fn keeps_a_paired_key(&self, next: &Config) -> Result<(), String> {
        let replaced = match self.paths.app_data.as_deref() {
            Some(root) => config::read_switch(root)?.and_then(|switch| {
                serde_json::from_str(&switch.replaced_file).ok().and_then(|door| config::parse(&door).ok())
            }),
            None => None,
        };
        if [self.paths.config(), replaced].iter().flatten().any(|held| held.gives_up_its_key_for(next)) {
            return Err(
                // The first word is the window's, which has the sentence in the person's language.
                "key_missing: this install knows that computer by its key, and the link carries none; \
                 sign out of that pairing first"
                    .to_string(),
            );
        }
        Ok(())
    }

    /// The switch itself, after [`Shell::stage_switch`]: `staged` is THIS attempt's record, which
    /// the disk half recognises and neither undoes nor writes again.
    pub fn switch_door_staged(
        &self,
        value: &serde_json::Value,
        provisional: bool,
        staged: Option<config::DoorSwitch>,
        host: Option<config::HostSnapshot>,
    ) -> Result<serde_json::Value, String> {
        // UNDER THE DOOR LOCK, whole: a sign-out re-reads the door under it and acts on what it
        // reads, so a switch landing between those two would be the race back by the other side.
        let _door = self.door.lock().expect("shell door");
        self.switch_staged_locked(value, provisional, staged, host)
    }

    fn switch_staged_locked(
        &self,
        value: &serde_json::Value,
        provisional: bool,
        staged: Option<config::DoorSwitch>,
        host: Option<config::HostSnapshot>,
    ) -> Result<serde_json::Value, String> {
        let config = config::parse(value)?;
        let path = self.paths.config_path().ok_or_else(|| {
            "this computer named no place for the app to keep its settings".to_string()
        })?;
        // THE PENDING DOORS ARE NOT WRITTEN: the hosted one's claim CREATES `config.json` once, with
        // the account it adopted, and the local one's file is written by its own next configure,
        // after its password is saved. So both are an install with no door's only, over a local
        // file and a cloud one alike.
        if config.is_identity_pending() && self.paths.config().is_some() {
            return Err(
                "this install already has a door; confirming in a browser with no address is \
                 how an install with none is set up"
                    .to_string(),
            );
        }
        if config.is_door_pending() && self.paths.config().is_some() {
            return Err(
                "this install already has a door; opening a mailbox before its password is saved \
                 is how an install with none is set up"
                    .to_string(),
            );
        }
        let root = self.paths.app_data.clone().unwrap_or_default();
        let pending = config::read_switch(&root)?;
        if pending.is_some() || (provisional && self.paths.config().is_some()) {
            let mut outcome = Ok(());
            self.replace_with(|| {
                match switch_on_disk(&root, &path, &config, pending.as_ref(), staged.as_ref(), provisional, host.as_ref()) {
                    Ok(left_at) => {
                        self.note_pairing_left(left_at);
                        log_configured(&config, provisional);
                        *self.pending_door.lock().expect("pending door") = None;
                        leave_erased_copy(&root, &config);
                        self.planned(Some(&config))
                    }
                    Err(reason) => {
                        outcome = Err(reason);
                        self.planned(None)
                    }
                }
            }, Leaving::Quit);
            outcome?;
            return Ok(self.status());
        }
        if config.is_identity_pending() || config.is_door_pending() {
            // An unreadable leftover (which reads as no door) is cleared for a pending door.
            config::remove(&path)?;
        } else {
            config::write(&path, &config)?;
        }
        log_configured(&config, false);
        // THE SAVE OF THIS SHELL'S OWN PENDING LOCAL DOOR is the one launch that keeps its attempt
        // (`config::DOOR_SAVE_VAR`); the engine undoes it on every other start, this address or not.
        let saves = config.mode() == Mode::Local
            && !config.is_door_pending()
            && *self.pending_door.lock().expect("pending door") == Some(Mode::Local);
        // Through `planned`, so an armed host door survives a reconfigure of the SAME door and
        // is correctly absent when the door is not the local one.
        *self.pending_door.lock().expect("pending door") = pending_kind(&config);
        self.replace_with(|| {
            leave_erased_copy(&root, &config);
            let plan = self.planned(Some(&config));
            if saves { saving_first_door(plan) } else { plan }
        }, Leaving::Quit);
        Ok(self.status())
    }

    /// THE COMMIT: the other computer accepted the pairing. Removing the record is the one step that
    /// makes the new door the install's; the set-aside directory is retired after it. No record is
    /// an answer too — nothing was provisional — and changes nothing.
    pub fn commit_switch(&self) -> Result<serde_json::Value, String> {
        let _door = self.door.lock().expect("shell door");
        let root = self.paths.app_data.clone().unwrap_or_default();
        if let Some(switch) = config::read_switch(&root)? {
            let deferred = config::keep_switch(&root, &switch, &|| clear_candidate_slot(&root))?;
            log_line(format_args!("the pairing was accepted; the door it replaced is retired"));
            if let Some(reason) = deferred {
                log_line(format_args!("its set-aside copy stays until the next launch ({reason})"));
            }
        }
        Ok(self.status())
    }

    /// Put back the door a provisional switch replaced and start its engine. That engine reopens
    /// the same store through the plan any launch composes, so what it holds of the mailbox's
    /// organizer lease it reads there, never here. No record changes nothing.
    pub fn restore_switch(&self) -> Result<serde_json::Value, String> {
        self.restore_switch_and_host().map(|(status, _)| status)
    }

    /// The restore, answering the host-mode snapshot the record held beside the door — `host.json`
    /// is already back on disk; the caller re-arms from it. `None` when host mode was not kept.
    pub fn restore_switch_and_host(
        &self,
    ) -> Result<(serde_json::Value, Option<config::HostSnapshot>), String> {
        self.restore_switch_undone(None).map(|(status, undone)| (status, undone.host))
    }

    /// THE WINDOW'S RESTORE, answering every half the undo took back. `left_at` is the paired
    /// computer the window says still holds this install's session (it did not take it back in
    /// time); a session the undo found sealed on disk says the same. Either is kept for the run.
    pub fn restore_switch_undone(
        &self,
        left_at: Option<String>,
    ) -> Result<(serde_json::Value, config::Undone), String> {
        let _door = self.door.lock().expect("shell door");
        self.note_pairing_left(left_at);
        let root = self.paths.app_data.clone().unwrap_or_default();
        let (Some(switch), Some(path)) = (config::read_switch(&root)?, self.paths.config_path()) else {
            return Ok((self.status(), config::Undone::default()));
        };
        let mut outcome = Ok(config::Undone::default());
        self.replace_with(|| {
            match config::undo_switch(&root, &path, &switch, &|| clear_candidate_slot(&root)) {
                Ok(undone) => {
                    log_line(format_args!("the pairing did not finish; the door it replaced is back"));
                    outcome = Ok(undone);
                }
                Err(reason) => outcome = Err(reason),
            }
            *self.pending_door.lock().expect("pending door") = None;
            self.planned(None)
        }, Leaving::Quit);
        let undone = outcome?;
        self.note_pairing_left(undone.session_left_at.clone());
        Ok((self.status(), undone))
    }

    /// Keep, for the run, the computer an undone pairing left this install listed on. Only an
    /// address-shaped value is kept: it is rendered, and nothing else belongs in the status.
    pub fn note_pairing_left(&self, base: Option<String>) {
        let Some(base) = base.map(|b| b.trim().to_string()) else { return };
        let shaped = base.len() <= 2048 && (base.starts_with("https://") || base.starts_with("http://"));
        if shaped {
            let key = self.paths.app_data.clone().unwrap_or_default();
            let mut left = PAIRING_LEFT_AT.lock().expect("pairing left");
            left.retain(|(root, _)| *root != key);
            left.push((key, base));
        }
    }

    fn pairing_left_at(&self) -> Option<String> {
        let key = self.paths.app_data.clone().unwrap_or_default();
        PAIRING_LEFT_AT.lock().expect("pairing left").iter().find(|(root, _)| *root == key).map(|(_, b)| b.clone())
    }

    /// Forget the account: clear the engine's sealed secrets, stop it, and forget the door.
    ///
    /// ── WHAT IS REMOVED, AND THE MUCH LONGER LIST OF WHAT IS NOT ────────────────────────────
    ///
    /// Removed: the credential the engine sealed (the mailbox password on the local door, the
    /// hosted session on the cloud one) and `config.json`. That is all of it.
    ///
    /// NOT removed, each for its own reason:
    ///
    ///  · **The mirror.** Either door's mirror is a copy — of the user's own server, or of a hosted
    ///    account — and a door switch freezes the directory it leaves rather than deleting it.
    ///    Signing out to look at the other door and back should not cost a full re-sync. A DELETED
    ///    hosted account's copy is the exception: nobody can go back to it, so it goes.
    ///  · **The keystore item.** The per-install key is per INSTALL, not per account: it is what
    ///    the NEXT account's credential will be sealed under, and deleting it would make every
    ///    frozen mirror's stored credential permanently unreadable rather than merely unused.
    ///
    /// The clear goes over the BRIDGE when the engine is serving, because the local door's sealed
    /// password lives inside the mirror's database and only the engine can reach it. The cloud
    /// door's sealed session is a file, so it is also removed directly — which is what covers the
    /// case where the engine was not serving and there was nothing to ask.
    ///
    /// ── AND A CLEAR THAT DID NOT HAPPEN IS NOT A SIGN-OUT ───────────────────────────────────
    ///
    /// On the LOCAL door the mailbox password is sealed inside the mirror's database, only the
    /// engine can reach it, and both the mirror and this install's key are deliberately left in
    /// place — so any outcome other than a 2xx leaves a credential that is still decryptable in
    /// the same local security context. A 5xx and an unreachable engine are different reasons
    /// for the same fact, and both return `Err` and change nothing rather than reporting a
    /// sign-out that did not happen.
    ///
    /// The CLOUD door proceeds on both, and there that is sound: its credential is a sealed
    /// FILE this function removes itself a few lines down, and that removal is checked too.
    #[cfg(test)]
    pub fn logout(&self) -> Result<serde_json::Value, String> {
        // The door the PRESS was made on, read before the lock. Everything after this runs under
        // it — see [`Shell::logout_of`].
        self.logout_of(self.paths.config())
    }

    /// The sign-out, of the door the press was made on.
    ///
    /// ── THE DOOR IS RE-READ INSIDE THE LOCK, AND A DOOR THAT MOVED IS A REFUSAL ─────────────
    ///
    /// This read `config()` ONCE and acted on that snapshot for the whole function: the clear went
    /// to one door's engine, the sealed session of another was removed, and a switch in the same
    /// second decided which. Both commands are `#[tauri::command(async)]`, so the overlap is real
    /// rather than theoretical. Now [`Shell::configure`] and this act take the same lock, and a
    /// door that moved between the press and the act refuses having cleared NOTHING — carrying
    /// [`LOGOUT_UNCHANGED`], because host mode must not stand down for a sign-out that did not
    /// happen.
    #[cfg(test)]
    fn logout_of(&self, pressed: Option<Config>) -> Result<serde_json::Value, String> {
        self.logout_matching(pressed, None)
    }

    fn logout_matching(
        &self,
        pressed: Option<Config>,
        expected_local_door: Option<u32>,
    ) -> Result<serde_json::Value, String> {
        let _door = self.door.lock().expect("shell door");
        let config = self.paths.config();
        let changed = expected_local_door.is_some_and(|version| {
            let engine = self.engine();
            let seen = self.observed_local.lock().expect("observed local door");
            seen.version != version || !seen.matches(config.as_ref(), &engine)
        });
        if config != pressed || changed {
            return Err(format!(
                "{LOGOUT_UNCHANGED}The door this install comes in by changed while you were \
                 signing out, so nothing was cleared and you have NOT been signed out. Check which \
                 mailbox ohmail is on and sign out again."
            ));
        }
        // A PAIRING NOT YET ANSWERED: signing out of it would leave its record to undo the sign-out
        // at the next launch, so nothing is cleared until it has settled.
        if self.paths.app_data.as_deref().is_some_and(|root| config::switch_path(root).exists()) {
            return Err(format!(
                "{LOGOUT_UNCHANGED}A pairing on this computer has not been answered yet, so nothing \
                 was cleared and you have NOT been signed out. Wait for it to finish and sign out again."
            ));
        }

        if let Some(config) = &config {
            let path = match config.mode() {
                Mode::Local => "/local/stored-login",
                Mode::Cloud => "/cloud/session",
            };
            let answer = self.engine().request(EngineRequest {
                method: "DELETE".to_string(),
                url: path.to_string(),
                headers: Vec::new(),
                body: Vec::new(),
            });
            // Whether a REFUSAL leaves a usable credential behind depends on the door, so the
            // question is asked once, here, rather than assumed by the arms below.
            let local_door = matches!(config.mode(), Mode::Local);
            match answer {
                // BEST EFFORT ON THE TRANSPORT, and the fallbacks below are why that is not a
                // shrug: an engine that is not serving has nothing in memory to clear, and the
                // file removal covers the durable half. Refusing a sign-out because the thing
                // being signed out of was already down would be the wrong way round.
                Ok(res) if (200..300).contains(&res.status) => {}
                // A REFUSAL IS NOT AN ABSENCE, and this arm used to be treated as one.
                //
                // The comment above argues the unreachable-engine case correctly and then applied
                // it two lines down, where the engine IS serving and answered a 5xx. On the LOCAL
                // door that is not a cosmetic difference: the mailbox password is sealed INSIDE
                // the mirror's database and only the engine can reach it, the mirror is
                // deliberately left in place, and this install's key is left in place too (see
                // below) — so the credential survives, still decryptable in the same local
                // security context, while the app reports a clean sign-out.
                //
                // So the local door FAILS OUT LOUD and changes nothing: `config.json` stays, the
                // engine stays configured, and the person is told the truth plus what to try. The
                // CLOUD door proceeds, because there the sealed session is a FILE this function
                // removes itself a few lines down and the engine is stopped immediately after —
                // the refusal costs nothing that survives.
                Ok(res) => {
                    log_line(format_args!(
                        "signing out: the engine REFUSED to clear its stored credential — it \
                         answered {} to {path}",
                        res.status
                    ));
                    if local_door {
                        return Err(format!(
                            "{LOGOUT_UNCHANGED}The engine refused to clear the stored login (it \
                             answered {}), so your mailbox password is still sealed on this \
                             computer and you have NOT been signed out. Try again; if it keeps \
                             refusing, quit ohmail and reopen it.",
                            res.status
                        ));
                    }
                }
                // AND UNREACHABLE IS NOT AN ABSENCE EITHER, ON THE LOCAL DOOR.
                //
                // "Nothing is serving, so nothing holds the credential" is true of memory and
                // says nothing about disk — and on the local door the disk half is exactly the
                // problem: the mailbox password is sealed INSIDE the mirror's database, only the
                // engine can reach it, and no file removal below covers it (the sealed-session
                // file is the CLOUD door's, and the mirror and this install's key are both left
                // in place on purpose). So an engine that cannot be asked leaves precisely the
                // residue the 5xx arm above refuses, and the two must answer the same way.
                //
                // The cloud door keeps the old reading, and there it is sound: its credential is
                // a file this function removes itself a few lines down.
                Err(reason) => {
                    log_line(format_args!(
                        "signing out: the engine could not be asked to clear its stored credential \
                         ({reason})"
                    ));
                    if local_door {
                        return Err(format!(
                            "{LOGOUT_UNCHANGED}The engine could not be reached to clear the stored \
                             login ({reason}), so your mailbox password is still sealed on this \
                             computer and you have NOT been signed out. Try again; if it keeps \
                             failing, quit ohmail and reopen it."
                        ));
                    }
                }
            }
        }

        // Everything above this line refuses WITHOUT having changed anything, and everything
        // below has stopped the engine. `engine_logout` needs to tell those two apart — see
        // [`LOGOUT_UNCHANGED`] — so the pre-stop refusals carry that prefix and this one does
        // not need it.
        //
        // The engine goes down before the files move: it holds the data directory, and removing a
        // file underneath a process that has it open is the kind of thing that works on one
        // platform and does not on another. A sign-out is a quit: the claim goes back.
        self.engine().stop(Leaving::Quit);

        // ── THE CLOUD DOOR'S SEALED SESSION IS THE CREDENTIAL, SO ITS REMOVAL IS NOT OPTIONAL ──
        //
        // This logged the failure and carried on to remove `config.json` and report a clean
        // sign-out — with `cloud-tokens.seal` still on disk under this install's key, which is
        // deliberately left in place. Worse than the residue: removing the door configuration
        // takes away the ordinary path by which the person could retry, because the app is then
        // NotConfigured and there is nothing to sign out of.
        //
        // So a refusal returns before anything else moves. The engine is already stopped, which
        // is a visible degraded state matching the message, and a retry re-enters this function
        // with the configuration intact and tries the file again.
        if let (Some(Config::Cloud(_)), Some(root)) = (&config, self.paths.app_data.as_deref()) {
            if let Err(reason) = config::remove_sealed_session(root, Mode::Cloud) {
                log_line(format_args!("signing out: {reason}"));
                return Err(format!(
                    "The stored sign-in could not be removed from this computer ({reason}), so you \
                     have NOT been signed out. Try again; if it keeps failing, quit ohmail and \
                     reopen it."
                ));
            }
        }

        if let Some(path) = self.paths.config_path() {
            config::remove(&path)?;
        }
        // A DELETED hosted account's copy goes with its door; any other door's mirror is left.
        let discarded = matches!(&config, Some(Config::Cloud(_)))
            && self.paths.app_data.as_deref().is_some_and(discard_erased_copy);
        if discarded {
            log_line(format_args!("signed out; this install's key is left as it is"));
        } else {
            log_line(format_args!("signed out; the mirror and this install's key are left as they are"));
        }

        // NOT a re-plan. After a sign-out the honest state is "nothing is configured", and
        // re-planning would start an engine again from whatever the environment happens to say —
        // which on a developer's machine is the door the person just left.
        *self.pending_door.lock().expect("pending door") = None;
        self.replace(Plan::Inert(EngineState::NotConfigured {
            missing: vec![config::CONFIG_FILE_NAME.to_string()],
            door: None,
        }), Leaving::Quit);
        Ok(self.status())
    }

    /// A calendar alert belongs to the serving mailbox and, on a cloud door, to the current
    /// signed-in session behind its mirror. A new sign-in gets its own schedule.
    pub fn live_mailbox(&self) -> crate::alerts::Live {
        self.with_live_mailbox(|live| live)
    }

    /// Keep the engine and its hosted session current through the OS submission. A withdrawal
    /// takes the alert book, an engine replacement takes its slot, and sign-out takes its state.
    fn with_live_mailbox<T>(&self, submit: impl FnOnce(crate::alerts::Live) -> T) -> T {
        self.with_live_engine(|live, _| submit(live))
    }

    fn with_live_engine<T>(&self, submit: impl FnOnce(crate::alerts::Live, &Arc<Engine>) -> T) -> T {
        use crate::alerts::Live;
        let engine = self.engine.lock().expect("shell engine");
        let state = engine.inner.shared.lock().expect("engine state");
        let live = match (self.paths.config(), &state.state) {
            (None, _) => Live::Nobody,
            (Some(_), _) if state.stop => Live::Unknown,
            (Some(Config::Cloud(_)), EngineState::Serving { mailbox_id }) => match state.hosted_session {
                Some(0) => Live::Nobody,
                Some(session) if !mailbox_id.is_empty() => Live::Mailbox(mailbox_id.clone(), session),
                _ => Live::Unknown,
            },
            (Some(_), EngineState::Serving { mailbox_id }) if !mailbox_id.is_empty() => Live::Mailbox(mailbox_id.clone(), state.local_session),
            _ => Live::Unknown,
        };
        submit(live, &engine)
    }

    fn calendar_engine(&self, expected: u64) -> Option<Arc<Engine>> {
        self.with_live_engine(|live, engine| match live {
            crate::alerts::Live::Mailbox(_, session) if session == expected => Some(Arc::clone(engine)),
            _ => None,
        })
    }

    /// Attachment commands and the image scheme share the window's live-session boundary.
    pub(crate) fn with_attachment_window<T>(
        &self,
        label: &str,
        run: impl FnOnce(&Arc<Engine>, u64) -> T,
    ) -> Option<T> {
        self.with_live_engine(|live, engine| match live {
            crate::alerts::Live::Mailbox(_, generation)
                if label == "main" || crate::secondary_window::session(label) == Some(generation) =>
            {
                Some(run(engine, generation))
            }
            _ => None,
        })
    }

    /// What the window renders. See [`status_json`]; this adds the facts only the shell holds.
    pub fn status(&self) -> serde_json::Value {
        let engine = self.engine();
        let mut out = status_json(&engine);
        if let Some(object) = out.as_object_mut() {
            let config = self.paths.config();
            let version = self
                .observed_local
                .lock()
                .expect("observed local door")
                .observe(config.as_ref(), &engine);
            if let Some(version) = version {
                object.insert("localDoorVersion".into(), version.into());
            }
            match config {
                Some(config) => {
                    door_fields(object, &config);
                    let eligible = matches!(
                        object.get("state").and_then(serde_json::Value::as_str),
                        Some("starting" | "serving")
                    );
                    if eligible {
                        if let Some(key) = self.paths.app_data.as_deref().and_then(|root| {
                            if config::switch_path(root).exists() { return None; }
                            config::startup_list_key(root, &config)
                        }) {
                            object.insert("startupListKey".into(), key.into());
                        }
                    }
                }
                // NAMED RATHER THAN OMITTED. A window that reads an absent `mode` as "still
                // loading" would spin for ever on a fresh install, which is exactly the state that
                // most needs to reach the door picker.
                None => {
                    object.insert("mode".into(), serde_json::Value::Null);
                }
            }
            // Beside whatever the file says, because the pending engine's claim is what writes it —
            // and for the pending local door, whose file is written by the door's next configure.
            // Two names on purpose: `identityPending` beside an address is the window's cue to
            // relaunch behind an adopted door, which a local door must never be able to satisfy.
            match *self.pending_door.lock().expect("pending door") {
                Some(Mode::Cloud) => { object.insert("identityPending".into(), true.into()); }
                Some(Mode::Local) => { object.insert("doorPending".into(), true.into()); }
                None => {}
            }
            // A SWITCH NOT YET ANSWERED, read from the disk it is kept on, like the door itself.
            if self.paths.app_data.as_deref().is_some_and(|root| config::switch_path(root).exists()) {
                object.insert("switchPending".into(), true.into());
            }
            if let Some(base) = self.pairing_left_at() {
                object.insert("pairingLeftAt".into(), base.into());
            }
            // The one path the operator's certificate authority is read from, for the door's
            // sentence; no data folder, no path, rather than a guess naming a file nothing reads.
            if let Some(root) = &self.paths.app_data {
                let file = config::operator_ca_file(root);
                object.insert("operatorCaFile".into(), file.to_string_lossy().into_owned().into());
            }
        }
        out
    }
}

/// The door's own facts the window reads, added to a status beside the engine's.
///
/// ── WHICH KIND OF CLOUD DOOR, AND WHERE IT POINTS, WHEN THE RECORD SAYS ──────────────────────
/// `mode` says local or cloud, and three different things are cloud: the hosted service, a server
/// the person runs, and another computer's desktop. The window narrows `flavor` against a closed
/// set, so an OMISSION gives a paired install the hosted account's sentences. `cloudUrl` is where
/// the door points — on a paired door, the other computer the window names. Both come FROM THE
/// CONFIGURATION this shell wrote, never the engine's ready frame, whose `baseUrl` is the stdio
/// door's own address (`http://sidecar`): read as the host, it named every paired computer that.
fn door_fields(object: &mut serde_json::Map<String, serde_json::Value>, config: &Config) {
    object.insert("mode".into(), config.mode().as_str().into());
    if let Some(address) = config.address() {
        object.insert("address".into(), address.into());
    }
    if let Config::Cloud(cloud) = config {
        if let Some(flavor) = &cloud.flavor {
            object.insert("flavor".into(), flavor.clone().into());
        }
        object.insert("cloudUrl".into(), cloud.cloud_url.clone().into());
        // Not a secret: the hash of a public key, which the other computer shows on its screen.
        if let Some(pin) = &cloud.host_pin {
            object.insert("hostPin".into(), pin.clone().into());
        }
    }
}

/// Empty the candidate slot — the one directory this module removes, named by `config.rs`'s
/// constant. A refused candidate is undone by it, and so is whatever a door switch moved there to
/// discard: a pairing's own directory when it is undone, the copy it set aside once accepted, and
/// a deleted hosted account's copy.
fn clear_candidate_slot(root: &Path) -> Result<(), String> {
    let dir = config::candidate_data_dir(root);
    match fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("the candidate's directory could not be removed ({err})")),
    }
}

/// A switch to this computer's own door, with the engine stopped, leaves the hosted door's
/// directory behind: when that account was deleted, its copy goes (see [`discard_erased_copy`]).
fn leave_erased_copy(root: &Path, next: &Config) {
    if next.mode() == Mode::Local {
        discard_erased_copy(root);
    }
}

/// Discard a deleted hosted account's directory, which no door of this install opens any more; the
/// engine must be stopped. True when it went. A failure is logged and the next launch asks again.
fn discard_erased_copy(root: &Path) -> bool {
    match config::discard_erased_cloud(root, &|| clear_candidate_slot(root)) {
        Ok(discarded) => {
            if discarded {
                log_line(format_args!(
                    "the hosted account this computer mirrored was deleted, so its copy was removed \
                     from this computer"
                ));
            }
            discarded
        }
        Err(reason) => {
            log_line(format_args!(
                "the deleted hosted account's copy could not be removed yet ({reason}); the next \
                 launch removes it"
            ));
            false
        }
    }
}

/// The staged half of a provisional switch, with the engine still running: the record is written
/// while nothing has moved, so it may precede the stop. A pending switch's record already carries
/// host mode's snapshot and is left for [`switch_on_disk`]; an install with no door keeps nothing.
pub(crate) fn stage_on_disk(
    root: &Path,
    path: &Path,
    next: &Config,
    host: Option<&config::HostSnapshot>,
) -> Result<Option<config::DoorSwitch>, String> {
    if config::read_switch(root)?.is_some() {
        return Ok(None);
    }
    let Some(file) = config::read_door_file(path) else { return Ok(None) };
    config::record_switch(root, &file, next.mode(), host, &|| clear_candidate_slot(root)).map(Some)
}

/// The disk half of [`Shell::switch_door`], run with the engine stopped. THIS attempt's staged
/// record is kept as it is; a PRIOR pending one has its door put back under the record, which the
/// new record then replaces (a snapshot on disk at every instant). Then the directory is set
/// aside and the door written. A failure once a record exists leaves the record, so the settle or
/// the next launch undoes from it, host mode included. Answers a session a prior attempt left.
fn switch_on_disk(
    root: &Path,
    path: &Path,
    next: &Config,
    pending: Option<&config::DoorSwitch>,
    staged: Option<&config::DoorSwitch>,
    provisional: bool,
    host: Option<&config::HostSnapshot>,
) -> Result<Option<String>, String> {
    let clear = || clear_candidate_slot(root);
    let mut left_at = None;
    let kept = match (staged, pending) {
        (Some(own), Some(on_disk)) if own == on_disk => Some(own.clone()),
        (Some(_), _) => {
            return Err("the pairing's record changed before its door was written, so nothing was moved".to_string())
        }
        (None, Some(prior)) if provisional => {
            // Its host snapshot moves to this record, so the stood-down `host.json` is not
            // re-enabled under a door that has no host listener.
            left_at = config::undo_door(root, path, prior, &clear)?;
            log_line(format_args!("a pairing that had not been answered was set aside for this switch"));
            let host = host.or(prior.host.as_ref());
            Some(config::record_switch(root, &prior.replaced_file, next.mode(), host, &clear)?)
        }
        (None, Some(prior)) => {
            left_at = config::undo_switch(root, path, &prior.without_host(), &clear)?.session_left_at;
            log_line(format_args!("a pairing that had not been answered was set aside for this switch"));
            None
        }
        // Nothing staged and nothing pending (a pending record the stage saw was settled since):
        // recorded here, as late as the stand-down allows.
        (None, None) if provisional => match config::read_door_file(path) {
            Some(file) => Some(config::record_switch(root, &file, next.mode(), host, &clear)?),
            None => None,
        },
        (None, None) => None,
    };
    if let Some(switch) = &kept {
        config::set_aside(root, switch)?;
    }
    if let Err(reason) = config::write(path, next) {
        if let Some(switch) = &kept {
            let _ = config::undo_door(root, path, switch, &clear);
        }
        return Err(reason);
    }
    Ok(left_at)
}

/// WHICH PENDING DOOR A CONFIGURE STARTS, if any — the one reader of the two flags the status and
/// the refusals share. `None` is every door that is written.
fn pending_kind(config: &Config) -> Option<Mode> {
    if config.is_identity_pending() {
        Some(Mode::Cloud)
    } else if config.is_door_pending() {
        Some(Mode::Local)
    } else {
        None
    }
}

/// The launch that saves this shell's own pending local door, told so. Its supervised restarts
/// carry the flag too; any later plan (a relaunch, a retry, a switch) does not.
fn saving_first_door(plan: Plan) -> Plan {
    match plan {
        Plan::Spawn(mut launch) => {
            launch.env.push((OsString::from(config::DOOR_SAVE_VAR), OsString::from("1")));
            Plan::Spawn(launch)
        }
        inert => inert,
    }
}

fn log_configured(config: &Config, provisional: bool) {
    log_line(format_args!(
        "configured for the {} door{}; the engine's data directory is {}",
        config.mode().as_str(),
        if provisional { ", provisionally until the pairing is answered" } else { "" },
        config.mode().dir_name()
    ));
}

/// AT LAUNCH, BEFORE ANYTHING READS THE DOOR: a switch the last run never settled is undone (the
/// app was killed mid-pairing, and a pairing nobody answered did not happen), and an accepted
/// switch's unfinished retire is finished. Host mode's launch decision reads the door after this.
/// Then a deleted hosted account's copy that no door opens is removed — a discard cut short.
///
/// Answers what the undo took back, for the launch to finish: start-at-login from host mode's
/// snapshot (`host::manage`), and the paired computer still holding a session (`pairingLeftAt`).
pub fn recover_door_switch(paths: &ShellPaths) -> config::Undone {
    let (Some(root), Some(path)) = (paths.app_data.as_deref(), paths.config_path()) else {
        return config::Undone::default();
    };
    let clear = || clear_candidate_slot(root);
    let mut undone = config::Undone::default();
    match config::read_switch(root) {
        Ok(Some(switch)) => match config::undo_switch(root, &path, &switch, &clear) {
            Ok(back) => {
                log_line(format_args!(
                    "a pairing the last run did not finish was undone; the door it replaced is back"
                ));
                undone = back;
            }
            Err(reason) => log_line(format_args!(
                "a pairing the last run did not finish could not be undone yet ({reason})"
            )),
        },
        Ok(None) => {
            for mode in [Mode::Local, Mode::Cloud] {
                if let Err(reason) = config::retire_replaced(root, mode, &clear) {
                    log_line(format_args!("a retired door's copy could not be removed ({reason})"));
                }
            }
        }
        Err(reason) => log_line(format_args!("{reason}; nothing was moved")),
    }
    // The hosted door's own engine says its account was deleted, so its directory stays for it.
    if !config::switch_path(root).exists() && !matches!(paths.config().map(|c| c.mode()), Some(Mode::Cloud)) {
        discard_erased_copy(root);
    }
    undone
}

impl Inner {
    fn set_state(&self, state: EngineState) {
        log_state(&state);
        self.shared.lock().expect("engine state").state = state;
    }

    fn stopping(&self) -> bool {
        self.shared.lock().expect("engine state").stop
    }

    /// Sleep, unless and until the engine is asked to stop. Returns true if it was.
    fn sleep_unless_stopped(&self, d: Duration) -> bool {
        let guard = self.shared.lock().expect("engine state");
        let (guard, _) = self
            .cv
            .wait_timeout_while(guard, d, |s| !s.stop)
            .expect("engine state");
        guard.stop
    }

    fn finish(&self) {
        let mut s = self.shared.lock().expect("engine state");
        s.finished = true;
        s.stdin = None;
    }
}

/// Which of a run's two error lines is its diagnosis, given what the run actually did.
///
/// A PURE FUNCTION OF `served`, AND THAT IS THE WHOLE POINT. The rule used to be applied inside the
/// stderr forwarder by reading `ready`, which a review showed is a race: `ready` is written by the
/// frame reader off stdout while the errors arrive on stderr, so an engine that announced itself
/// and immediately logged a recoverable error could have that line classified as a startup failure
/// and kept — reporting something the run survived as the thing that killed it. Here the only
/// input is the run's settled outcome, and the four combinations are driven directly by
/// `the_diagnosis_of_a_run_is_chosen_by_what_the_run_did` rather than by a thread schedule.
///
///  · **Did not serve** — a startup failure, diagnosed by its FIRST error. What follows is the
///    consequence: stack frames, a version banner, a connection that closed because the first
///    thing died.
///  · **Served** — healthy and then not, diagnosed by its LATEST. An earlier `request_failed` is
///    something the run came through.
///
/// Either side falls back to the other, because a run with exactly one error line has it in both
/// slots and a run with none has it in neither.
fn diagnosis(served: bool, first: Option<String>, latest: Option<String>) -> Option<String> {
    if served {
        latest.or(first)
    } else {
        first.or(latest)
    }
}

fn supervise(inner: Arc<Inner>, launch: Launch) {
    let mut attempt: u32 = 1;
    // THE CRASH LOOP'S OWN DIAGNOSTIC, WHICH OUTLIVES THE RUN THAT PRODUCED IT.
    //
    // `Shared`'s two error slots belong to one child, because a status read between runs must not
    // report the previous child's error as this one's. The GIVE-UP message needs the opposite
    // lifetime: attempts do not have to fail identically, and a fourth attempt that dies without
    // saying anything would otherwise make the shell announce that the engine "wrote nothing that
    // named a cause" while three earlier attempts had named it precisely — the false diagnosis
    // this whole change exists to remove, reintroduced one layer up.
    //
    // So the loop keeps the newest error any attempt gave it, replaced only by a later attempt
    // that also spoke, and dropped when a run is healthy for long enough to reset the budget —
    // at which point the loop that produced it is over.
    let mut across_attempts: Option<String> = None;
    loop {
        if inner.stopping() {
            inner.set_state(EngineState::Stopped);
            break;
        }
        inner.set_state(EngineState::Starting { attempt });

        let mut command = Command::new(&launch.program);
        // NO CONSOLE WINDOW BEHIND THE ENGINE ON WINDOWS.
        //
        // `main.rs` builds this app for the `windows` subsystem, so the shell itself has no console.
        // The child does not inherit that: `node.exe` is a CONSOLE-subsystem program, and spawning
        // one from a GUI process makes Windows allocate a console for it — a black window that sits
        // beside the app for the whole of the engine's life and reappears on every restart. It is
        // invisible on macOS and Linux, and it did not exist at all while the engine was executed
        // through a shebang, so nothing about the port would have surfaced it.
        //
        // 0x08000000 is `CREATE_NO_WINDOW`, spelled out rather than pulled from `winapi` for one
        // constant. The engine's stderr is piped and teed to the log file either way, so nothing a
        // console would have shown is lost.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        command
            // Piped, all three, and each for its own reason. stdin because the write end must
            // belong to this process and nothing else — that is the graceful stop and the orphan
            // defence at once. stdout because it is the frame stream. stderr because inheriting
            // it on a windowed build hands the child a handle that may not exist, and because a
            // pipe nobody drains blocks the writer once it fills.
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // REMOVE FIRST, THEN SET. The two lists never overlap today, and doing it in this order
        // means they never can: a variable that is both cleared and composed keeps the composed
        // value, which is the one the shell decided on.
        for key in &launch.unset {
            command.env_remove(key);
        }
        for (key, value) in &launch.env {
            command.env(key, value);
        }
        // THE ENGINE'S MEMORY SETTINGS: how many allocator arenas it may have, and how soon its JavaScript engine
        // collects after its heap grows. On this command and not in the shell's own
        // environment: glibc reads the variable when a process starts, so the child gets it and
        // this process does not. Capping it here was measured to be a redistribution rather than a
        // saving in the WEBVIEW's process, which is why that half does not exist.
        crate::allocator_arenas::apply_to_engine(&mut command);
        command.args(&launch.args);
        let data_dir = plan_data_dir(&launch);
        if let Some(dir) = &data_dir {
            // Node can reuse compiled engine modules on the next launch. This cache contains
            // code only and is disposable. Node ignores it if it cannot be used.
            command.env("NODE_COMPILE_CACHE", dir.join("node-compile-cache"));
        }
        // THE WITNESS, taken for this spawn and handed to this engine alone ([`witness`]).
        let held = data_dir.and_then(|dir| witness::take(&dir).map(|file| (dir, file)));
        if let Some((_, file)) = &held {
            witness::hand_to(&mut command, file);
        }

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                inner.set_state(EngineState::Absent {
                    looked_for: launch.program.display().to_string(),
                });
                break;
            }
            Err(err) => {
                // NAME BOTH HALVES OF THE LAUNCH, because `program` is the RUNTIME and this
                // sentence used to call it "the engine". The two are different files in different
                // directories and a spawn failure is usually about which one is missing or
                // unreadable; reporting the runtime's path under the engine's name sends the
                // reader to the wrong file.
                let ran = launch
                    .args
                    .first()
                    .map(|a| format!("{} {}", launch.program.display(), Path::new(a).display()))
                    .unwrap_or_else(|| launch.program.display().to_string());
                inner.set_state(EngineState::Failed {
                    reason: format!("the engine could not be started: {err} — the shell ran: {ran}"),
                    last: None,
                });
                break;
            }
        };

        // The engine holds the witness now, and this process must not: a descriptor kept here
        // would hold the lock past the engine's death. Its start time is read while the pid can
        // name nothing else, the child being unreaped.
        let witnessed = held.map(|(dir, file)| {
            drop(file);
            (dir, witness::start_ticks_of(child.id()))
        });
        let stdout = child.stdout.take().expect("stdout was piped");
        let stderr = child.stderr.take().expect("stderr was piped");
        let stdin = child.stdin.take().expect("stdin was piped");
        // BOUNDED, so a UI that outruns the engine is refused rather than buffered without limit.
        // The bound is on frames in flight to the pipe, not on bytes: each one has already passed
        // the pending-request cap, which is the real admission control.
        let (to_engine, from_shell) = mpsc::sync_channel::<Vec<u8>>(16);
        let writer = thread::spawn(move || write_frames(stdin, from_shell));
        {
            let mut s = inner.shared.lock().expect("engine state");
            s.stdin = Some(to_engine);
            s.pid = Some(child.id());
            s.ready = None;
            s.hosted_session = None;
            s.boot_phase = None;
            s.boot_progress = None;
            s.fault = None;
            // A host signal belongs to one run — a restart must not report the last child's
            // listener as this one's. The LAN slot follows the same rule, and so does the error
            // line: the give-up message must quote the attempt that actually just failed.
            s.host_signal = None;
            s.lan_signal = None;
            s.witness = witnessed;
            s.first_error = None;
            s.latest_error = None;
            // BOTH READERS, COUNTED IN BEFORE EITHER IS SPAWNED. They are what tells the
            // supervisor the child has gone, so a window where this reads zero with a live child
            // would be a supervisor that returns before its engine has started.
            s.readers = 2;
            // THE DEADLINE BELONGS TO ONE RUN, AND CARRYING IT INTO THE NEXT KILLS THE NEXT.
            //
            // Found by the crash-loop tests rather than reasoned about: a run torn down for a
            // protocol fault leaves a deadline in the past, so the following child was killed on
            // the supervisor's first pass — before it had executed far enough to do anything.
            // The restart budget then burnt itself out against a healthy engine, and every
            // symptom pointed at the engine instead of at this line.
            //
            // A stop that arrived between the check above and this lock is the one case where the
            // deadline is still live, and it must survive: that child is already being asked to
            // leave and nothing else will ask again.
            if s.stop {
                s.stdin = None;
            } else {
                s.deadline = None;
            }
        }

        let reader_inner = Arc::clone(&inner);
        let reader = thread::spawn(move || {
            read_frames(stdout, &reader_inner);
            reader_finished(&reader_inner);
        });
        let forwarder_inner = Arc::clone(&inner);
        let forwarder = thread::spawn(move || {
            forward_diagnostics(stderr, &forwarder_inner);
            reader_finished(&forwarder_inner);
        });

        let started = Instant::now();
        let status = wait_for_exit(&inner, &mut child);
        let _ = reader.join();
        let _ = forwarder.join();

        let ran = started.elapsed();
        let (served, fault, first_error, latest_error) = {
            let mut s = inner.shared.lock().expect("engine state");
            // THE SENDER GOES BEFORE THE JOIN, AND THE OTHER ORDER DEADLOCKS.
            //
            // `write_frames` loops over its receiver, which only ends when every sender is dropped
            // — and this field is the last one. Joining first therefore waits for a thread that is
            // waiting for this line, for ever, on every single run end. Found by the drain test
            // hanging rather than reasoned about; the symptom was an app that never noticed its
            // engine had died, which is precisely the failure the drain exists to prevent.
            s.stdin = None;
            s.pid = None;
            // The two error slots are CLONED rather than taken: their documented lifetime is
            // "cleared when a new child starts", and emptying them here would quietly make it
            // "cleared when a run ends" — which reads the same until something asks about the
            // engine between the two. The forwarder has already joined, so this is all it saw.
            (s.ready.is_some(), s.fault.take(), s.first_error.clone(), s.latest_error.clone())
        };
        let _ = writer.join();
        // EVERY WAITER, FAILED, BEFORE ANYTHING ELSE IS DECIDED.
        //
        // This run cannot answer another request: the process is gone and its `ready` is about to
        // be replaced. Whether the shell restarts, quits or gives up, a request that was in flight
        // when the engine died is a request that will never be answered, and saying so is the only
        // honest outcome — the alternative is a caller waiting on a channel whose sender is held by
        // a map nobody will ever look at again.
        drain_waiting(
            &inner,
            fault.as_deref().unwrap_or("the engine stopped before it answered this request"),
        );
        let exit = Exit { code: status.code(), served, ran };
        inner.shared.lock().expect("engine state").last_exit = Some(exit);

        // NOT INDEPENDENTLY OBSERVABLE, AND SAID SO RATHER THAN LEFT LOOKING LOAD-BEARING.
        //
        // Removing this alone leaves every test green: the restart is refused twice more below —
        // by the interruptible delay, and by the check at the top of the loop. What it buys is
        // honesty rather than correctness. Without it a quit walks through `Restarting` and logs
        // "restarting in 20ms" about an engine nobody is going to restart, and the state a
        // surface would render during a quit says the opposite of what is happening.
        if inner.stopping() {
            log_exit(&exit, fault.as_deref());
            inner.set_state(EngineState::Stopped);
            break;
        }
        log_exit(&exit, fault.as_deref());

        // THE CHOICE IS MADE HERE, WHERE `served` IS FINAL. Both readers have joined, so this is
        // the run's actual outcome rather than whatever `ready` happened to hold while a line was
        // being read. See `Shared::first_error` for why it cannot be made as the lines arrive.
        let run_error = diagnosis(served, first_error, latest_error);

        // AN ATTEMPT THAT SAID NOTHING DOES NOT ERASE ONE THAT DID. Replaced only by a later
        // attempt that also named an error, so the give-up message quotes the newest real account
        // of the failure rather than the last attempt's silence.
        if run_error.is_some() {
            across_attempts = run_error;
        }

        // A run that actually served, for long enough to have been useful, is not evidence of a
        // crash loop. Reset the budget so an app left open for days can still recover — and drop
        // the loop's diagnostic with it, because the loop that produced it is over.
        if served && ran >= inner.timings.healthy_for {
            attempt = 0;
            across_attempts = None;
        }
        attempt += 1;
        if attempt > MAX_STARTS {
            // WHAT THE ENGINE SAID, NOT WHAT THIS FILE WOULD GUESS.
            //
            // This sentence used to end "— if another copy of ohmail is already running, that is
            // the cause", asserted flat, about a cause the shell had never checked for. It was
            // wrong for the failure that took Windows down for two releases: the child printed
            // `Error: EISDIR: illegal operation on a directory, lstat 'C:'` four times, the log
            // file had it, and the person reading the app was sent to look for a duplicate copy
            // that did not exist. A wrong diagnosis costs more than no diagnosis, because it is
            // acted on.
            //
            // So: quote the child when it named something, and when it named nothing, say that —
            // and demote the duplicate-copy guess to what it always was, one thing that does this.
            //
            // "the last error it reported" and NOT "each time it said", which an earlier draft of
            // this sentence claimed. The attempts do not have to fail identically, and this only
            // ever holds ONE of their errors; asserting they agreed would be a second sentence
            // making a claim nothing here checked.
            let reason = match &across_attempts {
                Some(said) => format!(
                    "the engine failed {MAX_STARTS} starts in a row, so the shell stopped restarting it. \
                     The last error it reported was: {said} — quit ohmail and open it again once \
                     that is fixed."
                ),
                None => format!(
                    "the engine failed {MAX_STARTS} starts in a row, so the shell stopped restarting it, \
                     and it wrote nothing that named a cause — ohmail's log file has its full output. \
                     Quit ohmail and open it again once the cause is fixed; another copy of ohmail \
                     already running is one thing that does this."
                ),
            };
            inner.set_state(EngineState::Failed { reason, last: Some(exit) });
            break;
        }

        let delay = backoff(attempt, inner.timings);
        inner.set_state(EngineState::Restarting { attempt, delay, last: exit });
        if inner.sleep_unless_stopped(delay) {
            inner.set_state(EngineState::Stopped);
            break;
        }
    }
    inner.finish();
}

/// One of a run's two pipe readers has reached the end of its stream.
///
/// The supervisor is asleep, and this is one of the three things that wake it. See
/// [`Shared::readers`] for why the end of a pipe is how this shell learns that a child is going.
fn reader_finished(inner: &Arc<Inner>) {
    {
        let mut s = inner.shared.lock().expect("engine state");
        s.readers = s.readers.saturating_sub(1);
    }
    inner.cv.notify_all();
}

/// Wait for this run of the engine to end, killing it if it has been asked to leave and has not.
///
/// ── IT WAITS TO BE TOLD. IT DOES NOT ASK. ───────────────────────────────────────────────────
///
/// Three things can end a run and each one wakes this thread: a quit arms a deadline and notifies
/// ([`Engine::stop`]), a protocol fault does the same ([`fault`]), and a child going away closes
/// both its pipes, which [`Shared::readers`] counts down. So an engine that is simply serving
/// costs this thread nothing — where it used to cost a `try_wait` and a sleep forty times a
/// second, every second the app was open, on every platform and on the laptops' batteries.
fn wait_for_exit(inner: &Arc<Inner>, child: &mut Child) -> ExitStatus {
    let mut killed = false;
    loop {
        inner.turns.fetch_add(1, Ordering::Relaxed);
        match child.try_wait() {
            Ok(Some(status)) => return status,
            Ok(None) => {}
            Err(err) => {
                // The child cannot be observed. Killing it is the only thing left that keeps the
                // guarantee this file exists for.
                log_line(format_args!("cannot observe the engine ({err}); killing it"));
                let _ = child.kill();
                return child.wait().unwrap_or_else(|_| exit_status_unavailable());
            }
        }

        let mut s = inner.shared.lock().expect("engine state");
        // A malformed frame is unrecoverable: a length-prefixed stream has no resync point, so
        // once the two ends disagree about where a frame starts, every later byte is misread.
        // Ask it to leave the same way a quit does, and hold it to the same deadline.
        if s.fault.is_some() && s.deadline.is_none() {
            s.stdin = None;
            s.deadline = Some(Instant::now() + inner.timings.stop_grace);
        }
        let deadline = s.deadline;
        let pipes_closed = s.readers == 0;

        if let Some(deadline) = deadline {
            if !killed && Instant::now() >= deadline {
                drop(s);
                killed = true;
                log_line(format_args!(
                    "still running {}ms after being asked to leave; killing it",
                    inner.timings.stop_grace.as_millis()
                ));
                let _ = child.kill();
                continue;
            }
        }

        if pipes_closed {
            // BOTH PIPES ARE SHUT, SO THE CHILD IS ALREADY INSIDE ITS OWN EXIT — and the wait is
            // the exact instrument for that, where a timer would be a guess. EOF reaches a reader
            // before the task becomes reapable, so the look above can still find it running; this
            // is that gap and nothing else. The kill is not owed on this path: a child that has
            // closed the stream it reports on has finished everything the grace period protects,
            // and one that has not closed its pipes is the one the deadline above is for.
            drop(s);
            return child.wait().unwrap_or_else(|_| exit_status_unavailable());
        }

        // Nothing to do until something happens. A deadline is the one thing nobody will wake
        // this thread for, so it is the only timeout that is ever short.
        let wait = match deadline {
            // Already killed: the kernel is on its way to a status and the pipes closing is what
            // announces it. A deadline that has been acted on owes this nothing further.
            _ if killed => LIVENESS_BACKSTOP,
            Some(deadline) => deadline.saturating_duration_since(Instant::now()),
            None => LIVENESS_BACKSTOP,
        };
        let (s, woke) = inner.cv.wait_timeout(s, wait).expect("engine state");
        drop(s);
        if woke.timed_out() {
            inner.timer_wakes.fetch_add(1, Ordering::Relaxed);
        }
    }
}

fn backoff(attempt: u32, timings: Timings) -> Duration {
    let shift = attempt.saturating_sub(2).min(16);
    let delay = timings.backoff_base.saturating_mul(1u32 << shift);
    delay.min(timings.backoff_cap)
}

// ── Reading the wire ─────────────────────────────────────────────────────────────────────────

/// Read frames until the stream ends: record the engine's `ready`, hand each answer to whoever is
/// waiting for it, and skip everything else.
///
/// **A body is read into memory only when something is waiting for it.** A frame body may be 32 MB,
/// so buffering one nobody asked for would be the largest allocation in this shell, and an unknown
/// correlation id is exactly that — a late answer to a request that has already been failed. The
/// reader still has to consume those bytes, and does, by skipping them: a pipe nobody drains blocks
/// the writer once it fills, and an engine blocked on a write it can never finish is a hang with no
/// symptom anywhere near its cause.
fn read_frames(mut stdout: ChildStdout, inner: &Arc<Inner>) {
    let mut preamble = [0u8; PREAMBLE_BYTES];
    loop {
        match read_exact_or_eof(&mut stdout, &mut preamble) {
            Ok(true) => {}
            // EOF, at a frame boundary or part-way through one. Either way the engine is going
            // away and this is not a protocol fault — a partial frame at EOF is a process that
            // died mid-write, which the exit status describes better than this thread could.
            Ok(false) | Err(_) => return,
        }

        let header_len = u32::from_be_bytes([preamble[0], preamble[1], preamble[2], preamble[3]]);
        let body_len = u32::from_be_bytes([preamble[4], preamble[5], preamble[6], preamble[7]]);
        // Both caps are checked before a single byte of either is allocated, and a breach is
        // fatal rather than skipped: a length that is wrong means the stream has already lost
        // frame alignment, and there is nothing to resynchronise to.
        if header_len == 0 || header_len > MAX_HEADER_BYTES {
            fault(inner, format!(
                "a frame declared a {header_len}-byte header, outside 1..{MAX_HEADER_BYTES} — the engine is \
                 not speaking this protocol, or something wrote to its stdout"
            ));
            return;
        }
        if body_len > MAX_BODY_BYTES {
            fault(inner, format!("a frame declared a {body_len}-byte body, over the {MAX_BODY_BYTES}-byte cap"));
            return;
        }

        let mut header = vec![0u8; header_len as usize];
        match read_exact_or_eof(&mut stdout, &mut header) {
            Ok(true) => {}
            Ok(false) | Err(_) => return,
        }

        let action = match accept_header(&header, inner) {
            Ok(action) => action,
            Err(message) => {
                fault(inner, message);
                return;
            }
        };

        match action {
            Answer::None => {
                if !skip(&mut stdout, body_len as u64) {
                    return;
                }
            }
            Answer::Failed { id, message } => {
                if !skip(&mut stdout, body_len as u64) {
                    return;
                }
                deliver(inner, id, Err(message));
            }
            Answer::Response { id, status, status_text, headers } => {
                let mut body = vec![0u8; body_len as usize];
                match read_exact_or_eof(&mut stdout, &mut body) {
                    Ok(true) => {}
                    // The engine died part-way through a response. The waiter is failed by the
                    // run-end drain rather than here, which is the one place that knows why.
                    Ok(false) | Err(_) => return,
                }
                deliver(inner, id, Ok(EngineResponse { status, status_text, headers, body }));
            }
        }
    }
}

/// What one frame header asks the reader to do next.
enum Answer {
    /// Nothing is waiting for this. Skip the body.
    None,
    Response { id: u64, status: u16, status_text: String, headers: Vec<(String, String)> },
    /// The engine could not produce a response at all — distinct from a 5xx, which IS a response.
    Failed { id: u64, message: String },
}

/// Hand one answer to its waiter. A missing waiter is not an error: the request was already failed
/// by a run-end drain, and the engine had no way to know that before it wrote.
fn deliver(inner: &Arc<Inner>, id: u64, answer: Result<EngineResponse, String>) {
    let waiter = inner.shared.lock().expect("engine state").waiting.remove(&id);
    if let Some(waiter) = waiter {
        let _ = waiter.send(answer);
    }
}

/// Fail every outstanding request. See [`Shared::waiting`] — this is the bridge's liveness rule.
fn drain_waiting(inner: &Arc<Inner>, reason: &str) {
    let waiting: Vec<_> = {
        let mut s = inner.shared.lock().expect("engine state");
        s.waiting.drain().map(|(_, tx)| tx).collect()
    };
    for waiter in waiting {
        let _ = waiter.send(Err(reason.to_string()));
    }
}

/// Inspect one frame header. `Err` is a protocol fault and ends the stream.
fn accept_header(header: &[u8], inner: &Arc<Inner>) -> Result<Answer, String> {
    let parsed: serde_json::Value = serde_json::from_slice(header)
        .map_err(|err| format!("a frame header was not JSON: {err}"))?;

    match parsed.get("v").and_then(serde_json::Value::as_u64) {
        Some(PROTOCOL_VERSION) => {}
        other => {
            return Err(format!(
                "a frame declared protocol version {}, and this shell speaks {PROTOCOL_VERSION}",
                other.map_or_else(|| "nothing".to_string(), |v| v.to_string())
            ))
        }
    }

    let kind = parsed.get("t").and_then(serde_json::Value::as_str);

    // ── An answer to something this shell asked for ────────────────────────────────────────
    //
    // A missing or non-integer id is a protocol fault rather than a frame to ignore: the id is how
    // one answer is told from another, and a stream that has stopped supplying it is a stream whose
    // remaining bytes cannot be trusted to belong to anybody in particular.
    if kind == Some("res") || kind == Some("err") {
        let id = parsed
            .get("id")
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| format!("a {} frame carried no correlation id", kind.unwrap_or("?")))?;

        if kind == Some("err") {
            let code = parsed.get("code").and_then(serde_json::Value::as_str).unwrap_or("engine_failed");
            let message = parsed.get("message").and_then(serde_json::Value::as_str).unwrap_or("");
            return Ok(Answer::Failed { id, message: format!("{code}: {message}") });
        }

        // Only when somebody is waiting. See the note on `read_frames`: an unknown id is a late
        // answer to a request that has already been failed, and reading its body would be an
        // allocation of up to 32 MB in service of nothing.
        if !inner.shared.lock().expect("engine state").waiting.contains_key(&id) {
            return Ok(Answer::None);
        }

        let status = parsed
            .get("status")
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| "a res frame carried no status".to_string())?;
        let status_text = parsed
            .get("statusText")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let mut headers: Vec<(String, String)> = Vec::new();
        if let Some(pairs) = parsed.get("h").and_then(serde_json::Value::as_array) {
            for pair in pairs {
                if let Some(kv) = pair.as_array() {
                    if let (Some(k), Some(v)) = (
                        kv.first().and_then(serde_json::Value::as_str),
                        kv.get(1).and_then(serde_json::Value::as_str),
                    ) {
                        headers.push((k.to_string(), v.to_string()));
                    }
                }
            }
        }
        // `sc` — the response's Set-Cookie array — is deliberately dropped rather than forwarded.
        // The engine is bearer-only (`allowCookieAuth: false`) and mints no cookies; the field
        // exists on the wire so that stays true by evidence rather than by nobody having looked,
        // and there is no cookie jar on this side of the bridge for one to go into.
        return Ok(Answer::Response {
            id,
            status: status.min(u64::from(u16::MAX)) as u16,
            status_text,
            headers,
        });
    }

    // ── The boot's narration: what a still-starting engine says it is doing ─────────────────
    //
    // Zero or more `phase` frames arrive before `ready`, each naming the phase the engine is
    // entering — opening the store, replaying the write-ahead log — so the window can put words on
    // a wait that is otherwise one sentence for everything. Recorded, never acted on: the state
    // machine still moves only on `ready` and on the process itself.
    //
    // The value is held to an identifier's grammar before it is stored. It came off a pipe this
    // shell spawned, but it ends up in a status object the webview reads, and "a short lowercase
    // token the UI maps to a sentence" is the whole contract — anything else is a frame from an
    // engine this shell does not know, kept out rather than passed along.
    if kind == Some("phase") {
        if let Some(phase) = parsed.get("phase").and_then(serde_json::Value::as_str) {
            if !phase.is_empty()
                && phase.len() <= 64
                && phase.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            {
                // The COUNT the phase came with, held to the same rule as the phase itself: two
                // whole numbers the window renders as "(3 of 12)", or nothing. A pair that does
                // not describe a pass in progress (no total, or more done than there are) is a
                // frame from an engine this shell does not know, so the phase stands alone rather
                // than captioned with a number nobody can act on.
                let whole = |name: &str| parsed.get(name).and_then(serde_json::Value::as_u64);
                let progress = match (whole("applied"), whole("pending")) {
                    (Some(applied), Some(pending)) if pending > 0 && applied <= pending => {
                        Some((applied, pending))
                    }
                    _ => None,
                };
                let mut s = inner.shared.lock().expect("engine state");
                s.boot_phase = Some(phase.to_string());
                s.boot_progress = progress;
            }
        }
        return Ok(Answer::None);
    }

    // ── The served mailbox, named after `ready` ──────────────────────────────────────────────
    //
    // A paired install has no address, so its `ready` names no mailbox until the first mailbox
    // list lands, and the engine then names it once. Only an EMPTY id is filled, and only while the
    // run is serving: a launch serves one mailbox, so a frame that would move it is refused. Held
    // to an id's grammar before it is stored, like a phase.
    if kind == Some("hosted-session") {
        let mut s = inner.shared.lock().expect("engine state");
        if matches!(s.state, EngineState::Serving { .. }) {
            match parsed.get("signedIn").and_then(|value| value.as_bool()) {
                Some(true) if s.hosted_session.unwrap_or(0) == 0 => {
                    s.hosted_session = Some(next_notice_session());
                }
                Some(true) => {}
                Some(false) => s.hosted_session = Some(0),
                None => s.hosted_session = None,
            }
        }
        return Ok(Answer::None);
    }
    if kind == Some("mailbox") {
        if let Some(id) = parsed.get("mailboxId").and_then(serde_json::Value::as_str) {
            if !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                name_served_mailbox(inner, id);
            }
        }
        return Ok(Answer::None);
    }

    if kind != Some("ready") {
        return Ok(Answer::None);
    }

    let field = |name: &str| -> Result<String, String> {
        parsed
            .get(name)
            .and_then(serde_json::Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| format!("the engine's ready frame carried no {name}"))
    };
    let ready = Ready {
        base_url: field("baseUrl")?,
        account_id: field("accountId")?,
        user_id: field("userId")?,
        mailbox_id: field("mailboxId")?,
        session_token: Secret(field("sessionToken")?),
        // OPTIONAL, so an engine built before this field existed still starts. Absent reads as
        // `Unknown` and never as `Absent` — see `CredentialState::parse`.
        credential_state: CredentialState::parse(
            parsed.get("credentialState").and_then(serde_json::Value::as_str),
        ),
    };

    let mailbox_id = ready.mailbox_id.clone();
    let witness = {
        let mut s = inner.shared.lock().expect("engine state");
        if s.ready.is_some() {
            return Err("the engine announced itself twice; a launch serves once".to_string());
        }
        s.ready = Some(ready);
        // The boot is over, so its narration is too — a stale phase surviving into a later
        // `restarting` would name a wait that is not the one happening.
        s.boot_phase = None;
        s.boot_progress = None;
        s.witness.clone()
    };
    // The record this engine wrote is remembered before anything can read it as serving.
    if let Some((dir, spawn_ticks)) = witness {
        witness::record_served(&dir, spawn_ticks);
    }
    // The mailbox id, and nothing else. Not the token, and not the data directory: a directory
    // under the user's home carries their account name, and the shell that set it already knows.
    inner.set_state(EngineState::Serving { mailbox_id });
    Ok(Answer::None)
}

/// Fill the mailbox id `ready` left empty — see the `mailbox` arm of [`accept_header`]. The state
/// and the ready record change under one lock, so a status read never sees one without the other.
fn name_served_mailbox(inner: &Arc<Inner>, id: &str) {
    let named = {
        let mut s = inner.shared.lock().expect("engine state");
        let open = matches!(&s.state, EngineState::Serving { mailbox_id } if mailbox_id.is_empty())
            && s.ready.as_ref().is_some_and(|r| r.mailbox_id.is_empty());
        if open {
            if let Some(ready) = s.ready.as_mut() {
                ready.mailbox_id = id.to_string();
            }
            s.state = EngineState::Serving { mailbox_id: id.to_string() };
        }
        open
    };
    if named {
        log_state(&EngineState::Serving { mailbox_id: id.to_string() });
    }
}

fn fault(inner: &Arc<Inner>, message: String) {
    log_line(format_args!("{message}"));
    {
        let mut s = inner.shared.lock().expect("engine state");
        if s.fault.is_none() {
            s.fault = Some(message);
        }
    }
    // The supervisor sleeps until it is told otherwise, and an unrecoverable stream is one of the
    // three things it has to act on — it is what arms the deadline this run will be held to.
    inner.cv.notify_all();
}

/// Fill `buf`. `Ok(false)` means the stream ended before any of it arrived or part-way through.
fn read_exact_or_eof<R: Read>(reader: &mut R, buf: &mut [u8]) -> io::Result<bool> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => return Ok(false),
            Ok(n) => filled += n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(err) => return Err(err),
        }
    }
    Ok(true)
}

fn skip<R: Read>(reader: &mut R, mut remaining: u64) -> bool {
    let mut scratch = [0u8; 64 * 1024];
    while remaining > 0 {
        let want = remaining.min(scratch.len() as u64) as usize;
        match reader.read(&mut scratch[..want]) {
            Ok(0) => return false,
            Ok(n) => remaining -= n as u64,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
    true
}

// ── Writing the wire ─────────────────────────────────────────────────────────────────────────

/// One request, on its way to the engine. Composed from what the webview asked for, plus the
/// authorization the webview never sees.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineRequest {
    pub method: String,
    /// Absolute or root-relative. Composed against the engine's own `baseUrl`.
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// THE WINDOW'S REQUEST BODY, in whichever of its three spellings arrived. The command channel is
/// JSON, so an ordinary body crosses as an array of byte values; a large one as its text
/// (`bodyText`) or as base64 (`body64`), because the array costs several bytes of renderer memory
/// per byte sent. More than one spelling, or base64 that does not decode, is refused by name.
#[cfg_attr(not(feature = "local-engine"), allow(dead_code))]
fn window_request_body(
    body: Option<Vec<u8>>,
    body_text: Option<String>,
    body64: Option<String>,
) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    match (body, body_text, body64) {
        (None, None, None) => Ok(Vec::new()),
        (Some(bytes), None, None) => Ok(bytes),
        (None, Some(text), None) => Ok(text.into_bytes()),
        (None, None, Some(b64)) => base64::engine::general_purpose::STANDARD
            .decode(b64.as_bytes())
            .map_err(|err| format!("the window's request body is not base64: {err}")),
        _ => Err("the window's request carried its body in more than one form".to_string()),
    }
}

/// What the engine answered. A status of any kind means the app ran; a transport failure is an
/// `Err` out of [`Engine::request`] instead, which is the shape a dead socket gives a browser.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EngineResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// How many requests may be outstanding before the shell refuses to send another.
///
/// Admission control, not a performance knob. Without it a page in a loop could queue unboundedly
/// against an engine that has stopped answering, and the first symptom would be memory rather than
/// a message. The API this bridges is a delta-sync client: a drain, a body fetch and a handful of
/// mutations are in flight at once, never dozens.
pub const MAX_PENDING_REQUESTS: usize = 32;

/// Own the engine's stdin and write whatever the shell hands over, in order.
///
/// One thread, so two concurrent requests can never interleave a preamble with somebody else's
/// body — the frame stream has no resync point, so that would end the connection. When the channel
/// closes, this returns and drops the handle: that is the EOF the engine answers by leaving, and it
/// is why [`Engine::stop`] drops a sender rather than a pipe.
fn write_frames(mut stdin: ChildStdin, frames: Receiver<Vec<u8>>) {
    for frame in frames {
        if stdin.write_all(&frame).is_err() || stdin.flush().is_err() {
            // The engine is not reading. Nothing to report here — the supervisor is about to
            // observe the exit, and it is the one that knows how the run ended.
            return;
        }
    }
}

/// A root-relative path, against the base the engine announced when it started serving.
///
/// **The window may not name a host, so this side has to.** The webview's whole bundle is checked
/// for the absence of an address — that is what makes "this page can reach nothing but the shell"
/// something a reader can verify rather than a claim — so its client addresses the engine with
/// paths alone: `/sync?since=0`, `/mailboxes`, `/local/ai`. The engine parses what arrives with the
/// platform's `Request`, which takes an absolute URL and rejects a relative one outright. The
/// `baseUrl` in the ready frame exists for exactly this join.
///
/// Anything already absolute is passed through untouched: the shell composes, it never rewrites.
fn absolute_url(base: &str, url: &str) -> String {
    if url.starts_with('/') {
        format!("{}{}", base.trim_end_matches('/'), url)
    } else {
        url.to_string()
    }
}

/// The `leaving` frame [`Engine::stop`] writes before a restart's EOF: preamble and header, no body,
/// and no `id`, because nothing answers it. A type [`encode_request`] cannot produce, so no request
/// a page sends through the bridge can say it (`engine.ts`, the latch it sets).
pub(crate) fn encode_leaving() -> Vec<u8> {
    let header = serde_json::json!({ "v": PROTOCOL_VERSION, "t": "leaving", "reason": "restart" });
    let header_bytes = serde_json::to_vec(&header).expect("a fixed header always encodes");
    let mut frame = Vec::with_capacity(PREAMBLE_BYTES + header_bytes.len());
    frame.extend_from_slice(&(header_bytes.len() as u32).to_be_bytes());
    frame.extend_from_slice(&0u32.to_be_bytes());
    frame.extend_from_slice(&header_bytes);
    frame
}

/// A `req` frame: preamble, header JSON, body. Mirrors the engine's codec — see the constants at
/// the top of this file, and the note there about there being no shared artifact to import.
fn encode_request(id: u64, req: &EngineRequest, token: &str) -> Result<Vec<u8>, String> {
    let mut headers: Vec<serde_json::Value> = Vec::with_capacity(req.headers.len() + 1);
    for (name, value) in &req.headers {
        // THE CALLER DOES NOT GET TO SUPPLY THIS ONE. The per-launch session token is the engine's
        // credential and it lives on this side of the bridge; a webview that could set the header
        // could also read back what it set, and the whole point of `Secret` is that the token never
        // reaches a page. Dropping it here rather than rejecting the request keeps a stray
        // `Authorization` from a client library harmless instead of fatal.
        if name.eq_ignore_ascii_case("authorization") {
            continue;
        }
        headers.push(serde_json::json!([name, value]));
    }
    headers.push(serde_json::json!(["authorization", format!("Bearer {token}")]));

    let header = serde_json::json!({
        "v": PROTOCOL_VERSION,
        "t": "req",
        "id": id,
        "method": req.method,
        "url": req.url,
        "h": headers,
    });
    let header_bytes = serde_json::to_vec(&header).map_err(|err| format!("could not encode the request: {err}"))?;
    if header_bytes.len() > MAX_HEADER_BYTES as usize {
        return Err(format!("the request's headers are over the {MAX_HEADER_BYTES}-byte cap"));
    }
    if req.body.len() > MAX_BODY_BYTES as usize {
        return Err(format!("the request body is over the {MAX_BODY_BYTES}-byte cap"));
    }

    let mut frame = Vec::with_capacity(PREAMBLE_BYTES + header_bytes.len() + req.body.len());
    frame.extend_from_slice(&(header_bytes.len() as u32).to_be_bytes());
    frame.extend_from_slice(&(req.body.len() as u32).to_be_bytes());
    frame.extend_from_slice(&header_bytes);
    frame.extend_from_slice(&req.body);
    Ok(frame)
}

/// Run the whole synchronous operation, including any cleanup, on the blocking pool, so async runtime workers stay free.
pub(crate) async fn blocking_engine_call<T: Send + 'static>(
    call: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(call).await
        .map_err(|_| "the engine went away before it answered".to_string())
}

impl Engine {
    /// Keep the selected engine alive while the blocking pool waits for its reply.
    async fn request_async(self: &Arc<Self>, req: EngineRequest) -> Result<EngineResponse, String> {
        let engine = Arc::clone(self);
        blocking_engine_call(move || engine.request(req)).await?
    }

    /// Ask the engine one question and wait for its answer.
    ///
    /// Blocks the calling thread. There is no timer — see [`Shared::waiting`] — so the ways this
    /// returns are: the engine answered, the engine went away, or the shell would not send it.
    ///
    /// **The authorization is added here and cannot be supplied by the caller.** That is what lets
    /// the webview run the unmodified Cloud sync client against a local engine: it needs no token,
    /// so there is none for it to leak, log or store.
    pub fn request(&self, req: EngineRequest) -> Result<EngineResponse, String> {
        let rx = {
            let mut s = self.inner.shared.lock().expect("engine state");

            // A NAMED REFUSAL PER STATE, because "the request failed" is the one answer that helps
            // nobody. Everything except `Serving` means there is no engine listening, and the
            // reason a surface should render differs in each case.
            let (token, base) = match (&s.state, &s.ready) {
                (EngineState::Serving { .. }, Some(ready)) => {
                    (ready.session_token.expose().to_string(), ready.base_url.clone())
                }
                (EngineState::Serving { .. }, None) => {
                    return Err("the engine is serving but announced no session".to_string())
                }
                (EngineState::Absent { .. }, _) => {
                    return Err("there is no local engine in this build".to_string())
                }
                (EngineState::NotConfigured { missing, door }, _) => {
                    let what = missing.join(", ");
                    return Err(match door {
                        Some(door) => format!("the engine has not been configured: {door} has nothing set {what}"),
                        None => format!("the engine has not been configured: nothing set {what}"),
                    });
                }
                (EngineState::NoKey { reason }, _) => return Err(reason.clone()),
                (EngineState::Starting { .. }, _) => {
                    return Err("the engine is still starting".to_string())
                }
                (EngineState::Restarting { .. }, _) => {
                    return Err("the engine stopped and is being restarted".to_string())
                }
                (EngineState::Stopped, _) => return Err("the engine has stopped".to_string()),
                (EngineState::Failed { reason, .. }, _) => return Err(reason.clone()),
            };

            if s.waiting.len() >= MAX_PENDING_REQUESTS {
                return Err(format!(
                    "{MAX_PENDING_REQUESTS} requests are already waiting on the engine; this one was not sent"
                ));
            }
            let writer = match s.stdin.clone() {
                Some(writer) => writer,
                None => return Err("the engine's input has been closed".to_string()),
            };

            let id = s.next_id;
            s.next_id += 1;
            // COMPOSED HERE, against what the engine announced — see [`absolute_url`].
            let req = EngineRequest { url: absolute_url(&base, &req.url), ..req };
            let frame = encode_request(id, &req, &token)?;

            let (tx, rx) = mpsc::channel();
            s.waiting.insert(id, tx);
            // Under the lock ON PURPOSE, and this is the same ordering argument `stop()` makes: a
            // send that raced the run-end drain would leave a waiter registered against a run that
            // has already been drained, and nothing would ever answer it.
            if writer.send(frame).is_err() {
                s.waiting.remove(&id);
                return Err("the engine stopped reading its input".to_string());
            }
            rx
        };

        rx.recv()
            .unwrap_or_else(|_| Err("the engine went away before it answered".to_string()))
    }
}

/// Forward the engine's diagnostics to this process's stderr and to the log file, verbatim.
///
/// Verbatim, and not prefixed: the engine emits one JSON object per line through a redacting
/// logger, and a prefix would make every line unparseable by whatever reads them. **The redaction
/// is the engine's, and the file inherits it** — this thread copies bytes and never composes a
/// line, so there is no place here for a secret to be added to one.
///
/// The thread's real job is to keep the pipe drained; a pipe nobody reads fills and blocks the
/// writer, and an engine blocked on a log line is an engine that has stopped serving mail. The
/// file is written on this thread for the same reason it is written at all — a queue would be one
/// more thing to lose on the way to a crash — and a failed write is dropped rather than retried.
///
/// A read can land mid-line, and this deliberately does not reassemble: the file is a copy of the
/// stream, so a chunk boundary inside a JSON object is written exactly where it fell and the next
/// chunk completes it. Reordering cannot happen — one reader, one writer, in order.
/// The most this shell will quote from one line the engine wrote. A stack frame, a JSON log
/// record and a thrown `Error`'s first line all fit; a 64 KB line does not become a dialog.
const ERROR_LINE_MAX: usize = 240;

/// One diagnostic line, if it names an error — trimmed and bounded — or `None`.
///
/// TWO SHAPES, because the child can die in two eras. Once the engine's own logger is up it emits
/// one JSON record per line and marks failures `"level":"error"`. Before that it is a bare Node
/// process, and a runtime that cannot even resolve its main module prints a plain stack trace
/// whose first useful line is `Error: …` (or `TypeError:`, `SyntaxError:`, …). The second shape is
/// the one that matters most: it is the era in which a broken install fails, and the era this
/// shell used to have nothing at all to say about.
///
/// Deliberately NOT a parse. This is a substring test over a line that another program wrote, used
/// only to choose which line to quote — never to decide behaviour — so a line it misjudges costs a
/// less useful sentence and nothing else.
fn error_line(line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    let looks_like_an_error = line.contains("Error")
        || line.contains(r#""level":"error""#)
        || line.contains(r#""level": "error""#);
    if !looks_like_an_error {
        return None;
    }
    // Bounded by CHARACTERS, not bytes — the engine's output is UTF-8 and slicing it by byte
    // count would panic mid-codepoint on the first non-ASCII mailbox name that reached a log.
    let mut out: String = line.chars().take(ERROR_LINE_MAX).collect();
    if line.chars().count() > ERROR_LINE_MAX {
        out.push('…');
    }
    Some(out)
}

fn forward_diagnostics(mut stderr: ChildStderr, inner: &Arc<Inner>) {
    let mut buf = [0u8; 8 * 1024];
    // The engine's diagnostics are one JSON object per line, and FOUR of those lines are also
    // state this shell acts on: the host-mode listener saying it bound, was skipped, failed, or
    // refused its configuration. The bytes are forwarded and logged EXACTLY as before — this
    // buffer only reassembles lines on the side, because a read boundary can land mid-line. It is
    // bounded: a line that outgrows it is not a diagnostic this shell recognises, so the carry is
    // dropped rather than grown without limit on a stream another process writes.
    const LINE_CARRY_MAX: usize = 64 * 1024;
    let mut carry: Vec<u8> = Vec::new();
    loop {
        match stderr.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => {
                let _ = crate::last_words::launch_stderr().write_all(&buf[..n]);
                tee_to_log(&buf[..n]);
                for byte in &buf[..n] {
                    if *byte == b'\n' {
                        if let Ok(line) = std::str::from_utf8(&carry) {
                            if let Some(signal) = crate::host::signal_of_line(line) {
                                inner.shared.lock().expect("engine state").host_signal =
                                    Some(signal);
                            }
                            if let Some(signal) = crate::host::lan_signal_of_line(line) {
                                inner.shared.lock().expect("engine state").lan_signal =
                                    Some(signal);
                            }
                            if let Some(named) = error_line(line) {
                                // BOTH ENDS RECORDED, NEITHER INTERPRETED. Which of them is the
                                // diagnosis depends on whether the run served, and this thread
                                // cannot answer that: `ready` arrives on the OTHER pipe, read by
                                // another thread, so consulting it here would make the answer a
                                // scheduling outcome. The supervisor decides once both readers
                                // have joined. See `Shared::first_error`.
                                let mut s = inner.shared.lock().expect("engine state");
                                if s.first_error.is_none() {
                                    s.first_error = Some(named.clone());
                                }
                                s.latest_error = Some(named);
                            }
                        }
                        carry.clear();
                    } else if carry.len() < LINE_CARRY_MAX {
                        carry.push(*byte);
                    }
                }
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => return,
        }
    }
}

// ── Saying what happened, somewhere it can still be read afterwards ──────────────────────────
//
// ── WHY THERE IS A FILE AT ALL ───────────────────────────────────────────────────────────────
//
// Every line below used to go to this process's stderr and nowhere else, which is fine for a
// binary somebody started from a terminal and useless for the way this app is actually opened. A
// double-clicked bundle inherits no console: on macOS and Linux the streams are pointed at the
// window server's own sink, on Windows a `windows_subsystem = "windows"` build has no console at
// all. So the one account of what happened — the engine's own diagnostics, and this shell's
// account of starting, restarting and giving up — was being written to a stream nobody could
// read, precisely in the case where somebody needs to read it.
//
// ── WHAT MAY BE IN IT ────────────────────────────────────────────────────────────────────────
//
// The same thing that was already allowed on stderr, and nothing more. Two rules, both older than
// this file's log and both unchanged by it: the engine's own logger redacts before a byte reaches
// its stderr, and on this side nothing formats a [`Secret`] or a [`Launch`]'s environment values —
// `Secret`'s `Debug` prints `<redacted>` and `Launch`'s prints the NAMES of its variables. A file
// makes those two rules load-bearing rather than academic, because a line written to a discarded
// stream is a line nobody could have copied into a bug report.

/// What the log file is called inside the platform's log directory.
pub const LOG_FILE_NAME: &str = "engine.log";

/// How large the log may grow before the current one is rolled aside.
///
/// A judgement about disk rather than about content: five megabytes is a few hundred thousand
/// lines, which is more than any single session produces and small enough that a machine that has
/// been running ohmail for a year has not quietly given up a gigabyte to it. Exactly one previous
/// generation is kept, so the ceiling is ten megabytes and there is no rotation schedule to get
/// wrong.
pub const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// The current log file, and how much has been written to it.
///
/// The size is tracked rather than stat'ed per line: a `metadata()` call per log line would be a
/// syscall per line for a number this is the only writer of. It is seeded from the file's real
/// length on open, so an append to an existing log rotates at the right point rather than five
/// megabytes later.
struct LogFile {
    path: PathBuf,
    file: File,
    written: u64,
}

impl LogFile {
    fn open(path: PathBuf) -> io::Result<LogFile> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // APPEND, so a relaunch adds to the account of the last one instead of erasing it. The
        // rotation below is what bounds the file; truncating on open would bound it by throwing
        // away the run somebody is most likely to be asking about.
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let written = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(LogFile { path, file, written })
    }

    /// `engine.log` → `engine.log.old`. One generation, replaced each time.
    fn previous(&self) -> PathBuf {
        let mut name = self.path.file_name().unwrap_or_default().to_os_string();
        name.push(".old");
        self.path.with_file_name(name)
    }

    /// Write, rotating first if this would take the file over the cap.
    ///
    /// A single write LARGER than the cap is written anyway, over the cap, rather than split or
    /// dropped: the alternative is a truncated diagnostic, which is the one kind of log line that
    /// can mislead. The next write rotates it away.
    fn write(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        if self.written.saturating_add(bytes.len() as u64) > LOG_MAX_BYTES {
            let _ = self.rotate();
        }
        if self.file.write_all(bytes).is_ok() {
            self.written = self.written.saturating_add(bytes.len() as u64);
            // Flushed per write, on purpose. The lines that matter most are the last ones before a
            // crash, and a buffered log loses exactly those.
            let _ = self.file.flush();
        }
    }

    fn rotate(&mut self) -> io::Result<()> {
        // `rename` replaces an existing `.old` in one step on every platform this ships to, so
        // there is no window in which neither generation exists.
        fs::rename(&self.path, self.previous())?;
        self.file = OpenOptions::new().create(true).append(true).open(&self.path)?;
        self.written = 0;
        Ok(())
    }
}

/// The log file, once the app has told this module where to put one.
///
/// A module-level handle because [`log_line`] takes no context and never will: it is called from
/// the supervisor thread, the reader thread and the app's own thread, and threading a writer
/// through all three would put the log in every signature in this file. `None` until
/// [`install_log_file`] succeeds — the tests and the development path run without one, and a
/// missing log file must never be a reason for the app not to start.
static LOG: Mutex<Option<LogFile>> = Mutex::new(None);

/// Point the log at a file. Replaces whatever was there.
fn install_log_file(path: PathBuf) -> Result<(), String> {
    let log = LogFile::open(path.clone())
        .map_err(|err| format!("{} could not be opened ({err})", path.display()))?;
    *LOG.lock().map_err(|_| "the log file's lock is poisoned".to_string())? = Some(log);
    Ok(())
}

/// Copy bytes to the log file, if there is one. Never fails, never panics, never blocks the caller
/// on anything but the one write.
fn tee_to_log(bytes: &[u8]) {
    if let Ok(mut guard) = LOG.lock() {
        if let Some(log) = guard.as_mut() {
            log.write(bytes);
        }
    }
}

pub(crate) fn log_line(args: fmt::Arguments<'_>) {
    let line = format!("ohmail engine: {args}\n");
    // `write!` and not `eprintln!`: a windowed build may have no stderr at all, and `eprintln!`
    // panics when the write fails. A lost log line must never take the app down. The launch's
    // stderr, not fd 2: fd 2 may be `stderr.log`, which holds only other code's (`last_words.rs`).
    let _ = crate::last_words::launch_stderr().write_all(line.as_bytes());
    tee_to_log(line.as_bytes());
}

/// Copy one already-shaped line to the same two places, verbatim.
///
/// [`log_line`] prefixes `ohmail engine: ` and is prose. `updater.rs` writes JSON objects in the
/// shape the engine's own lines carry, so that one grep over this file answers what the updater
/// checked and decided; a prefix would stop them parsing. Same writer, same rotation, same
/// per-write flush — only the prefix differs.
pub(crate) fn log_json_line(line: &str) {
    let line = format!("{line}\n");
    let _ = crate::last_words::launch_stderr().write_all(line.as_bytes());
    tee_to_log(line.as_bytes());
}

fn log_state(state: &EngineState) {
    match state {
        EngineState::Absent { looked_for } => {
            log_line(format_args!("no engine in this build ({looked_for}); the window is the interface preview"));
        }
        EngineState::NotConfigured { missing, door } => match door {
            Some(door) => {
                log_line(format_args!("not started — {door} has nothing set {}", missing.join(", ")));
            }
            None => log_line(format_args!("not started — nothing set {}", missing.join(", "))),
        },
        EngineState::NoKey { reason } => log_line(format_args!("not started — {reason}")),
        EngineState::Starting { attempt } => {
            log_line(format_args!("starting (attempt {attempt} of {MAX_STARTS})"));
        }
        EngineState::Serving { mailbox_id } => {
            log_line(format_args!("serving mailbox {mailbox_id}"));
        }
        EngineState::Restarting { attempt, delay, .. } => {
            log_line(format_args!(
                "restarting in {}ms (attempt {attempt} of {MAX_STARTS})",
                delay.as_millis()
            ));
        }
        EngineState::Stopped => log_line(format_args!("stopped")),
        EngineState::Failed { reason, .. } => log_line(format_args!("{reason}")),
    }
}

fn log_exit(exit: &Exit, fault: Option<&str>) {
    let how = match exit.code {
        Some(0) => "exited cleanly".to_string(),
        Some(code) => format!("exited with code {code}"),
        None => "was killed".to_string(),
    };
    let served = if exit.served { "after serving" } else { "without ever serving" };
    match fault {
        Some(_) => log_line(format_args!("{how} {served}, {:.1}s in, after a protocol fault", exit.ran.as_secs_f32())),
        None => log_line(format_args!("{how} {served}, {:.1}s in", exit.ran.as_secs_f32())),
    }
}

#[cfg(unix)]
fn exit_status_unavailable() -> ExitStatus {
    use std::os::unix::process::ExitStatusExt;
    ExitStatus::from_raw(-1)
}

#[cfg(windows)]
fn exit_status_unavailable() -> ExitStatus {
    use std::os::windows::process::ExitStatusExt;
    ExitStatus::from_raw(1)
}

// ── The one per-install key ──────────────────────────────────────────────────────────────────
//
// The native shell owns the keystore and holds exactly one per-install
// key-encryption key. The engine seals the mailbox password into its own database under that key
// and reads it back on every later launch, so the password is typed once and the environment
// carries the key instead of the secret.
//
// It is ONE key per install rather than one keystore item per mailbox, and that is the decision
// worth stating: one key scales to any number of mailboxes and reuses the envelope encryption the
// rest of the product already has, where a keystore item per mailbox would be a second
// credential-at-rest design competing with the first.
//
// ── WHAT LOSING IT COSTS ────────────────────────────────────────────────────────────────────
//
// The stored password, and nothing else. The local mirror is an ordinary unencrypted database and
// the mailbox on the user's own server is the master, so a lost key is a prompt rather than a
// catastrophe: type the password again and it is re-sealed. Deleting the data directory and this
// one keystore item removes the install completely, and every message stays where it is.

/// The environment variable the engine reads its key from.
pub const KEK_VAR: &str = "OHMAIL_KEK";

/// Where the key lives in the operating system's keystore.
///
/// The service name is the product rather than the bundle identifier on purpose: two artifacts of
/// this app must never end up with two different keys for one data directory, and a bundle id is
/// exactly the thing that differs between them.
///
/// A preview build is the one artifact that gets a name of its own: it runs beside a released
/// install with a data directory of its own, and under the product's name it would read that
/// install's key and write its own over it.
pub const KEYSTORE_SERVICE: &str = keystore_service(crate::variant::PREVIEW);
pub const KEYSTORE_ENTRY: &str = "install-key";

/// The keystore service of the released app, or of a preview.
pub const fn keystore_service(preview: bool) -> &'static str {
    if preview {
        "ohmail-preview"
    } else {
        "ohmail"
    }
}

/// Where the SAME key already lives on a Mac that has run the SwiftUI client.
///
/// ── WHY THIS IS NOT A DUPLICATE OF THE CONSTANTS ABOVE ──────────────────────────────────────
///
/// The two clients are one product and one install. The macOS client mints its per-install key
/// under its own bundle identifier and the account name `kek.v1`, and it has been doing so since
/// before this shell owned a keystore at all — so on a Mac where that client has ever run, the key
/// that opens the stored mailbox password is at THOSE coordinates and nowhere else.
///
/// A build that only ever looked at `ohmail` / `install-key` would find nothing, mint a fresh key,
/// hand it to the engine, and the engine would report the stored password as unreadable: a
/// password somebody typed months ago, gone, with nothing on screen able to say why. So the miss
/// is a reason to look one place further before minting, and that is the whole of this addition.
///
/// **The item is copied and never moved**, and that stays right even though the macOS client is
/// retired. The handover replaces that app rather than uninstalling it, and it can be interrupted:
/// a user who declines the update, or whose install never checks again, still has a working client
/// whose stored password only that key opens. Moving the item would break it for them to save a
/// syscall here. Two readers of one key is also exactly the arrangement the design already has —
/// one key per install, not one per artifact — so the copy is the state this converges on rather
/// than a temporary one.
#[cfg(target_os = "macos")]
pub const LEGACY_KEYSTORE_SERVICE: &str = "io.ohmail.desktop";
#[cfg(target_os = "macos")]
pub const LEGACY_KEYSTORE_ENTRY: &str = "kek.v1";

/// A 32-byte AES-256 key, lower-case hex. The engine validates the same shape and refuses anything
/// else, so getting this wrong is a startup failure rather than a mailbox that will not open later.
fn is_key(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

/// What one look in the operating system's keystore found.
///
/// Four answers and not two, because "there is no key here" and "there is something here I cannot
/// read" have opposite consequences: the first is a first run, the second is somebody's sealed
/// password. Collapsing them is how a migration mints over a credential it should have adopted.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Stored {
    /// A value of the right shape. Usable as-is.
    Key(String),
    /// There is an item at those coordinates and it is not a key this app wrote.
    Foreign,
    /// Nothing at those coordinates. The keystore itself answered.
    Empty,
    /// The keystore would not answer.
    Refused(String),
    /// The keystore could not be OPENED: no session bus, or no Secret Service on it. There is no
    /// store to hold a key, so the file is the only place left and the launch goes on there.
    Unavailable(String),
    /// A Secret Service that is locked, or whose unlock prompt nobody answered. The key that opens
    /// the stored password may be behind it, so this never mints a second one into the file.
    Locked(String),
}

/// Which store served this launch's key, named in the engine log's `key source` line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KeySource {
    /// `OHMAIL_KEK`, set by whoever launched the app.
    Env,
    /// [`KEYSTORE_FILE`] beside the app's data.
    File,
    /// The operating system's keystore, [`PLATFORM_STORE`].
    Platform,
}

impl fmt::Display for KeySource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeySource::Env => f.write_str("env"),
            KeySource::File => f.write_str("file"),
            KeySource::Platform => write!(f, "platform:{PLATFORM_STORE}"),
        }
    }
}

/// A key and the store that served it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Resolved {
    key: String,
    from: KeySource,
}

/// The name the launch line gives this platform's keystore.
#[cfg(target_os = "macos")]
const PLATFORM_STORE: &str = "keychain";
#[cfg(target_os = "windows")]
const PLATFORM_STORE: &str = "credential-manager";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const PLATFORM_STORE: &str = "secret-service";

/// Every way this function is allowed to touch a keystore, and nothing else.
///
/// A struct rather than six positional closures because the ORDER below is the whole of the
/// correctness, and a call site that reads `own:` / `older:` / `file:` states which place is being
/// described. The `Default` is "every keystore is empty and nothing may be minted", so a test names
/// only the steps it is about and any step it forgot is inert rather than quietly plausible.
struct Keystores<'a> {
    /// This app's own file beside its data. See [`KEYSTORE_FILE`].
    file: &'a dyn Fn() -> Stored,
    /// This app's item in the operating system's keystore.
    own: &'a dyn Fn() -> Stored,
    /// Where an earlier version of this app kept the same key.
    older: &'a dyn Fn() -> Stored,
    /// Put a key in the operating system's keystore, proving it reads back.
    write_keystore: &'a dyn Fn(&str) -> Result<(), String>,
    /// Put a key in the file, proving it reads back. `Err` on platforms that have no such file.
    write_file: &'a dyn Fn(&str) -> Result<(), String>,
    /// Fresh random bytes. Stores nothing — the two writers above are the only writers.
    mint: &'a dyn Fn() -> Result<String, String>,
}

impl Default for Keystores<'_> {
    fn default() -> Self {
        Keystores {
            file: &|| Stored::Empty,
            own: &|| Stored::Empty,
            older: &|| Stored::Empty,
            write_keystore: &|_| Ok(()),
            write_file: &|_| Ok(()),
            mint: &|| Err("nothing may be minted here".to_string()),
        }
    }
}

/// Decide which key this launch uses, given only the ability to look, to copy and to mint.
///
/// Split out from [`install_key`] so the ORDER can be tested without a keychain: the order is the
/// whole of the correctness here, and on a developer's machine the real keystore holds their real
/// key, so a test that drove it would either be testing their install or destroying it.
///
/// ── THE ORDER, AND WHY EACH STEP IS WHERE IT IS ─────────────────────────────────────────────
///
///  1. **The file, first, and authoritative once it exists.** See [`KEYSTORE_FILE`] for why there
///     is a file at all. It is read BEFORE the operating system's keystore, and that order is not
///     a preference — it is the only order that cannot orphan a password. The file is written when
///     the keystore holds no key or would not give one up; if a later launch consulted the keystore
///     first and that keystore had meanwhile started answering again, it would hand back the key
///     from BEFORE the fallback, and the password sealed under the file's key would not open. One
///     of the two has to win every time, and it has to be the one that is always readable.
///  2. **This app's own keystore item.** A key here is the answer — and it is mirrored into the
///     file on the way out, so that the NEXT launch is promptless even if this app's signature has
///     changed in between. Mirroring while the key is still readable is what makes the fallback
///     cost nothing: the alternative is to write the file only once the keystore has already
///     refused, by which time the key that opens the stored password is exactly what is missing.
///  3. **A present-but-wrong item refuses, and does not fall through.** Overwriting it would mint a
///     key that cannot open the credential the previous one sealed, turning a recoverable state
///     ("re-enter your password") into a silent one. So does looking at the older item instead:
///     whatever is in this one, something wrote it.
///  4. **A keystore that will not give up this app's own key falls back to the file.** It does not
///     stop the launch. The keystore has answered "no" about THIS app's coordinates, so the older
///     item below is unreadable for the same reason and a key minted back into the keystore would
///     be unreadable on the next launch for the same reason again — that is the loop this branch
///     exists to break. A fresh key goes in the file, where nothing about this app's signature can
///     make it unreadable, and the launch continues so the person can type their password once and
///     have it stick. The file write is REQUIRED here: without it there is nowhere left, and
///     pretending otherwise is what makes a password vanish between restarts. A keystore that
///     cannot be OPENED (no session bus, no Secret Service) takes the same arm: there is no store.
///     A LOCKED one does not — the key that opens the stored password may be behind the lock, so
///     the launch stops and says "locked" rather than minting a second key into the file.
///  5. **The older item, before minting.** See [`LEGACY_KEYSTORE_SERVICE`]. Copied into this app's
///     coordinates, never moved, and a copy that fails is logged rather than fatal — the key was
///     read, it opens the credential, and refusing the launch over a bookkeeping failure would cost
///     the user a working mailbox to save a syscall on the next launch.
///  6. **A refusal from the older item stops the launch.** This is the one branch where minting
///     would be actively harmful: step 2 has already proved the keystore ANSWERS about this app's
///     own coordinates, so an error HERE means there is an item that this binary was not allowed to
///     read. Minting over that silently orphans a sealed password; saying so lets somebody grant
///     the access or delete the item on purpose.
///  7. **Only then, a fresh key.**
fn resolve_install_key(k: &Keystores) -> Result<Resolved, String> {
    if let Stored::Key(key) = (k.file)() {
        return Ok(Resolved { key, from: KeySource::File });
    }

    let fallback = match (k.own)() {
        Stored::Key(key) => {
            // Best-effort, and deliberately not fatal: the key is in hand and this launch works
            // either way. What the mirror buys is the launch AFTER the next update.
            if let Err(reason) = (k.write_file)(&key) {
                log_line(format_args!(
                    "this install's key could not be mirrored to {KEYSTORE_FILE} ({reason}) — the app \
                     works, but a future update may have to ask for your mailbox password again"
                ));
            }
            return Ok(Resolved { key, from: KeySource::Platform });
        }
        Stored::Foreign => {
            return Err(format!(
                "the {KEYSTORE_SERVICE} key in this computer's keystore is not a key this app wrote. \
                 Remove the {KEYSTORE_SERVICE} / {KEYSTORE_ENTRY} item and open ohmail again — you will \
                 be asked for your mailbox password once more, and no mail is affected"
            ))
        }
        Stored::Locked(err) => return Err(locked_sentence(&err)),
        Stored::Unavailable(err) => {
            Some(format!("this computer's keystore could not be opened ({err})"))
        }
        Stored::Refused(err) => {
            Some(format!("this computer's keystore would not give up this app's key ({err})"))
        }
        Stored::Empty => None,
    };

    if let Some(why) = fallback {
        let key = (k.mint)()?;
        (k.write_file)(&key).map_err(|file| {
            format!("{why}, and a key file could not be written beside this app's data either ({file})")
        })?;
        log_line(format_args!(
            "{why}, so this install's key is now kept in {KEYSTORE_FILE} beside its data instead. If you \
             are asked for your mailbox password once more, that is why — it will be remembered from then on"
        ));
        return Ok(Resolved { key, from: KeySource::File });
    }

    match (k.older)() {
        Stored::Key(key) => {
            if let Err(reason) = (k.write_keystore)(&key) {
                // Not fatal. The key is in hand and it opens what it opened before; the copy is an
                // optimisation for later launches, and a launch that works is worth more than one.
                log_line(format_args!(
                    "this install's key was read from where an earlier version of ohmail kept it, and \
                     could not be copied to {KEYSTORE_SERVICE} / {KEYSTORE_ENTRY} ({reason})"
                ));
            } else {
                log_line(format_args!(
                    "adopted this install's existing key — copied to {KEYSTORE_SERVICE} / {KEYSTORE_ENTRY}, \
                     and the original was left where it is"
                ));
            }
            // Mirrored for the same reason as step 2, and just as non-fatally.
            let _ = (k.write_file)(&key);
            Ok(Resolved { key, from: KeySource::Platform })
        }
        Stored::Refused(err) | Stored::Locked(err) | Stored::Unavailable(err) => Err(format!(
            "this computer's keystore has a key from an earlier version of ohmail and would not give it \
             up ({err}). Allow ohmail access to it when asked and open the app again — minting a new key \
             instead would leave your stored mailbox password unreadable"
        )),
        Stored::Foreign | Stored::Empty => {
            let key = (k.mint)()?;
            // The keystore ANSWERED about this app's own coordinates at step 2, so it is working
            // and a key it accepts is the right place for a first run. The write must prove itself:
            // a mint that is not stored is a password that vanishes at the next restart.
            (k.write_keystore)(&key)?;
            let _ = (k.write_file)(&key);
            Ok(Resolved { key, from: KeySource::Platform })
        }
    }
}

/// What a locked keyring is told, by name. Never a fall-through: see step 4 above.
fn locked_sentence(err: &str) -> String {
    format!(
        "this computer's keyring is locked ({err}). Unlock it, or answer its prompt, and open ohmail \
         again — the key this install keeps there is what opens your stored mailbox password"
    )
}

/// On Linux a LOOKUP answers `NoStorageAccess` only for a locked collection or an unlock prompt
/// nobody answered (the Secret Service's `Locked` / `Prompt`). macOS keeps its refusal fallback:
/// there a refusal is a changed signature, which the file exists to survive.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_locked(err: &keyring::Error) -> bool {
    matches!(err, keyring::Error::NoStorageAccess(_))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn is_locked(_: &keyring::Error) -> bool {
    false
}

/// Why `Entry::new` failed. keyring 4 answers `NoDefaultStore` and keeps the platform's own reason
/// (on Linux: no Secret Service provider or session bus) in `store_status`.
fn unopened(err: &keyring::Error) -> String {
    match (err, keyring::Entry::store_status()) {
        (keyring::Error::NoDefaultStore, Err(why)) => why.to_string(),
        _ => err.to_string(),
    }
}

/// One look at one keystore item.
fn look_up(entry: &keyring::Entry) -> Stored {
    match entry.get_password() {
        Ok(existing) if is_key(&existing) => Stored::Key(existing),
        Ok(_) => Stored::Foreign,
        Err(keyring::Error::NoEntry) => Stored::Empty,
        Err(err) if is_locked(&err) => Stored::Locked(err.to_string()),
        // Translated HERE, at the edge, so every message built from a refusal downstream — the log
        // line, the fallback's composed error, the `NoKey` sentence on screen — says the same true
        // thing without each of them having to know about macOS errno statuses.
        Err(err) => Stored::Refused(plainly(&err.to_string())),
    }
}

/// Where the previous generation of this app kept the same key, on the one platform that has one.
///
/// `Empty` everywhere else, which is the honest answer: there is nothing to migrate FROM on a
/// machine where no earlier version ever stored anything.
#[cfg(target_os = "macos")]
fn look_up_older_store() -> Stored {
    match keyring::Entry::new(LEGACY_KEYSTORE_SERVICE, LEGACY_KEYSTORE_ENTRY) {
        Ok(entry) => look_up(&entry),
        Err(err) => Stored::Refused(err.to_string()),
    }
}

#[cfg(not(target_os = "macos"))]
fn look_up_older_store() -> Stored {
    Stored::Empty
}

fn look_up_older() -> Stored {
    older_key(crate::variant::PREVIEW, look_up_older_store)
}

/// The earlier version's key, which a preview never asks for: that key belongs to the released
/// install beside it, and adopting it would copy that install's key under the preview's name.
fn older_key(preview: bool, store: impl FnOnce() -> Stored) -> Stored {
    if preview {
        Stored::Empty
    } else {
        store()
    }
}

/// Write a key and prove it can be read back.
///
/// READ IT BACK BEFORE IT IS USED. A `set` that reports success and a `get` that returns nothing is
/// a real keystore failure mode, and finding it now costs one syscall — finding it on the next
/// launch costs the password the user is about to type. Used by both writers below, so the
/// adopted key gets the same guarantee the minted one always had.
fn store_and_read_back(entry: &keyring::Entry, key: &str) -> Result<(), String> {
    entry
        .set_password(key)
        .map_err(|err| format!("this computer's keystore would not store a key ({err})"))?;
    match entry.get_password() {
        Ok(stored) if stored == key => Ok(()),
        _ => Err(
            "this computer's keystore accepted a key and did not give it back, so a password stored \
             now could not be read after a restart"
                .to_string(),
        ),
    }
}

/// Ask the keychain without letting it ask the user anything.
///
/// ── WHY A LOOKUP MUST NOT BE ALLOWED TO PUT A WINDOW ON SCREEN ──────────────────────────────
///
/// When macOS will not let this binary read an item — see [`KEYSTORE_FILE`] for why a rebuild is
/// enough to cause that — its FIRST move is not to return an error. It is to put up a dialog asking
/// for the login password, and to block the calling thread until somebody answers.
///
/// The key is resolved while the shell is working out what to start, so that block is the app
/// hanging on launch with no window of its own up yet: measured at over ten minutes, ended only by
/// killing the process. With interaction turned off the same call returns `errSecAuthFailed`
/// immediately and the fallback below has something to work with.
///
/// It is turned back on when this guard drops, including on the early returns out of
/// [`resolve_install_key`] — the setting is process-wide, and leaving it off would silently change
/// how every later keychain call behaves.
///
/// **What this costs:** a keychain that is merely LOCKED can no longer ask the user to unlock it,
/// and is treated as a refusal. That is survivable here and nowhere near as bad as the hang,
/// because a launch that ever succeeded has already mirrored the key into the file — so a locked
/// keychain is only reached by an install that has never once got this far, which is exactly the
/// case where there is nothing yet to orphan.
#[cfg(target_os = "macos")]
struct NoKeychainPrompts(u8);

#[cfg(target_os = "macos")]
mod security_ffi {
    // Two symbols from a framework this process already links — `security-framework` is in the
    // dependency graph under the keyring crate — so this adds no third-party code to audit.
    #[link(name = "Security", kind = "framework")]
    extern "C" {
        pub fn SecKeychainGetUserInteractionAllowed(state: *mut u8) -> i32;
        pub fn SecKeychainSetUserInteractionAllowed(state: u8) -> i32;
    }
}

#[cfg(target_os = "macos")]
impl NoKeychainPrompts {
    fn hold() -> Self {
        let mut was: u8 = 1;
        // A failure to READ the setting is not a reason to skip turning it off: the hang is the
        // thing being prevented, and restoring "allowed" is the safe assumption either way.
        unsafe {
            security_ffi::SecKeychainGetUserInteractionAllowed(&mut was);
            security_ffi::SecKeychainSetUserInteractionAllowed(0);
        }
        NoKeychainPrompts(was)
    }
}

#[cfg(target_os = "macos")]
impl Drop for NoKeychainPrompts {
    fn drop(&mut self) {
        unsafe {
            security_ffi::SecKeychainSetUserInteractionAllowed(self.0);
        }
    }
}

/// Nothing to suppress: no other platform's keystore blocks a lookup on a dialog.
#[cfg(not(target_os = "macos"))]
struct NoKeychainPrompts;

#[cfg(not(target_os = "macos"))]
impl NoKeychainPrompts {
    fn hold() -> Self {
        NoKeychainPrompts
    }
}

/// Say what a keystore error MEANS, where the platform's own words are actively misleading.
///
/// macOS reports a refused keychain item through an errno-shaped `OSStatus` — `errSecErrnoBase`
/// (100000) plus a POSIX errno — and the errno it picks up for a denied read is 28, `ENOSPC`. So a
/// keychain that will not hand over an item surfaces, through the keyring crate, as
/// `Platform failure: UNIX[No space left on device]` on a machine with hundreds of gigabytes free.
/// `SecCopyErrorMessageString(100028)` is exactly that string, and a write to the same keychain in
/// the same second succeeds — the disk is not the problem and never was.
///
/// Printed unedited it sends people to delete files, which cannot help, and hides the one fact that
/// would: an app whose signature changed can no longer read what its previous signature wrote.
fn plainly(err: &str) -> String {
    if err.contains("No space left on device") {
        return format!(
            "{err} — which is how macOS reports a keychain item it will not hand over, and does not \
             mean the disk is full"
        );
    }
    err.to_string()
}

/// Where this install's key is kept when the operating system's keystore will not keep it.
///
/// ── WHY A FILE EXISTS AT ALL, WHEN THERE IS A PERFECTLY GOOD KEYCHAIN ───────────────────────
///
/// Because on macOS the keychain cannot do this job for these builds, and that is a property of
/// how they are signed rather than a bug to be fixed here.
///
/// macOS records, against every keychain item, which code may read it. For an application signed
/// with a Team ID it records `teamid:…`, which is stable for the life of the product. For an
/// AD-HOC signed application there is no team to record, so it records `cdhash:…` — the hash of
/// that exact binary. Every rebuild produces a different binary and therefore a different cdhash,
/// so **each new version of an ad-hoc signed app is, to the keychain, a different application** and
/// is refused the item the previous one wrote. It is refused through the errno-shaped status
/// [`plainly`] exists to translate.
///
/// The failure that produced this file: after an update the app could not read its own key, and
/// [`resolve_install_key`] correctly refused to mint over an item it could not read — so the engine
/// never started, so nothing could seal a password, so re-entering the password did not stick, and
/// the next restart failed identically. A loop with no way out from inside the app.
///
/// ── WHAT IT COSTS, STATED PLAINLY ────────────────────────────────────────────────────────────
///
/// The key sits in a file next to the data it protects, readable by this user, where the keychain
/// would have kept it behind the login password. That is a real reduction and it is not disguised
/// here. Three things bound it: the file is `0600`; it holds only the key that seals the stored
/// mailbox password, which is re-derived by typing that password again; and it sits beside a local
/// mirror that is an ordinary unencrypted database, so anything that can read this file can already
/// read the mail. The mailbox on the user's own server remains the master.
///
/// The keystore is still asked on a first launch and still written on every path that mints where
/// it opens; from then on this file answers first, because a key read from the keystore is
/// mirrored here (step 2 of [`resolve_install_key`]). On a Linux session with no Secret Service it
/// is the only store from the first launch.
pub const KEYSTORE_FILE: &str = "install-key";

/// One look at the file. `Empty` when there is no file, or no directory to hold one.
fn look_up_file(app_data: Option<&Path>) -> Stored {
    let Some(path) = app_data.map(|d| d.join(KEYSTORE_FILE)) else {
        return Stored::Empty;
    };
    match fs::read_to_string(&path) {
        Ok(text) => {
            let text = text.trim();
            if is_key(text) {
                Stored::Key(text.to_string())
            } else {
                // Not `Refused`: a file of the wrong shape is not somebody's sealed key and must
                // not stop a launch. The keystore below is asked, and a good key overwrites this.
                Stored::Foreign
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Stored::Empty,
        Err(err) => Stored::Refused(err.to_string()),
    }
}

/// Write the key to the file, at `0600`, and prove it can be read back.
///
/// Created with the mode already set rather than written and then `chmod`ed — a key that is briefly
/// world-readable is a key that leaked, and the window is exactly as long as somebody's backup
/// daemon needs. The same readback discipline as [`store_and_read_back`], for the same reason: a
/// write that reports success and reads back empty costs the password the user is about to type.
fn write_key_file(app_data: Option<&Path>, key: &str) -> Result<(), String> {
    let Some(dir) = app_data else {
        return Err("this app has no data directory to keep a key in".to_string());
    };
    fs::create_dir_all(dir)
        .map_err(|err| format!("the folder for this app's data could not be made ({err})"))?;
    let path = dir.join(KEYSTORE_FILE);

    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&path)
        .map_err(|err| format!("a key file could not be made beside this app's data ({err})"))?;
    file.write_all(key.as_bytes())
        .map_err(|err| format!("this app's key file could not be written ({err})"))?;
    file.sync_all()
        .map_err(|err| format!("this app's key file could not be flushed to disk ({err})"))?;
    drop(file);

    // An existing file keeps the mode it was created with, so a file from an earlier run — or one
    // restored by a backup tool that widened it — is tightened here rather than trusted.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600))
            .map_err(|err| format!("this app's key file could not be made private ({err})"))?;
    }

    match look_up_file(app_data) {
        Stored::Key(stored) if stored == key => Ok(()),
        _ => Err(
            "this app's key file was written and did not read back, so a password stored now could \
             not be read after a restart"
                .to_string(),
        ),
    }
}

/// Read this install's key — from the file, this app's keystore item, the one an earlier version
/// stored, or minted on first run, in that order and for the reasons on [`resolve_install_key`].
///
/// Compiled only under the `local-engine` feature, like everything else in this file — the preview
/// stores nothing and therefore needs nowhere to store it.
fn install_key(app_data: Option<&Path>) -> Result<Resolved, String> {
    // Held across every lookup and every write below, and released when this function returns.
    let _quiet = NoKeychainPrompts::hold();

    let entry = keyring::Entry::new(KEYSTORE_SERVICE, KEYSTORE_ENTRY).map_err(|err| unopened(&err));
    install_key_in(app_data, entry.as_ref().map_err(String::as_str))
}

/// [`install_key`] past the one call that can fail before any store is asked. A keystore that
/// cannot be opened is a state the resolver decides about, never an early return: on a Linux
/// session with no Secret Service that is every launch, and the key file is the answer.
fn install_key_in(app_data: Option<&Path>, entry: Result<&keyring::Entry, &str>) -> Result<Resolved, String> {
    resolve_install_key(&Keystores {
        file: &|| look_up_file(app_data),
        own: &|| match entry {
            Ok(entry) => look_up(entry),
            Err(why) => Stored::Unavailable(why.to_string()),
        },
        older: &look_up_older,
        write_keystore: &|key| match entry {
            Ok(entry) => store_and_read_back(entry, key),
            Err(why) => Err(format!("this computer's keystore could not be opened ({why})")),
        },
        write_file: &|key| write_key_file(app_data, key),
        mint: &|| {
            let mut bytes = [0u8; 32];
            getrandom::fill(&mut bytes)
                .map_err(|err| format!("this computer would not supply random bytes for a new key ({err})"))?;
            Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
        },
    })
}

// ── What the window may ask ──────────────────────────────────────────────────────────────────
//
// Nine commands, and they are the only thing the webview can call. `engine_status` is what a surface
// renders; `engine_request` is the bridge the client engine's `fetch` goes down; `engine_configure`
// and `engine_logout` are the two that change which door this install came in by. `notify` and
// `set_badge` are the two pieces of native chrome the WINDOW drives rather than the shell: what
// counts as unread is a question about mail, which the client answers and this process has no
// opinion on.
//
// They live in this file for the reason everything else that reaches the webview does: "the
// capability is all in one module, and that module is not compiled into the published build" is a
// statement worth keeping true of a file list rather than of a set of `#[cfg]`s spread about.
//
// THE SESSION TOKEN IS NOT AMONG THEM. `engine_status` does not carry it and `engine_request` adds
// it on this side, so the page holds no credential — which is also what lets the unmodified client
// run here: it authenticates with nothing because it needs to.
//
// AND NEITHER IS ANY OTHER SECRET. `engine_configure` takes settings and refuses a payload carrying
// a password, a token or anything else secret-shaped (`config::parse`). The mailbox password and
// the hosted sign-in travel over `engine_request`, addressed to the engine, and are sealed there —
// so no credential is ever an argument to a shell command, held in this process's memory, or
// written to this process's file.

/// What the shell knows about the engine, as the webview sees it.
///
/// A tagged object rather than a string, because the surface renders different things for different
/// states and matching on prose is how a translated string becomes load-bearing.
#[cfg(feature = "local-engine")]
fn status_json(engine: &Engine) -> serde_json::Value {
    let (state, ready, boot_phase, boot_progress) = {
        let s = engine.inner.shared.lock().expect("engine state");
        (s.state.clone(), s.ready.clone(), s.boot_phase.clone(), s.boot_progress)
    };
    let mut out = match &state {
        EngineState::Absent { looked_for } => {
            serde_json::json!({ "state": "absent", "lookedFor": looked_for })
        }
        EngineState::NotConfigured { missing, door } => {
            serde_json::json!({ "state": "not_configured", "missing": missing, "door": door })
        }
        EngineState::NoKey { reason } => serde_json::json!({ "state": "no_key", "reason": reason }),
        EngineState::Starting { attempt } => {
            serde_json::json!({ "state": "starting", "attempt": attempt, "of": MAX_STARTS })
        }
        EngineState::Serving { mailbox_id } => {
            serde_json::json!({ "state": "serving", "mailboxId": mailbox_id })
        }
        EngineState::Restarting { attempt, delay, .. } => serde_json::json!({
            "state": "restarting", "attempt": attempt, "of": MAX_STARTS, "delayMs": delay.as_millis() as u64,
        }),
        EngineState::Stopped => serde_json::json!({ "state": "stopped" }),
        EngineState::Failed { reason, .. } => serde_json::json!({ "state": "failed", "reason": reason }),
    };
    // Only on the two states that ARE a wait. A phase belongs to the boot that produced it, and
    // `Shared.boot_phase` is cleared on `ready` and on every new run — this guard is the same rule
    // said at the reader, so a state this shell decided on its own can never carry stale narration.
    if matches!(state, EngineState::Starting { .. } | EngineState::Restarting { .. }) {
        if let (Some(phase), Some(object)) = (boot_phase, out.as_object_mut()) {
            object.insert("bootPhase".into(), phase.into());
            // Inside the phase's own guard, because the count is half of one sentence: a window
            // that read "3 of 12" without the phase it belongs to would caption the wrong wait.
            if let Some((applied, pending)) = boot_progress {
                object.insert("bootApplied".into(), applied.into());
                object.insert("bootPending".into(), pending.into());
            }
        }
    }
    if let (Some(ready), Some(object)) = (ready, out.as_object_mut()) {
        object.insert("accountId".into(), ready.account_id.clone().into());
        object.insert("userId".into(), ready.user_id.clone().into());
        object.insert("mailboxId".into(), ready.mailbox_id.clone().into());
        object.insert("credentialState".into(), ready.credential_state.as_str().into());
        // `baseUrl` and NOT `sessionToken`. The first is a public fact about where to address a
        // request; the second is the credential this shell exists to keep off the page.
        object.insert("baseUrl".into(), ready.base_url.clone().into());
    }
    out
}

#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_status<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    alerts: tauri::State<'_, Arc<crate::alerts::Alerts>>,
    outbox: tauri::State<'_, Arc<crate::window_outbox_locks::WindowOutboxLocks>>,
) -> serde_json::Value {
    let bound = crate::secondary_window::session(window.label());
    let expired = || serde_json::json!({"state": "stopped", "mode": null, "windowSessionEnded": true});
    let engine = bound.and_then(|session| shell.calendar_engine(session));
    if bound.is_some() && engine.is_none() {
        return expired();
    }
    let document = alerts.document();
    let mut status = shell.status();
    if let Some(document) = outbox.document(window.label()) {
        status["outboxDocument"] = document.into();
    }
    if let crate::alerts::Live::Mailbox(scope, session) = shell.live_mailbox() {
        if status["mailboxId"].as_str() == Some(&scope) {
            status["noticeDocument"] = document.into();
            status["noticeSession"] = session.into();
        }
    }
    if let (Some(session), Some(engine)) = (bound, engine) {
        if shell.calendar_engine(session).is_none_or(|current| !Arc::ptr_eq(&current, &engine)) {
            return expired();
        }
    }
    status
}

/// Choose a door, or change the one already chosen.
///
/// Takes settings and no secret — see the section header. The engine is restarted behind it, so
/// this returns the status AFTER the change: a caller that immediately re-read `engine_status`
/// would race the swap and could see the engine it was replacing.
///
/// A door change AWAY from the local organizer stands host mode down FIRST: the new door has no
/// host listener, and a tailnet registration outliving the listener it pointed at would proxy
/// whatever binds that loopback port next. The check is on the door being CHOSEN — a local-door
/// reconfigure keeps an armed host mode, whose variables `Shell::planned` carries into the
/// replacement engine.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_configure<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    host: tauri::State<'_, Arc<crate::host::HostRuntime<R>>>,
    config: serde_json::Value,
    provisional: Option<bool>,
) -> Result<serde_json::Value, String> {
    // The exact `true` and nothing truthy: a provisional switch is one a pairing asked for.
    let provisional = provisional == Some(true);
    let asked = config::parse(&config)?;
    // A preview signs in to a preview server only, refused here before a door is staged or written.
    if crate::variant::PREVIEW {
        if let Some(why) = config::preview_door_refusal(&asked) {
            return Err(why);
        }
    }
    if asked.mode() == Mode::Local {
        return shell.switch_door_with(&config, provisional, None);
    }
    // TAKEN BEFORE THE STAND-DOWN, which writes `host.json` off: a provisional switch keeps it in
    // its record, written before the stand-down, and a refused pairing restores host mode from it.
    let kept = if provisional { crate::host::snapshot_for_switch(&app, host.inner()) } else { None };
    shell.switch_away_with(&config, provisional, kept, || {
        crate::host::stand_down_on_shell_transition(
            &app,
            host.inner(),
            "the install is switching to a door with no host listener",
        );
    })
}

/// THE ORDER OF A SWITCH AWAY FROM THE LOCAL DOOR, as one function so it can be driven: the
/// record, then the stand-down, then the switch. A kill after the stand-down finds a record that
/// puts back `host.json` and start-at-login; the reverse order left neither and no record.
pub(crate) fn switch_in_order<T>(
    stage: impl FnOnce() -> Result<Option<config::DoorSwitch>, String>,
    stand_down: impl FnOnce(),
    switch: impl FnOnce(Option<config::DoorSwitch>) -> Result<T, String>,
) -> Result<T, String> {
    let staged = stage()?;
    stand_down();
    switch(staged)
}

/// The other computer accepted the pairing: keep its door, retire the one it replaced. Takes
/// nothing — the shell's own record says what was replaced. See [`Shell::commit_switch`].
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_switch_commit(shell: tauri::State<'_, Arc<Shell>>) -> Result<serde_json::Value, String> {
    shell.commit_switch()
}

/// The pairing did not finish: put back the door it replaced, and host mode as the switch found
/// it — `host.json` from the record, then start-at-login and the tailnet route re-armed from that
/// file. Changes nothing when no switch is provisional. `leftAt` is the paired computer the window
/// says did not take this install's session back; it is shown, never acted on.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_switch_restore<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    host: tauri::State<'_, Arc<crate::host::HostRuntime<R>>>,
    left_at: Option<String>,
) -> Result<serde_json::Value, String> {
    let (status, undone) = shell.restore_switch_undone(left_at)?;
    match undone.host {
        Some(snapshot) => {
            crate::host::rearm_after_restore(&app, host.inner(), &snapshot);
            Ok(shell.status())
        }
        None => Ok(status),
    }
}

/// THE CANDIDATE DOOR, composed and never written: the origin and the pin from the link, and no
/// address, because which mailbox this install would read is the host's answer at the redeem. The
/// window says "this link has no pin" with an empty string, which asks for the certificate alone;
/// `required_vars_for` decides whether the address may do with that.
pub(crate) fn candidate_door(origin: &str, pin: &str) -> Config {
    let host_pin = Some(pin.trim()).filter(|p| !p.is_empty()).map(str::to_string);
    Config::Cloud(config::CloudDoor {
        cloud_url: origin.to_string(),
        address: None,
        flavor: Some(config::DESKTOP_HOST_FLAVOR.to_string()),
        certificate_only: host_pin.is_none(),
        host_pin,
        identity_pending: false,
    })
}

/// The candidate's `/cloud/probe` body. The PIN is not a secret — a hash of a public key, printed on
/// the other machine's screen — and goes in the body, never a log line. The TOKEN is not here: it is
/// spent once, at the redeem. Its HASH may be, computed by the window, so the other computer can say
/// the link is already used before anything is set up; a value not shaped like one is dropped.
pub(crate) fn candidate_probe_body(origin: &str, pin: &str, token_hash: Option<&str>) -> serde_json::Value {
    let mut body = serde_json::json!({
        "origin": origin,
        "flavor": config::DESKTOP_HOST_FLAVOR,
        "hostPin": pin,
    });
    let shaped = token_hash.filter(|h| {
        h.len() == 43 && h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    });
    if let (Some(hash), Some(object)) = (shaped, body.as_object_mut()) {
        object.insert("tokenHash".into(), hash.into());
    }
    body
}

/// Ask the engine about a computer this install might pair with, from an install that has none.
///
/// The window holds the walk's CLOCK — it was started before the link was parsed and it bounds the
/// redeem too — so what crosses here is what is left of it, and the answer carries back what
/// remains. A budget composed per segment is no budget; see [`out_of_time`].
///
/// The pin is not a secret and the token is not here: see [`Shell::probe_candidate`].
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
async fn host_candidate_probe(
    shell: tauri::State<'_, Arc<Shell>>,
    origin: String,
    pin: String,
    token_hash: Option<String>,
    budget_ms: u64,
) -> Result<serde_json::Value, String> {
    let shell = Arc::clone(&shell);
    blocking_engine_call(move || {
        shell.probe_candidate(&origin, &pin, token_hash.as_deref(), Duration::from_millis(budget_ms))
    }).await?
}

/// Forget the account on this install: clear the sealed credential, stop the engine, forget the
/// door. The mirror and this install's key stay. See [`Shell::logout_matching`].
///
/// ── THE SIGN-OUT GOES FIRST, AND THE STAND-DOWN FOLLOWS THE ENGINE ─────────────────────────
///
/// Host mode used to stand down BEFORE the sign-out, on `engine_configure`'s reasoning: a
/// sign-out stops the engine and its host listener, and the tailnet registration must not
/// outlive them. That was right while `logout` could not fail. It can now — a local-door engine
/// that REFUSES to clear the stored credential returns `Err` and changes nothing — and with the
/// old order a refusal had already withdrawn the route, unregistered start-at-login, written
/// `enabled: false` and taken the tray down. The caller was correctly told the sign-out failed
/// while every paired phone lost the host and an always-on setting was silently turned off:
/// "changes nothing" was true of the shell and false of the app.
///
/// So the credential clear runs first. It refuses BEFORE the engine is stopped or any file is
/// removed (see [`Shell::logout_matching`]), so a refusal leaves the install exactly as it was, host mode
/// included — and ONLY that refusal skips the stand-down, which is what [`LOGOUT_UNCHANGED`]
/// marks. Every other outcome, success or a failure after the engine stopped, stands host mode
/// down: the listener is gone either way, and a registration outliving it proxies whatever binds
/// that port next. The window this trades for is the reverse one and it is far smaller: between
/// the engine stopping and the stand-down, in-process and without an await, the registration
/// points at a listener that has just gone — the best-effort case
/// `stand_down_on_shell_transition` is already documented to accept.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
async fn engine_logout<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    host: tauri::State<'_, Arc<crate::host::HostRuntime<R>>>,
    expected_local_door: Option<u32>,
) -> Result<serde_json::Value, String> {
    let pressed = shell.paths.config();
    let shell = Arc::clone(&shell);
    let host = Arc::clone(&host);
    blocking_engine_call(move || {
        let outcome = shell.logout_matching(pressed, expected_local_door);
        finish_logout(app, &host, outcome)
    }).await?
}

#[cfg(feature = "local-engine")]
fn finish_logout<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: &Arc<crate::host::HostRuntime<R>>,
    outcome: Result<serde_json::Value, String>,
) -> Result<serde_json::Value, String> {
    // ── THE STAND-DOWN FOLLOWS THE ENGINE, NOT THE SUCCESS ──────────────────────────────────
    //
    // Only a PRE-STOP refusal leaves the install untouched, and only that one may skip the
    // stand-down. Gating on `Ok` alone was a second split state waiting to happen: a sign-out
    // that cleared the credential, stopped the engine and then failed to remove `config.json`
    // returns `Err` with the host listener already gone — and host mode still armed, its tailnet
    // registration pointing at a loopback port nothing is holding. That is the hazard `host.rs`
    // names in its own words, reached from the other side.
    let unchanged = matches!(&outcome, Err(reason) if reason.starts_with(LOGOUT_UNCHANGED));
    if !unchanged {
        // THE BADGE GOES WITH THE ACCOUNT. It is the window's number while a mailbox is open, and
        // nothing of the account left may stay on the icon: the shell takes it off itself, so a
        // window that never ran its own sign-out path cannot leave it behind.
        if let Err(reason) = set_badge(app.clone(), 0) {
            log_line(format_args!("signing out could not take the badge off ({reason})"));
        }
        // AND SO DO THE CALENDAR'S ALERTS. Whatever was set to ring for the account left is dropped
        // here, not left to wait: the ringing thread would refuse it at its minute anyway, and this
        // makes the sign-out itself the moment it is gone.
        {
            use tauri::Manager;
            if let Some(alerts) = app.try_state::<Arc<crate::alerts::Alerts>>() {
                alerts.clear();
            }
        }
        crate::host::stand_down_on_shell_transition(
            &app,
            host,
            "signing out stops the engine the tailnet was served from",
        );
    }
    // The marker is machinery, not a sentence: it never reaches a person.
    outcome.map_err(|reason| reason.replace(LOGOUT_UNCHANGED, ""))
}

/// Remove a data-directory lock the PERSON has judged stale, and start the engine again.
///
/// The window may only press this, never aim it: no path, no argument, and the shell refuses it
/// outright unless the engine has already failed for good — [`Shell::unlock_retry`] carries the
/// reasoning. Answers the status AFTER the restart has begun, like `engine_configure`.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_unlock_retry(shell: tauri::State<'_, Arc<Shell>>) -> Result<serde_json::Value, String> {
    shell.unlock_retry()
}

/// Move a store the engine could not open aside, and start the engine again.
///
/// Pressed, never aimed, like [`engine_unlock_retry`]: no path, no argument, refused unless the
/// engine has already failed for good. [`Shell::start_over`] carries the reasoning.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_start_over(shell: tauri::State<'_, Arc<Shell>>) -> Result<serde_json::Value, String> {
    shell.start_over()
}

/// Start an engine the shell has given up on again, removing nothing: the failure card's "Try
/// again" for every class without a card of its own. [`Shell::retry`] carries the reasoning.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn engine_retry(shell: tauri::State<'_, Arc<Shell>>) -> Result<serde_json::Value, String> {
    shell.retry()
}

/// A lock file's bytes and when they were last written, read through ONE descriptor so the two
/// describe the same file.
#[derive(Debug, PartialEq, Eq)]
struct HeldLock {
    bytes: Vec<u8>,
    modified: Option<std::time::SystemTime>,
}

/// The lock as it is now, or `None` where there is no file.
fn read_lock(lock: &Path) -> io::Result<Option<HeldLock>> {
    let mut file = match File::open(lock) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    let modified = file.metadata().and_then(|meta| meta.modified()).ok();
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(HeldLock { bytes, modified }))
}

/// The pid a lock's record names: the sidecar's JSON record, or the bare pid older builds wrote.
/// `None` for a record that names none — empty, torn, or no shape the sidecar writes.
fn lock_pid(bytes: &[u8]) -> Option<u32> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    let pid = if text.starts_with('{') {
        serde_json::from_str::<serde_json::Value>(text).ok()?.get("pid")?.as_u64()?
    } else {
        text.parse::<u64>().ok()?
    };
    u32::try_from(pid).ok().filter(|&pid| pid > 0)
}

/// The start time a lock's record carries (`startTicks`, which the sidecar writes where `/proc`
/// answers), or `None`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn lock_start_ticks(bytes: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(bytes).ok()?.trim();
    serde_json::from_str::<serde_json::Value>(text).ok()?.get("startTicks")?.as_u64()
}

/// Remove the lock at `lock` unless the engine that wrote it may still run, and only while it is
/// still the file that was judged: a record a starting engine put back meanwhile is that engine's.
/// The witness decides first ([`witness`]); a record it never vouched for keeps the pid's rule.
/// `Ok` when nothing is left for the next start to trip on. `running` is [`process_is_running`]
/// outside the tests, which use it to change the file between the two reads.
fn remove_unheld_lock(lock: &Path, running: impl Fn(u32) -> bool, witness: &witness::Reading) -> Result<(), String> {
    let unreadable = |err: io::Error| format!("the lock could not be read ({err}); nothing was removed");
    let Some(judged) = read_lock(lock).map_err(unreadable)? else { return Ok(()) };
    let vouched = match witness {
        // An engine handed the witness still runs, whatever the record's pid reads as now.
        witness::Reading::Held => return Err(format!("{UNLOCK_HELD}{ITS_ENGINE_STILL_RUNS}")),
        witness::Reading::Free { served, .. } => {
            let hash = witness::record_hash(&judged.bytes);
            served.iter().find(|entry| entry.hash == hash)
        }
        witness::Reading::Unread => None,
    };
    match vouched {
        // Its writer served holding the witness, which is free: that engine has gone, whatever runs
        // under its pid today, unless that pid still names it.
        Some(served) => {
            if witness::still_that_engine(&judged.bytes, served) {
                return Err(format!("{UNLOCK_HELD}{ITS_ENGINE_STILL_RUNS}"));
            }
        }
        None => {
            if let Some(pid) = lock_pid(&judged.bytes) {
                if running(pid) {
                    return Err(format!(
                        "{UNLOCK_HELD}the lock belongs to process {pid}, which is still running, so it was \
                         kept and the engine was not restarted"
                    ));
                }
            }
        }
    }
    match read_lock(lock).map_err(unreadable)? {
        None => return Ok(()),
        Some(now) if now == judged => {}
        Some(_) => return Err("the lock changed while it was being checked; nothing was removed".to_string()),
    }
    match fs::remove_file(lock) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("the lock could not be removed ({err}); the engine was not restarted")),
    }
}

/// The refusal for a record whose engine still runs: its witness is held, or on Linux its pid
/// still names it.
const ITS_ENGINE_STILL_RUNS: &str = "the engine that holds this copy of your mail is still running, \
                                     so its lock was kept and the engine was not restarted";

/// THE ENGINE'S WITNESS, which the unlock press asks before it trusts a pid. `sidecar.lock` is a
/// record nothing holds and its pid can be issued again to a stranger, so the press kept a dead
/// engine's lock for whatever ran under that number, and the card blamed another copy. The shell
/// flocks `engine.hold` beside it and hands the descriptor to that engine alone, so the kernel lets
/// go exactly when the engine has gone, and keeps the hash of the record it wrote once it serves.
/// Unix only: elsewhere every reading is `Unread`, which is the pid's rule. On Linux a start time
/// backs a free reading, so a pid that still names its engine is kept (`still_that_engine`).
#[cfg_attr(not(unix), allow(dead_code))]
mod witness {
    use super::*;

    /// The witness's name, beside `sidecar.lock` in the engine's data directory.
    pub(super) const FILE: &str = "engine.hold";
    /// The served records it remembers: the newest few engines'.
    const KEPT: usize = 8;

    /// The witness as the press finds it.
    pub(super) enum Reading {
        /// An engine handed the witness is still running.
        Held,
        /// Nothing holds it, and these records were written by engines that held it while they
        /// served. The reading keeps the lock until it is dropped.
        Free { served: Vec<Served>, _hold: Hold },
        /// Never taken here, or it could not be read.
        Unread,
    }

    /// One record the witness vouches for: its hash, and the start time the shell read for the
    /// engine that wrote it when it spawned that engine, where the platform has one.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub(super) struct Served {
        pub(super) hash: String,
        pub(super) spawn_ticks: Option<u64>,
    }

    impl Served {
        /// One line of the witness file: the hash, then the start time where there is one.
        fn parse(line: &str) -> Option<Served> {
            let mut words = line.split_whitespace();
            let hash = words.next()?.to_string();
            Some(Served { hash, spawn_ticks: words.next().and_then(|ticks| ticks.parse().ok()) })
        }

        fn line(&self) -> String {
            match self.spawn_ticks {
                Some(ticks) => format!("{} {ticks}", self.hash),
                None => self.hash.clone(),
            }
        }
    }

    /// A witness this process locked to read it, let go the moment it is dropped: UNLOCKED, not
    /// only closed, because a fork elsewhere in this process holds a copy of every descriptor
    /// until its exec, and the lock would outlive the close by that long.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(super) struct Hold(pub(super) File);

    impl Drop for Hold {
        fn drop(&mut self) {
            #[cfg(unix)]
            os::unlock(&self.0);
        }
    }

    /// What a record is remembered by: the hash of its bytes, which carry a nonce per claim.
    pub(super) fn record_hash(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    /// The witness for one spawn, or `None`: somebody holds it, the directory is not there yet, or
    /// the platform has no such lock. Kept by the caller only until the child has it.
    pub(super) fn take(dir: &Path) -> Option<File> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let path = dir.join(FILE);
            let file = OpenOptions::new().read(true).write(true).create(true).mode(0o600).open(path).ok()?;
            matches!(os::try_lock(&file), Ok(true)).then_some(file)
        }
        #[cfg(not(unix))]
        {
            let _ = dir;
            None
        }
    }

    /// Let the child about to be spawned keep the witness across its exec, and nothing else does.
    pub(super) fn hand_to(command: &mut Command, held: &File) {
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            os::inherit_in_child(command, held.as_raw_fd());
        }
        #[cfg(not(unix))]
        {
            let _ = (command, held);
        }
    }

    /// Remember the record the engine wrote, once it serves, and only while the witness is still
    /// held: an engine that let it go is never vouched for by it.
    pub(super) fn record_served(dir: &Path, spawn_ticks: Option<u64>) {
        #[cfg(unix)]
        {
            use std::io::{Seek, SeekFrom};
            let Ok(Some(record)) = read_lock(&dir.join("sidecar.lock")) else { return };
            let Ok(mut file) = OpenOptions::new().read(true).write(true).open(dir.join(FILE)) else { return };
            // `Ok(true)` is this process taking a lock nobody held: the engine has let it go.
            match os::try_lock(&file) {
                Ok(false) => {}
                Ok(true) => {
                    drop(Hold(file));
                    return;
                }
                Err(_) => return,
            }
            let mut text = String::new();
            if file.read_to_string(&mut text).is_err() {
                return;
            }
            let served = Served { hash: record_hash(&record.bytes), spawn_ticks };
            let mut lines: Vec<String> = text
                .lines()
                .filter_map(Served::parse)
                .filter(|entry| entry.hash != served.hash)
                .map(|entry| entry.line())
                .collect();
            lines.push(served.line());
            let kept = format!("{}\n", lines[lines.len().saturating_sub(KEPT)..].join("\n"));
            let _ = file
                .set_len(0)
                .and_then(|_| file.seek(SeekFrom::Start(0)))
                .and_then(|_| file.write_all(kept.as_bytes()));
        }
        #[cfg(not(unix))]
        {
            let _ = (dir, spawn_ticks);
        }
    }

    /// The witness as the press finds it. A free one stays locked by the reading until it is
    /// dropped, so nothing takes it between the judgement and the removal.
    pub(super) fn read(dir: &Path) -> Reading {
        #[cfg(unix)]
        {
            let Ok(mut file) = OpenOptions::new().read(true).open(dir.join(FILE)) else { return Reading::Unread };
            match os::try_lock(&file) {
                Ok(false) => Reading::Held,
                Ok(true) => {
                    let mut text = String::new();
                    let read = file.read_to_string(&mut text);
                    let hold = Hold(file);
                    match read {
                        Ok(_) => Reading::Free { served: text.lines().filter_map(Served::parse).collect(), _hold: hold },
                        Err(_) => Reading::Unread,
                    }
                }
                Err(_) => Reading::Unread,
            }
        }
        #[cfg(not(unix))]
        {
            let _ = dir;
            Reading::Unread
        }
    }

    /// THE BELT, on Linux: a free witness is not the only proof while the record's pid still names
    /// the engine that wrote it, by the start time the record carries or the one the shell read
    /// when it spawned that engine. An engine that closed its descriptor and still runs is kept.
    pub(super) fn still_that_engine(record: &[u8], served: &Served) -> bool {
        #[cfg(target_os = "linux")]
        {
            let Some(live) = lock_pid(record).and_then(start_ticks_of) else { return false };
            lock_start_ticks(record) == Some(live) || served.spawn_ticks == Some(live)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (record, served);
            false
        }
    }

    /// When `pid` started, in clock ticks since boot: field 22 of `/proc/<pid>/stat`, read after
    /// the last `)` because the name before it may hold spaces and parentheses. `None` for a
    /// process that is gone or cannot be read, and on every platform without `/proc`.
    pub(super) fn start_ticks_of(pid: u32) -> Option<u64> {
        #[cfg(target_os = "linux")]
        {
            let mut stat = String::new();
            File::open(format!("/proc/{pid}/stat")).ok()?.read_to_string(&mut stat).ok()?;
            stat.rsplit_once(')')?.1.split_whitespace().nth(19)?.parse().ok()
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = pid;
            None
        }
    }

    #[cfg(unix)]
    mod os {
        use super::File;
        use std::os::unix::io::AsRawFd;

        extern "C" {
            fn flock(fd: i32, operation: i32) -> i32;
            fn fcntl(fd: i32, cmd: i32, ...) -> i32;
        }
        // The same values on Linux and macOS.
        const LOCK_EX: i32 = 2;
        const LOCK_NB: i32 = 4;
        const LOCK_UN: i32 = 8;
        const F_SETFD: i32 = 2;

        /// Let go of a lock this process took, on every copy of its descriptor at once.
        pub(super) fn unlock(file: &File) {
            // SAFETY: a plain call on a descriptor `file` owns for the length of the call.
            unsafe { flock(file.as_raw_fd(), LOCK_UN) };
        }

        /// Take the lock without waiting: `Ok(false)` when another descriptor holds it.
        pub(super) fn try_lock(file: &File) -> std::io::Result<bool> {
            // SAFETY: a plain call on a descriptor `file` owns for the length of the call.
            if unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) } == 0 {
                return Ok(true);
            }
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::WouldBlock {
                Ok(false)
            } else {
                Err(err)
            }
        }

        /// Clear close-on-exec on `fd` in the child, between its fork and its exec.
        pub(super) fn inherit_in_child(command: &mut std::process::Command, fd: i32) {
            use std::os::unix::process::CommandExt;
            // SAFETY: `fcntl` is async-signal-safe, the one kind of call allowed between fork and
            // exec. A failure fails the spawn rather than start an engine the witness would vouch
            // for without it holding the lock.
            unsafe {
                command.pre_exec(move || {
                    if fcntl(fd, F_SETFD, 0) == -1 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
    }
}

/// Is `pid` a process the operating system still has? Whatever this cannot answer reads as
/// running: that direction keeps a lock, and the other one puts two stores on one directory.
#[cfg(unix)]
fn process_is_running(pid: u32) -> bool {
    extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const ESRCH: i32 = 3;
    // A pid above i32::MAX names no Unix process; 0 or below would name a process GROUP.
    let Ok(pid) = i32::try_from(pid) else { return false };
    if pid <= 0 {
        return true;
    }
    // SAFETY: signal 0 delivers nothing; the kernel only answers whether the process exists.
    if unsafe { kill(pid, 0) } == 0 {
        return true;
    }
    // EPERM is a process that exists and belongs to somebody else: running.
    io::Error::last_os_error().raw_os_error() != Some(ESRCH)
}

#[cfg(windows)]
fn process_is_running(pid: u32) -> bool {
    type Handle = *mut std::ffi::c_void;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const ERROR_INVALID_PARAMETER: i32 = 87;
    const STILL_ACTIVE: u32 = 259;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }
    // SAFETY: the narrowest access there is; the handle is closed before this returns.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        // No such process answers ERROR_INVALID_PARAMETER; access denied is one that exists.
        return io::Error::last_os_error().raw_os_error() != Some(ERROR_INVALID_PARAMETER);
    }
    let mut code = 0u32;
    // SAFETY: `process` is the open handle above and `code` a live u32.
    let read = unsafe { GetExitCodeProcess(process, &mut code) };
    unsafe { CloseHandle(process) };
    // An exited process still opens while something holds a handle to it; its code says so.
    read == 0 || code == STILL_ACTIVE
}

#[cfg(not(any(unix, windows)))]
fn process_is_running(_pid: u32) -> bool {
    true
}

/// The data directory an engine plan hands its child, or `None` when it names none.
fn plan_data_dir(launch: &Launch) -> Option<PathBuf> {
    launch
        .env
        .iter()
        .find(|(k, _)| k.as_os_str() == std::ffi::OsStr::new(DATA_DIR_VAR))
        .map(|(_, v)| PathBuf::from(v.clone()))
}

/// The sidecar's names for its store and for where a store is moved rather than deleted —
/// `PGDATA_SUBDIR` and `SET_ASIDE_PREFIX` in `apps/sidecar/src/db.ts`; a desktop test holds the
/// literals together.
pub(crate) const STORE_DIR_NAME: &str = "pgdata";
pub(crate) const SET_ASIDE_PREFIX: &str = "set-aside-";

/// What leaves WITH the store: the cloud mirror's cursor names a point in that store, and a new
/// store resuming from it would never be filled.
const STORE_COMPANIONS: &[&str] = &["cloud-cursor.json"];

/// Move `<dir>/pgdata` and its cursor into `<dir>/set-aside-<stamp>/`, kept and never deleted.
/// The cursor goes first: a failure between the two leaves the old store without its cursor,
/// which reads everything again, and never an old cursor beside a new store. `Ok(None)` when
/// there is no store to move.
pub(crate) fn set_store_aside(dir: &Path, stamp: &str) -> io::Result<Option<PathBuf>> {
    let store = dir.join(STORE_DIR_NAME);
    if !store.exists() {
        return Ok(None);
    }
    let mut target = dir.join(format!("{SET_ASIDE_PREFIX}{stamp}"));
    let mut n = 2;
    while target.exists() {
        target = dir.join(format!("{SET_ASIDE_PREFIX}{stamp}-{n}"));
        n += 1;
    }
    fs::create_dir(&target)?;
    for name in STORE_COMPANIONS {
        let from = dir.join(name);
        if from.exists() {
            fs::rename(&from, target.join(name))?;
        }
    }
    fs::rename(&store, target.join(STORE_DIR_NAME))?;
    Ok(Some(target))
}

/// `20260926T101740Z`: the sidecar's spelling of an instant, safe in a file name everywhere.
pub(crate) fn utc_stamp(at: std::time::SystemTime) -> String {
    let secs = at.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    // Days since 1970-01-01 to a civil date (Howard Hinnant's `civil_from_days`).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z", rem / 3_600, rem % 3_600 / 60, rem % 60)
}

/// The main renderer owns installation settings and the shared sign-in.
#[cfg(feature = "local-engine")]
fn window_engine_request_allowed(label: &str, method: &str, url: &str) -> bool {
    if label == "main" {
        return true;
    }
    if crate::secondary_window::session(label).is_none() {
        return false;
    }
    let Ok(url) = tauri::Url::parse(&absolute_url("http://localhost", url)) else {
        return false;
    };
    let path = url.path();
    if !window_route_has_canonical_segments(path) {
        return false;
    }
    let path = path.trim_end_matches('/');
    let path = if path.starts_with("/api/") { &path[4..] } else { path };
    match label.strip_prefix(crate::secondary_window::PREFIX).and_then(|suffix| suffix.split('-').next()) {
        Some("reader") => detached_mail_request_allowed(true, method, path),
        Some("compose") => detached_mail_request_allowed(false, method, path),
        Some("mail" | "cal") => detached_mail_request_allowed(true, method, path)
            || companion_product_request_allowed(method, path),
        _ => false,
    }
}

/// Work available on the full product surfaces in addition to the reader and composer.
/// Settings writes stay in main. A new route requires an explicit grant here.
#[cfg(feature = "local-engine")]
fn companion_product_request_allowed(method: &str, path: &str) -> bool {
    let segments: Vec<_> = path.trim_start_matches('/').split('/').collect();
    match (method.to_ascii_uppercase().as_str(), segments.as_slice()) {
        ("GET" | "HEAD", ["messages" | "organizer-requests" | "rules" | "search" | "tags" | "tracker-events"]
            | ["account", "ai" | "screening"] | ["billing", "subscription"] | ["local", "auto-suggest"]
            | ["mirror", "freshness"]
            | ["calendar", "connect" | "setup"] | ["attachments", _, "meta"]
            | ["contacts"] | ["contacts", _] | ["contacts" | "threads", _, "notes"]
            | ["threads" | "rules", _] | ["screener", "auto-filed" | "held-releases" | "junk" | "stayed" | "unscreened"]
            | ["screener", "junk", "body" | "search" | "sweep"] | ["screener", "unscreened" | "waiting", "count"]
            | ["trash", "window"] | ["trash", "window", "body" | "search"]) => true,
        ("POST", ["folders"] | ["sync", "pull"] | ["calendar", "places", "suggest"]
            | ["calendar", "proposals"] | ["calendar", "connections", _, "check"]
            | ["screener", "auto-filed", "undo"] | ["screener", "held-releases", "dismiss"]
            | ["screener", "junk", "rescue" | "sweep"] | ["local", "mailboxes", "connections", "retry"]
            | ["local", "window", "search-phases"] | ["mailboxes", _, "gap-letters"]
            | ["mailboxes", _, "organizer-notice", "dismiss"]) => true,
        ("PATCH", ["folders" | "tags", _] | ["calendar", "calendars" | "suggestions", _])
        | ("DELETE", ["folders" | "tags", _] | ["folders", _, "op"] | ["screener", "junk", "rescue", _]) => true,
        _ => false,
    }
}

/// The renderer addresses literal route segments. Refuse alternate spellings the engine would
/// normalize to another path, while leaving escaped parameters in their original segments.
#[cfg(feature = "local-engine")]
fn window_route_has_canonical_segments(path: &str) -> bool {
    !path.contains("//") && path.match_indices('%').all(|(at, _)| {
        path.get(at + 1..at + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok())
            .is_some_and(|byte| !byte.is_ascii_alphanumeric() && !matches!(byte, b'-' | b'.' | b'_' | b'~'))
    })
}

/// Reading and writing windows share the mirror, outbox, attachment and draft routes. A reader
/// can also change a letter, file it, screen a sender or act on a calendar invitation.
#[cfg(feature = "local-engine")]
fn detached_mail_request_allowed(reader: bool, method: &str, path: &str) -> bool {
    let segments: Vec<_> = path.trim_start_matches('/').split('/').collect();
    match (method.to_ascii_uppercase().as_str(), segments.as_slice()) {
        ("GET" | "HEAD", ["health" | "hello" | "events" | "sync" | "mailboxes" | "consent" | "away-responder" | "img"]
            | ["sync", "snapshot"] | ["account", "access"] | ["auth", "session"] | ["cloud", "session", "wait"]
            | ["calendar", "settings" | "sync"] | ["calendar", "sync", "snapshot"] | ["local", "ai"]
            | ["local", "window", "outbox"] | ["messages", "bodies"]
            | ["attachments", _] | ["drafts", _] | ["drafts", _, "send-attempt"]
            | ["drafts", _, "schedule", "files"] | ["drafts", _, "files", _]) => true,
        ("POST", ["cloud", "session", "renew"] | ["auth", "reuse-sweeps", "ack"]
            | ["local", "window", "attention" | "outbox" | "sync-failed" | "consent-read-failed"]
            | ["attachments", "staging"] | ["sends", "withdraw"] | ["drafts"]
            | ["drafts", _, "send" | "resolve" | "schedule" | "schedule-with-files" | "files"]
            | ["drafts", _, "files", _, "pieces"]) => true,
        ("PUT", ["cloud", "staged-upload", _] | ["drafts", _])
        | ("DELETE", ["drafts", _] | ["drafts", _, "conditional" | "schedule"]
            | ["drafts", _, "files", _]) => true,
        ("GET" | "HEAD", ["messages", _] | ["messages", _, "attachments" | "body" | "live-body" | "tracker-events"]
            | ["screener"] | ["folders", _, "summary"])
        | ("PATCH", ["messages"] | ["messages", _] | ["rules", _])
        | ("POST", ["messages", _, "attachments", "download-all"] | ["messages", _, "invitation", "answer"]
            | ["messages", _, "draft" | "load-remote" | "move" | "restore" | "tags" | "triage" | "unsubscribe"]
            | ["screener", _] | ["tags" | "rules"] | ["calendar", "writes"] | ["calendar", "writes", _, "retry"])
        | ("DELETE", ["messages", _] | ["rules", _] | ["calendar", "writes", _]) => reader,
        _ => false,
    }
}

/// One request, down the pipe and back.
///
/// A session watch can stay open for the whole poll. Neither the window thread nor a
/// runtime worker can wait on the reply channel while other commands need to run.
///
/// The answer comes back as raw bytes — a length-prefixed metadata header and then the body —
/// because a mail body is not JSON and re-encoding one through a JSON string would cost a copy and
/// a UTF-8 assumption that attachments break.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
async fn engine_request<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    body_text: Option<String>,
    body64: Option<String>,
    expected_calendar_session: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    if !window_engine_request_allowed(window.label(), &method, &url) {
        return Err("this request is unavailable in this window".into());
    }
    let body = window_request_body(body, body_text, body64)?;
    let headers = window_headers(headers);
    // Read ONCE, into an `Arc` this request holds for its whole life. A reconfigure can replace the
    // engine while this is in flight, and the answer must come from the engine the question went to
    // — re-reading the slot for the reply would deliver it against a different child's bookkeeping.
    use tauri::{Emitter, Manager};
    let bound_session = crate::secondary_window::session(window.label());
    if bound_session.zip(expected_calendar_session).is_some_and(|(bound, asked)| bound != asked) {
        return Err("the window session changed".into());
    }
    let session = bound_session.or(expected_calendar_session);
    let engine = match session {
        Some(session) => shell.calendar_engine(session).ok_or("the calendar session changed")?,
        None => shell.engine(),
    };
    let signing_in = method == "POST" && url == "/cloud/signin";
    let wakes = crate::secondary_window::writes_mail_or_calendar(&method, &url);
    let answer = engine.request_async(EngineRequest { method, url, headers, body }).await?;
    if let Some(session) = session {
        if shell.calendar_engine(session).is_none_or(|current| !Arc::ptr_eq(&current, &engine)) {
            return Err("the calendar session changed".into());
        }
    }
    // A pending poll is 202. Only bring the app forward once the engine accepts the sign-in.
    if signing_in && answer.status == 200 && Arc::ptr_eq(&shell.engine(), &engine) {
        crate::host::show_main_window(window.app_handle());
    }
    if wakes && (200..300).contains(&answer.status) {
        for (label, _) in window.app_handle().webview_windows() {
            if label != window.label() && (label == "main" || crate::secondary_window::session(&label).is_some()) {
                let _ = window.app_handle().emit_to(label, crate::secondary_window::ENGINE_CHANGED, ());
            }
        }
    }
    let meta = serde_json::json!({
        "status": answer.status,
        "statusText": answer.status_text,
        "h": answer.headers,
    });
    let meta = serde_json::to_vec(&meta).map_err(|err| format!("could not encode the answer: {err}"))?;
    let mut out = Vec::with_capacity(4 + meta.len() + answer.body.len());
    out.extend_from_slice(&(meta.len() as u32).to_be_bytes());
    out.extend_from_slice(&meta);
    out.extend_from_slice(&answer.body);
    Ok(tauri::ipc::Response::new(out))
}

/// The window's request headers, less the one only this process may set: the window may not name
/// a file for the engine to write ([`ATTACHMENT_FILE_TARGET_HEADER`]); only `save_attachment` does.
#[cfg(feature = "local-engine")]
pub(crate) fn window_headers(headers: Vec<(String, String)>) -> Vec<(String, String)> {
    headers
        .into_iter()
        .filter(|(name, _)| !name.trim().eq_ignore_ascii_case(ATTACHMENT_FILE_TARGET_HEADER))
        .collect()
}

#[cfg(all(feature = "local-engine", target_os = "linux"))]
mod notification_portal {
    //! Flatpak delivers clicks on non-exported actions to the connection that posted the notice.
    use std::collections::{HashMap, VecDeque};
    use std::sync::Mutex;
    use std::time::Duration;
    use zbus::blocking::{connection::Builder, Proxy};
    use zbus::zvariant::{OwnedValue, Value};

    pub(super) fn sandboxed() -> bool {
        std::env::var_os("FLATPAK_ID").is_some() || std::path::Path::new("/.flatpak-info").exists()
    }

    type Open = Box<dyn FnOnce() + Send>;
    static PORTAL: Mutex<Option<Proxy<'static>>> = Mutex::new(None);
    // The portal has no dismissal signal. Bound retained targets even if nobody clicks.
    static PENDING: Mutex<VecDeque<(String, Open)>> = Mutex::new(VecDeque::new());

    fn connect() -> zbus::Result<Proxy<'static>> {
        let connection = Builder::session()?.method_timeout(Duration::from_secs(5)).build()?;
        let proxy = Proxy::new_owned(
            connection, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.Notification",
        )?;
        let signals = proxy.receive_signal("ActionInvoked")?;
        std::thread::Builder::new().name("portal-notifications".into()).spawn(move || {
            for message in signals {
                let Ok((id, action, _)) = message.body().deserialize::<(String, String, Vec<OwnedValue>)>() else { continue };
                if action != "open" { continue; }
                let open = {
                    let mut pending = PENDING.lock().unwrap();
                    pending.iter().position(|(sent, _)| sent == &id).and_then(|index| pending.remove(index))
                };
                if let Some((_, open)) = open { open(); }
            }
        })?;
        Ok(proxy)
    }

    pub(super) fn show(title: &str, body: &str, open: Option<Open>) -> Result<(), String> {
        let refused = || "the notification could not be shown".to_string();
        let mut portal = PORTAL.lock().unwrap();
        if portal.is_none() {
            *portal = Some(connect().map_err(|_| refused())?);
        }
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| refused())?;
        let id = u128::from_ne_bytes(bytes).to_string();
        // The Linux composer escapes markup for the notification service. The portal takes plain text.
        let body = body.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
        let mut fields = HashMap::from([("title", Value::from(title)), ("body", Value::from(body.as_str()))]);
        if open.is_some() {
            fields.insert("default-action", Value::from("open"));
        }
        let mut pending = PENDING.lock().unwrap();
        let _: () = portal.as_ref().unwrap().call("AddNotification", &(&id, fields)).map_err(|_| refused())?;
        if let Some(open) = open {
            if pending.len() == 32 { pending.pop_front(); }
            pending.push_back((id, open));
        }
        Ok(())
    }
}

/// One notice in the operating system's own notification centre.
///
/// ── WHY THE WINDOW ASKS AND THE SHELL SPEAKS ────────────────────────────────────────────────
///
/// The page cannot post a notification: its CSP and the offline guard leave it no way to ask for
/// the permission, and it has no bundle identity for the platform to attribute one to. This
/// process has both. The division is the honest one — the client knows a message arrived, and the
/// shell knows how this operating system tells somebody about it.
///
/// ── AND THE SHELL WRITES THE WORDS ──────────────────────────────────────────────────────────
///
/// The window hands over a NOTICE, a kind with its count or closed word, never a title or a body:
/// a notice is read on a locked screen, and a window that could post any sentence would be a door
/// for whatever reached the page. [`crate::notice::read`] refuses anything but one of the closed
/// kinds with exactly its members, and [`crate::notice::compose`] writes the shell's own words in
/// the language this run speaks. A refusal names its rule and nothing the value held.
///
/// The webview is granted THIS command and NOT the notification plugin's own permissions, which
/// is the difference between "the window may ask for one notice of a closed kind" and "the window
/// may drive the notification API". The plugin is reached only from here.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn notify<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    notice: serde_json::Value,
    opening: Option<serde_json::Value>,
) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_notification::{NotificationExt, PermissionState};
    let language = crate::shell_language::spoken();
    let (mail, title, body) = if notice["kind"].as_str() == Some("cal_summary") {
        let (title, body) = crate::notice::summary_fields(&notice, opening.as_ref(), language)
            .ok_or_else(|| crate::notice::Refused::Members.to_string())?;
        (None, title, body)
    } else {
        let mail = crate::notice::read(&notice).map_err(|refused| refused.to_string())?;
        let (title, body) = crate::notice::compose(&mail, language);
        (Some(mail), title, body)
    };
    // ASK ONCE, AND ONLY WHEN THE ANSWER IS NOT ALREADY KNOWN. A permission prompt on every
    // notification is the behaviour that gets an app's notifications turned off for good; a
    // refusal is reported and never retried in a loop.
    match app.notification().permission_state() {
        Ok(PermissionState::Granted) => {}
        Ok(_) => match app.notification().request_permission() {
            Ok(PermissionState::Granted) => {}
            Ok(_) => return Err("notifications are turned off for ohmail on this computer".into()),
            Err(err) => return Err(format!("this computer would not say whether ohmail may post notifications ({err})")),
        },
        Err(err) => return Err(format!("this computer would not say whether ohmail may post notifications ({err})")),
    }
    let show = |title: &str, body: &str| {
        #[cfg(target_os = "linux")]
        if notification_portal::sandboxed() {
            return notification_portal::show(title, body, None);
        }
        app.notification().builder().title(title).body(body).show()
            .map_err(|err| format!("the notification could not be shown ({err})"))
    };
    if matches!(mail, None | Some(crate::notice::Notice::Ohbox { .. } | crate::notice::Notice::CalendarInvitation)) {
        let count = match mail { Some(crate::notice::Notice::Ohbox { count }) => count, _ => 0 };
        let refused = || crate::alerts::Refused::Superseded.to_string();
        let shell = app.try_state::<Arc<Shell>>().ok_or_else(refused)?;
        let alerts = app.try_state::<Arc<crate::alerts::Alerts>>().ok_or_else(refused)?;
        return submit_mail_notice(&shell, &alerts, opening.as_ref(), |live, document| {
            let details = opening.as_ref().filter(|value| count == 1 && mail_notice_letter(value).is_some())
                .and_then(|value| value["details"].as_object())
                .filter(|value| value.len() == 2)
                .and_then(|value| {
                    let sender = crate::notice::clean_title(value.get("sender")?.as_str()?)?;
                    let subject = crate::notice::clean_title(value.get("subject")?.as_str()?)?;
                    #[cfg(target_os = "linux")]
                    let subject = subject.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
                    Some((sender, subject))
                });
            let (title, body) = details.as_ref().map_or((title.as_str(), body.as_str()), |(sender, subject)| {
                (sender.as_str(), subject.as_str())
            });
            if !matches!(mail, Some(crate::notice::Notice::Ohbox { .. })) {
                return show(title, body);
            }
            show_mail_notice(&app, title, body, count, opening.as_ref(), live, document)
        }).map_err(|error| error.to_string())?;
    }
    show(&title, &body)
}

#[cfg(any(feature = "local-engine", test))]
fn submit_mail_notice<T>(
    shell: &Shell, alerts: &crate::alerts::Alerts, opening: Option<&serde_json::Value>,
    submit: impl FnOnce(crate::alerts::Live, u64) -> T,
) -> Result<T, crate::alerts::Refused> {
    use crate::alerts::{Live, Refused};

    let opening = opening.ok_or(Refused::Superseded)?;
    let document = opening["document"].as_u64().ok_or(Refused::Superseded)?;
    let session = opening["session"].as_u64().ok_or(Refused::Superseded)?;
    alerts.with_document(document, || shell.with_live_mailbox(|live| {
        if !matches!(live, Live::Mailbox(_, current) if current == session) {
            return Err(Refused::Superseded);
        }
        Ok(submit(live, document))
    })).ok_or(Refused::Superseded)?
}

#[cfg(feature = "local-engine")]
fn mail_notice_letter(value: &serde_json::Value) -> Option<&str> {
    value["letter"].as_str().filter(|id| !id.is_empty() && id.len() <= 128
        && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'))
}

#[cfg(all(feature = "local-engine", not(target_os = "macos")))]
fn show_mail_notice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>, title: &str, body: &str, count: u32, opening: Option<&serde_json::Value>,
    live: crate::alerts::Live, document: u64,
) -> Result<(), String> {
    let letter = opening.filter(|_| count == 1).and_then(mail_notice_letter);

    let mut notification = notify_rust::Notification::new();
    notification.summary(title).body(body).auto_icon();
    #[cfg(target_os = "windows")]
    if let Ok(executable) = tauri::utils::platform::current_exe() {
        if let Some(directory) = executable.parent() {
            if !directory.ends_with("target/debug") && !directory.ends_with("target/release") {
                notification.app_id(&app.config().identifier);
            }
        }
    }
    if let Some(result) = show_openable_notice(app, &mut notification, live, document, serde_json::json!({ "letter": letter })) {
        return result;
    }
    notification.show().map(|_| ()).map_err(|error| format!("the notification could not be shown ({error})"))
}

#[cfg(all(feature = "local-engine", target_os = "macos"))]
fn show_mail_notice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>, title: &str, body: &str, _count: u32, _opening: Option<&serde_json::Value>,
    _live: crate::alerts::Live, _document: u64,
) -> Result<(), String> {
    // The plugin detaches submission. Keep the existing backend and submit while ownership is held.
    let _ = notify_rust::set_application(if tauri::is_dev() { "com.apple.Terminal" } else { &app.config().identifier });
    mac_notification_sys::Notification::new().title(title).message(body).asynchronous(false).send()
        .map(|_| ()).map_err(|error| format!("the notification could not be shown ({error})"))
}

#[cfg(all(feature = "local-engine", not(target_os = "macos")))]
fn show_openable_notice<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>, notification: &mut notify_rust::Notification,
    live: crate::alerts::Live, document: u64, mut target: serde_json::Value,
) -> Option<Result<(), String>> {
    use tauri::{Emitter, Manager};

    // A notification center may keep a dismissible notice for a long time.
    static WAITING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    struct WaitSlot;
    impl Drop for WaitSlot {
        fn drop(&mut self) { WAITING.fetch_sub(1, Ordering::Relaxed); }
    }

    let opening = || -> Option<Box<dyn FnOnce() + Send>> {
        let shell = Arc::clone(app.try_state::<Arc<Shell>>()?.inner());
        let alerts = Arc::clone(app.try_state::<Arc<crate::alerts::Alerts>>()?.inner());
        let crate::alerts::Live::Mailbox(scope, session) = &live else { return None };
        target["scope"] = serde_json::json!(scope);
        target["session"] = serde_json::json!(session);
        target["document"] = serde_json::json!(document);
        let app = app.clone();
        Some(Box::new(move || {
            if alerts.document() != document || shell.live_mailbox() != live { return; }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.emit("notice:open", target);
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
    };
    #[cfg(target_os = "linux")]
    if notification_portal::sandboxed() {
        return Some(notification_portal::show(&notification.summary, &notification.body, opening()));
    }
    let activate_notice = opening()?;
    WAITING.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |count| (count < 32).then_some(count + 1)).ok()?;
    let slot = WaitSlot;
    let open = match crate::shell_language::spoken() {
        crate::words::Language::En => "Open",
        crate::words::Language::De => "Öffnen",
    };
    notification.action("default", open);
    let handle = match notification.show() {
        Ok(handle) => handle,
        Err(error) => return Some(Err(format!("the notification could not be shown ({error})"))),
    };
    let _ = thread::Builder::new().name("notification-open".into()).spawn(move || {
        let _slot = slot;
        let _ = handle.wait_for_response(|response: &notify_rust::NotificationResponse| {
            use notify_rust::NotificationResponse;
            let activate = matches!(response, NotificationResponse::Default)
                || matches!(response, NotificationResponse::Action(action) if action == "default");
            if activate { activate_notice(); }
        });
    });
    Some(Ok(()))
}

/// Milliseconds since the epoch, by this computer's clock.
#[cfg(feature = "local-engine")]
fn unix_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The calendar's alerts for the mailbox this shell serves, set ahead: the whole set each time.
///
/// ── WHY THE SHELL RINGS, AND WHAT IT IS HANDED ──────────────────────────────────────────────
///
/// A window that is hidden or minimized has its timers slowed by the system, so an alert that
/// must ring at its minute is rung by this process ([`ring_alerts`]). The window hands over
/// numbers, ids and each event's label; [`crate::alerts::read`] refuses anything else whole, and
/// refuses a set made under any scope but the mailbox this shell is serving right now, so a page
/// cannot set alerts for an account this install is not signed in as. The set replaces the one
/// before; an empty set clears. The answer lists the ids now held, and nothing of an event.
///
/// Like `notify`, this is the shell's own command and none of the notification plugin's
/// permissions: the window may hand over one closed set, and that is the whole of it. No
/// permission is asked for here. The window hands over an empty set until the person has switched
/// alerts on and the system has granted notices, and an alert whose minute comes while the system
/// refuses is not shown.
// IPC fetches can arrive out of order. Their document, sign-in and revision travel as transport
// metadata; the application payload remains one closed schedule.
#[cfg(feature = "local-engine")]
#[tauri::command]
fn alerts_set(
    shell: tauri::State<'_, Arc<Shell>>,
    alerts: tauri::State<'_, Arc<crate::alerts::Alerts>>,
    set: serde_json::Value,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<String>, String> {
    let number = |header: &str| request.headers().get(header).and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok()).filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or_else(|| crate::alerts::Refused::Superseded.to_string());
    alerts.receive_ordered(&set, || shell.live_mailbox(), unix_ms(),
        number("x-ohmail-notice-document")?, number("x-ohmail-notice-session")?, number("x-ohmail-notice-revision")?)
        .map_err(|refused| refused.to_string())
}

/// Show one alert whose minute has come, in the shell's own words. Nothing of it is logged.
#[cfg(feature = "local-engine")]
fn show_alert<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>, alert: &crate::alerts::Alert, live: crate::alerts::Live, document: u64,
) {
    let (title, body) = crate::alerts::compose(alert, crate::shell_language::spoken());
    // The plugin queues a task before calling this backend. Submit here, on the existing
    // timer thread, while withdrawal and redaction are still serialized with delivery.
    let mut notification = notify_rust::Notification::new();
    notification.summary(&title).body(&body).auto_icon();
    #[cfg(target_os = "windows")]
    {
        let Ok(executable) = tauri::utils::platform::current_exe() else { return };
        let Some(directory) = executable.parent() else { return };
        if !directory.ends_with("target/debug") && !directory.ends_with("target/release") {
            notification.app_id(&app.config().identifier);
        }
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(result) = show_openable_notice(app, &mut notification, live, document, serde_json::json!({ "event": alert.event_id, "startMs": alert.start_ms })) {
        if result.is_err() { log_line(format_args!("a calendar alert could not be shown")); }
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (live, document);
        let _ = notify_rust::set_application(if tauri::is_dev() { "com.apple.Terminal" } else { &app.config().identifier });
    }
    if notification.show().is_err() {
        log_line(format_args!("a calendar alert could not be shown"));
    }
}

/// The thread that rings the calendar's alerts. Each pass asks the book what is due under the
/// mailbox this shell serves at that moment, shows it, and sleeps until the next alert's minute, a
/// new set or a sign-out, never longer than [`crate::alerts::POLL`] while an alert waits.
#[cfg(feature = "local-engine")]
fn ring_alerts<R: tauri::Runtime>(app: tauri::AppHandle<R>, shell: Arc<Shell>, alerts: Arc<crate::alerts::Alerts>) {
    let spawned = std::thread::Builder::new().name("calendar-alerts".into()).spawn(move || loop {
        use tauri_plugin_notification::{NotificationExt, PermissionState};
        let (sleep, turn) = alerts.dispatch(
            || shell.live_mailbox(), unix_ms,
            || matches!(app.notification().permission_state(), Ok(PermissionState::Granted)),
            |alert, expected, document| shell.with_live_mailbox(|current| {
                if current == *expected { show_alert(&app, alert, current, document); }
            }),
        );
        alerts.sleep(turn, sleep);
    });
    if let Err(err) = spawned {
        log_line(format_args!("the calendar's alerts will not ring: their thread did not start ({err})"));
    }
}

/// THE WINDOW'S OWN VITALS, into the log the sidecar already writes to.
///
/// `renderer_vitals` says what the webview COSTS; this says how it BEHAVES — the startup marks,
/// the p50/p95 of opening a message, switching a view and searching, and how many frames ran long
/// — so one grep over `engine.log` answers "was it slow, and was it the engine or the window".
///
/// THE SHELL COMPOSES THE LINE AND THE WINDOW DOES NOT. What arrives is a JSON object;
/// [`crate::vitals::ui_vitals_line`] reads the names it knows out of it, takes a NUMBER or nothing
/// from each, and writes the line itself. So a subject, an address or a folder name is not
/// something this path can carry wrongly — it is not representable. The five-minute cadence is the
/// shell's too: a window that reported every frame would fill somebody's log with its own
/// instrument, so a report inside [`UI_VITALS_MIN_GAP`] of the last one is dropped, silently,
/// because a refusal the window could act on is not one it should.
///
/// AND IT ANSWERS WITH THE CADENCE IT WANTS. The window cannot read this process's environment, so
/// the knob that shortens the report lives here and rides back on the call the instrument already
/// makes: with no knob the answer is the window's own five minutes and nothing re-arms.
#[cfg(feature = "local-engine")]
#[tauri::command]
fn ui_vitals(reported: serde_json::Value) -> u64 {
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    let now = std::time::Instant::now();
    let accept = match LAST.lock() {
        Ok(mut slot) => {
            let soon = slot.map_or(false, |last| now.duration_since(last) < ui_vitals_min_gap());
            if !soon {
                *slot = Some(now);
            }
            !soon
        }
        // A poisoned lock is a thread that panicked while holding it; the line is worth more than
        // the throttle, and nothing here can be left half-written.
        Err(_) => true,
    };
    if accept {
        log_json_line(&crate::vitals::ui_vitals_line(&reported));
    }
    crate::vitals::ui_vitals_interval().as_millis() as u64
}

/// The floor under `ui_vitals`, well below the window's own five-minute cadence so an ordinary
/// report is never the one that is dropped.
#[cfg(feature = "local-engine")]
const UI_VITALS_MIN_GAP: std::time::Duration = std::time::Duration::from_secs(60);

/// That floor, or half the cadence the knob asked for when the knob asked for less.
///
/// A floor of a minute under a five-second run would drop every report the run exists to read, so
/// the throttle follows the cadence rather than outliving it. With no knob the cadence is five
/// minutes, half of it is two and a half, and the shipped minute is what stands.
#[cfg(feature = "local-engine")]
fn ui_vitals_min_gap() -> std::time::Duration {
    UI_VITALS_MIN_GAP.min(crate::vitals::ui_vitals_interval() / 2)
}

// ── The diagnostic file, beside the log ─────────────────────────────────────────────────────
//
// Settings → About writes ONE file a person can send us by hand. The WINDOW builds it (the one
// builder the phone shares, `@trafficflow/core/diagnostics`) from the log's tail this shell hands
// it, and this shell writes the result beside `engine.log`. Neither command takes a path or names a
// host: the directory is the log's own, the file name is a constant, and nothing is sent.

/// The file the window's builder writes. `apps/desktop/test` holds it equal to the builder's name.
#[cfg(feature = "local-engine")]
pub const DIAGNOSTIC_FILE_NAME: &str = "ohmail-diagnostics.json";
/// The `kind` the builder stamps; the save refuses any other text.
#[cfg(feature = "local-engine")]
const DIAGNOSTIC_KIND: &str = "ohmail-diagnostics";
/// The most log the window is handed, in lines and in bytes per generation.
#[cfg(feature = "local-engine")]
const DIAGNOSTIC_TAIL_LINES: usize = 2000;
#[cfg(feature = "local-engine")]
const DIAGNOSTIC_TAIL_BYTES: u64 = 512 * 1024;
/// A file larger than this is not one the builder writes.
#[cfg(feature = "local-engine")]
const DIAGNOSTIC_FILE_MAX_BYTES: usize = 2 * 1024 * 1024;

/// Where the open log is, or `None` before [`install_log_file`] has succeeded.
#[cfg(feature = "local-engine")]
fn open_log_path() -> Option<PathBuf> {
    let slot = LOG.lock().ok()?;
    slot.as_ref().map(|log| log.path.clone())
}

/// The last `max_bytes` of one file as lines. A read that starts inside a line drops that piece:
/// one byte before the window is read too, and only a newline there makes the first piece whole.
#[cfg(feature = "local-engine")]
fn tail_lines(path: &Path, max_bytes: u64) -> Vec<String> {
    use std::io::{Seek, SeekFrom};
    let Ok(mut file) = File::open(path) else { return Vec::new() };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(max_bytes);
    let from = start.saturating_sub(1);
    if file.seek(SeekFrom::Start(from)).is_err() {
        return Vec::new();
    }
    let mut bytes = Vec::new();
    if file.take(len - from).read_to_end(&mut bytes).is_err() {
        return Vec::new();
    }
    let whole = if start == 0 {
        &bytes[..]
    } else {
        match bytes.iter().position(|b| *b == b'\n') {
            Some(i) => &bytes[i + 1..],
            None => &bytes[..0],
        }
    };
    String::from_utf8_lossy(whole).lines().map(str::to_string).collect()
}

/// The log's newest `max_lines`, reaching into `engine.log.old` when a rotation left the current
/// file short. Oldest first, the order the builder reads.
#[cfg(feature = "local-engine")]
fn diagnostic_tail(path: &Path, max_lines: usize, max_bytes: u64) -> Vec<String> {
    let mut lines = tail_lines(path, max_bytes);
    if lines.len() < max_lines {
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(".old");
        let mut older = tail_lines(&path.with_file_name(name), max_bytes);
        older.append(&mut lines);
        lines = older;
    }
    let skip = lines.len().saturating_sub(max_lines);
    lines.split_off(skip)
}

/// What the window builds the diagnostic file from: the platform's names and the log's newest
/// lines. A value rather than a derived struct for `update_state`'s reason: `serde` is not a direct
/// dependency. Takes nothing; an install with no log answers no lines.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn diagnostic_facts() -> serde_json::Value {
    let lines = open_log_path()
        .map(|path| diagnostic_tail(&path, DIAGNOSTIC_TAIL_LINES, DIAGNOSTIC_TAIL_BYTES))
        .unwrap_or_default();
    serde_json::json!({ "os": std::env::consts::OS, "arch": std::env::consts::ARCH, "lines": lines })
}

/// Write the builder's text as [`DIAGNOSTIC_FILE_NAME`] in `dir`, replacing the last one.
///
/// Refused unless it is a JSON object of the builder's `kind` and under the size cap, so the
/// command cannot put arbitrary text in the log directory. Written to a sibling and renamed, so
/// a reader never sees half a file; a failed rename leaves the sibling for the next press to
/// overwrite rather than a second removal in this module.
#[cfg(feature = "local-engine")]
fn write_diagnostic_file(dir: &Path, text: &str) -> Result<PathBuf, String> {
    if text.len() > DIAGNOSTIC_FILE_MAX_BYTES {
        return Err("ohmail: the diagnostic file is larger than any the app writes".to_string());
    }
    let parsed: serde_json::Value = serde_json::from_str(text)
        .map_err(|_| "ohmail: that is not a diagnostic file".to_string())?;
    if parsed.get("kind").and_then(|k| k.as_str()) != Some(DIAGNOSTIC_KIND) {
        return Err("ohmail: that is not a diagnostic file".to_string());
    }
    let target = dir.join(DIAGNOSTIC_FILE_NAME);
    let partial = dir.join(format!("{DIAGNOSTIC_FILE_NAME}.partial"));
    fs::write(&partial, text.as_bytes())
        .map_err(|err| format!("ohmail: the diagnostic file could not be written ({err})"))?;
    fs::rename(&partial, &target)
        .map_err(|err| format!("ohmail: the diagnostic file could not be written ({err})"))?;
    Ok(target)
}

/// Save the diagnostic file beside `engine.log` and answer its full path, which the window shows.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn diagnostic_save(text: String) -> Result<String, String> {
    let dir = open_log_path()
        .and_then(|path| path.parent().map(Path::to_path_buf))
        .ok_or_else(|| "ohmail: this install has no log folder to write beside".to_string())?;
    write_diagnostic_file(&dir, &text).map(|path| path.to_string_lossy().into_owned())
}

/// How many pieces of mail the dock or taskbar icon says are waiting. Zero removes the badge.
///
/// The COUNT is the window's, deliberately: what is unread is a fact about mail, and this process
/// has no reader of the mirror and no business acquiring one. All it does is put the number the
/// client already renders in the rail onto the icon.
///
/// Windows has no badge count — it carries an overlay icon instead — so the call is a no-op there
/// rather than an error. A platform that cannot show a badge is not a failure the window should
/// have to handle, and reporting one would put an error in front of somebody over decoration.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn set_badge<R: tauri::Runtime>(app: tauri::AppHandle<R>, count: u32) -> Result<(), String> {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    // `None` and `Some(0)` both remove it; `None` is the spelling that says so.
    let value = if count == 0 { None } else { Some(i64::from(count)) };
    match window.set_badge_count(value) {
        Ok(()) => Ok(()),
        Err(err) if cfg!(windows) => {
            log_line(format_args!("this platform has no badge count ({err})"));
            Ok(())
        }
        Err(err) => Err(format!("the badge could not be set ({err})")),
    }
}

/// THE FEW PLACES ON THE WEB THIS APP MAY OPEN, AND THE ONLY WAY IT CAN NAME ONE.
///
/// A hosted account is administered on the web — the plan, the password, the authenticator, the
/// recovery codes — and every one of those is a step-up ceremony against a server this window
/// cannot reach. Settings had no way to say so beyond a sentence, which leaves somebody reading
/// "manage this on the web" with no way to get there but retyping an address.
///
/// ── THE WINDOW NAMES A PLACE, NEVER A URL ───────────────────────────────────────────────────
///
/// This is the whole of the care, and it is why the argument is a KEY. If the page could pass a
/// URL, then anything that ever got a string into the page — a mail body, a sender's display name,
/// a bug in the sanitizer — could open an arbitrary address in the user's real browser, signed in
/// to everything they are signed in to. So the page passes `"account"` and this table decides what
/// that means. There is no path from a value in the webview to a host in the browser.
///
/// The table is also why the addresses live HERE rather than in the frontend: the bundle is
/// asserted to name no host at all, which is the claim the whole preview artifact rests on.
#[cfg(feature = "local-engine")]
const LINKS: [(&str, &str); 15] = [
    ("account", "https://ohmail.app/mailbox#/settings/account"),
    ("security", "https://ohmail.app/mailbox#/settings/security"),
    ("billing", "https://ohmail.app/mailbox#/settings/billing"),
    // THE ENTRY THAT CARRIES A QUERY, and it is a constant of this table like every other
    // character in it. `?settings=<pane>` is how the web client picks which Settings pane it opens
    // on (`initialPaneFromUrl`, read once at mount); the fragment alone only gets as far as the
    // Settings view's first pane, which is not the one somebody pressing "Manage mailboxes on the
    // web" asked for. The safety argument above is unchanged: the page passes the KEY `mailboxes`
    // and this line decides the whole address, so nothing a caller could shape reaches the browser.
    // `engine_tests.rs` admits this query by name and refuses any other.
    ("mailboxes", "https://ohmail.app/mailbox?settings=mailboxes#/settings"),
    ("calendar", "https://ohmail.app/mailbox#/cal/cal-setup?step=signin&way=icloud"),
    // The same constant-of-this-table rule applies to every character of this one. Settings → Devices on the hosted door is a way out to the account's
    // own device list, whose mint and revoke are step-up gated; landing on the web client's first
    // Settings pane instead of Devices would leave the person to find it, which is the thing the
    // `?settings=` parameter exists to prevent. The page passes the KEY `devices` and this line
    // decides the whole address.
    ("devices", "https://ohmail.app/mailbox?settings=devices#/settings"),
    // Settings → Storage, for `devices`' reason: Change plan and Add storage are step-up gated, so
    // the window's press opens the pane in the browser. Same constant-of-this-table rule.
    ("storage", "https://ohmail.app/mailbox#/settings/storage"),
    // The browser half of signing in to a hosted account: the page mints a one-use code and the
    // person types it into the window that opened it. It is the ONE entry here the app opens
    // BEFORE it has a session — the rest are administration of an account it is already serving
    // — and it carries no query for the same reason none of the others does: everything about
    // this address is fixed here, so no value from the page can shape where the browser goes.
    ("link-desktop", "https://ohmail.app/link-desktop"),
    // The one-confirm sign-in: the page names this computer and the person confirms there. It
    // opens ONLY with the request id the engine was given ([`approval_url_for`]); no bare page.
    ("approve", "https://ohmail.app/approve"),
    ("privacy", "https://ohmail.app/privacy"),
    ("subprocessors", "https://ohmail.app/subprocessors"),
    ("support", "https://ohmail.app/support"),
    // Setup asks for sign-in before it can use a session already held by the browser.
    ("join", "https://ohmail.app/join"),
    ("forgot-password", "https://ohmail.app/forgot-password"),
    ("setup", "https://ohmail.app/login?next=join&fresh=1"),
];

/// The address a key names, or `None`. Split out so the rule is testable without a browser.
#[cfg(feature = "local-engine")]
pub fn link_for(key: &str) -> Option<&'static str> {
    LINKS.iter().find(|(name, _)| *name == key).map(|(_, url)| *url)
}

/// The key whose page may carry a PKCE commitment, and the only one.
///
/// Named as a constant rather than written twice, because the whole safety argument for appending
/// ANYTHING to one of these addresses rests on it being this one page: `/link-desktop` is where a
/// code is minted, and the challenge is what makes that code worthless to anybody but this
/// process. Appending a parameter to `privacy` or `billing` would be a value from the window
/// shaping a URL, which is the thing [`LINKS`] exists to prevent.
#[cfg(feature = "local-engine")]
const LINK_DESKTOP_KEY: &str = "link-desktop";

/// A sign-in commitment and nothing else: 43 characters of base64url, which is what the SHA-256 of
/// anything is once base64url-encoded without padding.
///
/// EXACT, not a bound. There is one thing this value may be — the digest of the verifier the mail
/// engine is holding — and every other shape is a caller doing something else, so this is a gate
/// and not a sanitiser. It admits no `%`, no `&`, no `=` and no `#`, which is also what makes the
/// append below safe without an encoder: a value that passes this test is already its own
/// percent-encoding.
#[cfg(feature = "local-engine")]
fn is_challenge(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The address a key names, with the desktop link's optional commitment appended.
///
/// ── THE WINDOW STILL NAMES A PLACE. IT NOW ALSO NAMES A VALUE, AND THAT IS NOT THE SAME THING ──
///
/// The page passes a KEY and, for exactly one key, a challenge — never a URL, never a host, never
/// a parameter name. This function owns the scheme, the host, the path, the `?`, the parameter's
/// spelling and the rule about what may follow it. What the caller contributes is 43 characters
/// from a fixed alphabet, which cannot introduce a second parameter, a fragment, a credential or
/// another origin.
///
/// A MALFORMED CHALLENGE IS A REFUSAL, not a plain page. Opening `/link-desktop` without the
/// commitment would mint an UNBOUND code — one that any program which claimed `ohmail://` could
/// spend — while the app went on holding a verifier and believing the handoff was bound. Every
/// party would think the binding was on. Refusing puts the disagreement in front of the one person
/// who can do something about it, and the retype path is still on the screen behind it.
#[cfg(feature = "local-engine")]
pub fn link_url_for(key: &str, challenge: Option<&str>) -> Result<String, String> {
    let url = link_for(key).ok_or_else(|| format!("ohmail: {key} is not a place this app opens"))?;
    if key == APPROVE_KEY {
        return Err("ohmail: the approval page opens only with the request this app made".to_string());
    }
    let Some(challenge) = challenge.map(str::trim).filter(|c| !c.is_empty()) else {
        return Ok(url.to_string());
    };
    if key != LINK_DESKTOP_KEY {
        return Err(format!("ohmail: {key} is not a page that takes a sign-in commitment"));
    }
    if !is_challenge(challenge) {
        return Err("ohmail: that sign-in commitment is not one this app produced".to_string());
    }
    // No `#` in this row, so there is no fragment to insert before — asserted in `engine_tests.rs`
    // rather than assumed, because `mailboxes` DOES carry one and a later editor could give this
    // row a route too. A `?` appended after a fragment is part of the fragment and never reaches
    // the server, which would be a silently unbound page.
    Ok(format!("{url}?challenge={challenge}"))
}

/// The page a browser approval is confirmed on — the one key that takes a REQUEST ID, never a
/// challenge, and never opens without one.
#[cfg(feature = "local-engine")]
const APPROVE_KEY: &str = "approve";

/// A request id and nothing else: the hosted row's uuid, 36 characters, hex and four hyphens.
/// EXACT, like [`is_challenge`], and for its reason: it admits no `%`, `&`, `=` or `#`.
#[cfg(feature = "local-engine")]
fn is_request_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// The approval page for one request. A missing or malformed id is a refusal, never a plain page:
/// a page with no request confirms nothing, and a value from the window must not shape the URL.
#[cfg(feature = "local-engine")]
pub fn approval_url_for(request: Option<&str>) -> Result<String, String> {
    let url = link_for(APPROVE_KEY).ok_or_else(|| "ohmail: approve is not a place this app opens".to_string())?;
    let Some(request) = request.map(str::trim).filter(|r| !r.is_empty()) else {
        return Err("ohmail: the approval page opens only with the request this app made".to_string());
    };
    if !is_request_id(request) {
        return Err("ohmail: that sign-in request is not one this app made".to_string());
    }
    Ok(format!("{url}?request={request}"))
}

/// A value was offered at all: present and not blank, the reading [`link_url_for`] gives a challenge.
#[cfg(feature = "local-engine")]
fn named(value: Option<&str>) -> bool {
    value.map(str::trim).is_some_and(|v| !v.is_empty())
}

#[cfg(feature = "local-engine")]
fn server_settings_pane(key: &str) -> Option<&'static str> {
    match key {
        "server-account" => Some("account"),
        "server-security" => Some("security"),
        "server-devices" => Some("devices"),
        "server-storage" => Some("storage"),
        "server-mailboxes" => Some("mailboxes"),
        "server-calendar-google" => Some("calendar-google"),
        "server-calendar-microsoft" => Some("calendar-microsoft"),
        _ => None,
    }
}

#[cfg(feature = "local-engine")]
fn server_settings_origin(config: Option<&Config>, server: &str, pane: &str) -> Option<String> {
    let config = config?;
    let Config::Cloud(cloud) = config else { return None };
    if cloud.cloud_url != server || config.is_identity_pending() || config.is_door_pending() {
        return None;
    }
    if matches!(pane, "calendar-google" | "calendar-microsoft") {
        return (cloud.cloud_url == config::MANAGED_CLOUD_BASE
            && matches!(cloud.flavor.as_deref(), None | Some("managed")))
            .then(|| "https://ohmail.app".to_string());
    }
    config::self_hosted_origin(config)
}

#[cfg(feature = "local-engine")]
fn server_password_reset_target(config: Option<&Config>, server: Option<&str>) -> Result<String, String> {
    let origin = server.and_then(|base| server_settings_origin(config, base, "forgot-password"))
        .ok_or_else(|| "ohmail: this install's server changed".to_string())?;
    let target = format!("{origin}/forgot-password");
    external_url(&target)?;
    Ok(target)
}

#[cfg(feature = "local-engine")]
fn server_settings_request(pane: &str, challenge: Option<&str>, request: Option<&str>) -> Result<EngineRequest, String> {
    if named(challenge) || named(request) {
        return Err("ohmail: server Settings takes no sign-in value".to_string());
    }
    Ok(EngineRequest {
        method: "GET".into(),
        url: format!("/auth/session?settingsPane={pane}"),
        headers: Vec::new(),
        body: Vec::new(),
    })
}

#[cfg(feature = "local-engine")]
fn server_settings_target(origin: &str, account: &str, response: EngineResponse) -> Result<String, String> {
    let refused = || "ohmail: the server could not prepare Settings for this account".to_string();
    if response.status != 200 || response.body.len() > 2_048 || account.is_empty() {
        return Err(refused());
    }
    let body: serde_json::Value = serde_json::from_slice(&response.body).map_err(|_| refused())?;
    let reference = body["reference"].as_str().ok_or_else(refused)?;
    if body["account"].as_str() != Some(account)
        || !(40..=720).contains(&reference.len())
        || !reference.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(refused());
    }
    let target = format!("{origin}/login?settingsHandoff={reference}");
    external_url(&target)?;
    Ok(target)
}

/// What `open_link` opens: the approval page by its request, every other key by [`link_url_for`].
/// A value offered to the wrong key is refused, so neither parameter can reach the other's page.
#[cfg(feature = "local-engine")]
pub fn open_target(key: &str, challenge: Option<&str>, request: Option<&str>) -> Result<String, String> {
    if key == APPROVE_KEY {
        if named(challenge) {
            return Err("ohmail: the approval page does not take a sign-in commitment".to_string());
        }
        return approval_url_for(request);
    }
    if named(request) {
        return Err(format!("ohmail: {key} is not a page that takes a sign-in request"));
    }
    link_url_for(key, challenge)
}

/// Hand ONE address to whatever this machine opens addresses with.
///
/// The platform's own opener, by process rather than by a plugin: `open` on macOS, `xdg-open` on
/// the desktop Unixes, and `rundll32 url.dll,FileProtocolHandler` on Windows. That is one fewer
/// dependency to audit for a three-line call, and it opens no socket in this process — the browser
/// makes the request, as itself, with its own cookies. The engine-bearing build already spawns a
/// process (the engine), so this adds no capability to the artifact that was not already there;
/// the PREVIEW compiles none of it.
///
/// ── WINDOWS IS NOT `cmd /c start` ANY MORE, AND THE REASON IS THE NEW CALLER ─────────────────
///
/// `cmd /c start "" <url>` was correct while the only addresses reaching here were constants of
/// [`LINKS`]. It is NOT correct for a link in a message ([`popup_route`]), which a sender wrote:
/// `cmd.exe` re-parses its own command line, and Rust's argument escaping is written for
/// `CommandLineToArgvW` rather than for cmd's grammar — so a URL containing `&` (which is to say
/// most URLs with a query) is passed WITHOUT quotes, and cmd then reads the `&` as a command
/// separator. That is remote command execution from a link in a message, and no amount of
/// validation on this side is a defence against a second parser downstream.
///
/// `rundll32.exe` is executed directly, so no shell parses anything, and `FileProtocolHandler` is
/// the documented "open this address the way this user's own settings say to". Both callers use
/// it, because two openers would mean the safe one is the one nobody exercised.
/// THE ONE PLATFORM TABLE, shared by the two things this shell asks the system to open.
///
/// An address goes to it from [`spawn_opener`]; no file this process writes goes to it any more
/// (the attachment OPEN is gone, see `save_attachment`). ONE table, for the reason the Windows
/// change was made in the first place: two openers would mean the careful one is the one nobody
/// exercised.
///
/// The argument is an `OsStr` rather than a `&str` so a path crosses without a UTF-8 round trip —
/// a Windows path and a Linux path are both sequences the platform defines, and re-encoding one to
/// hand it to `Command` is a conversion that can only lose.
///
/// `rundll32.exe url.dll,FileProtocolHandler` answers both kinds on Windows: it is the documented
/// "open this the way this user's own settings say to", and it takes a local path as readily as a
/// URL. It is executed DIRECTLY, so no shell parses anything — see [`spawn_opener`] for the
/// injection this replaced.
/// The sentence for a machine that has no `xdg-open` at all.
///
/// Named, because the alternative is an ENOENT wearing the words "would not open a browser" — a
/// machine missing xdg-utils and a machine whose browser refused read identically, and only one
/// of them has a remedy the person can act on. The .deb and the .rpm declare no dependencies on
/// purpose (the runtime ships inside the artifact), so this is a state the packages allow.
#[cfg(all(feature = "local-engine", not(any(target_os = "macos", target_os = "windows"))))]
pub(crate) const NO_OPENER: &str =
    "ohmail: this computer has no xdg-open — install xdg-utils and links will open again";

/// The two places distributions put `xdg-open`, tried before `PATH`.
#[cfg(all(feature = "local-engine", not(any(target_os = "macos", target_os = "windows"))))]
const XDG_OPEN_LOCATIONS: &[&str] = &["/usr/bin/xdg-open", "/usr/local/bin/xdg-open"];

/// Where `xdg-open` is: the two usual places, then `PATH` minus the AppDir — the same half the
/// child is handed by [`scrub_bundled_environment`], so what resolves here is what the child
/// would have resolved. The shape is `default_mail.rs`'s `run_xdg`, which has resolved the
/// sibling tool this way since it existed. Every input is an argument so the absent case can be
/// driven; [`xdg_open_program`] is the one place that reads the environment.
#[cfg(all(feature = "local-engine", not(any(target_os = "macos", target_os = "windows"))))]
fn find_opener(
    locations: &[&str],
    path: Option<&std::ffi::OsStr>,
    appdir: Option<&Path>,
) -> Option<PathBuf> {
    find_program("xdg-open", locations, path, appdir)
}

/// [`find_opener`]'s lookup for any program by name: `gio` is the Linux opener's third route.
#[cfg(all(feature = "local-engine", not(any(target_os = "macos", target_os = "windows"))))]
pub(crate) fn find_program(
    name: &str,
    locations: &[&str],
    path: Option<&std::ffi::OsStr>,
    appdir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(found) = locations.iter().map(Path::new).find(|p| p.is_file()) {
        return Some(found.to_path_buf());
    }
    std::env::split_paths(path?)
        .filter(|dir| match appdir {
            Some(root) => !dir.starts_with(root),
            None => true,
        })
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

#[cfg(all(feature = "local-engine", not(any(target_os = "macos", target_os = "windows"))))]
pub(crate) fn xdg_open_program() -> Option<PathBuf> {
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    find_opener(
        XDG_OPEN_LOCATIONS,
        std::env::var_os("PATH").as_deref(),
        appdir.as_deref(),
    )
}

/// THE BUNDLE'S OWN WIRING, WHICH THE BROWSER MUST NOT INHERIT.
///
/// Measured on a released AppImage: the launcher exports these nine and puts the AppDir first on
/// `PATH`, "for everything it starts and nothing downstream can take it back off". A browser
/// started from here would load our glib instead of its own, and `xdg-open` would ask the
/// `xdg-mime` we ship which handler to use. The engine spawn has scrubbed its own environment
/// since it existed (`Launch::unset`); this is that defence for the other spawn, unconditional
/// because no platform's opener wants this process's library path.
#[cfg(feature = "local-engine")]
const BUNDLE_ENV: &[&str] = &[
    "LD_LIBRARY_PATH",
    "GTK_PATH",
    "GTK_EXE_PREFIX",
    "GTK_DATA_PREFIX",
    "GTK_IM_MODULE_FILE",
    "GTK_THEME",
    "GDK_PIXBUF_MODULE_FILE",
    "GIO_EXTRA_MODULES",
    "GSETTINGS_SCHEMA_DIR",
];

/// The two list variables are PRUNED, not removed: their host half is what the opener needs. A
/// list that prunes to nothing is removed outright — an empty `PATH` is not the platform default,
/// it is no directories at all, which is how an escape silently fails to escape.
#[cfg(feature = "local-engine")]
const BUNDLE_PATH_LISTS: &[&str] = &["PATH", "XDG_DATA_DIRS"];

/// One list variable's host half: its entries, minus everything under the AppDir. `None` when
/// nothing is left — the caller removes the variable rather than setting it empty.
#[cfg(feature = "local-engine")]
fn host_half(value: &std::ffi::OsStr, appdir: &Path) -> Option<std::ffi::OsString> {
    let kept: Vec<PathBuf> =
        std::env::split_paths(value).filter(|dir| !dir.starts_with(appdir)).collect();
    if kept.is_empty() {
        return None;
    }
    std::env::join_paths(&kept).ok()
}

/// The environment is an argument rather than a read, so the pruning can be driven by a test with
/// an AppImage's variables in hand — this machine has none of them, and a scrub with nothing to
/// take off would pass for a scrub that does nothing.
#[cfg(feature = "local-engine")]
fn scrub_from<F>(command: &mut Command, read: F)
where
    F: Fn(&str) -> Option<std::ffi::OsString>,
{
    // REMOVE FIRST, THEN SET, for `spawn_engine`'s reason: the two lists never overlap today and
    // this order means they never can.
    for key in BUNDLE_ENV {
        command.env_remove(key);
    }
    let Some(appdir) = read("APPDIR").filter(|d| !d.is_empty()).map(PathBuf::from) else {
        return;
    };
    for key in BUNDLE_PATH_LISTS {
        let Some(value) = read(key) else { continue };
        match host_half(&value, &appdir) {
            Some(host) => command.env(key, host),
            None => command.env_remove(key),
        };
    }
}

#[cfg(feature = "local-engine")]
pub(crate) fn scrub_bundled_environment(command: &mut Command) {
    // A browser outlives the app: it gets the launch's stderr, not `stderr.log`.
    command.stderr(crate::last_words::launch_stderr_for_child());
    scrub_from(command, |key| std::env::var_os(key));
}

// Linux opens through `open_routes`; this table is still its tests' reading of the platform.
#[cfg(feature = "local-engine")]
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(crate) fn opener_command(target: &std::ffi::OsStr) -> Result<Command, String> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = Command::new("/usr/bin/open");
        c.arg(target);
        c
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut c = Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c.arg(target);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = {
        let mut c = Command::new(xdg_open_program().ok_or(NO_OPENER)?);
        c.arg(target);
        c
    };
    scrub_bundled_environment(&mut command);
    Ok(command)
}

/// How long the shell listens for the opener to FAIL before it answers the window.
///
/// A successful `spawn` means a process started, never that anything opened: measured, an
/// `xdg-open` on a machine with no handler exits 3 with "no method available for opening" while
/// the `Ok` is already back at the window — so the link did nothing and nothing anywhere said so,
/// which is this whole family's defect returning through the one door left open. An opener that
/// hands off exits in milliseconds; one that execs the browser itself is still running at the
/// deadline, and still running is not a refusal.
#[cfg(feature = "local-engine")]
pub(crate) const OPENER_VERDICT: Duration = Duration::from_millis(1200);

#[cfg(feature = "local-engine")]
pub(crate) fn run_opener(mut command: Command, refused: &str) -> Result<(), String> {
    let child = command.spawn().map_err(|err| format!("{refused} ({err})"))?;
    // A THREAD BLOCKED ON THE CHILD, and this one waiting on a channel — rather than both asking
    // the kernel every 25 ms. It also REAPS: an opener that execs the browser itself is still
    // running at the deadline, and dropping its handle there left a zombie behind per link opened.
    let (done, verdict) = mpsc::channel();
    let mut child = child;
    thread::spawn(move || {
        let _ = done.send(child.wait());
    });
    match verdict.recv_timeout(OPENER_VERDICT) {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(format!("{refused} ({status})")),
        Ok(Err(err)) => Err(format!("{refused} ({err})")),
        // Still running at the deadline, and still running is not a refusal.
        Err(_) => Ok(()),
    }
}

/// Linux tries the desktop portal, then `xdg-open`, then `gio` (`open_routes.rs`); the other
/// platforms keep their one opener.
#[cfg(feature = "local-engine")]
pub(crate) fn spawn_opener(url: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        crate::open_routes::open(url)
    }
    #[cfg(not(target_os = "linux"))]
    {
        run_opener(opener_command(url.as_ref())?, "ohmail: this computer would not open a browser")
    }
}

/// Open one of [`LINKS`] in the user's own browser.
///
/// `challenge` is the second parameter and it is NOT a step towards a URL argument — see
/// [`link_url_for`], which owns every character of the address and admits 43 base64url characters
/// after one parameter name of its own choosing, for one key.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
async fn open_link(
    shell: tauri::State<'_, Arc<Shell>>,
    key: String,
    challenge: Option<String>,
    request: Option<String>,
    expected_server: Option<String>,
    expected_account: Option<String>,
) -> Result<(), String> {
    if key == "server-forgot-password" {
        if named(challenge.as_deref()) || named(request.as_deref()) || named(expected_account.as_deref()) {
            return Err("ohmail: password recovery takes only the configured server".to_string());
        }
        let target = {
            let _door = shell.door.lock().expect("shell door");
            server_password_reset_target(shell.paths.config().as_ref(), expected_server.as_deref())?
        };
        return spawn_opener(&target);
    }
    if key == "server-setup" {
        if named(challenge.as_deref()) || named(request.as_deref()) || named(expected_account.as_deref()) {
            return Err("ohmail: setup takes only the configured server".to_string());
        }
        let target = {
            let _door = shell.door.lock().expect("shell door");
            let origin = expected_server.as_deref()
                .and_then(|server| server_settings_origin(shell.paths.config().as_ref(), server, "setup"))
                .ok_or_else(|| "ohmail: this install's server changed".to_string())?;
            let target = format!("{origin}/login?next=join&fresh=1");
            external_url(&target)?;
            target
        };
        return spawn_opener(&target);
    }
    if let Some(pane) = server_settings_pane(&key) {
        let request = server_settings_request(pane, challenge.as_deref(), request.as_deref())?;
        let moved = || "ohmail: this install's server or account changed".to_string();
        let server = expected_server.as_deref().ok_or_else(moved)?;
        let account = expected_account.as_deref().filter(|id| !id.is_empty()).ok_or_else(moved)?;
        let (engine, origin) = {
            let _door = shell.door.lock().expect("shell door");
            if shell.pending_door.lock().expect("pending door").is_some() {
                return Err(moved());
            }
            let origin = server_settings_origin(shell.paths.config().as_ref(), server, pane).ok_or_else(moved)?;
            (shell.engine(), origin)
        };
        let response = engine.request_async(request).await?;
        let target = server_settings_target(&origin, account, response)?;
        let _door = shell.door.lock().expect("shell door");
        if shell.pending_door.lock().expect("pending door").is_some()
            || !Arc::ptr_eq(&engine, &shell.engine())
            || server_settings_origin(shell.paths.config().as_ref(), server, pane).as_deref() != Some(origin.as_str())
        {
            return Err(moved());
        }
        return spawn_opener(&target);
    }
    let target = open_target(&key, challenge.as_deref(), request.as_deref())?;
    spawn_opener(&target)
}

/// The longest address this shell will hand to a browser.
///
/// A bound rather than a limit anybody will meet: real links are hundreds of bytes, and the only
/// thing that produces a four-kilobyte one is a message trying to find out what happens.
#[cfg(feature = "local-engine")]
const EXTERNAL_URL_MAX: usize = 4096;

/// THE ONE PLACE A VALUE FROM A MESSAGE BECOMES AN ADDRESS IN THE USER'S REAL BROWSER.
///
/// [`LINKS`] exists because the window must not be able to name a URL, and its comment says so in
/// as many words: "anything that ever got a string into the page — a mail body, a sender's display
/// name, a bug in the sanitizer — could open an arbitrary address in the user's real browser".
/// This function is that rule being deliberately crossed, once, with the reason written down
/// rather than softened: **a link in a message is the mail client's job**, and a mail client whose
/// links do nothing is not one. Every other caller still goes through the key table.
///
/// So this is the gate, and it is a gate and not a sanitiser — nothing here repairs a value, it
/// only decides:
///
///  · the scheme is `http://` or `https://`, spelled out with the slashes rather than checked as
///    "the scheme is http", so `http:evil` and `https:/\x` are refused rather than normalised.
///    `mailto:`, `tel:` and `cid:` are refused HERE as well as upstream — `cid:` names a part of
///    the message and must never leave this machine, and the other two are addressed in
///    `open-external.ts`;
///  · there is an authority: something stands between the `//` and the first `/`, `?` or `#`;
///  · every character is one a URL may contain unencoded. Control characters and whitespace of
///    any kind (Unicode included, so a bidi override cannot ride along) are refused, as are the
///    seven the platform openers or a URL parser could read as structure. `URL.href` — which is
///    what composes every value that reaches here — already percent-encodes all of them, so a
///    value that fails this test is not a link that lost a character in transit, it is a caller
///    doing something else.
///
/// ── NOTHING IS TRIMMED, AND THAT IS THE INTERESTING LINE ────────────────────────────────────
///
/// This function judged `raw.trim()` and returned the trimmed value, which is safe exactly as
/// long as every caller spawns the RETURN value rather than the argument it passed in. That is a
/// convention, and a mutation proved it was one: rewriting the caller to `external_url(&url)?;
/// spawn_opener(&url)` left every case green while putting a trailing newline back on a string
/// bound for a command line.
///
/// So the divergence is gone rather than guarded. Whitespace anywhere — leading, trailing or
/// interior — is a refusal, the approved value and the argument are the same bytes, and the bug
/// the mutation introduced is no longer expressible. `URL.href` is what composes every value that
/// arrives here and it never has surrounding whitespace, so nothing legitimate is being turned
/// away; a caller that would have needed the trim gets a refusal it can read instead of a
/// silently different address.
#[cfg(feature = "local-engine")]
pub fn external_url(url: &str) -> Result<&str, String> {
    let refuse = |why: &str| Err(format!("ohmail: this is not an address the app opens ({why})"));

    if url.is_empty() {
        return refuse("empty");
    }
    if url.len() > EXTERNAL_URL_MAX {
        return refuse("longer than any real link");
    }

    let rest = if let Some(r) = strip_scheme(url, "http://") {
        r
    } else if let Some(r) = strip_scheme(url, "https://") {
        r
    } else {
        return refuse("only http and https are opened");
    };

    // The authority runs to the first delimiter. Empty means `http:///path`, which names no host.
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return refuse("no host");
    }

    // `"` `<` `>` `\` and backtick are the five, and the test for admitting a character here is
    // "does `URL.href` ever emit it", not "does it look dangerous". The serialiser that composes
    // each value reaching this function percent-encodes the first three and turns a `\` in the
    // path into `/`; the `\` and backtick it leaves past the path arrive encoded by the door
    // ([`browser_form`]). So refusing them costs no real link and closes the two that matter on
    // Windows: a `"` ends an argument under `CommandLineToArgvW`, and a `\` runs into its
    // backslash-before-quote rule.
    //
    // `^` AND `|` ARE DELIBERATELY ADMITTED, and they were on this list until it was checked.
    // `URL.href` leaves both alone — `?ids=1|2|3` survives serialisation exactly as written — so
    // refusing them would silently kill ordinary links, which is the defect this whole slice
    // exists to end rather than to relocate. They are shell metacharacters, and there is no
    // longer a shell: `spawn_opener` executes `open`, `xdg-open` or `rundll32.exe` directly, and
    // an argument handed to `CreateProcess`/`execve` is one argument whatever is in it. Their
    // danger was real for `cmd /c start` and died with it.
    //
    // THE BIDI CONTROLS ARE NAMED SEPARATELY, and finding out why is what this test was for:
    // `char::is_control()` is the Cc category and a bidi override is Cf, so `U+202E` passed a
    // check whose comment claimed it did not. They are refused not because they could reach a
    // shell — they could not, they are neither whitespace nor punctuation — but because their
    // whole purpose is to make a string display as something other than what it is, and this
    // string's next reader is a person looking at an address bar. Nothing legitimate puts one in
    // a URL unencoded.
    const BIDI: [char; 11] = [
        '\u{200e}', '\u{200f}', // LRM, RLM
        '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}', '\u{202e}', // the embedding/override set
        '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}', // the isolates, opener and terminator
    ];
    if url.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(c, '"' | '<' | '>' | '\\' | '`')
            || BIDI.contains(&c)
    }) {
        return refuse("it carries a character a URL may not carry unencoded");
    }

    Ok(url)
}

/// THE TWO CHARACTERS A LINK MAY CARRY AS THEY ARE PAST ITS PATH. `URL.href` and the webview's
/// own parser leave `\` in a query and a fragment, and a backtick in a query, so a link a message
/// draws arrives spelled so; [`external_url`] refuses both everywhere. Here they become `%5C` and
/// `%60` from the first `?` or `#` on, before anything judges, compares or opens the address: the
/// site decodes a query's escapes back to the same characters. Before that point a `\` is
/// structure (a parser reads it as `/`) and stays, so the gate still refuses it there.
#[cfg(feature = "local-engine")]
pub fn browser_form(url: &str) -> std::borrow::Cow<'_, str> {
    let Some(at) = url.find(['?', '#']) else { return url.into() };
    if !url[at..].contains(['\\', '`']) {
        return url.into();
    }
    let mut out = String::with_capacity(url.len() + 16);
    out.push_str(&url[..at]);
    for c in url[at..].chars() {
        match c {
            '\\' => out.push_str("%5C"),
            '`' => out.push_str("%60"),
            c => out.push(c),
        }
    }
    out.into()
}

/// The scheme prefix, matched case-insensitively, with the remainder returned.
///
/// Case-insensitive because `HTTPS://…` is the same address as `https://…` and a sender may write
/// either; ASCII-only because a scheme is ASCII by definition and `to_lowercase` on the whole URL
/// would be a copy of an attacker-sized string to compare seven characters.
#[cfg(feature = "local-engine")]
fn strip_scheme<'a>(url: &'a str, scheme: &str) -> Option<&'a str> {
    let head = url.get(..scheme.len())?;
    head.eq_ignore_ascii_case(scheme).then(|| &url[scheme.len()..])
}

// ═══ AN ATTACHMENT OPENS IN THE VIEWER THIS COMPUTER ALREADY HAS ═════════════════════════════
//
// ── THE DEFECT, WHICH IS THE SAME CLASS AS THE LINK ONE AND NOT THE SAME BUG ────────────────
//
// The web client delivers a file the way a page can: it mints a `blob:` URL and clicks a hidden
// `<a download>`. In a browser that saves the file. In this window it does NOTHING, silently, and
// the reason is one line in the webview layer: a `download` attribute makes the webview ask its
// host whether the navigation should become a download, and a host that registered no download
// handler answers by CANCELLING the navigation. So the click was answered correctly, by a
// component whose correct answer is "no", and there was no error to find anywhere — exactly the
// shape that made every link in the app do nothing before the shell answered new-window requests.
//
// The PDF viewer was a second, independent reason then: the window's policy said `worker-src
// 'none'` and the in-page PDF renderer was aliased out, so a reader who pressed a PDF got a panel
// saying to download it instead, over a Download that could not deliver a file. The window has
// run pdf.js with its own worker since (`src/window-pdfjs.ts`).
//
// ── THE SHAPE ──────────────────────────────────────────────────────────────────────────────
//
// The window names a part by its ID and never sends its bytes: the engine streams it into a
// staging file this process names under its own directory, and from there it is copied into the
// person's Downloads (`save_attachment`) or shown in the in-app preview (`attachment_preview.rs`).
// The window supplies an id and a display name and no path, directory or part of one; the name is
// put through [`attachment_file_name`] before it is joined to anything.

/// The most bytes this shell will write to disk to open or save.
///
/// The same number the mail service refuses a single attachment fetch at (`ATTACHMENT_MAX_FETCH_BYTES`,
/// 40 MiB: the largest file this app sends), so this is the second ring rather than a new rule. It
/// is repeated here because the process that does the WRITING should carry its own bound rather
/// than inherit one by agreement; `attachment-open-ceiling.test.ts` holds the two equal.
#[cfg(feature = "local-engine")]
pub(crate) const ATTACHMENT_MAX_BYTES: usize = 40 * 1024 * 1024;

/// The header the engine reads a streamed save's target file from (`apps/sidecar/src/attachment-file.ts`).
/// Only this shell sets it, on its own request; [`engine_request`] drops it from every window request.
#[cfg(feature = "local-engine")]
pub(crate) const ATTACHMENT_FILE_TARGET_HEADER: &str = "x-ohmail-file-target";

/// The directory, under this app's own data directory, that opened attachments are written into.
#[cfg(feature = "local-engine")]
const ATTACHMENT_DIR: &str = "opened";

/// The engine's one place to write a save: `<app_data>/opened`, handed over at spawn. The engine
/// creates a save's file only directly in it, compared by real path (`attachment-file.ts`).
#[cfg(feature = "local-engine")]
pub(crate) const ATTACHMENT_STAGING_DIR_VAR: &str = "OHMAIL_ATTACHMENT_STAGING_DIR";

/// How long an opened file is left on disk before a later open sweeps it away — 24 hours.
///
/// Not "delete it when the viewer closes", because nothing here can know that: `open` returns as
/// soon as the other program has been asked, and that program holds the file for as long as
/// somebody is reading it. A sweep on the way IN is the shape that cannot delete a file out from
/// under the person looking at it, since anything old enough to be swept was opened a day ago.
#[cfg(feature = "local-engine")]
pub(crate) const ATTACHMENT_KEEP: Duration = Duration::from_secs(24 * 60 * 60);

/// The longest file name written, in bytes.
///
/// Every filesystem this app runs on takes 255; the cap is well under it so that the unique
/// directory, the app's own path and a long home directory cannot add up to a path the platform
/// refuses. A refusal here would be a file that does not open, which is the defect being fixed.
#[cfg(feature = "local-engine")]
const ATTACHMENT_NAME_MAX: usize = 120;

/// The name used when a sender supplied nothing a filesystem can take.
#[cfg(feature = "local-engine")]
const ATTACHMENT_FALLBACK_NAME: &str = "attachment";

/// The device names Windows reserves, which are not files and cannot be made into one.
///
/// They are reserved with ANY extension and in any case — `CON`, `con.txt` and `CoN.pdf` all name
/// the console — so the test below is on the stem and is case-insensitive. On the other two
/// platforms these are ordinary names; the list is applied everywhere regardless, because a name
/// that behaves differently per platform is one that gets tested on the platform where it works.
#[cfg(feature = "local-engine")]
const RESERVED_STEMS: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A DISPLAY NAME FROM A MESSAGE, MADE INTO A FILE NAME — a total function, never a refusal.
///
/// Total on purpose, and that is the one interesting decision here. A refusal would mean an
/// attachment whose name a stranger chose badly cannot be opened at all, which hands the sender a
/// way to make the reader's file useless; every input therefore produces SOME name, and the
/// question this answers is only which one.
///
/// What it does, in order, and each line has a reason:
///
///  · **the last segment only.** Everything up to the final `/` or `\` is dropped, which is what
///    disposes of `../../.ssh/authorized_keys`, `/etc/passwd` and `C:\Windows\System32\x` in one
///    rule rather than three. Both separators always, on every platform: a `\` is an ordinary
///    character in a Linux name and a separator on Windows, and the name is composed on one
///    machine and may be read on another;
///  · **`.` and `..` are not names.** After the segment rule they are all that a path of dots can
///    still be, and joining either to a directory names the directory or its parent;
///  · **the characters no name may carry** become `_`: the control range (a newline in a file name
///    is a name that misreports itself everywhere it is printed), and `< > : " / \ | ? *`, which
///    Windows refuses outright and which each mean something structural to something. `:` in
///    particular is a stream separator on NTFS and was a separator on older macOS;
///  · **trailing dots and spaces are stripped.** Windows silently removes them when creating a
///    file, so `report.pdf .` becomes a file this process did not name and cannot then find;
///  · **a reserved stem is prefixed**, never dropped, so `NUL.pdf` stays recognisable as itself;
///  · **the length cap keeps the EXTENSION**, and that is not a nicety: the extension is the whole
///    of how every one of these platforms decides which program opens the file, so a truncation
///    that took it would produce a file that opens in nothing — this function's own failure mode.
#[cfg(feature = "local-engine")]
pub fn attachment_file_name(raw: &str) -> String {
    // The last path segment, by either separator.
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");

    let mut cleaned: String = last
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();

    // Windows drops these on create, so a name keeping them is a name this process cannot find
    // again. Leading whitespace goes too — a file called " report.pdf" is a file nobody can type.
    cleaned = cleaned.trim().trim_end_matches(['.', ' ']).trim().to_string();

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return ATTACHMENT_FALLBACK_NAME.to_string();
    }

    // The stem is everything before the FIRST dot, which is the rule Windows applies: `con.txt.pdf`
    // is the console device, not a PDF.
    let stem = cleaned.split('.').next().unwrap_or("");
    if RESERVED_STEMS.iter().any(|r| stem.eq_ignore_ascii_case(r)) {
        cleaned.insert(0, '_');
    }

    truncate_keeping_extension(&cleaned)
}

/// Bring a name under [`ATTACHMENT_NAME_MAX`] bytes without losing what opens it.
///
/// The extension is taken from the LAST dot and is kept only when it is short enough to plausibly
/// be one — a name that is one long dotted string has no extension worth protecting, and treating
/// its tail as one would keep 100 bytes of the sender's choosing and throw away the part a person
/// recognises. Truncation is on a char boundary, because a `String` sliced through the middle of a
/// multi-byte character panics.
#[cfg(feature = "local-engine")]
fn truncate_keeping_extension(name: &str) -> String {
    if name.len() <= ATTACHMENT_NAME_MAX {
        return name.to_string();
    }
    // At most 16 bytes of extension, dot included, and only when there is a stem in front of it.
    let ext = match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 16 => &name[at..],
        _ => "",
    };
    let room = ATTACHMENT_NAME_MAX - ext.len();
    let mut end = room.min(name.len());
    while end > 0 && !name.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = name[..end].to_string();
    out.push_str(ext);
    // A stem truncated to nothing (a 120-byte extension is not one, but a caller could still send
    // a name that is all one character) must not leave a bare dot.
    if out.is_empty() || out == ext {
        return ATTACHMENT_FALLBACK_NAME.to_string();
    }
    out
}

/// The directory opened attachments live under, made if it is not there.
#[cfg(feature = "local-engine")]
fn attachment_root(app_data: Option<&Path>) -> Result<PathBuf, String> {
    let Some(dir) = app_data else {
        return Err("ohmail: this computer named no place for the app to keep its files".to_string());
    };
    let root = dir.join(ATTACHMENT_DIR);
    fs::create_dir_all(&root)
        .map_err(|err| format!("ohmail: the folder for opened files could not be made ({err})"))?;
    tighten(&root);
    Ok(root)
}

/// The staging folder ([`attachment_root`] under this shell's data directory), for the preview.
#[cfg(feature = "local-engine")]
pub(crate) fn attachment_dir(shell: &Shell) -> Result<PathBuf, String> {
    attachment_root(shell.paths.app_data.as_deref())
}

/// Make a directory this process owns readable by nobody else. A no-op off unix, where the app's
/// own data directory already carries the user's ACL.
#[cfg(feature = "local-engine")]
fn tighten(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Best effort: a directory that could not be tightened is still inside the app's own data
        // directory, and refusing to open somebody's attachment over it would be the wrong trade.
        // Best effort is not silent, though — a mode that stayed wide goes in the log, because a
        // chmod that fails here fails on every open and nobody would ever have known.
        if let Err(err) = fs::set_permissions(path, fs::Permissions::from_mode(0o700)) {
            log_line(format_args!(
                "{} could not be made private ({err}); files opened from messages may be readable by other accounts on this computer",
                path.display()
            ));
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Delete anything under `root` that was opened longer ago than `keep`.
///
/// Best effort throughout, and deliberately so: this is housekeeping on the way in, and a file that
/// could not be removed — because the viewer still has it open, because a permission changed — must
/// never stop the attachment somebody just pressed from opening. Errors are dropped rather than
/// reported for the same reason.
///
/// `keep` is a PARAMETER rather than a read of [`ATTACHMENT_KEEP`], and the reason is that the
/// alternative is untestable without backdating a file's modification time, which `std` has no
/// setter for. With the window passed in, the two directions the threshold can be wrong in are one
/// call each: a zero window must take a file written a moment ago, and the real window must leave
/// it. The one caller passes the constant.
#[cfg(feature = "local-engine")]
pub(crate) fn sweep_attachments(root: &Path, keep: Duration) {
    let Ok(entries) = fs::read_dir(root) else { return };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        // Modified rather than created: `created` is not available on every filesystem this app
        // runs on, and these files are written once and never touched again, so the two agree.
        let Ok(modified) = meta.modified() else { continue };
        let Ok(age) = now.duration_since(modified) else { continue };
        if age < keep {
            continue;
        }
        if meta.is_dir() {
            let _ = fs::remove_dir_all(entry.path());
        } else {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Split a sanitised attachment name into its stem and its extension.
///
/// The same rule [`truncate_keeping_extension`] applies, and for the same reason: the extension is
/// how every one of these platforms picks the program, and a name that is one long dotted string
/// has no extension worth protecting. A leading dot is a stem (`.gitignore` is not an extension).
#[cfg(feature = "local-engine")]
fn split_attachment_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 16 => (&name[..at], &name[at..]),
        _ => (name, ""),
    }
}

/// `Invoice.pdf` + 2 → `Invoice (2).pdf`. The browser's own answer, and the reader's.
///
/// The number goes on the STEM and never on the tail, so the extension survives, and the stem is
/// trimmed on a char boundary first when the suffix would push the name over
/// [`ATTACHMENT_NAME_MAX`] — slicing through a multi-byte character is a panic, not a wrong name.
#[cfg(feature = "local-engine")]
fn numbered_attachment_name(name: &str, n: u32) -> String {
    let (stem, ext) = split_attachment_extension(name);
    let suffix = format!(" ({n})");
    let room = ATTACHMENT_NAME_MAX.saturating_sub(ext.len() + suffix.len());
    let mut end = room.min(stem.len());
    while end > 0 && !stem.is_char_boundary(end) {
        end -= 1;
    }
    let kept = if end == 0 { ATTACHMENT_FALLBACK_NAME } else { &stem[..end] };
    format!("{kept}{suffix}{ext}")
}

/// How many names are tried before a save gives up. Past this the directory holds a thousand files
/// of one name and the person has a different problem than this command can solve.
#[cfg(feature = "local-engine")]
const DOWNLOAD_NAME_TRIES: u32 = 1000;

/// Write `bytes` into `root` under `name`, numbering rather than overwriting, and answer the path.
///
/// ── A DIRECTORY THE PERSON OWNS ────────────────────────────────────────────────────────────
///
/// This writes into a directory THE PERSON OWNS and shares with everything
/// else they have downloaded, so a collision has exactly one acceptable answer: keep both, under
/// the name the browser would have used. Overwriting is not available — the file already there may
/// be the reader's own work.
///
/// `create_new(true)` is what makes the numbering correct rather than nearly correct: it is the
/// filesystem that decides whether the name was taken, atomically, at the moment of the write.
/// An `exists()` check before an open is a race with every other program on the machine, and the
/// loser of that race silently truncates somebody's file.
#[cfg(feature = "local-engine")]
fn save_into_downloads(root: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    save_into_downloads_with(root, name, &mut |file| file.write_all(bytes))
}

/// [`save_into_downloads`] with the content written by `fill`, so a file the engine streamed to disk
/// is copied in without being read into memory. A failed fill removes the file it created.
#[cfg(feature = "local-engine")]
fn save_into_downloads_with(
    root: &Path,
    name: &str,
    fill: &mut dyn FnMut(&mut File) -> io::Result<()>,
) -> Result<PathBuf, String> {
    for n in 1..=DOWNLOAD_NAME_TRIES {
        let candidate = if n == 1 { name.to_string() } else { numbered_attachment_name(name, n) };
        let path = root.join(&candidate);
        // THE SECOND RING. `attachment_file_name` has already reduced the sender's display name to
        // a last segment with no separator in it, and this reads the path that is actually about to
        // be written: it must sit DIRECTLY in the Downloads directory under the name we composed.
        // A sanitiser is a function somebody can change; a composed path is the thing being asked
        // about, and the two disagreeing is exactly the day this refusal is for.
        if path.parent() != Some(root) || path.file_name() != Some(std::ffi::OsStr::new(&candidate)) {
            return Err("ohmail: this file's name does not belong in your Downloads folder".to_string());
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            // The reader's own file in the reader's own folder — their umask, not this app's
            // private mode: a download somebody cannot hand to another program is not a download.
            options.mode(0o644);
        }
        match options.open(&path) {
            Ok(mut file) => {
                let written = fill(&mut file)
                    .map_err(|err| format!("ohmail: this file could not be saved ({err})"))
                    .and_then(|()| {
                        file.sync_all()
                            .map_err(|err| format!("ohmail: this file could not be flushed to disk ({err})"))
                    });
                if let Err(err) = written {
                    // The file this call just created and nobody else has had: a press that says
                    // "not saved" leaves no half file behind it.
                    drop(file);
                    let _ = fs::remove_file(&path);
                    return Err(err);
                }
                return Ok(path);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("ohmail: this file could not be saved ({err})")),
        }
    }
    Err(format!("ohmail: there are already {DOWNLOAD_NAME_TRIES} files called {name} in your Downloads folder"))
}

/// The Downloads folder a save uses: the platform's, else `home/Downloads` (the XDG default, and
/// where macOS and Windows keep it too), and none inside a sandbox, whose `$HOME` is not the
/// person's and is thrown away at quit.
pub(crate) fn downloads_dir(platform: Option<PathBuf>, home: Option<PathBuf>, sandboxed: bool) -> Option<PathBuf> {
    platform.or_else(|| if sandboxed { None } else { home.map(|home| home.join("Downloads")) })
}

/// The framework's answer, asked again at every save (`download_dir()` re-reads `user-dirs.dirs`).
fn downloads_resolver(app: tauri::AppHandle, sandboxed: bool) -> DownloadsResolver {
    use tauri::Manager;
    Arc::new(move || {
        downloads_dir(app.path().download_dir().ok(), app.path().home_dir().ok(), sandboxed)
            .map(|dir| without_verbatim_prefix(&dir))
    })
}

/// The Downloads folder for this save, asked now and made if it is not there.
#[cfg(feature = "local-engine")]
fn downloads_now(paths: &ShellPaths) -> Result<PathBuf, String> {
    let dir = paths.downloads.as_ref().and_then(|resolve| resolve());
    downloads_root(dir.as_deref())
}

/// The user's Downloads directory, made if it is not there.
///
/// `create_dir_all` and not a bare existence check: a person can delete the folder, and the answer
/// to that is to make it again rather than to refuse to save their mail. Nothing is tightened here
/// — this directory belongs to the person, not to this app.
#[cfg(feature = "local-engine")]
fn downloads_root(downloads: Option<&Path>) -> Result<PathBuf, String> {
    let Some(dir) = downloads else {
        return Err("ohmail: this computer named no Downloads folder".to_string());
    };
    fs::create_dir_all(dir)
        .map_err(|err| format!("ohmail: your Downloads folder could not be reached ({err})"))?;
    Ok(dir.to_path_buf())
}

/// Save one attachment into the user's Downloads folder, and answer where it landed.
///
/// The web client answers a press with `<a download>`; a Tauri webview registers no download
/// handler and CANCELS that navigation, which is why the desktop asks the shell at all. This is the
/// DOWNLOAD; there is no OPEN any more (see the note after `engine_refusal`).
///
/// The window names the part by its ID and never sends its bytes: the file this process holds for that
/// window (`attachment_preview::Previews`, where [`stage_attachment`] put it once) is copied into Downloads,
/// so nothing is fetched here and a part the window does not hold is not saved.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
async fn save_attachment<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    previews: tauri::State<'_, crate::attachment_preview::Previews>,
    attachment_id: String,
    filename: String,
) -> Result<String, String> {
    let label = window.label().to_owned();
    let shell = Arc::clone(&shell);
    let previews = previews.inner().clone();
    blocking_engine_call(move || {
        shell.with_attachment_window(&label, |_, generation| {
            save_held(&previews, &label, generation, &attachment_id, &filename, || downloads_now(&shell.paths))
        }).unwrap_or_else(|| Err("the attachment session changed".into()))
    }).await.map_err(|_| "ohmail: this file was not saved".to_string())?
}

/// [`save_attachment`]'s work: the held part, as one window's session holds it, into the folder `downloads` names.
#[cfg(feature = "local-engine")]
pub(crate) fn save_held(
    previews: &crate::attachment_preview::Previews,
    window: &str,
    generation: u64,
    attachment_id: &str,
    filename: &str,
    downloads: impl FnOnce() -> Result<PathBuf, String>,
) -> Result<String, String> {
    let held = previews.held(window, generation, attachment_id)
        .ok_or("ohmail: this app does not hold this file any more")?;
    let path = save_into_downloads_with(&downloads()?, &attachment_file_name(filename), &mut |file| {
        held.read(|staged| copy_staged(staged, held.size, file))
    })?;
    Ok(path.to_string_lossy().into_owned())
}

/// Copy the staged file into `file`, refusing one that is not the size the engine said it wrote.
#[cfg(feature = "local-engine")]
fn copy_staged(mut staged: &File, bytes: u64, file: &mut File) -> io::Result<()> {
    let copied = io::copy(&mut staged, file)?;
    if copied == bytes { Ok(()) } else { Err(io::Error::other("the engine's file is not the size it said")) }
}

/// The staging path as the header carries it: base64 of its UTF-8, because a header value is
/// Latin-1 on the engine's side and a profile folder may be named in any script.
#[cfg(feature = "local-engine")]
pub(crate) fn file_target_value(target: &str) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(target.as_bytes())
}

/// The spawn's `OHMAIL_ATTACHMENT_STAGING_DIR`: [`attachment_root`]'s folder under `root`.
#[cfg(feature = "local-engine")]
fn staging_dir_pair(root: &Path) -> (OsString, OsString) {
    (OsString::from(ATTACHMENT_STAGING_DIR_VAR), root.join(ATTACHMENT_DIR).into_os_string())
}

/// A new staging path under `root`: `<32 hex>.part`, the only shape the engine will create.
#[cfg(feature = "local-engine")]
pub(crate) fn staging_path(root: &Path) -> Result<PathBuf, String> {
    let mut unique = [0u8; 16];
    getrandom::fill(&mut unique)
        .map_err(|err| format!("ohmail: this computer would not supply random bytes ({err})"))?;
    let name: String = unique.iter().map(|b| format!("{b:02x}")).collect();
    Ok(root.join(format!("{name}.part")))
}

/// Have the engine stream one attachment into `staged`, and answer the size it says it wrote.
#[cfg(feature = "local-engine")]
pub(crate) fn stage_attachment(engine: &Engine, staged: &Path, attachment_id: &str) -> Result<u64, serde_json::Value> {
    let refuse = |text: String| serde_json::Value::String(format!("ohmail: {text}"));
    if !is_attachment_id(attachment_id) {
        return Err(refuse("this is not an attachment this app can save".to_string()));
    }
    let target = staged.to_str().ok_or_else(|| refuse("the app's own folder has a name this save cannot pass on".to_string()))?;
    let res = engine
        .request(EngineRequest {
            method: "POST".to_string(),
            url: format!("/attachments/{attachment_id}/file"),
            headers: vec![(ATTACHMENT_FILE_TARGET_HEADER.to_string(), file_target_value(target))],
            body: Vec::new(),
        })
        .map_err(|err| refuse(format!("the engine did not save this file ({err})")))?;
    if !(200..300).contains(&res.status) {
        return Err(engine_refusal(res.status, &res.headers, &res.body));
    }
    match serde_json::from_slice::<serde_json::Value>(&res.body).ok().and_then(|v| v["bytes"].as_u64()) {
        Some(n) if n > 0 && n <= ATTACHMENT_MAX_BYTES as u64 => Ok(n),
        _ => Err(refuse("the engine's answer does not say what it wrote".to_string())),
    }
}

/// An attachment id as the API mints it: a UUID, so it composes into the engine's URL as itself.
#[cfg(feature = "local-engine")]
pub(crate) fn is_attachment_id(id: &str) -> bool {
    id.len() == 36
        && id.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// The engine's refusal envelope `{error:{code,message,retryable}}`, as the window reads it, with the wait its
/// `Retry-After` names.
#[cfg(feature = "local-engine")]
pub(crate) fn engine_refusal(status: u16, headers: &[(String, String)], body: &[u8]) -> serde_json::Value {
    let parsed = serde_json::from_slice::<serde_json::Value>(body).unwrap_or(serde_json::Value::Null);
    let error = &parsed["error"];
    serde_json::json!({
        "status": status,
        "code": error["code"].as_str(),
        "message": error["message"].as_str().unwrap_or("the engine would not fetch this attachment"),
        "retryable": error["retryable"].as_bool(),
        "retryAfter": headers.iter().find(|(name, _)| name.eq_ignore_ascii_case("retry-after")).map(|(_, wait)| wait),
    })
}

// THE OPEN IS GONE. `open_attachment` wrote bytes and a name the window chose
// and handed the file to the platform opener (on Windows, rundll32 runs an `.exe`): native code
// one call from any script in the window, with no caller left. An Open verb that returns is
// rebuilt by id on the staging door, as `save_attachment` is, with an executable-type refusal.

// ═══ THE WAY BACK IN: `ohmail://link?code=…` ═════════════════════════════════════════════════
//
// The browser half of signing in mints a one-use handoff code. Until now the only way that code
// could reach this app was a person reading it and retyping it, because a URL scheme is claimed by
// whichever program on the machine registered it and NOTHING authenticates that claim. What makes
// the scheme usable is that the code is bound before it exists: the engine invents a PKCE verifier,
// keeps it in its own memory, and the page carries only `sha256(verifier)`, so the account refuses
// to spend the code for any caller that cannot produce the verifier. A program that intercepts the
// link gets a string it cannot exchange for anything, and a failed attempt does not consume it.
//
// ── THIS PROCESS DOES NOT CLAIM THE CODE. IT ANNOUNCES IT. ──────────────────────────────────
//
// The code goes to the WINDOW as an event, and the window sends it down the bridge to the engine —
// the same path the retyped code has always taken, and the same path the mailbox password takes.
// The shell composes no credential, holds none in its memory and stores none, which is the rule
// `engine_configure` already refuses payloads to protect. So this adds NO new capability: the
// window's grant is unchanged, and the one permission involved (`core:event:allow-listen`) is the
// one the menu already uses.
//
// ── A COLD LAUNCH CANNOT COMPLETE A HANDOFF, AND THAT IS THE DESIGN RATHER THAN A GAP ───────
//
// An activation that STARTS the app arrives at a process whose engine has just been spawned and
// holds no verifier — the verifier died with the previous engine, if there ever was one. Such a
// code is bound to a commitment nobody can answer, so it is unspendable by this app and by anyone
// else; announcing it into a window that is not listening yet loses nothing that was worth
// anything. The person presses the button again, or types the code, and both work.

/// The event the shell emits when a scheme activation carried a handoff code.
///
/// A third channel beside `menu:navigate` and `menu:command`, for the reason those two are separate
/// from each other: the payloads are different KINDS of value and the frontend validates each on
/// its own terms. Folding a credential-shaped payload into a union that also carries route names
/// would be the one place a stale shell could turn one into the other.
#[cfg(feature = "local-engine")]
pub const LINK_CODE_EVENT: &str = "link:code";

/// The scheme this app registers, and the single action it answers on it.
///
/// Registered from `tauri.engine.conf.json` — the ENGINE build's overlay only, so the interface
/// preview claims nothing machine-wide. The action is checked here rather than trusted, because
/// registering a scheme means every `ohmail://…` on the machine arrives at this process.
#[cfg(feature = "local-engine")]
const LINK_SCHEME: &str = "ohmail";
#[cfg(feature = "local-engine")]
const LINK_ACTION: &str = "link";
/// The ONE query key a link may carry. Not a first key among others — the only one.
#[cfg(feature = "local-engine")]
const LINK_CODE_KEY: &str = "code";
/// The same bound the hosted claim applies. A real code is `generateToken()`-shaped and nowhere
/// near it; anything longer is somebody sending a megabyte through a scheme handler.
#[cfg(feature = "local-engine")]
const LINK_CODE_MAX: usize = 512;

/// One percent-decoded query value, or `None` if the encoding is malformed.
///
/// `+` is left ALONE rather than turned into a space: that convention belongs to HTML form
/// encoding, not to RFC 3986, and `encodeURIComponent` — which is what composes this link — never
/// emits one. Reading it as a space would silently corrupt a code that legitimately contained it.
#[cfg(feature = "local-engine")]
fn percent_decode(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = raw.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The handoff code an activation carried, or `None` for every link that is not exactly one.
///
/// ── IT IS A GRAMMAR, NOT AN EXTRACTION ──────────────────────────────────────────────────────
///
/// Registering `ohmail://` means every such link on the machine — from a mail body, a chat message,
/// a web page — is delivered here. So this refuses everything it does not recognise instead of
/// finding a `code=` somewhere inside it: one action, one query key, no fragment, no repetition.
/// `ohmail://link?code=A&code=B` is refused rather than resolved to either, because a reader that
/// picks one of two answers is a reader an attacker can aim.
///
/// The VALUE's shape is deliberately not asserted beyond a length bound and a ban on control
/// characters. The code is a server-minted opaque string, and a format assertion here would be a
/// second, quieter definition of what the account issues — the kind that keeps working until the
/// issuer changes and then refuses every valid code with a sentence nobody can see. `doors.ts`
/// declines the same assertion for the same reason.
#[cfg(feature = "local-engine")]
pub fn code_from_link(raw: &str) -> Option<String> {
    let rest = raw.strip_prefix(&format!("{LINK_SCHEME}://"))?;
    // A fragment is refused rather than trimmed: this app answers no link that has one, and
    // trimming would accept `ohmail://link?code=x#anything` as though the tail were not there.
    if rest.contains('#') {
        return None;
    }
    let (action, query) = rest.split_once('?')?;
    // `ohmail://link?…` and `ohmail://link/?…` are the same activation — the trailing slash is the
    // platform's, not the sender's. Anything else in the path is a different action.
    if action.trim_end_matches('/') != LINK_ACTION {
        return None;
    }
    let mut found: Option<String> = None;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        // EVERY key is checked, not just until one matches: an unknown parameter beside the code
        // means this link was composed by something that does not know what this app answers.
        if key != LINK_CODE_KEY || found.is_some() {
            return None;
        }
        let decoded = percent_decode(value)?;
        if decoded.is_empty()
            || decoded.len() > LINK_CODE_MAX
            || decoded.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return None;
        }
        found = Some(decoded);
    }
    found
}

/// The event the shell emits when a MAILTO activation arrived — a poke, deliberately empty.
///
/// A fourth channel beside the three above, for the reason those are separate from each other —
/// and unlike `link:code` it carries NOTHING: the link itself waits in [`MailtoPending`] until the
/// window asks for it over `mailto_claim`. That claim shape exists for the activation that STARTS
/// the app: an event emitted before the page's script runs is an event nobody hears, and a mailto
/// click is precisely the click that launches a closed mail client. Held state plus a claiming
/// command delivers the same link exactly once on both paths, warm and cold.
#[cfg(feature = "local-engine")]
pub const MAILTO_EVENT: &str = "link:mailto";

/// The event the shell emits when a link will not open, carrying the address and why
/// ([`refusal_payload`]): the window says so in one sentence, wherever the link was drawn, in
/// ohmail's words for its own gate and this computer's for its opener. The payload is never
/// written to a log.
#[cfg(feature = "local-engine")]
pub const LINK_REFUSED_EVENT: &str = "link:refused";

/// Longer than any real mailto link by orders of magnitude, and short enough that a hostile page
/// cannot push megabytes through a scheme activation. The window's parser applies its own,
/// tighter, per-field caps; this bound is only what may cross the bridge at all.
#[cfg(feature = "local-engine")]
const MAILTO_MAX: usize = 128 * 1024;

/// The mailto link an activation carried, or `None` for everything that is not one this process
/// will hold.
///
/// The same posture as [`code_from_link`], one layer looser on purpose: the GRAMMAR of a mailto —
/// which headers exist, what a recipient is — belongs to the window's parser, which is the one
/// place it is defined and tested (`src/mailto.ts`). What is enforced here is only what must be
/// true before the string is worth holding in this process at all: the scheme (case-insensitive,
/// because launchers do not normalise it), a length bound, and no control characters — a raw CR
/// or NUL in an OS-delivered URL is nobody's mail link.
#[cfg(feature = "local-engine")]
pub fn mailto_link(raw: &str) -> Option<String> {
    if raw.len() < "mailto:".len() || !raw[.."mailto:".len()].eq_ignore_ascii_case("mailto:") {
        return None;
    }
    if raw.len() > MAILTO_MAX || raw.chars().any(|c| c.is_control()) {
        return None;
    }
    Some(raw.to_string())
}

/// Where a mailto activation waits for the window — one slot, newest wins.
///
/// One slot rather than a queue, deliberately: two mailto clicks before the window is ready are
/// two compose forms this app cannot show at once, and the person's intent is the link they
/// clicked LAST. The slot is taken (not read) by `mailto_claim`, so a link is consumed exactly
/// once, and nothing about it — addresses are somebody's personal data — is ever logged.
#[cfg(feature = "local-engine")]
pub struct MailtoPending(pub std::sync::Mutex<Option<String>>);

/// The window claims the held mailto link, if one is waiting. Take-semantics: the same link is
/// never answered twice, so a re-mounting window cannot seed the same compose again.
#[cfg(feature = "local-engine")]
#[tauri::command(async)]
fn mailto_claim(pending: tauri::State<'_, MailtoPending>) -> Option<String> {
    pending.0.lock().ok()?.take()
}

/// Hand a scheme activation to the window, and bring the window to the front.
///
/// The order is deliberate. The window is raised whatever the link said — somebody has just pressed
/// a button in their browser and expects this app, and a link this process refuses is still a
/// reason to show the screen that explains what to do instead. The EVENT is only emitted for a link
/// this app answers, and there are exactly two of those: an `ohmail://link` carrying a handoff
/// code, and a `mailto:` for the compose form.
///
/// A failed emit is not worth taking a mail client down for: the window may be closing, and the
/// cost is a handoff that has to be retried by hand — which is the fallback the screen is already
/// showing.
#[cfg(feature = "local-engine")]
fn announce_link<R: tauri::Runtime>(app: &tauri::AppHandle<R>, raw: &str) {
    use tauri::{Emitter, Manager};
    if crate::reopen::REOPEN.keep([raw]) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Some(link) = mailto_link(raw) {
        // NEVER the link's content in a log line: who somebody writes to is theirs.
        log_line(format_args!("a mailto link arrived and is held for the window"));
        if let Some(pending) = app.try_state::<MailtoPending>() {
            if let Ok(mut slot) = pending.0.lock() {
                *slot = Some(link);
            }
        }
        let _ = app.emit(MAILTO_EVENT, ());
        return;
    }
    match code_from_link(raw) {
        // NEVER the code itself, here or in any other line this process writes: it is worth a
        // session for two minutes, and a log file outlives that by a great deal.
        Some(code) => {
            log_line(format_args!("a sign-in link arrived and was handed to the window"));
            let _ = app.emit(LINK_CODE_EVENT, code);
        }
        None => log_line(format_args!(
            "a link arrived on this app's scheme that it does not answer; ignored"
        )),
    }
}

/// Where a new-window request from the window goes. It is the one way a link leaves: a message
/// frame's links are forced to `target="_blank"` and reach the shell as this request on all three
/// engines, and the app document's are turned into one inside the click (`open-external.ts`).
/// Each engine's hook is armed in `link_gate.rs`.
#[cfg(feature = "local-engine")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PopupRoute {
    /// An address [`crate::rendered_links::admitted`] lets through, for the user's own browser.
    Browser(String),
    /// An admitted address [`crate::rendered_links::asked`] asks about (a surface marked it: its
    /// label names another site): held until the person answers the window's ask ([`LinkAskHeld`]).
    Ask(String),
    /// A `mailto:` link, byte-exact, for the compose form.
    Compose(String),
    /// An http(s) address it refuses, and why: said on screen, never opened.
    Refused { url: String, why: crate::rendered_links::Why },
    /// The app's own origin, or a scheme this app never opens (`cid:` above all).
    Ignored,
}

/// WHO ASKED FOR A NEW WINDOW: the person, by a click or a key press the webview itself counted
/// as theirs (an assistive press included), or a script. Each engine says it per request
/// (`link_gate.rs`); the shell mints nothing the page could read.
#[cfg(feature = "local-engine")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Activation {
    Person,
    Script,
}

#[cfg(feature = "local-engine")]
impl Activation {
    /// `Person` for a request the webview marked as the person's, `Script` for anything else.
    pub fn of(by_person: bool) -> Activation {
        if by_person {
            Activation::Person
        } else {
            Activation::Script
        }
    }
}

/// Tauri's http(s) spellings of the window's own origin. Its `tauri:`, `ipc:` and `asset:` schemes
/// need no entry: every scheme but http(s) and mailto is ignored already.
#[cfg(feature = "local-engine")]
const OWN_HOSTS: [&str; 3] = ["tauri.localhost", "ipc.localhost", "asset.localhost"];

/// The host of an `http(s)://` address, lowercased, without userinfo or port.
#[cfg(feature = "local-engine")]
fn http_host(url: &str) -> Option<String> {
    let rest = strip_scheme(url, "http://").or_else(|| strip_scheme(url, "https://"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or("");
    let host = if host.starts_with('[') { host } else { host.split(':').next().unwrap_or("") };
    Some(host.to_ascii_lowercase())
}

/// Classify one new-window request against the links on screen (`set`, `None` before it is
/// managed) and who asked. Pure: `mailto:` to compose; http(s) on the app's own host ignored (a
/// middle-click on an in-app link must not send the browser to `tauri.localhost`); any other
/// http(s) through [`crate::rendered_links::admitted`], then the activation, so a refusal names
/// the first rule it broke: shape, on screen, gesture. A person's press that asks
/// ([`crate::rendered_links::asked`]) is held for the window's ask instead of opened. Everything
/// else ignored.
#[cfg(feature = "local-engine")]
pub fn popup_route(url: &str, set: Option<&crate::rendered_links::Rendered>, activation: Activation) -> PopupRoute {
    let Some((scheme, _)) = url.split_once(':') else { return PopupRoute::Ignored };
    let scheme = scheme.to_ascii_lowercase();
    if scheme == "mailto" {
        return mailto_link(url).map_or(PopupRoute::Ignored, PopupRoute::Compose);
    }
    if scheme != "http" && scheme != "https" {
        return PopupRoute::Ignored;
    }
    if http_host(url).is_some_and(|host| OWN_HOSTS.contains(&host.as_str())) {
        return PopupRoute::Ignored;
    }
    // Judged, compared and opened in one spelling: `\` and a backtick past the path encoded.
    let encoded = browser_form(url);
    let url: &str = &encoded;
    match crate::rendered_links::admitted(url, set) {
        Ok(admitted) if activation == Activation::Person && crate::rendered_links::asked(admitted, set) => {
            PopupRoute::Ask(admitted.to_string())
        }
        Ok(admitted) if activation == Activation::Person => PopupRoute::Browser(admitted.to_string()),
        Ok(_) => PopupRoute::Refused { url: url.to_string(), why: crate::rendered_links::Why::Gesture },
        Err(refusal) => PopupRoute::Refused { url: url.to_string(), why: refusal.why },
    }
}

/// The event the shell emits when it holds a press for the window's ask: `{token, url}`. The window
/// names the address to the person and answers with the token alone ([`link_ask_open`]).
#[cfg(feature = "local-engine")]
pub const LINK_ASK_EVENT: &str = "link:ask";

/// How long a held press waits for the window's answer.
#[cfg(feature = "local-engine")]
pub const LINK_ASK_HOLD: Duration = Duration::from_secs(120);

/// The sentence a window hears for an answer that finds no press held under its token.
#[cfg(feature = "local-engine")]
const LINK_ASK_GONE: &str = "ohmail: that link is no longer waiting to open (press it again)";

/// The one press held for the window's answer — one slot, and a newer press replaces it. The token
/// is the shell's own random; the window names no address, so it can open only what was pressed.
#[cfg(feature = "local-engine")]
#[derive(Default)]
pub struct LinkAskHeld(std::sync::Mutex<Option<HeldPress>>);

#[cfg(feature = "local-engine")]
struct HeldPress {
    token: String,
    url: String,
    at: Instant,
}

#[cfg(feature = "local-engine")]
impl LinkAskHeld {
    /// Hold `url` under `token`, pressed `at`; any press held before is let go.
    pub fn hold(&self, token: String, url: String, at: Instant) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = Some(HeldPress { token, url, at });
        }
    }

    /// Take the address held under `token` if it was pressed within [`LINK_ASK_HOLD`] of `now`;
    /// a second answer, another token or a later one finds nothing.
    pub fn take(&self, token: &str, now: Instant) -> Result<String, String> {
        let mut slot = self.0.lock().map_err(|_| LINK_ASK_GONE.to_string())?;
        let fresh = slot
            .as_ref()
            .is_some_and(|held| held.token == token && now.saturating_duration_since(held.at) <= LINK_ASK_HOLD);
        if !fresh {
            return Err(LINK_ASK_GONE.to_string());
        }
        slot.take().map(|held| held.url).ok_or_else(|| LINK_ASK_GONE.to_string())
    }
}

/// The window's Open on a held press: the token it was handed, never an address. The held link
/// goes to the browser once, off this thread; a token that holds nothing hears a sentence.
#[cfg(feature = "local-engine")]
#[tauri::command]
fn link_ask_open<R: tauri::Runtime>(app: tauri::AppHandle<R>, held: tauri::State<'_, LinkAskHeld>, token: String) -> Result<(), String> {
    let url = held.take(&token, Instant::now())?;
    thread::spawn(move || open_in_browser(&app, url));
    Ok(())
}

/// The handler's whole answer: classify, hand any routed link to `spawn`, and DENY. No second
/// window ever exists, and nothing slow runs here — the callback is on the UI thread.
#[cfg(feature = "local-engine")]
pub fn answer<R: tauri::Runtime>(
    url: &str,
    set: Option<&crate::rendered_links::Rendered>,
    activation: Activation,
    spawn: impl Fn(PopupRoute),
) -> tauri::webview::NewWindowResponse<R> {
    let route = popup_route(url, set, activation);
    if route != PopupRoute::Ignored {
        spawn(route);
    }
    tauri::webview::NewWindowResponse::Deny
}

/// THE ONE DOOR every engine's new-window hook opens through (`link_gate.rs`, and
/// [`on_new_window`] on macOS): the links on screen are read at the request, and a routed link is
/// carried out off the UI thread. `false` for an ignored request.
#[cfg(feature = "local-engine")]
pub(crate) fn route_and_deliver<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &str, activation: Activation) -> bool {
    let routed = std::cell::Cell::new(false);
    let _ = crate::rendered_links::read_managed(app, |set| {
        answer::<R>(url, set, activation, |route| {
            routed.set(true);
            let app = app.clone();
            thread::spawn(move || deliver_popup(&app, route));
        })
    });
    routed.get()
}

/// THE `window.open` DOOR ON macOS: WKWebView raises a new window from script through its UI
/// delegate, which tauri hands here. `menu.rs` attaches it on macOS alone; WebKitGTK's and
/// WebView2's requests reach `link_gate.rs`, and a second handler there would route each one
/// twice. With the main window's `javaScriptCanOpenWindowsAutomatically` off, WebKit asks only
/// during a gesture, so that preference, read live, is the activation.
#[cfg(all(feature = "local-engine", target_os = "macos"))]
pub fn on_new_window<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> impl Fn(tauri::Url, tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<R> + Send + 'static {
    move |url, features| {
        route_and_deliver(&app, url.as_str(), crate::link_gate::opener_activation(&features));
        tauri::webview::NewWindowResponse::Deny
    }
}

/// What a refusal hands the window: the address, cut to the gate's bound on a character boundary
/// (the over-length refusal is said too, and the window's parser admits nothing longer), and why, in
/// the log line's word, so the window says whether ohmail's gate or this computer's opener refused.
#[cfg(feature = "local-engine")]
pub fn refusal_payload(url: &str, why: crate::rendered_links::Why) -> serde_json::Value {
    let mut end = url.len().min(EXTERNAL_URL_MAX);
    while !url.is_char_boundary(end) {
        end -= 1;
    }
    serde_json::json!({ "url": &url[..end], "why": why.word() })
}

/// Hand an admitted address to the person's browser. An opener's failure is said as a refusal
/// is, with the opener's own sentence in the log, which names no address.
#[cfg(feature = "local-engine")]
fn open_in_browser<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: String) {
    use crate::rendered_links::{log_refusal, Door, Why};
    use tauri::Emitter;
    match spawn_opener(&url) {
        Ok(()) => log_line(format_args!("a link went to the browser on the person's own click")),
        Err(sentence) => {
            log_line(format_args!("a link was not opened: {sentence}"));
            log_refusal(Door::Popup, Why::Opener, &url);
            let _ = app.emit(LINK_REFUSED_EVENT, refusal_payload(&url, Why::Opener));
        }
    }
}

/// Carry out one routed link, off the UI thread. Never the address in a log line: a refusal is
/// [`crate::rendered_links::refusal_line`], a held press [`crate::rendered_links::ask_line`], and an
/// opener's failure also says the opener's own sentence, which names no address.
#[cfg(feature = "local-engine")]
fn deliver_popup<R: tauri::Runtime>(app: &tauri::AppHandle<R>, route: PopupRoute) {
    use crate::rendered_links::{log_refusal, Door, Why};
    use tauri::{Emitter, Manager};
    let refused = |url: String, why: Why| {
        log_refusal(Door::Popup, why, &url);
        let _ = app.emit(LINK_REFUSED_EVENT, refusal_payload(&url, why));
    };
    match route {
        PopupRoute::Browser(url) => open_in_browser(app, url),
        PopupRoute::Ask(url) => {
            let Some(held) = app.try_state::<LinkAskHeld>() else {
                return refused(url, Why::Opener);
            };
            match crate::attachment_preview::token() {
                Ok(token) => {
                    held.hold(token.clone(), url.clone(), Instant::now());
                    log_json_line(&crate::rendered_links::ask_line(&url));
                    let _ = app.emit(LINK_ASK_EVENT, serde_json::json!({ "token": token, "url": url }));
                }
                Err(sentence) => {
                    log_line(format_args!("a link was not held for the person's answer: {sentence}"));
                    refused(url, Why::Opener);
                }
            }
        }
        PopupRoute::Refused { url, why } => refused(url, why),
        PopupRoute::Compose(raw) => {
            if let Some(pending) = app.try_state::<MailtoPending>() {
                if let Ok(mut slot) = pending.0.lock() {
                    *slot = Some(raw);
                }
            }
            log_line(format_args!("a mailto link in a message is held for the compose form"));
            let _ = app.emit(MAILTO_EVENT, ());
        }
        PopupRoute::Ignored => {}
    }
}

/// The window's grant, and the whole of it.
///
/// Added at runtime rather than as a file in `capabilities/`, because a file there is compiled into
/// EVERY build: the preview would carry a grant for commands it does not have, and "the window can
/// call nothing" would become a claim about a permission list rather than about the binary. This
/// string is in a module the preview does not compile.
///
/// `core:event:allow-listen` is the one runtime permission on the list, and it is one direction
/// only: the window may HEAR what the shell emits — which is how a chosen menu item reaches the
/// frontend's navigation — and has no matching `allow-emit`, so it cannot make the shell hear
/// anything. That asymmetry is what a menu wants, and granting the pair would have been the easy
/// thing to write.
///
/// Every un-namespaced permission here must name a command in `build.rs`'s `WINDOW_COMMANDS` —
/// tauri aborts the launch over one that does not (see [`resolvable_grant`] for the mechanism
/// and the release that proved it), and `every_granted_permission_is_declared_by_the_build`
/// holds the two lists together.
#[cfg(feature = "local-engine")]
const LOCAL_ENGINE_CAPABILITY: &str = r#"{
  "identifier": "local-engine",
  "description": "The window may ask the shell about the local engine, send it one request at a time, choose which mailbox this install is for (a pairing's choice provisionally, then kept or undone by one of two commands that name nothing — the shell's own record says which door was replaced), sign out of it, press the failure card's one recovery (the shell removes the engine's own data-directory lock — a path the shell resolves and the window never names — and starts the engine again, refused outright unless the shell has already given up on the engine), press its Try again (the shell starts an engine it has given up on again and removes nothing, refused unless it has given up), ask the engine whether the computer at a pasted pairing link's address is the one that link came from (the window hands over the ORIGIN and the PIN the link carried and no token; on an install that has no door the shell starts an engine for that CANDIDATE in a directory of its own, asks it, and removes that directory afterwards, configuring nothing), hand the shell one notice as one of four kinds of mail notice with its count or closed word, which the shell refuses whole if it holds anything else and words itself in its own language (the window names no title and no text), hand the shell the calendar's alerts for the mailbox it is serving as one set of numbers, ids and labels that replaces the set before and clears when empty (the shell refuses a set of any other scope and any member it does not know, asks again at each alert's minute whether that mailbox is still the one it serves, writes the words itself, and answers only the ids it holds), set the icon's badge, report its own startup and interaction timings as numbers the shell turns into a log line, read the platform's name and the newest lines of the log (no argument), hand back one diagnostic file of the app's own JSON shape for the shell to write beside that log under a name the shell chooses (the shell refuses any other text, and nothing is sent), open one of a fixed list of ohmail.app pages in the user's own browser (naming the page and, for the sign-in page alone, a 43-character commitment the shell validates and appends itself), report the http/https links a surface it draws shows (a message's links, a draft's or a signature's, the account page an answer named), which the shell keeps in a bounded list and opens nothing for (no command takes an address to open: a link reaches that same browser only as the webview's own new-window request on the person's own click, and only when it is one of those links or one of the shell's own constant links), confirm a held press of a link whose label names another site by the token the shell handed it with that link's ask (the window names no address: the shell opens the link it holds, once, and only within two minutes of the press), name one attachment by its id for the shell to have the engine stream into this computer's Downloads folder (the shell picks the folder and the staging file and composes every part of the name; a name already taken is numbered, never overwritten), name one attachment by its id and declared type for the shell to stage for the in-app preview (an image is answered as a token on the shell's own preview scheme, which serves only files the shell staged in its own folder; text comes back inline only under a 2 MiB cap; the window names no path) and release that token when the preview closes, and listen for the shell's own events — including the handoff code an ohmail:// activation carried. It may also drive HOST MODE, entirely through this shell's own commands: read its state, probe the user's own tailnet (tailscale status), arm or disarm publishing the engine's loopback door to that tailnet (tailscale serve — never funnel, pinned by test), read and set this install's start-at-login registration, and open Tailscale's download page — one more constant address the shell owns, the window still naming no URL. It may also CLAIM a mailto: activation the shell is holding (take-once, so a link seeds one compose form and never two), and ask about the OS's DEFAULT MAIL APP through two commands that name nothing: a read of the current handler's state, and a request that takes each platform's own sanctioned path — macOS's consent dialog, the Windows Settings page (one more constant address), xdg-settings on Linux — never a registry write. It may read the app's UPDATE state, press the same button the menu item is, ask for the check the app makes at launch, turn Settings' install-automatically switch on or off, and say that a send waits — a read of the installed version and of what the last check found, a press that checks or restarts into an already-verified payload, a scheduled check that is silent unless it finds something (a press is a person asking and is answered out loud, which is right for a button and wrong once a day for ever), one bool choosing between installing a verified release at the next quit or launch and waiting for a press, and one bool holding every install for at most two minutes while a send waits; it may not name a feed, a version or a path, see a payload or cause an install, and the request, the signature check and the version guard stay in the shell. It may ask for the DESKTOP'S OWN THEME through one read-only command: on an Omarchy system the shell answers the active theme's raw material (the theme's colors.toml, the system's font and gap facts — paths the SHELL names, never the window), and everywhere else it answers nothing. It may say, with no argument, that it has written its open editors after a quit or a close asked it to, which lets that quit go before its bound and can never start or delay one. It may REPORT that its first frame is composed, with that frame's background colour as one #rrggbb string the shell parses strictly: the shell paints the still-hidden window that colour, keeps it for the next launch in one file it names itself, and shows the window. It may set its own TEXT SIZE as one of five percentages, which the shell makes the main window's zoom and keeps for the next launch in one more file it names itself; any other number is refused. It may name the language the shell draws its menu, tray and dialogs in as one of two tags, which the shell keeps in one more file it names itself for the words it draws from the next launch, any other text refused, the answer one bool. It may say whether its own page holds selected text, as one bool the shell reads only to decide whether a right-click on that text keeps the system's Copy menu or, inside a letter's frame that runs no script, gets the window's own menu. It may TAKE, once and within ten seconds, the files a person dropped on it from another program, which the shell saw dropped itself and opened at the take: a command with no argument answers each file's name (never its path), size and type, and a second reads one taken file's next chunk of at most 1 MiB by the token the take answered and the file's place in that answer; a drag the page started is never held, and no file stays open past two minutes. Nothing else: no filesystem path the window may name, no arbitrary shell command, no network, and no other Tauri core API.",
  "windows": ["main"],
  "permissions": ["allow-open-secondary-window", "allow-close-secondary-window", "allow-window-outbox-lock", "allow-engine-status", "allow-engine-request", "allow-engine-configure", "allow-engine-switch-commit", "allow-engine-switch-restore", "allow-engine-logout", "allow-engine-unlock-retry", "allow-engine-start-over", "allow-engine-retry", "allow-host-candidate-probe", "allow-notify", "allow-alerts-set", "allow-set-badge", "allow-ui-vitals", "allow-diagnostic-facts", "allow-diagnostic-save", "allow-open-link", "allow-rendered-links-batch", "allow-link-ask-open", "allow-save-attachment", "allow-stage-attachment-preview", "allow-read-attachment-preview", "allow-release-attachment-preview", "allow-dropped-files-take", "allow-dropped-file-chunk", "allow-calendar-file-claim", "allow-host-state", "allow-tailscale-status", "allow-tailscale-serve-arm", "allow-tailscale-serve-disarm", "allow-autostart-get", "allow-autostart-set", "allow-open-tailscale-download", "allow-mailto-claim", "allow-default-mail-status", "allow-default-mail-request", "allow-omarchy-theme", "allow-omarchy-theme-refused", "allow-update-state", "allow-update-press", "allow-update-poll", "allow-update-set-auto", "allow-update-hold", "allow-leave-saved", "allow-window-ready", "allow-set-text-size", "allow-set-shell-language", "allow-page-selection", "core:event:allow-listen"]
}"#;

#[cfg(feature = "local-engine")]
const SECONDARY_PRODUCT_CAPABILITY: &str = r#"{
  "identifier": "secondary-product",
  "description": "Full mail and calendar windows may use the opening session, writing, attachments and shell events, and say whether their page holds selected text.",
  "windows": ["secondary-mail-*", "secondary-cal-*"],
  "permissions": [
    "allow-open-secondary-window", "allow-close-secondary-window", "allow-engine-status",
    "allow-engine-request", "allow-title-secondary-window", "allow-window-outbox-lock", "allow-ui-vitals",
    "allow-open-link", "allow-rendered-links-batch", "allow-link-ask-open",
    "allow-save-attachment", "allow-stage-attachment-preview", "allow-read-attachment-preview", "allow-release-attachment-preview",
    "allow-dropped-files-take", "allow-dropped-file-chunk", "allow-host-state",
    "allow-omarchy-theme", "allow-omarchy-theme-refused", "allow-leave-saved", "allow-page-selection",
    "core:event:allow-listen"
  ]
}"#;

#[cfg(feature = "local-engine")]
const READING_WRITING_CAPABILITY: &str = r#"{
  "identifier": "secondary-reading-writing",
  "description": "Bundled reader and composer windows use the current mail session, attachments and shell events. The window commands can only open a bundled product view, close the calling window, or set the calling window's title, and the page may say whether it holds selected text.",
  "windows": ["secondary-reader-*", "secondary-compose-*"],
  "permissions": [
    "allow-engine-status", "allow-engine-request", "allow-open-secondary-window",
    "allow-close-secondary-window", "allow-title-secondary-window", "allow-window-outbox-lock", "allow-leave-saved",
    "allow-open-link", "allow-rendered-links-batch", "allow-link-ask-open",
    "allow-save-attachment", "allow-stage-attachment-preview", "allow-read-attachment-preview", "allow-release-attachment-preview",
    "allow-dropped-files-take", "allow-dropped-file-chunk",
    "allow-omarchy-theme", "allow-host-state", "allow-page-selection", "core:event:allow-listen"
  ]
}"#;

/// The commands `build.rs` declared to the ACL manifest, baked in at compile time.
///
/// Comma-separated (`engine_status,engine_request,…`), empty when the feature is off. It exists
/// so the grant above can be checked against the manifest BEFORE tauri sees it — see
/// [`resolvable_grant`] for why that check cannot be left to tauri.
#[cfg(feature = "local-engine")]
const DECLARED_WINDOW_COMMANDS: &str = env!("OHMAIL_WINDOW_COMMANDS");

/// Split a capability into the grant this binary can honour and the permissions it cannot,
/// instead of letting tauri find out.
///
/// Tauri resolves a runtime capability against the manifest `build.rs` compiled, and an unknown
/// permission there is not a refused command or a returned error — it is an internal `unwrap()`
/// inside `add_capability` (tauri's `ipc/authority.rs`), which `panic = "abort"` turns into the
/// process dying on the spot, so the caller's own error handling never runs. 0.9.7 shipped with
/// `allow-open-external` and `allow-open-attachment` granted and neither command declared, and
/// every install aborted seconds after launch — before `updater::on_launch` ever ran, so the
/// fleet could not even be fixed by shipping again. The grant is therefore compared here
/// first: a permission the manifest cannot resolve is DROPPED and reported to the caller, and
/// the window keeps every command that exists. Namespaced permissions (`core:…`, a plugin's)
/// belong to other manifests and pass through unexamined; the un-namespaced ones map to
/// commands the way tauri-build made them — `allow-`/`deny-` off the front, hyphens back to
/// underscores.
///
/// Returns the grant to hand tauri — byte-identical to `capability` when nothing is missing —
/// and the permissions that were dropped. `Err` only when the capability is not the JSON shape
/// [`LOCAL_ENGINE_CAPABILITY`] writes.
#[cfg(feature = "local-engine")]
fn resolvable_grant(capability: &str, declared_commands: &str) -> Result<(String, Vec<String>), String> {
    let declared: Vec<&str> = declared_commands.split(',').filter(|c| !c.is_empty()).collect();
    let mut cap: serde_json::Value = serde_json::from_str(capability)
        .map_err(|err| format!("the capability is not valid JSON: {err}"))?;
    let permissions = cap
        .get("permissions")
        .and_then(|p| p.as_array())
        .ok_or("the capability has no permissions array")?
        .clone();

    let mut kept = Vec::with_capacity(permissions.len());
    let mut missing = Vec::new();
    for permission in &permissions {
        let name = permission.as_str().ok_or("a permission is not a string")?;
        let resolvable = name.contains(':')
            || name
                .strip_prefix("allow-")
                .or_else(|| name.strip_prefix("deny-"))
                .is_some_and(|p| {
                    let command = p.replace('-', "_");
                    declared.iter().any(|d| *d == command)
                });
        if resolvable {
            kept.push(permission.clone());
        } else {
            missing.push(name.to_string());
        }
    }
    if missing.is_empty() {
        return Ok((capability.to_string(), missing));
    }
    cap["permissions"] = serde_json::Value::Array(kept);
    Ok((cap.to_string(), missing))
}

/// Register the nine commands. Called from `main.rs` under the same feature.
///
/// It lives here rather than there so that `main.rs` contains no `invoke_handler` at all — the
/// published shell's "registers no commands" is then a property of a file that is always compiled,
/// rather than of a branch inside one.
///
/// ONE `invoke_handler`, and it has to be: a second call REPLACES the first rather than adding to
/// it, so a command registered anywhere else would take every command here out of the build.
#[cfg(feature = "local-engine")]
pub fn attach<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        /* SINGLE INSTANCE FIRST, AND THE ORDER IS LOAD-BEARING RATHER THAN TIDY.
         *
         * This plugin decides whether the process it is running in is the FIRST one; a second copy
         * hands its arguments to the first and exits. Registered after another plugin, that exit
         * happens after the other plugin has already set something up, which is how a second copy
         * of a mail client briefly touches the engine's data directory before quitting.
         *
         * It is what makes a scheme activation reach the app that is already open on Windows and
         * Linux, where the platform otherwise launches a new copy holding the link. Its `deep-link`
         * feature forwards those arguments into the deep-link plugin below, so the activation
         * arrives on ONE path on all three platforms rather than two that could disagree — the
         * callback forwards calendar-file arguments as bounded text and brings the window forward,
         * because a second copy of ohmail being asked to open is a person looking for this one. */
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            use tauri::Manager;
            if crate::reopen::REOPEN.keep(argv.iter().skip(1)) {
                return;
            }
            for raw in argv.iter().skip(1) {
                crate::calendar_file::announce_path(app, raw);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        /* THE SCHEME. Registration is declarative — `plugins.deep-link.desktop.schemes` in
         * `tauri.engine.conf.json`, which the bundler turns into an Info.plist entry, a registry
         * key or a .desktop MimeType — and this line is what delivers an activation to
         * [`announce_link`] (hooked up in `manage`). The PREVIEW compiles neither, and its config
         * overlay declares no scheme, so it claims nothing machine-wide. */
        .plugin(tauri_plugin_deep_link::init())
        // The notification plugin, registered HERE rather than in `main.rs`, so it is in the
        // engine-bearing build and out of the preview's dependency graph entirely — the preview
        // has no mail and therefore nothing to announce. The webview is granted the `notify`
        // command above and none of this plugin's own permissions.
        .plugin(tauri_plugin_notification::init())
        .on_page_load(|webview, payload| {
            use tauri::Manager;
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                return;
            }
            let app = webview.app_handle();
            let label = webview.label();
            if label == "main" {
                if let Some(alerts) = app.try_state::<Arc<crate::alerts::Alerts>>() {
                    alerts.start_document();
                }
            }
            if let Some(locks) = app.try_state::<Arc<crate::window_outbox_locks::WindowOutboxLocks>>() {
                if locks.start_document(label) {
                    let shell = app.state::<Arc<Shell>>();
                    if let crate::alerts::Live::Mailbox(_, generation) = shell.live_mailbox() {
                        crate::secondary_window::wake_other_windows(app, label, generation);
                    }
                }
            }
        })
        // Start-at-login, for host mode's always-on role. The same grant shape as the
        // notification centre: the window gets this shell's own `autostart_get`/`autostart_set`
        // commands (and arming/disarming host mode drives it), never the plugin's permissions.
        // No launch arguments — the app decides everything from its own settings files.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // The preview's images, by token, from files this process staged (`attachment_preview.rs`).
        .register_asynchronous_uri_scheme_protocol(
            crate::attachment_preview::PREVIEW_SCHEME,
            crate::attachment_preview::serve::<R>,
        )
        .invoke_handler(tauri::generate_handler![
            engine_status,
            engine_request,
            crate::secondary_window::open_secondary_window,
            crate::secondary_window::close_secondary_window,
            crate::secondary_window::title_secondary_window,
            engine_configure,
            // A pairing started from a door settles its switch: kept, or the replaced door back.
            engine_switch_commit,
            engine_switch_restore,
            engine_logout,
            // The failure card's recovery presses — see each command for who may ask and why.
            engine_unlock_retry,
            engine_start_over,
            engine_retry,
            // The paired door's first step, on an install with no engine to ask — see the command.
            host_candidate_probe,
            notify,
            // The calendar's alerts, set ahead: one closed set, taken under the mailbox served.
            alerts_set,
            set_badge,
            // The window's own performance numbers, into the engine's log. The shell composes the
            // line from a fixed list of NUMBERS, so this command cannot carry text out of the page.
            ui_vitals,
            // Settings → About's diagnostic file: the log's tail for the builder, and the save
            // beside the log. No path, no host; the save takes only the builder's own JSON.
            diagnostic_facts,
            diagnostic_save,
            open_link,
            // The links a surface draws, reported as it draws them: the only addresses the
            // new-window door opens besides the shell's own (`rendered_links.rs`). No command here
            // takes an address to open; a link leaves on the person's click (`link_gate.rs`).
            crate::rendered_links::rendered_links_batch,
            // The page's word that its own document holds selected text: one bool, read only to keep
            // the system's Copy on that text while a letter's frame gets the page's menu.
            crate::letter_menu::page_selection,
            // The window's Open on a marked link's held press: a token, never an address.
            link_ask_open,
            // The DOWNLOAD: one attachment by id into the person's own Downloads folder, which is
            // what the web client's `<a download>` does and what a Tauri webview cancels.
            // `save_attachment` owns the collision numbering and the path discipline.
            save_attachment,
            // The in-app preview by id: the part staged on disk, an image loaded from the preview
            // scheme by token, text inline under a cap (`attachment_preview.rs`).
            crate::attachment_preview::stage_attachment_preview,
            crate::attachment_preview::read_attachment_preview,
            crate::attachment_preview::release_attachment_preview,
            // Files dropped on the window from another program: taken once with no argument, read
            // in chunks by the take's token (`dropped_files.rs`).
            crate::window_outbox_locks::window_outbox_lock,
            crate::dropped_files::dropped_files_take,
            crate::dropped_files::dropped_file_chunk,
            crate::calendar_file::calendar_file_claim,
            // Host mode — the module carries the reasoning; every one of these is granted to the
            // window by LOCAL_ENGINE_CAPABILITY above and declared in build.rs like the rest.
            crate::host::host_state,
            crate::host::tailscale_status,
            crate::host::tailscale_serve_arm,
            crate::host::tailscale_serve_disarm,
            crate::host::autostart_get,
            crate::host::autostart_set,
            crate::host::open_tailscale_download,
            // A mailto activation waits in MailtoPending until the window takes it — the cold
            // launch is the whole reason this is a command rather than event payload.
            mailto_claim,
            // The OS's default mail app — a read, and a request that only ever takes the
            // platform's own sanctioned path. `default_mail.rs` carries the reasoning.
            crate::default_mail::default_mail_status,
            crate::default_mail::default_mail_request,
            // The desktop's own theme, raw — the pull half of the Omarchy feed. Read-only;
            // `omarchy.rs` carries the reasoning and the push half is an event.
            crate::omarchy::omarchy_theme,
            // Why the window kept its look, as a code; the shell composes the log line.
            crate::omarchy::omarchy_theme_refused,
            // Settings → Updates. A read of the update flow's state, and a press that means
            // exactly what picking the menu item means. `updater.rs` carries the reasoning —
            // including why a shell whose window reaches no network can safely own both.
            crate::updater::update_state,
            crate::updater::update_press,
            // …and the scheduled check, which is the launch check's own path rather than
            // the press's: silent unless it finds something. A press is a person asking
            // and is answered out loud, which is wrong once a day forever.
            crate::updater::update_poll,
            // Settings' install switch, and the window's "a send waits": each one bool, each able
            // only to delay an install, never to cause one.
            crate::updater::update_set_auto,
            crate::updater::update_hold,
            // The window's word that its open editors are written: a quit or close under way goes.
            crate::updater::leave_saved,
            // The page's report that its first frame is composed, with that frame's canvas: the
            // hidden window is painted that colour and shown. `launch_window.rs` has why.
            crate::launch_window::window_ready,
            // Settings → Text size: the main window's zoom, kept for the next launch.
            crate::text_scale::set_text_size,
            // The language the shell draws its own words in, kept for the next launch.
            crate::shell_language::set_shell_language
        ])
}

/// Hand the shell to the window, grant the window the nine commands, and start listening for
/// `ohmail://` activations.
///
/// The deep-link listener is registered HERE rather than from `Builder::setup`, and that is forced
/// rather than chosen: a menu is installed from `setup`, a second `setup` on the same builder
/// REPLACES the first with nothing failing to say so, and `menu.rs` owns the one there is. This
/// function already receives the built `App`, which is all `on_open_url` needs.
#[cfg(feature = "local-engine")]
pub fn manage(app: &tauri::App, shell: Arc<Shell>) {
    use tauri::Manager;
    use tauri_plugin_deep_link::DeepLinkExt;

    // The mailto slot goes in FIRST, before any path that could announce a link, so an
    // activation can never race a slot that does not exist yet.
    app.manage(MailtoPending(std::sync::Mutex::new(None)));
    app.manage(crate::calendar_file::Pending::default());
    // The links on screen, before the grant that lets the window report one: until it is here the
    // new-window door refuses every address.
    app.manage(crate::rendered_links::RenderedLinks::default());
    // The one press held for the window's ask, before the grant that lets the window answer it.
    app.manage(LinkAskHeld::default());
    // A refusal the Linux opener decides after the window was answered (a portal that took its
    // time) is said as any other opener's refusal.
    #[cfg(target_os = "linux")]
    {
        use tauri::Emitter;
        let handle = app.handle().clone();
        crate::open_routes::set_late_refusal(move |url| {
            use crate::rendered_links::{log_refusal, Door, Why};
            log_refusal(Door::Popup, Why::Opener, url);
            let _ = handle.emit(LINK_REFUSED_EVENT, refusal_payload(url, Why::Opener));
        });
    }

    // EVERY url the activation carried, each judged on its own. The platform may deliver more than
    // one, and "the first one wins" would be a rule an attacker could aim by prepending a link this
    // app refuses. `announce_link` answers each independently and emits only for the ones it
    // recognises.
    let handle = app.handle().clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            announce_link(&handle, url.as_str());
        }
    });

    // THE ACTIVATION THAT STARTED THE APP. On Windows and Linux a scheme click launches this
    // process with the link as its one argument, and the plugin records it at init — which is
    // BEFORE the listener above existed, so the recorded copy is the only copy. Announcing it
    // here puts a cold-start mailto into the pending slot the window will claim once it mounts.
    // On macOS this reads None (the Opened event arrives through the run loop, after this), so
    // nothing is announced twice.
    let handle = app.handle().clone();
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        for url in urls {
            announce_link(&handle, url.as_str());
        }
    }
    // There only the copy that closed while the link came hands it over as an argument.
    #[cfg(target_os = "macos")]
    for raw in std::env::args().skip(1) {
        if mailto_link(&raw).is_some() || code_from_link(&raw).is_some() {
            announce_link(&handle, &raw);
        }
    }

    // Staged files a crash, a kill or an update install left behind; nothing is staged yet.
    // The calendar's alerts: the book the window's one command fills, before the grant that lets it
    // ask, and the thread that rings from it under the mailbox this shell serves.
    let alerts = Arc::new(crate::alerts::Alerts::default());
    app.manage(Arc::clone(&alerts));
    ring_alerts(app.handle().clone(), Arc::clone(&shell), alerts);
    crate::attachment_preview::sweep_at_launch(&shell);
    app.manage(shell);
    app.manage(crate::attachment_preview::Previews::default());
    // The drop the window may take, before the grant that lets it ask.
    app.manage(crate::dropped_files::WindowDrops::default());
    let outbox_locks = Arc::new(crate::window_outbox_locks::WindowOutboxLocks::default());
    outbox_locks.register("main");
    app.manage(outbox_locks);
    // The grant, checked before tauri sees it — and this is the ONE startup step that must never
    // abort. Tauri's `add_capability` aborts the process over a permission the compiled manifest
    // lacks (an internal `unwrap()`, unreachable to the `Err` arm below, fatal under
    // `panic = "abort"`), and it runs BEFORE `updater::on_launch` — so a bad grant shipped once
    // is a fleet of installs that die too early to ever fetch the release that fixes them.
    // 0.9.7 was that shipment. A window short one command — or short all of them — still draws,
    // still carries the menu, and still reaches the update feed; so a mismatch degrades, with
    // every dropped permission named in the log, and tauri's own refusal logged too if it still
    // has one. This used to be a deliberate panic ("a window that cannot call the bridge renders
    // nothing"); it was wrong twice over — the abort fired inside tauri before it, and a blank
    // window with a log line and a live updater beats a corpse.
    for capability in [LOCAL_ENGINE_CAPABILITY, SECONDARY_PRODUCT_CAPABILITY, READING_WRITING_CAPABILITY] {
    match resolvable_grant(capability, DECLARED_WINDOW_COMMANDS) {
        Ok((grant, missing)) => {
            for permission in &missing {
                log_line(format_args!(
                    "the window's grant names {permission}, which this binary never declared; \
                     dropped from the grant so the rest of the window keeps working — \
                     this is a build defect, report it"
                ));
            }
            if let Err(err) = app.add_capability(grant.as_str()) {
                log_line(format_args!(
                    "the window's grant was refused ({err}); \
                     the window will draw but cannot call the shell"
                ));
            }
        }
        Err(reason) => log_line(format_args!(
            "the window's grant could not be read ({reason}); \
             the window will draw but cannot call the shell"
        )),
    }
    }
}
