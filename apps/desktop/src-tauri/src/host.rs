//! HOST MODE — publish this install's mail engine to the user's OWN tailnet, and nothing wider.
//!
//! ── WHAT THIS MODULE IS, IN ONE PARAGRAPH ───────────────────────────────────────────────────
//!
//! With host mode on, the engine this shell already supervises opens a second door: a listener
//! bound to `127.0.0.1` and nothing else, which Tailscale publishes to the user's tailnet as
//! `https://<machine>.<tailnet>.ts.net` — TLS terminated by Tailscale with a real certificate,
//! reachable only from devices signed into the same tailnet. The mail never touches anyone's
//! servers: the phone talks to the laptop, over a network the user owns. This module is the
//! shell's half of that arrangement — the persisted setting, the environment the engine is
//! spawned with, the `tailscale` invocations, the tray icon and close-to-hide lifecycle, and the
//! start-at-login registration — and the ENGINE's half (the listener, its request guard, its
//! refusals) deliberately lives in the engine, which validates everything this module passes it.
//!
//! On top of that, the operator may OPT IN to SAME-NETWORK ACCESS: one chosen LAN interface
//! the engine also binds — plain HTTP, API-only (the secure-context ruling lives in the engine's
//! `host-lan.ts`), and the no-Tailscale path: with a LAN address chosen, host mode arms without
//! any tailnet, serves apps on the user's own network, and reports the tailnet half's absence
//! truthfully instead of refusing. This module's share is the persisted choice, one more spawn
//! variable ([`HOST_LAN_VAR`]), and the LAN door's own signal slot — never a `tailscale` call.
//!
//! ── THE INVARIANT THIS FILE IS PINNED TO ────────────────────────────────────────────────────
//!
//! **`tailscale serve`, never `tailscale funnel`.** Serve publishes to the user's own tailnet;
//! funnel publishes to the public internet, which would falsify "reachable only by your own
//! devices" in one word. The invocations are composed by [`serve_arm_args`] and
//! [`serve_disarm_args`] from port numbers, nothing else in this crate runs `tailscale`, and the
//! test suite holds the composed strings to "serve and never funnel" — a test written by watching
//! it fail against the funnel spelling, not by assuming it would. The published target is pinned
//! the same way: `http://127.0.0.1:<port>`, a loopback literal, so the only path onto the tailnet
//! is through Tailscale's own authentication.
//!
//! ── OTHER SERVICES ON THIS COMPUTER KEEP THEIR PORTS ─────────────────────────────────────────
//!
//! The person may publish other things through the same Tailscale, on the same ports. So what is
//! published is READ before anything is changed ([`serve_state_with`]), a port that holds anything
//! else is never written to, and a stand-down removes the one entry that points at this install's
//! own loopback port ([`port_use`], [`disarm_serve_with`]).
//!
//! ── WHAT THE SHELL DECIDES AND WHAT IT DELIBERATELY DOES NOT ────────────────────────────────
//!
//! The shell decides WHETHER host mode is armed (a persisted setting the user chose), WHICH port
//! the engine binds, and WHAT origin Tailscale will serve — derived from `tailscale status`'s
//! MagicDNS name at each launch, because tailnet names change and a stored copy would go stale.
//! It validates NONE of those values beyond their shape here: the engine owns validation, refuses
//! garbage by degrading host mode with a logged reason, and keeps serving the window either way.
//! A shell that second-guessed the engine's rules would be a second copy of them, wrong first.
//!
//! ── LIFECYCLE: CLOSE HIDES ONLY WHEN THE USER ASKED FOR AN ALWAYS-ON ROLE ───────────────────
//!
//! Armed, the window's close button hides the app (tray icon, dock icon withdrawn on macOS)
//! because closing the window must not cut the phone off mid-read. Disarmed, closing the window
//! stops the engine and ends the app exactly as it always has — [`lifecycle_action`] is the whole
//! decision, written as a function so the disarmed column can be held to today's behaviour by a
//! test rather than by review. Quit — from the tray or the menu — always reaps the engine.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use crate::config::{self, TailnetEntry};
use crate::engine::{self, EngineState, Found, Leaving, Plan, Shell};

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "pairing_undo_tests.rs"]
mod pairing_undo_tests;

// ── The frozen spawn contract: three variables always, the assets path when packaged ────────

/// Arms the engine's host door. The engine reads the EXACT string "1" and nothing else — the
/// same absent-must-not-select-the-dangerous-branch rule the engine applies, spelled for an
/// environment where every value is a string.
pub const HOST_MODE_VAR: &str = "OHMAIL_HOST_MODE";

/// The loopback port the engine's host door binds — and the fixed target `tailscale serve`
/// proxies to. 1–65535; port 0 ("any free port") is refused at every entrance, because a
/// registration pointing at a port the kernel picked is a registration pointing at nothing.
pub const HOST_PORT_VAR: &str = "OHMAIL_HOST_PORT";

/// The origin Tailscale serves — `https://<machine>.<tailnet>.ts.net`, derived from
/// `tailscale status`'s own answer at launch. Passed through VERBATIM: the engine validates it,
/// and a garbage value degrades host mode over there with a logged reason rather than being
/// second-guessed here.
pub const HOST_ORIGIN_VAR: &str = "OHMAIL_HOST_ORIGIN";

/// The built browser client the engine's host door serves to a phone — the host-client dist,
/// packaged into the app bundle as the `host-client` resource (`tauri.engine.conf.json`) and
/// resolved from the bundle's own resource directory at each launch, the `OHMAIL_DATA_DIR`
/// idiom: a path the shell knows and the engine merely receives. Passed only when the packaged
/// directory actually holds an `index.html`; absent, the engine degrades the door to API-only
/// with a logged reason (`host_assets_missing`) — its rule, not re-implemented here.
pub const HOST_ASSETS_VAR: &str = "OHMAIL_HOST_ASSETS";

/// The LAN interface address the engine ALSO binds — same-network access without Tailscale
/// The operator's explicit choice, persisted in `host.json` and passed VERBATIM: the
/// engine validates it (`resolveLanBind`) and a garbage value degrades the LAN half alone with
/// a logged reason (`host_lan_config_invalid`). The engine's LAN door is API-only by ruling —
/// a plain-http network origin is no secure context for the browser client — and it serves an
/// honest explainer to any browser that lands there.
pub const HOST_LAN_VAR: &str = "OHMAIL_LAN_BIND";

/// THE STAND-DOWN'S OWN VARIABLE, and it is deliberately not a sixth arming one. It names the
/// port host mode PUBLISHED and has stopped serving, so the engine binds it and answers "this
/// computer has stopped serving mail here" (`host-listener.ts`'s `maybeHoldStoodDownPort`)
/// instead of releasing it to whatever binds it next — a `tailscale serve` registration that
/// outlived its withdrawal proxies a free port to somebody's tailnet. The engine REFUSES it
/// beside `OHMAIL_HOST_ORIGIN`, whose loopback door binds that port itself; the one armed launch
/// that carries it is same-network access alone ([`HostSpawn::hold`]).
pub const HOST_STAND_DOWN_VAR: &str = "OHMAIL_HOST_STAND_DOWN";

/// The values one armed spawn composes. Derived fresh each launch, never stored whole —
/// the PORT is the persisted setting, the ORIGIN is whatever the tailnet says today (`None`
/// when the tailnet had nothing to say and the LAN choice is what keeps host mode useful),
/// the LAN address is the persisted operator choice, and the ASSETS path is wherever this
/// launch's bundle keeps its packaged host-client (None on a build that packages none — the
/// engine then serves its API alone). At least one of `origin`/`lan` is always `Some`:
/// [`HostBoot::detect_with`] composes no spawn otherwise, because an armed engine with neither
/// a served origin nor a LAN address has no door anybody could reach.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostSpawn {
    pub port: u16,
    pub origin: Option<String>,
    pub lan: Option<String>,
    pub assets: Option<PathBuf>,
    /// Without an origin the engine opens no loopback door. While an entry of this install may still
    /// lead to that port, the engine holds it as it does after a stand-down.
    pub hold: bool,
}

/// WHAT THIS LAUNCH ASKS OF THE ENGINE ABOUT HOST MODE — armed, or holding a port it stopped
/// serving on. One type with two arms rather than a spawn plus a port, because the engine refuses
/// the two together by name: the armed door binds that port itself, so a launch asking for both
/// races itself at the bind. Here the contradiction cannot be written down.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HostPlan {
    /// Host mode is on: the engine opens its host door with [`HostSpawn`]'s values.
    Armed(HostSpawn),
    /// Host mode is off and this port was published: the engine binds it and answers that this
    /// computer no longer serves mail there.
    Held(u16),
    /// The same, while an entry of this install may still lead to that port. Then it is held on every
    /// door: another account's engine keeps it too.
    Guarded(u16),
}

/// The environment pairs, exactly — the whole of what a host-mode launch adds, and the one door
/// both arms go through. ARMED: the mode and port always; the origin iff the tailnet probe found
/// one; the LAN address iff the operator chose one; the assets pair iff this bundle packages a
/// host client. HELD: one pair, the stood-down port, and never the arming flag.
pub fn env_for(plan: &HostPlan) -> Vec<(OsString, OsString)> {
    let spawn = match plan {
        HostPlan::Armed(spawn) => spawn,
        HostPlan::Held(port) | HostPlan::Guarded(port) => {
            return vec![(
                OsString::from(HOST_STAND_DOWN_VAR),
                OsString::from(port.to_string()),
            )];
        }
    };
    let mut pairs = vec![
        (OsString::from(HOST_MODE_VAR), OsString::from("1")),
        (OsString::from(HOST_PORT_VAR), OsString::from(spawn.port.to_string())),
    ];
    if let Some(origin) = &spawn.origin {
        pairs.push((OsString::from(HOST_ORIGIN_VAR), OsString::from(origin.clone())));
    }
    if let Some(lan) = &spawn.lan {
        pairs.push((OsString::from(HOST_LAN_VAR), OsString::from(lan.clone())));
    }
    if let Some(assets) = &spawn.assets {
        pairs.push((OsString::from(HOST_ASSETS_VAR), OsString::from(assets.as_os_str())));
    }
    if spawn.hold && spawn.origin.is_none() {
        pairs.push((OsString::from(HOST_STAND_DOWN_VAR), OsString::from(spawn.port.to_string())));
    }
    pairs
}

/// The packaged host-client, or `None` when this bundle carries none (the preview, a dev run).
/// `index.html` is the probe because it is the one file the engine's static handler cannot serve
/// without — the same test it applies on its own side before serving anything.
pub fn packaged_host_client(resources: Option<&Path>) -> Option<PathBuf> {
    let dir = resources?.join("host-client");
    dir.join("index.html").is_file().then_some(dir)
}

/// Every environment variable the host contract owns — the arming flag, the two endpoints, the
/// LAN choice, the assets path and the stand-down's port. What a host-mode launch UNSETS before
/// its own pairs apply.
///
/// The stand-down knob is on this list for the reason the other five are: an inherited
/// `OHMAIL_HOST_STAND_DOWN` would make the engine hold a port THIS install never published, and
/// an armed launch inheriting it would be refused by the engine as the contradiction it is.
pub const HOST_ENV_VARS: [&str; 6] = [
    HOST_MODE_VAR,
    HOST_PORT_VAR,
    HOST_ORIGIN_VAR,
    HOST_LAN_VAR,
    HOST_ASSETS_VAR,
    HOST_STAND_DOWN_VAR,
];

/// Compose a spawning plan's host environment: CLEAR the contract's variables, then add the
/// armed spawn's own pairs.
///
/// `Launch.env` merely OVERLAYS the shell's inherited environment, and `Launch.unset` runs first
/// at the spawn (remove-first-then-set). So a variable the shell's decision does not define is
/// filled by whatever the desktop process itself inherited — and for these five that is a LAN
/// listener bound and serving while the window reports host mode off.
///
/// The armed branch cleared them; the DISARMED one did not, and that is the same defect on the
/// other side of the same `if`: an install launched from an environment carrying
/// `OHMAIL_HOST_MODE=1` and `OHMAIL_LAN_BIND=<addr>` kept both across a disarm, because
/// `stand_down` stops arming the spawn and then respawns — so the engine re-read the inherited
/// pair and bound the network door the pane had just turned off. Once an install HAS a stored
/// door, the host contract is the shell's to state and the inherited environment is never
/// consulted.
///
/// Two cases still return the plan exactly as it arrived, and each is a decision:
///  · **no plan to spawn** — an inert plan has no environment.
///  · **no stored door** — the development env fallback (`main.ts` reads these variables
///    directly on a checkout with no configured door). Arming cannot reach that state: host mode
///    refuses every door but LOCAL, so a disarm is always `Some(Local)`.
///
/// The CLOUD door clears them and adds nothing: it mirrors a hosted account, has no host door,
/// and an armed setting left over from the local door must not follow the user through a door
/// switch — which it did, through the environment, for the same reason the disarm did. That
/// covers the HELD port too, except where an entry of this install may still lead to it
/// ([`HostPlan::Guarded`]): given up, the port would lead the tailnet to whatever binds it next.
///
/// A HELD port is composed on the local door with no spawn — which is what a disarm leaves
/// behind, and what every launch after it composes until the person arms again. Before this,
/// a disarm cleared the five arming variables and added nothing, so the published loopback port
/// was released while a `tailscale serve` registration could still point at it.
pub fn extend_plan(mut plan: Plan, mode: Option<config::Mode>, host: Option<&HostPlan>) -> Plan {
    let Some(mode) = mode else { return plan };
    if let Plan::Spawn(launch) = &mut plan {
        launch.unset.extend(HOST_ENV_VARS.iter().map(OsString::from));
        if let (config::Mode::Local, Some(host)) | (_, Some(host @ HostPlan::Guarded(_))) = (mode, host) {
            launch.env.extend(env_for(host));
        }
    }
    plan
}

// ── The tailscale invocations, composed from constants and from nothing else ────────────────

/// The tailnet-facing ports ohmail publishes on, in the order they are tried. 443 first, so the
/// address needs no port in it; the others are for a computer that already serves something there.
pub const TAILNET_PORTS: [u16; 4] = [443, 8443, 9443, 10443];

/// Where Tailscale proxies to: the engine's loopback door, which is also how this install's own
/// entry is recognised among whatever else the person publishes.
fn serve_target(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// Publish the engine's loopback door to the tailnet: `serve --bg --https=<tailnet port> http://127.0.0.1:<port>`.
///
/// `--bg` makes the registration persistent in the Tailscale daemon rather than tied to a
/// foreground process, which is the shape an always-on role needs. The target is a LOOPBACK
/// LITERAL — the engine binds nothing else, and this invocation must agree with it.
///
/// It REPLACES whatever the tailnet port serves at `/` and switches a Funnel on that port off, so
/// [`arm_serve_with`] runs it only on a port that is free.
pub fn serve_arm_args(tailnet_port: u16, port: u16) -> [String; 4] {
    [
        "serve".to_string(),
        "--bg".to_string(),
        format!("--https={tailnet_port}"),
        serve_target(port),
    ]
}

/// Why a PREVIEW build does not publish itself to the tailnet, or `None` on the released app.
///
/// An installed ohmail on the same computer serves its other devices from the same loopback port: a
/// preview that armed would answer them, and withdraw their route when it stood down.
pub fn preview_arm_refusal(preview: bool) -> Option<&'static str> {
    preview.then_some(
        "A preview build does not serve other devices: this computer's installed ohmail keeps that route.",
    )
}

/// Withdraw the registration: `serve --https=<tailnet port> --set-path=/ off`. The path is spelled
/// out because without one the CLI removes EVERY handler on the port, other services' included.
pub fn serve_disarm_args(tailnet_port: u16) -> [String; 4] {
    [
        "serve".to_string(),
        format!("--https={tailnet_port}"),
        "--set-path=/".to_string(),
        "off".to_string(),
    ]
}

/// What this computer publishes through Tailscale today, serve and Funnel together. A read.
pub fn serve_status_args() -> [&'static str; 3] {
    ["serve", "status", "--json"]
}

/// The probe: `status --json`, whose answer carries the backend state and this machine's
/// MagicDNS name.
pub fn status_args() -> [&'static str; 2] {
    ["status", "--json"]
}

/// Where a machine without Tailscale is sent — the vendor's own download page, opened in the
/// user's browser through the same opener every external link goes through. A constant, so the
/// window names an intent and never an address.
pub const TAILSCALE_DOWNLOAD_URL: &str = "https://tailscale.com/download";

// ── Finding the CLI ──────────────────────────────────────────────────────────────────────────

/// An operator's exact override, symmetrical with the engine's own `OHMAIL_NODE`.
pub const TAILSCALE_PATH_VAR: &str = "OHMAIL_TAILSCALE";

/// Where the CLI usually is, most specific first — then `PATH`, in [`find_tailscale`].
///
/// On macOS the app-store/system-extension install does NOT put `tailscale` on anybody's `PATH`;
/// the CLI lives inside the app bundle, which is why that path is first and why a bare `PATH`
/// probe would call a working install absent. The Homebrew locations follow for the CLI-only
/// install. Windows installs to Program Files; Linux packages put it on the ordinary bin dirs.
#[cfg(target_os = "macos")]
const TAILSCALE_LOCATIONS: &[&str] = &[
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/opt/homebrew/bin/tailscale",
    "/usr/local/bin/tailscale",
];
#[cfg(target_os = "windows")]
const TAILSCALE_LOCATIONS: &[&str] = &[r"C:\Program Files\Tailscale\tailscale.exe"];
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const TAILSCALE_LOCATIONS: &[&str] = &["/usr/bin/tailscale", "/usr/sbin/tailscale"];

/// `tailscale` on Unix, `tailscale.exe` on Windows — for the `PATH` fallback only.
fn tailscale_file_name() -> &'static str {
    if cfg!(windows) {
        "tailscale.exe"
    } else {
        "tailscale"
    }
}

/// The Tailscale CLI, or `None` when this machine has none. The same shape as the engine's
/// runtime resolution and injectable for the same reason: every branch is reachable from a test
/// without an installed Tailscale.
pub fn find_tailscale(
    get: &dyn Fn(&str) -> Option<String>,
    look: &dyn Fn(&Path) -> Found,
) -> Option<PathBuf> {
    let consider =
        |path: PathBuf| -> Option<PathBuf> { (look(&path) == Found::Runnable).then_some(path) };

    if let Some(explicit) = get(TAILSCALE_PATH_VAR).filter(|v| !v.trim().is_empty()) {
        if let Some(found) = consider(PathBuf::from(explicit)) {
            return Some(found);
        }
    }
    for candidate in TAILSCALE_LOCATIONS {
        if let Some(found) = consider(PathBuf::from(candidate)) {
            return Some(found);
        }
    }
    let separator = if cfg!(windows) { ';' } else { ':' };
    for dir in get("PATH").unwrap_or_default().split(separator) {
        if dir.trim().is_empty() {
            continue;
        }
        if let Some(found) = consider(Path::new(dir).join(tailscale_file_name())) {
            return Some(found);
        }
    }
    None
}

// ── Running it, and reading what it said ─────────────────────────────────────────────────────

/// One run of the CLI, or the fact that there was no CLI to run.
///
/// Deliberately NO stderr field: a refusal's own words go to the log at the one place the real
/// CLI runs ([`run_tailscale`]), and everything downstream maps exit codes to TYPED states — so
/// there is no path on which a stderr dump could reach the window, by construction.
pub enum CliResult {
    /// No binary anywhere this module looks. The guided answer is "install Tailscale".
    Missing,
    Ran {
        /// `None` when a signal ended it (Unix).
        code: Option<i32>,
        stdout: String,
    },
    /// It ran and did not finish within [`TAILSCALE_BOUND`], so it was stopped. To the person
    /// this is a daemon that is not answering: the same guidance as one that is not running.
    TimedOut,
}

/// How long one run of the Tailscale CLI may take. `status` and `serve` answer a local daemon in
/// milliseconds or fail fast; a daemon that accepts the connection and never answers held the
/// launch, and every host-mode press, for ever. Past this the CLI is killed.
pub const TAILSCALE_BOUND: std::time::Duration = std::time::Duration::from_secs(10);

/// Run the real CLI, bounded by [`TAILSCALE_BOUND`]. Everything above this function takes the
/// runner as a parameter so the guided-state mapping is provable without an installed Tailscale;
/// this is the one implementation the shipped shell passes, at launch and on every press.
fn run_tailscale(args: &[String]) -> CliResult {
    let get = |name: &str| std::env::var(name).ok();
    let Some(cli) = find_tailscale(&get, &engine::look) else {
        return CliResult::Missing;
    };
    run_cli_bounded(&cli, args, TAILSCALE_BOUND)
}

/// One run of `cli`, killed once `bound` has passed. Both pipes are read on their own threads so a
/// child that writes a lot cannot stall on a full pipe while it is waited for; on a timeout they
/// are left to finish on their own rather than joined, because a grandchild may still hold them.
pub(crate) fn run_cli_bounded(cli: &Path, args: &[String], bound: std::time::Duration) -> CliResult {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut command = Command::new(cli);
    // No console window behind the CLI on Windows — the same flag, for the same reason, as the
    // engine spawn: this is a GUI process and the child would otherwise get a console allocated.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    // A binary that vanished between the look and the exec is the same guided answer as no
    // binary at all.
    let Ok(mut child) = command.spawn() else {
        return CliResult::Missing;
    };
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            bytes
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let deadline = std::time::Instant::now() + bound;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            _ => break None,
        }
    };
    let verb = args.first().map(String::as_str).unwrap_or("");
    let Some(status) = status else {
        let _ = child.kill();
        let _ = child.wait();
        engine::log_line(format_args!(
            "tailscale {verb} did not answer within {} s and was stopped",
            bound.as_secs_f32()
        ));
        return CliResult::TimedOut;
    };
    let stdout = out.join().unwrap_or_default();
    let stderr = err.join().unwrap_or_default();
    // A refusal's own words go to the LOG, where somebody debugging can read them; the window
    // only ever gets the typed state the callers map this result to.
    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr);
        let first = stderr.lines().next().unwrap_or("").trim();
        engine::log_line(format_args!(
            "tailscale {verb} exited with {:?}{}{}",
            status.code(),
            if first.is_empty() { "" } else { ": " },
            first
        ));
    }
    CliResult::Ran { code: status.code(), stdout: String::from_utf8_lossy(&stdout).into_owned() }
}

/// What the probe learned, reduced to the decisions this shell makes from it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Probe {
    Running { dns_name: String, version: String },
    /// The backend runs but announced no MagicDNS name — MagicDNS off, or a tailnet mid-setup.
    /// There is nothing to serve an origin AS, so host mode cannot arm.
    NoDnsName { version: String },
    NotLoggedIn,
    NotRunning,
}

/// Read `tailscale status --json`. `BackendState` and `Self.DNSName` are the two facts used;
/// everything unrecognisable maps to [`Probe::NotRunning`], which guides toward "start
/// Tailscale" — the honest default for an answer this shell cannot read.
pub fn parse_status(raw: &str) -> Probe {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Probe::NotRunning;
    };
    let version = parsed
        .get("Version")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string();
    match parsed.get("BackendState").and_then(serde_json::Value::as_str) {
        Some("Running") => {
            let dns_name = parsed
                .get("Self")
                .and_then(|s| s.get("DNSName"))
                .and_then(serde_json::Value::as_str)
                .map(|name| name.trim().trim_end_matches('.').to_string())
                .unwrap_or_default();
            if dns_name.is_empty() {
                Probe::NoDnsName { version }
            } else {
                Probe::Running { dns_name, version }
            }
        }
        // Both are "signed out" to the person fixing it: log in (or approve the machine) in the
        // Tailscale app.
        Some("NeedsLogin") | Some("NeedsMachineAuth") => Probe::NotLoggedIn,
        // Stopped, Starting, NoState, or a state this build has never heard of.
        _ => Probe::NotRunning,
    }
}

/// The served origin for a MagicDNS name. `https` and nothing else: Tailscale terminates TLS
/// with a real certificate for exactly this name, so the phone gets a secure browser context.
pub fn origin_for(dns_name: &str) -> String {
    format!("https://{}", dns_name.trim().trim_end_matches('.'))
}

// ── The guided states: every way this can be not-working, each with a NAME ──────────────────

/// Why host mode is off or degraded — a closed vocabulary the window maps to guidance, never a
/// stderr dump. Every CLI failure and every engine-side signal reduces to one of these.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// No Tailscale CLI on this machine. Guide: install it (see [`TAILSCALE_DOWNLOAD_URL`]).
    NoCli,
    /// The CLI is there and its daemon is not running (or answered unreadably). Guide: start it.
    NotRunning,
    /// Running and signed out (or awaiting machine approval). Guide: sign in.
    NotLoggedIn,
    /// Running with no MagicDNS name to serve as. Guide: enable MagicDNS on the tailnet.
    NoDnsName,
    /// The CLI is present, the daemon answered, and `serve` still refused — a first-class state
    /// of its own, because "installed and refusing" needs different words from "not installed".
    /// The refusal's own text goes to the log; the window gets this name.
    ServeRefused,
    /// The tailnet port already serves something that is not this install's, and it is left alone.
    /// Guide: another Tailscale port.
    ServePortTaken,
    /// A Tailscale Funnel leads to the engine's port: serving would put this mail on the public
    /// internet. Guide: turn that Funnel off, which is the person's to do.
    ServePublic,
    /// It could not be told whether a program here listens on the tailnet port by itself, so nothing
    /// was published. Guide: check Tailscale, then turn it on again.
    ServePortUnknown,
    /// What Tailscale publishes could not be read several times in a row while the loopback door was
    /// open, so nobody could say that no Funnel leads there, and the door closed.
    ServeUnreadable,
    /// Tailscale goes by another name than the one ohmail is served under: another account, or this
    /// computer renamed. Nothing is published there without a press.
    ServeMoved,
    /// An entry may still lead to the engine's port, and it was not this install's to remove, or it
    /// could not be. Guide: the person removes it.
    ServeEntryLeft,
    /// Host mode is enabled in settings while this install is not on the local door. The cloud
    /// door mirrors a hosted account and has no host door to publish.
    LocalDoorRequired,
    /// Armed, and the engine is not serving — starting, restarting, or down.
    EngineNotServing,
    /// Armed and serving, and the engine has not yet said whether its host door bound. The
    /// listener starts moments after the ready announcement, so this is the transient state.
    ListenerPending,
    /// The engine said it skipped its host listener (armed without both knobs).
    ListenerSkipped,
    /// The engine said the listener could not bind — the port is taken, or the kernel refused.
    ListenerFailed,
    /// The engine refused the host configuration it was handed and degraded host-off.
    HostConfigInvalid,
}

impl Problem {
    /// The wire spelling the window reads. A closed union on that side too.
    pub fn as_str(self) -> &'static str {
        match self {
            Problem::NoCli => "no-cli",
            Problem::NotRunning => "not-running",
            Problem::NotLoggedIn => "not-logged-in",
            Problem::NoDnsName => "no-dns-name",
            Problem::ServeRefused => "serve-refused",
            Problem::ServePortTaken => "serve-port-taken",
            Problem::ServePublic => "serve-public",
            Problem::ServePortUnknown => "serve-port-unknown",
            Problem::ServeUnreadable => "serve-unreadable",
            Problem::ServeMoved => "serve-moved",
            Problem::ServeEntryLeft => "serve-entry-left",
            Problem::LocalDoorRequired => "local-door-required",
            Problem::EngineNotServing => "engine-not-serving",
            Problem::ListenerPending => "listener-pending",
            Problem::ListenerSkipped => "listener-skipped",
            Problem::ListenerFailed => "listener-failed",
            Problem::HostConfigInvalid => "host-config-invalid",
        }
    }
}

/// This machine's tailnet identity, when the probe finds one worth serving as.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TailnetIdentity {
    pub dns_name: String,
    pub origin: String,
    pub version: String,
}

/// Probe the tailnet through an injected runner. Every failure is a [`Problem`].
pub fn probe_with(run: &dyn Fn(&[String]) -> CliResult) -> Result<TailnetIdentity, Problem> {
    let args: Vec<String> = status_args().iter().map(|s| s.to_string()).collect();
    match run(&args) {
        CliResult::Missing => Err(Problem::NoCli),
        CliResult::TimedOut => Err(Problem::NotRunning),
        CliResult::Ran { code: Some(0), stdout, .. } => match parse_status(&stdout) {
            Probe::Running { dns_name, version } => {
                let origin = origin_for(&dns_name);
                Ok(TailnetIdentity { dns_name, origin, version })
            }
            Probe::NoDnsName { .. } => Err(Problem::NoDnsName),
            Probe::NotLoggedIn => Err(Problem::NotLoggedIn),
            _ => Err(Problem::NotRunning),
        },
        // A non-zero `status` is the daemon not answering — the CLI's own "failed to connect to
        // local tailscaled" case. The stderr goes to the caller's log, never to the window.
        CliResult::Ran { .. } => Err(Problem::NotRunning),
    }
}

// ── What is published already, and which port is ohmail's ───────────────────────────────────

/// Read what Tailscale publishes here. An answer this cannot read, or one of a shape it does not
/// know, is a refusal and never "nothing": nothing is published or withdrawn on a guess.
pub fn serve_state_with(run: &dyn Fn(&[String]) -> CliResult) -> Result<serde_json::Value, Problem> {
    Some(serve_answer_with(run)?).filter(is_known).ok_or(Problem::ServeRefused)
}

/// The same answer before its shape is judged: good for finding a Funnel in it, and for nothing else.
fn serve_answer_with(run: &dyn Fn(&[String]) -> CliResult) -> Result<serde_json::Value, Problem> {
    let args: Vec<String> = serve_status_args().iter().map(|s| s.to_string()).collect();
    match run(&args) {
        CliResult::Ran { code: Some(0), stdout } => serde_json::from_str(&stdout).map_err(|_| Problem::ServeRefused),
        refused => outcome_of(refused).and(Err(Problem::ServeRefused)),
    }
}

fn is_known(state: &serde_json::Value) -> bool {
    state.is_null() || is_serve_config(state)
}

/// Is this the shape Tailscale gives its published state, in every part that is read here?
fn is_serve_config(config: &serde_json::Value) -> bool {
    use serde_json::Value;
    let every = |map: &Value, good: &dyn Fn(&str, &Value) -> bool| match map {
        Value::Null => true,
        Value::Object(entries) => entries.iter().all(|(key, value)| good(key, value)),
        _ => false,
    };
    let is_port = |text: &str| text.parse::<u16>().is_ok_and(|port| port != 0 && port.to_string() == text);
    let is_at = |key: &str| key.rsplit_once(':').is_some_and(|(name, port)| !name.is_empty() && is_port(port));
    let text = |value: &Value| value.is_null() || value.is_string();
    config.is_object()
        && every(&config["TCP"], &|port, to| {
            is_port(port)
                && to.is_object()
                && text(&to["TCPForward"])
                && (to["HTTPS"].is_null() || to["HTTPS"].is_boolean())
        })
        && every(&config["Web"], &|at, entry| {
            is_at(at) && entry.is_object() && every(&entry["Handlers"], &|_, to| to.is_object() && text(&to["Proxy"]))
        })
        && every(&config["AllowFunnel"], &|at, on| is_at(at) && on.is_boolean())
        && every(&config["Foreground"], &|_, session| is_serve_config(session))
}

/// A run of the CLI as done or refused.
fn outcome_of(result: CliResult) -> Result<(), Problem> {
    match result {
        CliResult::Missing => Err(Problem::NoCli),
        CliResult::TimedOut => Err(Problem::NotRunning),
        CliResult::Ran { code: Some(0), .. } => Ok(()),
        CliResult::Ran { .. } => Err(Problem::ServeRefused),
    }
}

/// Who holds one tailnet port.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PortUse {
    Free,
    /// This install's entry, which already serves what a publication would make it serve.
    Ours,
    /// Anything else, in whole or in part: never written to.
    Taken,
}

/// The entries of a `"<name>:<port>"` map that are on `port`.
fn on_port(map: &serde_json::Value, port: u16) -> Vec<(&String, &serde_json::Value)> {
    let end = format!(":{port}");
    map.as_object().into_iter().flatten().filter(|(key, _)| key.ends_with(&end)).collect()
}

/// Does this entry's `/` go to the engine's loopback `port`?
fn leads_to(entry: &serde_json::Value, port: u16) -> bool {
    entry["Handlers"]["/"]["Proxy"].as_str() == Some(serve_target(port).as_str())
}

/// The entry a publication as `name` makes: that exact name, that tailnet port, and `/` to the
/// engine's loopback `port`, all three. Nothing a person set up looks like it by accident, and it is
/// still ohmail's only where one is recorded ([`config::HostSettings::tailnet_entry`]).
fn has_entry(state: &serde_json::Value, name: &str, tailnet_port: u16, port: u16) -> bool {
    let at = format!("{name}:{tailnet_port}");
    state["TCP"][tailnet_port.to_string()]["HTTPS"] == true
        && on_port(&state["Web"], tailnet_port)
            .iter()
            .any(|(key, entry)| key.eq_ignore_ascii_case(&at) && leads_to(entry, port))
}

/// The state as it is without the entry [`has_entry`] found.
fn without_entry(mut state: serde_json::Value, name: &str, tailnet_port: u16) -> serde_json::Value {
    let own = format!("{name}:{tailnet_port}");
    let mut last = false;
    if let Some(web) = state["Web"].as_object_mut() {
        web.retain(|at, entry| {
            if !at.eq_ignore_ascii_case(&own) {
                return true;
            }
            let paths = entry["Handlers"].as_object_mut();
            last = paths.is_none_or(|paths| {
                paths.remove("/");
                paths.is_empty()
            });
            !last
        });
    }
    if let (true, Some(tcp)) = (last, state["TCP"].as_object_mut()) {
        tcp.remove(&tailnet_port.to_string());
    }
    state
}

/// Read one tailnet port off [`serve_state_with`]'s answer, for a machine called `name` whose engine
/// binds `port`. `recorded` is the tailnet port where an entry of this install is on record.
pub fn port_use(
    state: &serde_json::Value,
    name: &str,
    tailnet_port: u16,
    port: u16,
    recorded: Option<u16>,
) -> PortUse {
    if recorded == Some(tailnet_port) && has_entry(state, name, tailnet_port, port) {
        return PortUse::Ours;
    }
    let mentions = |config: &serde_json::Value| {
        !config["TCP"][tailnet_port.to_string()].is_null()
            || !on_port(&config["Web"], tailnet_port).is_empty()
            || !on_port(&config["AllowFunnel"], tailnet_port).is_empty()
    };
    // A `tailscale serve` running in somebody's terminal has its own config, for as long as it runs.
    let in_a_terminal = state["Foreground"].as_object().into_iter().flatten().any(|(_, config)| mentions(config));
    if in_a_terminal || mentions(state) { PortUse::Taken } else { PortUse::Free }
}

/// Does a Funnel on this computer lead to the engine's loopback `port`, whoever set it up and on
/// whatever port, path or name? Then a listener there answers the public internet.
pub fn on_the_internet(state: &serde_json::Value, port: u16) -> bool {
    let leads_here = |target: &serde_json::Value| {
        let target = target.as_str().unwrap_or("");
        let at = target.split_once("://").map_or(target, |(_, rest)| rest);
        at.split('/').next().and_then(|at| at.rsplit_once(':')).is_some_and(|(host, at)| {
            at == port.to_string()
                && (host.starts_with("127.") || host.eq_ignore_ascii_case("localhost") || host == "[::1]" || host == "0.0.0.0")
        })
    };
    // A `serve` in a terminal keeps a part of its own, and Tailscale looks across all of them.
    let parts: Vec<_> =
        std::iter::once(state).chain(state["Foreground"].as_object().into_iter().flatten().map(|(_, part)| part)).collect();
    let public = parts.iter().filter_map(|part| part["AllowFunnel"].as_object()).flatten().filter(|(_, on)| **on == true);
    public.map(|(at, _)| at).any(|at| {
        let forward = at.rsplit_once(':').map_or("", |(_, port)| port);
        parts.iter().any(|part| {
            leads_here(&part["TCP"][forward]["TCPForward"])
                || part["Web"].as_object().into_iter().flatten().filter(|(name, _)| name.eq_ignore_ascii_case(at)).any(
                    |(_, entry)| entry["Handlers"].as_object().into_iter().flatten().any(|(_, to)| leads_here(&to["Proxy"])),
                )
        })
    })
}

/// The tailnet port of a served origin.
pub(crate) fn tailnet_port_of(origin: &str) -> u16 {
    origin.rsplit_once(':').and_then(|(_, port)| port.parse().ok()).unwrap_or(TAILNET_PORTS[0])
}

/// The machine name of a served origin.
pub(crate) fn name_of(origin: &str) -> &str {
    origin.trim_start_matches("https://").split(':').next().unwrap_or("")
}

/// The identity to serve as, port included: [`probe_with`], then the port. `asked` is the one the
/// person typed, and nothing is tried in its place. Otherwise the port this install used last,
/// which its paired devices know, then the first of [`TAILNET_PORTS`] that is free. `entry` says an
/// entry may be at `last`. `listens` says whether a program here holds a tailnet port by itself,
/// which Tailscale's state does not know; without an answer the publication asks again.
pub fn publishable_identity_with(
    run: &dyn Fn(&[String]) -> CliResult,
    listens: &dyn Fn(u16) -> Result<bool, Problem>,
    port: u16,
    asked: Option<u16>,
    last: Option<u16>,
    entry: bool,
) -> Result<TailnetIdentity, Problem> {
    let mut identity = probe_with(run)?;
    let state = serve_state_with(run)?;
    if on_the_internet(&state, port) {
        return Err(Problem::ServePublic);
    }
    let recorded = last.filter(|_| entry);
    let usable = |candidate: &u16| match port_use(&state, &identity.dns_name, *candidate, port, recorded) {
        PortUse::Ours => true,
        PortUse::Free => listens(*candidate) != Ok(true),
        PortUse::Taken => false,
    };
    let chosen = match asked {
        Some(asked) => Some(asked).filter(usable),
        None => last.into_iter().chain(TAILNET_PORTS).find(usable),
    }
    .ok_or(Problem::ServePortTaken)?;
    if chosen != TAILNET_PORTS[0] {
        identity.origin = format!("{}:{chosen}", identity.origin);
    }
    Ok(identity)
}

/// Publish the loopback door as `origin` through an injected runner, unless it is published already.
/// `before_write` asks the last question about the port and records the entry; `not_written` takes
/// that record back. Between them the state is read again, DIRECTLY before the one command that could
/// replace an entry, with nothing slower in the way.
///
/// The CLI has no write that is refused when the state changed meanwhile. So the state is read once
/// more afterwards, and where anything besides this entry is on the port the entry is taken back.
/// What that cannot see is a `/` somebody put there between those two commands.
///
/// Port 0 is refused HERE as well as at the command that takes it from the window — the frozen
/// contract says 1–65535 and a second gate is cheap.
pub fn arm_serve_with(
    run: &dyn Fn(&[String]) -> CliResult,
    origin: &str,
    port: u16,
    recorded: Option<u16>,
    before_write: &dyn Fn(u16) -> Result<(), Problem>,
    not_written: &dyn Fn(),
) -> Result<(), Problem> {
    if port == 0 {
        return Err(Problem::ServeRefused);
    }
    let (name, tailnet_port) = (name_of(origin), tailnet_port_of(origin));
    let look = |recorded: Option<u16>| {
        let state = serve_state_with(run)?;
        if on_the_internet(&state, port) {
            return Err(Problem::ServePublic);
        }
        match port_use(&state, name, tailnet_port, port, recorded) {
            PortUse::Taken => Err(Problem::ServePortTaken),
            found => Ok(found),
        }
    };
    if look(recorded)? == PortUse::Ours {
        return Ok(());
    }
    // The command writes to whichever account Tailscale is on now, whatever `origin` says.
    if !probe_with(run)?.dns_name.eq_ignore_ascii_case(name) {
        return Err(Problem::ServeMoved);
    }
    before_write(tailnet_port)?;
    if let Err(problem) = look(None) {
        not_written();
        return Err(problem);
    }
    outcome_of(run(&serve_arm_args(tailnet_port, port)))?;

    let after = serve_state_with(run)?;
    if !has_entry(&after, name, tailnet_port, port) {
        return Err(Problem::ServeRefused);
    }
    let public = on_the_internet(&after, port);
    let others = without_entry(after, name, tailnet_port);
    if !public && port_use(&others, name, tailnet_port, port, None) == PortUse::Free {
        return Ok(());
    }
    disarm_serve_with(run, tailnet_port, port, true, Some(name))?;
    Err(if public { Problem::ServePublic } else { Problem::ServePortTaken })
}

/// The machine name under which `state` holds the entry of this install, or `None` where it holds none:
/// never made, removed, or replaced by somebody's service. The name is asked for only where it matters.
fn entry_in(
    state: &serde_json::Value,
    run: &dyn Fn(&[String]) -> CliResult,
    tailnet_port: u16,
    port: u16,
) -> Result<Option<String>, Problem> {
    if !on_port(&state["Web"], tailnet_port).iter().any(|(_, entry)| leads_to(entry, port)) {
        return Ok(None);
    }
    let name = probe_with(run)?.dns_name;
    Ok(has_entry(state, &name, tailnet_port, port).then_some(name))
}

/// Withdraw the entry this install has on record, and only that one. `Ok` says it is not there: it
/// never was, somebody replaced it, or a look after the removal found it gone. A removal that cannot
/// be confirmed is a refusal, whatever the command said; so is a matching entry that is not `ours`
/// for certain, and that one is not touched.
///
/// An entry under a name this computer no longer has is left: the CLI can only name the current one,
/// and Tailscale answers no connection for the old. Neither is one on another account than `account`.
pub fn disarm_serve_with(
    run: &dyn Fn(&[String]) -> CliResult,
    tailnet_port: u16,
    port: u16,
    ours: bool,
    account: Option<&str>,
) -> Result<(), Problem> {
    let Some(name) = entry_in(&serve_state_with(run)?, run, tailnet_port, port)? else { return Ok(()) };
    if !ours || account.is_some_and(|made| !made.eq_ignore_ascii_case(&name)) {
        return Err(Problem::ServeEntryLeft);
    }
    let outcome = outcome_of(run(&serve_disarm_args(tailnet_port)));
    if has_entry(&serve_state_with(run)?, &name, tailnet_port, port) {
        return Err(outcome.err().unwrap_or(Problem::ServeRefused));
    }
    Ok(())
}

// ── The publication order: the engine holds the port FIRST, the tailnet route comes LAST ─────
//
// `tailscale serve` proxies the tailnet onto `127.0.0.1:<port>` for WHATEVER is listening there.
// Run before the engine's own listener holds that port, the route would briefly — or, after a
// bind failure, indefinitely — expose some unrelated loopback service to every tailnet device.
// So no publication happens until the engine has SAID `host_listening` on the exact port, and
// every publication carries the arming generation it was started under, so a disarm that
// happened in between wins.

/// What one look at the engine tells a waiting publication.
pub enum ListenerPoll {
    /// The engine is down for good this run — stopped, failed, never configured. Nothing to wait
    /// for.
    EngineGone,
    /// Still alive; the engine's host signal so far, if any. `None` while it boots.
    Waiting(Option<HostSignal>),
}

/// How long a publication waits for the engine's listener: 150 × 200ms = 30 seconds, which is a
/// cold local-store boot with room to spare. Expiring reads as listener-pending — armed,
/// unpublished, and safe — never as a route.
const LISTENER_WAIT_TRIES: u32 = 150;
const LISTENER_WAIT_STEP: std::time::Duration = std::time::Duration::from_millis(200);

/// Wait until the engine's host listener holds a port, or say why it never will. Injectable so
/// every branch is a test, with `wait` at zero.
pub fn await_listening_with(
    tries: u32,
    wait: std::time::Duration,
    poll: &dyn Fn() -> ListenerPoll,
) -> Result<u16, Problem> {
    for attempt in 0..tries {
        match poll() {
            ListenerPoll::EngineGone => return Err(Problem::EngineNotServing),
            ListenerPoll::Waiting(Some(HostSignal::Listening { port })) => return Ok(port),
            ListenerPoll::Waiting(Some(HostSignal::Skipped)) => {
                return Err(Problem::ListenerSkipped)
            }
            ListenerPoll::Waiting(Some(HostSignal::Failed)) => return Err(Problem::ListenerFailed),
            ListenerPoll::Waiting(Some(HostSignal::ConfigInvalid)) => {
                return Err(Problem::HostConfigInvalid)
            }
            ListenerPoll::Waiting(None) => {
                if attempt + 1 < tries {
                    std::thread::sleep(wait);
                }
            }
        }
    }
    Err(Problem::ListenerPending)
}

impl<R: tauri::Runtime> HostRuntime<R> {
    /// Publish the tailnet route — after the listener, under the serve lock, gated on the
    /// generation. `Ok(true)` published; `Ok(false)` the world moved (a disarm or a re-arm won)
    /// and NOTHING ran; `Err` names why the listener never held the port or why serve refused.
    ///
    /// Injectable poll and runner, because the order in here IS the security property: the test
    /// that drives a failed listener through this function asserts the runner was never called,
    /// and was watched go red against the reversed order.
    fn publish_when_listening_with(
        &self,
        origin: &str,
        port: u16,
        generation: u64,
        tries: u32,
        wait: std::time::Duration,
        poll: &dyn Fn() -> ListenerPoll,
        listens: &dyn Fn(u16) -> Result<bool, Problem>,
        run: &dyn Fn(&[String]) -> CliResult,
    ) -> Result<bool, Problem> {
        let bound = await_listening_with(tries, wait, poll)?;
        if bound != port {
            // The engine bound a different port than this arming asked for — configuration
            // drift, and a route onto it would proxy the wrong thing.
            return Err(Problem::HostConfigInvalid);
        }
        let _serialized = self.serve_ops.lock().expect("serve ops");
        if self.generation.load(Ordering::SeqCst) != generation {
            return Ok(false);
        }
        // On record BEFORE it exists, so an entry left behind by a crash is still this install's.
        let before_write = |tailnet_port| match listens(tailnet_port)? {
            false => self.record_entry(tailnet_port, name_of(origin)),
            true => Err(Problem::ServePortTaken),
        };
        let recorded = self.recorded().filter(|_| !self.entry_is_elsewhere(name_of(origin)));
        arm_serve_with(run, origin, port, recorded, &before_write, &|| self.clear_entry())?;
        self.seen_on(name_of(origin));
        self.published.store(true, Ordering::SeqCst);
        Ok(true)
    }

    /// A publication that did not happen, with its reason. Where a Funnel leads here, the listener it
    /// was for goes as well. `generation` is the arming's: one that moved on speaks for itself.
    fn not_published(&self, problem: Problem, generation: u64) {
        if problem == Problem::ServePublic {
            self.close_public_door_with(problem, generation, &|plan| respawn_rearmed(self, Some(plan)));
        } else {
            self.set_problem(Some(problem));
        }
    }

    /// THE PUBLIC INTERNET LEADS TO THE LOOPBACK DOOR, or nobody can say any more that it does not. So
    /// that door closes: the engine comes back with
    /// its same-network door alone, or with none, and holds the port. Host mode stays on with this as
    /// its reason, and nothing here opens the door again: only an arming or a start does, and both
    /// read Tailscale's state first and need it to be readable and free of the Funnel.
    ///
    /// Under the lock every arming and withdrawal takes, and only while `seen` is still the
    /// generation, so it never brings back a way in that a person has just turned off.
    fn close_public_door_with(&self, why: Problem, seen: u64, world: &dyn Fn(HostPlan)) {
        let _serialized = self.serve_ops.lock().expect("serve ops");
        let Some(port) = *self.port.lock().expect("host port") else { return };
        if !self.armed() || self.generation.compare_exchange(seen, seen + 1, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return;
        }
        engine::log_line(format_args!("host mode: the door Tailscale leads to closes ({})", why.as_str()));
        self.published.store(false, Ordering::SeqCst);
        self.unread.store(0, Ordering::SeqCst);
        *self.origin.lock().expect("host origin") = None;
        self.set_problem(Some(why));
        world(match self.shell.host_plan() {
            Some(HostPlan::Armed(spawn)) if spawn.lan.is_some() => {
                HostPlan::Armed(HostSpawn { origin: None, hold: true, ..spawn })
            }
            _ => HostPlan::Guarded(port),
        });
    }

    fn entry(&self) -> TailnetEntry {
        *self.entry.lock().expect("host entry")
    }

    /// The entry on record was made under another machine name than `name`, so on another account.
    fn entry_is_elsewhere(&self, name: &str) -> bool {
        self.entry().may_exist()
            && self.entry_name.lock().expect("host entry name").as_deref().is_some_and(|made| !made.eq_ignore_ascii_case(name))
    }

    /// THE ACCOUNT ACCESS OVER TAILSCALE IS CHOSEN ON, by this computer's name there: the door that is open, or the
    /// last one a press or a start opened. An entry with no name on it, one somebody removed and a door that closed
    /// for now leave the choice as it is. Only the switch itself, off, ends it.
    fn chosen(&self) -> Option<String> {
        let open = self.origin.lock().expect("host origin").as_deref().map(|origin| name_of(origin).to_string());
        open.or_else(|| self.account.lock().expect("host account").clone())
            .or_else(|| self.entry_name.lock().expect("host entry name").clone())
    }

    /// The account the entry on record was made on: its own name, or the choice it was made under.
    fn entry_account(&self) -> Option<String> {
        let made = self.entry_name.lock().expect("host entry name").clone();
        made.or_else(|| self.chosen())
    }

    /// WHERE AN ENTRY WITH NO NAME WAS SEEN: an older version wrote none beside it. The name says where to look for it
    /// from now on, across a start and another account. It makes the entry no surer to be this install's.
    fn seen_on(&self, name: &str) {
        if self.entry() != TailnetEntry::Unconfirmed || self.entry_name.lock().expect("host entry name").is_some() {
            return;
        }
        *self.entry_name.lock().expect("host entry name") = Some(name.to_string());
        let Some(path) = self.settings_path.as_deref() else { return };
        let Some(settings) = config::read_host(path) else { return };
        if settings.tailnet_entry != TailnetEntry::Unconfirmed || settings.tailnet_name.is_some() {
            return;
        }
        if let Err(reason) = config::write_host(path, &config::HostSettings { tailnet_name: Some(name.to_string()), ..settings }) {
            engine::log_line(format_args!("host mode: the account of the entry could not be saved ({reason})"));
        }
    }

    /// Keep what a press or a start chose: another account, none, or, with nothing to serve as for now, the same.
    fn choose(&self, tailnet: bool, origin: Option<&str>) {
        let mut account = self.account.lock().expect("host account");
        if !tailnet {
            *account = None;
        } else if let Some(origin) = origin {
            *account = Some(name_of(origin).to_string());
        }
    }

    /// Whether an entry on any account may still lead to the loopback port.
    fn may_lead_here(&self) -> bool {
        self.entry().may_exist() || !self.left.lock().expect("host entries left").is_empty()
    }

    /// A PERSON CHOSE THE ACCOUNT THIS COMPUTER IS ON NOW, where it is called `name`: see
    /// [`config::HostSettings::on_account`]. In the file first, as every entry is.
    fn go_on_as(&self, name: &str) -> Result<(), Problem> {
        let known = config::HostSettings {
            enabled: true, port: 1, lan: None, published: None, tailnet: true,
            tailnet_port: *self.tailnet_port.lock().expect("host tailnet port"),
            tailnet_entry: self.entry(),
            tailnet_name: self.entry_name.lock().expect("host entry name").clone(),
            tailnet_left: self.left.lock().expect("host entries left").clone(),
        };
        let now = known.clone().on_account(name);
        if now == known {
            return Ok(());
        }
        if let Some(path) = self.settings_path.as_deref() {
            if let Some(settings) = config::read_host(path) {
                config::write_host(path, &settings.on_account(name)).map_err(|reason| {
                    engine::log_line(format_args!("host mode: the change of the Tailscale account could not be saved ({reason})"));
                    Problem::ServeRefused
                })?;
            }
        }
        *self.tailnet_port.lock().expect("host tailnet port") = now.tailnet_port;
        *self.entry.lock().expect("host entry") = now.tailnet_entry;
        *self.entry_name.lock().expect("host entry name") = now.tailnet_name;
        *self.left.lock().expect("host entries left") = now.tailnet_left;
        Ok(())
    }

    /// The tailnet port where an entry of this install may be.
    fn recorded(&self) -> Option<u16> {
        self.tailnet_port.lock().expect("host tailnet port").filter(|_| self.entry().may_exist())
    }

    /// Put the entry about to be made on record, in the file first. Without the record it is not made.
    fn record_entry(&self, tailnet_port: u16, name: &str) -> Result<(), Problem> {
        if let Some(path) = self.settings_path.as_deref() {
            let written = config::read_host(path).ok_or_else(|| "it could not be read".to_string()).and_then(|settings| {
                config::write_host(path, &config::HostSettings {
                    tailnet_port: Some(tailnet_port), tailnet_entry: TailnetEntry::Recorded, tailnet_name: Some(name.to_string()), ..settings
                })
            });
            if let Err(reason) = written {
                engine::log_line(format_args!("host mode: not published, the setting could not be saved ({reason})"));
                return Err(Problem::ServeRefused);
            }
        }
        *self.tailnet_port.lock().expect("host tailnet port") = Some(tailnet_port);
        *self.entry.lock().expect("host entry") = TailnetEntry::Recorded;
        *self.entry_name.lock().expect("host entry name") = Some(name.to_string());
        Ok(())
    }

    /// The entry is confirmed gone. A record that cannot be cleared only says it may still be there.
    fn clear_entry(&self) {
        *self.entry.lock().expect("host entry") = TailnetEntry::Gone;
        *self.entry_name.lock().expect("host entry name") = None;
        let Some(path) = self.settings_path.as_deref() else { return };
        if let Some(settings) = config::read_host(path).filter(|settings| settings.tailnet_entry.may_exist()) {
            let cleared = config::HostSettings { tailnet_entry: TailnetEntry::Gone, tailnet_name: None, ..settings };
            if let Err(reason) = config::write_host(path, &cleared) {
                engine::log_line(format_args!("host mode: the withdrawn entry stays on record ({reason})"));
            }
        }
    }

    /// Whether a program on this computer holds `tailnet_port` by itself, at this computer's own
    /// Tailscale address. The engine looks, since this process opens no socket, and says when it could
    /// not tell.
    fn listens(&self, tailnet_port: u16) -> Result<bool, Problem> {
        let asked = engine::EngineRequest {
            method: "GET".to_string(),
            url: format!("/local/lan/listens?port={tailnet_port}"),
            headers: Vec::new(),
            body: Vec::new(),
        };
        let answer = self.shell.engine().request(asked).map_err(|_| Problem::EngineNotServing)?;
        serde_json::from_slice::<serde_json::Value>(&answer.body)
            .ok()
            .and_then(|said| said["listens"].as_bool())
            .ok_or(Problem::ServePortUnknown)
    }

    /// The shipped publication: the real engine as the poll, the real CLI as the runner.
    fn publish_when_listening(&self, origin: &str, port: u16, generation: u64) -> Result<bool, Problem> {
        let poll = || {
            let engine = self.shell.engine();
            match engine.state() {
                // Terminal for this run's listener. Starting/Restarting keep waiting — the
                // signal is per-run and a healthy restart will announce again.
                EngineState::Stopped
                | EngineState::Failed { .. }
                | EngineState::Absent { .. }
                | EngineState::NotConfigured { .. }
                | EngineState::NoKey { .. } => ListenerPoll::EngineGone,
                _ => ListenerPoll::Waiting(engine.host_signal()),
            }
        };
        self.publish_when_listening_with(
            origin,
            port,
            generation,
            LISTENER_WAIT_TRIES,
            LISTENER_WAIT_STEP,
            &poll,
            &|tailnet_port| self.listens(tailnet_port),
            &|args| run_tailscale(args),
        )
    }
}

// ── What the engine says about its host door, read off its diagnostics ──────────────────────

/// The engine's own account of its host listener, read from the diagnostic lines it already
/// writes: one JSON object per line, an `event` field naming what happened. The shell forwards
/// every line to the log unchanged; this is the one vocabulary it ALSO acts on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostSignal {
    Listening { port: u16 },
    Skipped,
    Failed,
    ConfigInvalid,
}

/// The host signal one diagnostic line carries, or `None` for every other line the engine says.
///
/// Held to the line's own grammar: a JSON object whose `event` is one of the four names. The
/// cheap substring test in front is so the megabytes of ordinary diagnostics never pay for a
/// JSON parse. The LAN door's `host_lan_*` events are deliberately NOT in this vocabulary —
/// they are a separate slot ([`lan_signal_of_line`]), because one launch can carry both and a
/// later LAN line must not overwrite what the loopback listener said.
pub fn signal_of_line(line: &str) -> Option<HostSignal> {
    if !line.contains("host_") {
        return None;
    }
    let parsed = serde_json::from_str::<serde_json::Value>(line).ok()?;
    match parsed.get("event").and_then(serde_json::Value::as_str) {
        Some("host_listening") => {
            let port = parsed.get("port").and_then(serde_json::Value::as_u64)?;
            if port == 0 || port > u16::MAX as u64 {
                return None;
            }
            Some(HostSignal::Listening { port: port as u16 })
        }
        Some("host_listener_skipped") => Some(HostSignal::Skipped),
        Some("host_listen_failed") => Some(HostSignal::Failed),
        Some("host_config_invalid") => Some(HostSignal::ConfigInvalid),
        _ => None,
    }
}

/// The engine's own account of its LAN door — `host_lan_listening`, `host_lan_firewall_blocked`,
/// `host_lan_listen_failed`, `host_lan_config_invalid` — read off the same diagnostic stream,
/// into its own slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LanSignal {
    Listening { port: u16 },
    /// Bound, serving, and this computer's own firewall is not admitting the port — so the door
    /// is up and nothing on the network can reach it.
    ///
    /// **This arm has to exist or the state folds into a flattering default.** The engine emits
    /// `host_lan_firewall_blocked` immediately AFTER `host_lan_listening`, and this slot holds one
    /// signal; without an arm here the unknown line parses to `None`, the later read overwrites
    /// nothing, and the pane keeps saying "serving" — the exact overclaim the engine went to the
    /// trouble of detecting. Watched: deleting this arm reddens the shell case by name.
    Blocked { port: u16 },
    Failed,
    ConfigInvalid,
}

/// May the tray say *"Serving your network only"* on this LAN signal?
///
/// `Listening` ONLY, and the exclusion of `Blocked` is the whole point of this function. The
/// question is not "is a socket bound" but "is a network being served" — and over a firewall that
/// admits nothing, it is not. A first draft of the blocked state answered yes here, reasoning that
/// the door is genuinely up; review caught that the tray then claims service to a network which
/// cannot reach it, which is the same false claim the blocked state was added to remove, moved one
/// surface over.
///
/// The pane's need to keep showing the address and the pairing mint over a blocked door is a
/// DIFFERENT question, answered in `DesktopDevices.tsx` from `lanState`, not here.
///
/// **A free function so the guard can reach it.** As a match arm inside the runtime method this
/// was untestable without a shell, and the test written against it re-implemented the pattern
/// instead — which passed happily while the real method said the opposite. Measured: widening the
/// method left that test green.
pub fn lan_serves_network(signal: Option<LanSignal>) -> bool {
    matches!(signal, Some(LanSignal::Listening { .. }))
}

/// The LAN signal one diagnostic line carries, or `None` for every other line.
pub fn lan_signal_of_line(line: &str) -> Option<LanSignal> {
    if !line.contains("host_lan_") {
        return None;
    }
    let parsed = serde_json::from_str::<serde_json::Value>(line).ok()?;
    match parsed.get("event").and_then(serde_json::Value::as_str) {
        Some("host_lan_listening") => {
            let port = parsed.get("port").and_then(serde_json::Value::as_u64)?;
            if port == 0 || port > u16::MAX as u64 {
                return None;
            }
            Some(LanSignal::Listening { port: port as u16 })
        }
        Some("host_lan_firewall_blocked") => {
            let port = parsed.get("port").and_then(serde_json::Value::as_u64)?;
            if port == 0 || port > u16::MAX as u64 {
                return None;
            }
            Some(LanSignal::Blocked { port: port as u16 })
        }
        Some("host_lan_listen_failed") => Some(LanSignal::Failed),
        // A skip (armed with an address but no port) cannot happen from this shell's own spawn —
        // it always passes both — but a state the engine can say needs a reading here, and "a
        // knob is missing" is a configuration fact, not a bind failure.
        Some("host_lan_skipped") | Some("host_lan_config_invalid") => Some(LanSignal::ConfigInvalid),
        _ => None,
    }
}

// ── The lifecycle decision, as a function a test can hold to the contract ───────────────────

/// The three window-and-app events the decision is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WindowSignal {
    MainCloseRequested,
    MainDestroyed,
    Exit,
}

/// What the shell does about one of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LifecycleAction {
    StopEngine,
    HideInsteadOfClose,
    Nothing,
}

/// The whole close/quit policy, in one place.
///
/// DISARMED is today's behaviour, held by test: a destroyed main window stops the engine (on
/// macOS the process outlives its window, and an engine outliving the window it belonged to is
/// the stray process this shell exists to prevent), a close request passes through untouched,
/// and exit stops the engine. ARMED changes exactly two cells: the close request becomes a hide
/// — the phone must keep reading mail through a window the laptop's owner closed — and the
/// destroyed window stops nothing, because with host mode on the engine's lifetime belongs to
/// the APP (the tray's Quit, or the platform's), not to the window. Exit reaps in both columns,
/// always.
pub fn lifecycle_action(armed: bool, signal: WindowSignal) -> LifecycleAction {
    match (armed, signal) {
        (_, WindowSignal::Exit) => LifecycleAction::StopEngine,
        (false, WindowSignal::MainDestroyed) => LifecycleAction::StopEngine,
        (false, WindowSignal::MainCloseRequested) => LifecycleAction::Nothing,
        (true, WindowSignal::MainCloseRequested) => LifecycleAction::HideInsteadOfClose,
        (true, WindowSignal::MainDestroyed) => LifecycleAction::Nothing,
    }
}

// ── What one launch decided about host mode ─────────────────────────────────────────────────

/// The launch-time decision: read the setting, check the door, probe the tailnet, and say what
/// the spawn gets and what the tray should report. Pure input to [`manage`] and to
/// `Shell::start`; computed once in `main.rs` before the engine starts.
pub struct HostBoot {
    /// The persisted setting said ON and this install is on the local door. Drives the tray,
    /// close-to-hide, and the armed lifecycle column — even when degraded, because the USER's
    /// choice is armed and the tray is where the degradation is reported.
    pub armed: bool,
    pub port: Option<u16>,
    /// The operator's persisted LAN choice, carried whether or not a spawn exists — the window
    /// renders the same-network row from the CHOICE, and its live state from the engine's own
    /// LAN signal.
    pub lan: Option<String>,
    /// The spawn's variables, present when there is a door anybody could reach: the probe found
    /// an identity, or the operator chose a LAN address (the no-Tailscale path).
    pub spawn: Option<HostSpawn>,
    /// Why the tailnet half is absent (or the mode inapplicable), when it is. With a LAN choice
    /// this coexists with a spawn: armed, serving same-network, tailnet degraded — three truths.
    pub problem: Option<Problem>,
    /// The port a previous stand-down published and this launch must HOLD — the persisted
    /// `HostSettings::published`, carried only where host mode is off. Never `Some` beside a
    /// spawn: [`HostBoot::plan`] would have to choose, and the engine refuses the pair anyway.
    pub held: Option<u16>,
    /// The tailnet port this install publishes on, or last did — see [`HostRuntime::tailnet_port`].
    pub tailnet_port: Option<u16>,
    /// The entry of this install on that port — see [`config::HostSettings::tailnet_entry`].
    pub tailnet_entry: TailnetEntry,
    /// See [`config::HostSettings::tailnet_name`] and [`config::HostSettings::tailnet_left`].
    pub tailnet_name: Option<String>,
    pub tailnet_left: Vec<String>,
    /// Access over Tailscale is chosen. Off, nothing is probed or published and nothing is wrong.
    pub tailnet: bool,
}

impl HostBoot {
    /// Host mode off — the launch every install without the setting gets, byte-identical to the
    /// builds that predate host mode.
    pub fn disarmed() -> HostBoot {
        HostBoot {
            armed: false, port: None, lan: None, spawn: None, problem: None, held: None,
            tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true,
            tailnet_name: None, tailnet_left: Vec::new(),
        }
    }

    /// What the engine's launch is asked for: the armed spawn, or the port to hold, or nothing.
    /// The spawn wins where both are somehow set — a door that is serving is never also a door
    /// that has stopped — and `detect_with` never produces that pair.
    pub fn plan(&self) -> Option<HostPlan> {
        match (&self.spawn, self.held) {
            (Some(spawn), _) => Some(HostPlan::Armed(spawn.clone())),
            (None, Some(port)) if self.tailnet_entry.may_exist() || !self.tailnet_left.is_empty() => Some(HostPlan::Guarded(port)),
            (None, Some(port)) => Some(HostPlan::Held(port)),
            (None, None) => None,
        }
    }

    /// Decide from the stored setting, the stored door, an injected probe, and the packaged
    /// host-client (resolved by the caller — a filesystem fact, injected so every branch is a
    /// test without a bundle).
    pub fn detect_with(
        settings: Option<config::HostSettings>,
        mode: Option<config::Mode>,
        probe: &dyn Fn() -> Result<TailnetIdentity, Problem>,
        assets: Option<PathBuf>,
    ) -> HostBoot {
        // OFF — and that is where the stood-down port lives. A setting file with `enabled:false`
        // is the record a disarm left; the port it published is held until the person arms again
        // (which binds it) or the install's setting file goes. No file at all is an install that
        // never armed: nothing was ever published, so there is nothing to hold.
        let Some(settings) = settings else { return HostBoot::disarmed() };
        if !settings.enabled {
            return HostBoot {
                // Which entry on the tailnet would be this install's, and what the pane offers back.
                port: Some(settings.port),
                held: settings.published,
                // Said for as long as it may be there, across every start.
                problem: settings.tailnet_entry.may_exist().then_some(Problem::ServeEntryLeft),
                tailnet_port: settings.tailnet_port,
                tailnet_entry: settings.tailnet_entry,
                tailnet_name: settings.tailnet_name,
                tailnet_left: settings.tailnet_left,
                tailnet: settings.tailnet,
                ..HostBoot::disarmed()
            };
        }
        // An entry that may be there leads to the loopback port, whether or not a door opens on it.
        let hold = settings.may_lead_here();
        if mode != Some(config::Mode::Local) {
            // Enabled in settings, inapplicable at this door. NOT armed: the lifecycle and the
            // tray follow the door that is actually open, and the setting waits in its file.
            return HostBoot {
                armed: false,
                port: Some(settings.port),
                lan: settings.lan,
                spawn: None,
                problem: Some(Problem::LocalDoorRequired),
                // Enabled, on the wrong door: nothing of this install's is serving, and its port is
                // held only while an entry may lead there.
                held: hold.then_some(settings.port),
                tailnet_port: settings.tailnet_port,
                tailnet_entry: settings.tailnet_entry,
                tailnet_name: settings.tailnet_name,
                tailnet_left: settings.tailnet_left,
                tailnet: settings.tailnet,
            };
        }
        // Same-network access alone, by choice: the engine opens its LAN door and Tailscale is
        // never asked.
        if !settings.tailnet {
            return HostBoot {
                armed: true,
                port: Some(settings.port),
                lan: settings.lan.clone(),
                spawn: Some(HostSpawn { port: settings.port, origin: None, lan: settings.lan, assets, hold }),
                problem: None,
                held: None,
                tailnet_port: settings.tailnet_port,
                tailnet_entry: settings.tailnet_entry,
                tailnet_name: settings.tailnet_name,
                tailnet_left: settings.tailnet_left,
                tailnet: false,
            };
        }
        match probe() {
            Ok(identity) => HostBoot {
                armed: true,
                tailnet_port: Some(tailnet_port_of(&identity.origin)),
                // Another port was chosen because the entry on the last one is not there any more.
                tailnet_entry: if settings.tailnet_port == Some(tailnet_port_of(&identity.origin)) {
                    settings.tailnet_entry
                } else {
                    TailnetEntry::Gone
                },
                tailnet_name: settings.tailnet_name.filter(|_| settings.tailnet_port == Some(tailnet_port_of(&identity.origin))),
                tailnet_left: settings.tailnet_left,
                tailnet: true,
                port: Some(settings.port),
                lan: settings.lan.clone(),
                spawn: Some(HostSpawn {
                    port: settings.port,
                    origin: Some(identity.origin),
                    lan: settings.lan,
                    assets,
                    hold: false,
                }),
                problem: None,
                held: None,
            },
            // Armed with the tailnet degraded. WITH a LAN choice the engine still spawns its
            // doors — origin absent, LAN present — because same-network access is exactly the
            // path that owes nothing to the tailnet (the no-Tailscale flow); the problem is
            // still reported, because the tailnet half the user also asked for is not serving.
            // WITHOUT one, the engine arms nothing (the safe branch): an armed engine with neither
            // a served origin nor a LAN address has no door anybody could reach. Either way it
            // holds the loopback port while an entry may still lead there.
            Err(problem) => {
                // A Funnel leads to the port whether or not an entry is on record.
                let hold = hold || problem == Problem::ServePublic;
                HostBoot {
                    armed: true,
                    held: (hold && settings.lan.is_none()).then_some(settings.port),
                    tailnet_port: settings.tailnet_port,
                    tailnet_entry: settings.tailnet_entry,
                    tailnet_name: settings.tailnet_name,
                    tailnet_left: settings.tailnet_left,
                    tailnet: true,
                    port: Some(settings.port),
                    lan: settings.lan.clone(),
                    spawn: settings.lan.map(|lan| HostSpawn {
                        port: settings.port,
                        origin: None,
                        lan: Some(lan),
                        assets,
                        hold,
                    }),
                    problem: Some(problem),
                }
            }
        }
    }

    /// The decision from the stored setting and the real CLI. The tailnet port it settled on is
    /// written back, so the next launch and the stand-down know which entry is this install's.
    fn from_file(path: Option<&Path>, mode: Option<config::Mode>, assets: Option<PathBuf>) -> HostBoot {
        HostBoot::from_file_with(&|args| run_tailscale(args), path, mode, assets)
    }

    fn from_file_with(
        run: &dyn Fn(&[String]) -> CliResult,
        path: Option<&Path>,
        mode: Option<config::Mode>,
        assets: Option<PathBuf>,
    ) -> HostBoot {
        let stored = path.and_then(config::read_host).map(|settings| forget_a_removed_entry(run, path, settings));
        // A start goes on with the account Tailscale is on now, as its settings say it does.
        let account = stored.as_ref().filter(|s| s.enabled && s.tailnet && s.tailnet_name.is_some()).and_then(|_| probe_with(run).ok());
        let settings = match account {
            Some(now) => stored.clone().map(|settings| settings.on_account(&now.dns_name)),
            None => stored.clone(),
        };
        let (port, last, entry) =
            settings.as_ref().map_or((0, None, false), |s| (s.port, s.tailnet_port, s.tailnet_entry.may_exist()));
        // No engine runs yet to ask for a program on the port itself: the publication asks.
        let probe = || publishable_identity_with(run, &|_| Err(Problem::EngineNotServing), port, None, last, entry);
        let boot = HostBoot::detect_with(settings.clone(), mode, &probe, assets);
        if let (Some(path), Some(settings)) = (path, settings) {
            let moved = stored.as_ref() != Some(&settings);
            if moved || (boot.tailnet_port.is_some() && boot.tailnet_port != last) {
                let settled = config::HostSettings {
                    tailnet_port: boot.tailnet_port, tailnet_entry: boot.tailnet_entry, ..settings
                };
                if let Err(reason) = config::write_host(path, &settled) {
                    engine::log_line(format_args!("host mode: the Tailscale port could not be saved ({reason})"));
                }
            }
        }
        boot
    }

    /// The shipped detection: the real settings file, the real door, the real CLI, the real
    /// bundle resources.
    pub fn detect(paths: &engine::ShellPaths) -> HostBoot {
        let path = paths.app_data.as_deref().map(|dir| dir.join(config::HOST_FILE_NAME));
        let mode = paths.config().map(|c| c.mode());
        let boot = HostBoot::from_file(path.as_deref(), mode, packaged_host_client(paths.resources.as_deref()));
        match (&boot.spawn, &boot.problem) {
            (Some(spawn), problem) => {
                match &spawn.origin {
                    Some(origin) => engine::log_line(format_args!(
                        "host mode armed: the engine's host door binds 127.0.0.1:{} and the \
                         tailnet serves {}",
                        spawn.port, origin
                    )),
                    None => engine::log_line(format_args!(
                        "host mode armed without a tailnet identity ({}); the engine serves \
                         same-network access only on port {}",
                        problem.map(Problem::as_str).unwrap_or("turned off"),
                        spawn.port
                    )),
                }
                if spawn.lan.is_some() {
                    engine::log_line(format_args!(
                        "host mode: same-network access is chosen; the engine's LAN door binds \
                         the configured interface on port {}",
                        spawn.port
                    ));
                }
            }
            (None, Some(Problem::ServeEntryLeft)) => engine::log_line(format_args!(
                "host mode is off and an entry on the tailnet may still lead to its port, which stays held"
            )),
            (None, Some(problem)) => engine::log_line(format_args!(
                "host mode is enabled and cannot publish this launch ({}); the engine starts \
                 without its host door",
                problem.as_str()
            )),
            (None, None) => {}
        }
        boot
    }
}

// ── The runtime state the window and the tray read ───────────────────────────────────────────

/// The tray's three ids. Prefixed so the menu bar's own handler (which routes by prefix) can
/// never mistake one for a navigation or command item.
const TRAY_ID: &str = "host";
const TRAY_STATE_ID: &str = "host:state";
const TRAY_OPEN_ID: &str = "host:open";
const TRAY_QUIT_ID: &str = "host:quit";

/// Which of the state line's four sentences the tri-state says. Short, because a tray menu is not
/// a place to explain — the window's own screens carry the guidance, keyed off the typed problem.
/// The same-network line exists so a LAN-only install (the no-Tailscale path) is not told it
/// "needs attention" for ever about a tailnet it deliberately does not have — while still not
/// claiming the tailnet. The sentences are `words.rs`'s, in the run's language.
pub fn tray_line(state: &str, lan_only: bool) -> crate::words::TrayLine {
    use crate::words::TrayLine;
    match state {
        "serving" => TrayLine::Serving,
        "degraded" if lan_only => TrayLine::LanOnly,
        "degraded" => TrayLine::Degraded,
        _ => TrayLine::Off,
    }
}

struct TrayHandles<R: tauri::Runtime> {
    icon: tauri::tray::TrayIcon<R>,
    state_line: tauri::menu::MenuItem<R>,
}

/// Whether Tailscale is on another account than the one this computer was called `made` on, or does not say.
/// What such a state shows, or does not, says nothing about an entry of the first.
fn is_another_account(run: &dyn Fn(&[String]) -> CliResult, made: &str) -> bool {
    probe_with(run).map_or(true, |now| !now.dns_name.eq_ignore_ascii_case(made))
}

/// THE ENTRY IS GONE FOR CERTAIN: nothing leads to `port`, seen on the account it was made on. The CLI answers who it
/// is and what it serves in two commands, so the account is asked before and after: a look that another account came
/// into says nothing. An entry of an unknown account is looked for on the one there is, as before.
fn gone_for_certain(run: &dyn Fn(&[String]) -> CliResult, made: Option<&str>, tailnet_port: u16, port: u16) -> bool {
    let there = || made.is_none_or(|made| !is_another_account(run, made));
    there() && serve_state_with(run).and_then(|state| entry_in(&state, run, tailnet_port, port)) == Ok(None) && there()
}

/// A start with Tailscale access off and an entry that may still be there looks once whether it is: the
/// person may have removed it, as the settings ask. With that access on, the arming looks anyway.
fn forget_a_removed_entry(
    run: &dyn Fn(&[String]) -> CliResult,
    path: Option<&Path>,
    settings: config::HostSettings,
) -> config::HostSettings {
    let (Some(at), true, false) = (settings.tailnet_port, settings.tailnet_entry.may_exist(), settings.enabled && settings.tailnet)
    else {
        return settings;
    };
    if !gone_for_certain(run, settings.tailnet_name.as_deref(), at, settings.port) {
        return settings;
    }
    let settings = config::HostSettings { tailnet_entry: TailnetEntry::Gone, tailnet_name: None, ..settings };
    if let Some(Err(reason)) = path.map(|path| config::write_host(path, &settings)) {
        engine::log_line(format_args!("host mode: the withdrawn entry stays on record ({reason})"));
    }
    settings
}

/// How many looks in a row may find Tailscale's state unreadable before the door they watch closes.
const UNREADABLE_LOOKS: u32 = 3;

/// Everything the shell knows about host mode while the app runs. Managed state; the commands
/// below and the tray read it, the arm/disarm commands write it.
pub struct HostRuntime<R: tauri::Runtime> {
    shell: Arc<Shell>,
    /// Where `host.json` lives, resolved once — `None` on a machine that named no data dir.
    settings_path: Option<PathBuf>,
    armed: AtomicBool,
    /// Bumped on every arm and every stand-down. A publication carries the generation it was
    /// started under and publishes NOTHING if the world moved — otherwise a launch-time
    /// publication scheduled behind a slow daemon could re-publish a port the user had just
    /// disarmed, leaving the shell reporting off while the tailnet still proxies.
    generation: AtomicU64,
    /// Whether the CURRENT arming has actually completed its `tailscale serve` registration.
    /// "Serving" is claimed only when this is true AND the engine's listener holds the port —
    /// an armed install whose publication has not happened yet is degraded, not serving.
    published: AtomicBool,
    /// Serializes every `tailscale serve` mutation, so an in-flight publication and a disarm's
    /// off-switch cannot interleave; whichever runs second under this lock decides the end state,
    /// and the generation check under the same lock makes that the disarm.
    serve_ops: Mutex<()>,
    port: Mutex<Option<u16>>,
    origin: Mutex<Option<String>>,
    /// The tailnet port this install publishes on, or last did, kept across a stand-down.
    tailnet_port: Mutex<Option<u16>>,
    /// The entry of this install on that port, leading to [`port`](Self::port): the runtime's copy of
    /// [`config::HostSettings::tailnet_entry`]. While it may exist, `port` is not let go.
    entry: Mutex<TailnetEntry>,
    /// The machine name it was made under, and the entries left on other accounts, as in the settings.
    entry_name: Mutex<Option<String>>,
    left: Mutex<Vec<String>>,
    /// The machine name of the account Tailscale access was last chosen on, by a press or a start. It outlives
    /// the entry and the door: see [`chosen`](Self::chosen).
    account: Mutex<Option<String>>,
    /// The looks in a row that could not read Tailscale's state while the loopback door was open.
    unread: AtomicU32,
    /// Whether access over Tailscale is chosen, beside `lan`. Off, "serving" is the LAN door's.
    tailnet: AtomicBool,
    /// The operator's LAN choice as it stands — `None` when same-network access is off. What
    /// `host_state` reports as `lan`; the live half (`lanState`) comes from the engine's own
    /// LAN signal, never from this field.
    lan: Mutex<Option<String>>,
    /// The launch- or arm-time problem. `None` when nothing stands between this install and
    /// serving (the tri-state still derives listener-pending from the engine's own signals).
    problem: Mutex<Option<Problem>>,
    /// THE ONE THING A CLOSED VOCABULARY CANNOT SAY: a stand-down whose RECORD did not save,
    /// with the reason the write gave. Its own slot rather than a [`Problem`], because a
    /// withdraw refusal can be sitting in `problem` at the same moment and both are true.
    /// Carried in `host_state` as a finished sentence; `None` when there is nothing to say.
    notice: Mutex<Option<String>>,
    tray: Mutex<Option<TrayHandles<R>>>,
}

impl<R: tauri::Runtime> HostRuntime<R> {
    /// Read by the run loop on every window event; a plain load, because the answer can change
    /// while the app runs (the enable ceremony arms without a relaunch).
    pub fn armed(&self) -> bool {
        self.armed.load(Ordering::SeqCst)
    }

    fn tailnet(&self) -> bool {
        self.tailnet.load(Ordering::SeqCst)
    }

    /// The tri-state the tray line and the window's screens render, with its reason.
    fn tri_state(&self) -> (&'static str, Option<Problem>) {
        if !self.armed() {
            return ("off", *self.problem.lock().expect("host problem"));
        }
        if let Some(problem) = *self.problem.lock().expect("host problem") {
            return ("degraded", Some(problem));
        }
        let engine = self.shell.engine();
        if !matches!(engine.state(), EngineState::Serving { .. }) {
            return ("degraded", Some(Problem::EngineNotServing));
        }
        if !self.tailnet() {
            // `lanState` carries the LAN door's own reason when it is not up. An entry that stayed
            // behind when Tailscale was turned off is said for as long as it may be there.
            let left = self.recorded().map(|_| Problem::ServeEntryLeft);
            return (if self.lan_listening() { "serving" } else { "degraded" }, left);
        }
        match engine.host_signal() {
            // "Serving" needs BOTH halves true: the engine holds the loopback port AND the
            // tailnet registration has actually been made under the current arming. A listener
            // without the route is not reachable from anybody's phone, and saying "serving"
            // about it would be the tray lying in the exact state somebody is debugging.
            Some(HostSignal::Listening { .. }) if self.published.load(Ordering::SeqCst) => {
                ("serving", None)
            }
            Some(HostSignal::Listening { .. }) => ("degraded", Some(Problem::ListenerPending)),
            Some(HostSignal::Skipped) => ("degraded", Some(Problem::ListenerSkipped)),
            Some(HostSignal::Failed) => ("degraded", Some(Problem::ListenerFailed)),
            Some(HostSignal::ConfigInvalid) => ("degraded", Some(Problem::HostConfigInvalid)),
            None => ("degraded", Some(Problem::ListenerPending)),
        }
    }

    /// Whether the engine's LAN door holds its socket right now — read off the engine's own
    /// signal, like the loopback listener's tri-state input.
    fn lan_listening(&self) -> bool {
        lan_serves_network(self.shell.engine().lan_signal())
    }

    /// The same-network half's own wire state, or `Null` when no LAN address is chosen (or host
    /// mode is off). A closed vocabulary the window mirrors: serving / blocked / pending /
    /// failed / invalid — the engine's LAN signal, told as it stands.
    fn lan_state_json(&self) -> serde_json::Value {
        if !self.armed() || self.lan.lock().expect("host lan").is_none() {
            return serde_json::Value::Null;
        }
        let engine = self.shell.engine();
        if !matches!(engine.state(), EngineState::Serving { .. }) {
            return serde_json::json!("pending");
        }
        serde_json::json!(match engine.lan_signal() {
            Some(LanSignal::Listening { .. }) => "serving",
            Some(LanSignal::Blocked { .. }) => "blocked",
            Some(LanSignal::Failed) => "failed",
            Some(LanSignal::ConfigInvalid) => "invalid",
            None => "pending",
        })
    }

    /// What `host_state` answers — and the one place its shape is composed.
    fn state_json(&self, autostart: Option<bool>) -> serde_json::Value {
        let (state, problem) = self.tri_state();
        serde_json::json!({
            "enabled": self.armed(),
            "port": *self.port.lock().expect("host port"),
            "origin": *self.origin.lock().expect("host origin"),
            "tailnet": self.tailnet(),
            "lan": *self.lan.lock().expect("host lan"),
            "lanState": self.lan_state_json(),
            "state": state,
            "problem": problem.map(Problem::as_str),
            /* THE SENTENCE, WHOLE. Everything else here is a word the window maps to copy; this
               one carries a reason the shell was given and the window has no vocabulary for, so
               it crosses finished and the pane renders it as it stands. */
            "notice": self.notice.lock().expect("host notice").clone(),
            "autostart": autostart,
        })
    }

    fn set_problem(&self, problem: Option<Problem>) {
        *self.problem.lock().expect("host problem") = problem;
    }

    fn set_notice(&self, notice: Option<String>) {
        *self.notice.lock().expect("host notice") = notice;
    }

    /// The answer to a REFUSED attempt: the runtime's real state — an already-armed install
    /// stays armed, a disarmed one stays off — with `problem` naming what THIS attempt hit.
    /// Fabricating a bare "off" here would have the refusal and the very next `host_state`
    /// disagreeing about `enabled`.
    fn refusal_json(&self, problem: Problem, autostart: Option<bool>) -> serde_json::Value {
        let mut out = self.state_json(autostart);
        out["problem"] = serde_json::Value::String(problem.as_str().to_string());
        out
    }

    /// Refresh the tray's state line from the tri-state. Called from the refresher thread and
    /// from arm/disarm; menu item setters proxy to the main thread themselves.
    fn refresh_tray_line(&self) {
        let (state, _) = self.tri_state();
        // "Degraded" with a live LAN door is the no-Tailscale install doing exactly what was
        // asked of it — say what serves, not only what does not.
        // Same-network access alone, by choice, says the same line.
        let state = if state == "serving" && !self.tailnet() { "degraded" } else { state };
        let lan_only = state == "degraded"
            && self.lan.lock().expect("host lan").is_some()
            && self.lan_listening();
        let text = crate::shell_language::words().tray_line(tray_line(state, lan_only));
        if let Some(handles) = self.tray.lock().expect("host tray").as_ref() {
            let _ = handles.state_line.set_text(text);
        }
    }
}

/// Build the runtime from the boot decision, hand it to the app, and stand the tray up when the
/// boot said armed. Called from `main.rs` after the shell has started the engine.
pub fn manage<R: tauri::Runtime>(
    app: &tauri::App<R>,
    shell: Arc<Shell>,
    boot: HostBoot,
    launch_undone: &config::Undone,
) -> Arc<HostRuntime<R>> {
    use tauri::Manager;
    let runtime = Arc::new(HostRuntime {
        shell,
        settings_path: app
            .path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(config::HOST_FILE_NAME)),
        armed: AtomicBool::new(boot.armed),
        generation: AtomicU64::new(0),
        published: AtomicBool::new(false),
        serve_ops: Mutex::new(()),
        port: Mutex::new(boot.port),
        account: Mutex::new(boot.spawn.as_ref().and_then(|s| s.origin.as_deref()).map(|origin| name_of(origin).to_string())),
        origin: Mutex::new(boot.spawn.as_ref().and_then(|s| s.origin.clone())),
        tailnet_port: Mutex::new(boot.tailnet_port),
        entry: Mutex::new(boot.tailnet_entry),
        entry_name: Mutex::new(boot.tailnet_name),
        left: Mutex::new(boot.tailnet_left),
        unread: AtomicU32::new(0),
        tailnet: AtomicBool::new(boot.tailnet),
        lan: Mutex::new(boot.lan.clone()),
        problem: Mutex::new(boot.problem),
        notice: Mutex::new(None),
        tray: Mutex::new(None),
    });
    app.manage(Arc::clone(&runtime));

    // A pairing the last run did not finish: start-at-login comes back with the host mode it
    // restored. The tray is the armed boot's own, stood up just below.
    complete_launch_undo_with(boot.armed, launch_undone, &|| enable_autostart(app.handle()), &|| {});
    if boot.armed {
        stand_up_tray(app.handle(), &runtime);
        // The launch publication, when the probe found an identity: wait for the engine's own
        // listener to hold the port, THEN `serve --bg` (normally a no-op — the registration is
        // persistent in the daemon — but it heals one lost to a reset). Off the startup path,
        // and generation-gated: a disarm clicked before this runs wins, and this publishes
        // nothing. A LAN-only spawn (origin None — the no-Tailscale path) publishes NOTHING:
        // there is no loopback listener to wait for and no tailnet to route, and the wait would
        // only end in `listener-skipped` overwriting the truthful tailnet problem.
        if let Some((origin, port)) = boot.spawn.and_then(|s| Some((s.origin?, s.port))) {
            let runtime = Arc::clone(&runtime);
            let generation = runtime.generation.load(Ordering::SeqCst);
            std::thread::spawn(move || {
                match runtime.publish_when_listening(&origin, port, generation) {
                    Ok(true) => {}
                    Ok(false) => return, // stood down while waiting; the stand-down spoke
                    Err(problem) => {
                        engine::log_line(format_args!(
                            "host mode: the launch publication did not happen ({})",
                            problem.as_str()
                        ));
                        runtime.not_published(problem, generation);
                    }
                }
                runtime.refresh_tray_line();
            });
        }
    }
    runtime
}

/// Build the tray — icon, state line, Open, Quit — and start the thread that keeps the state
/// line true. Idempotent: a tray already standing is left standing.
fn stand_up_tray<R: tauri::Runtime>(app: &tauri::AppHandle<R>, runtime: &Arc<HostRuntime<R>>) {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::TrayIconBuilder;

    let mut slot = runtime.tray.lock().expect("host tray");
    if slot.is_some() {
        return;
    }
    let w = crate::shell_language::words();
    let built: tauri::Result<TrayHandles<R>> = (|| {
        // Disabled: it is a statement, not an action. Its text follows the tri-state.
        let degraded = w.tray_line(crate::words::TrayLine::Degraded);
        let state_line = MenuItem::with_id(app, TRAY_STATE_ID, degraded, false, None::<&str>)?;
        let open = MenuItem::with_id(app, TRAY_OPEN_ID, w.tray_open, true, None::<&str>)?;
        let quit = MenuItem::with_id(app, TRAY_QUIT_ID, w.quit_app, true, None::<&str>)?;
        let separator = PredefinedMenuItem::separator(app)?;
        let menu = Menu::with_items(
            app,
            &[
                &state_line as &dyn tauri::menu::IsMenuItem<R>,
                &separator as &dyn tauri::menu::IsMenuItem<R>,
                &open as &dyn tauri::menu::IsMenuItem<R>,
                &quit as &dyn tauri::menu::IsMenuItem<R>,
            ],
        )?;
        let mut builder = TrayIconBuilder::with_id(TRAY_ID)
            .menu(&menu)
            .show_menu_on_left_click(true)
            .tooltip("ohmail")
            .on_menu_event(|app, event| match event.id().as_ref() {
                TRAY_OPEN_ID if crate::reopen::REOPEN.keep::<String>([]) => {}
                TRAY_OPEN_ID => show_main_window(app),
                // The tray's Quit is the app's quit: the window saves first, then the exit event
                // stops the engine, once an install still writing returns.
                TRAY_QUIT_ID => {
                    let leaving = app.clone();
                    crate::updater::leave_saving(app, move || crate::updater::quit(&leaving, 0));
                }
                _ => {}
            });
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        let icon = builder.build(app)?;
        Ok(TrayHandles { icon, state_line })
    })();
    match built {
        Ok(handles) => {
            *slot = Some(handles);
            drop(slot);
            runtime.refresh_tray_line();
            // The refresher: the line must go stale-proof without the window asking — the tray
            // is exactly the surface somebody looks at when the window is closed. It ends itself
            // when the tray comes down. Beyond re-reading the line it does two slower jobs:
            //
            //  · every minute it re-probes the tailnet, because "serving" claimed off an
            //    arm-time probe would otherwise outlive a daemon somebody stopped or signed
            //    out of — the recoverable tailnet states are set and cleared here, and states
            //    this probe cannot judge (a serve refusal, the engine's own listener) are
            //    left alone;
            //  · when the arming is not yet published (the engine's listener was slow, or a
            //    restart re-announced), it completes the publication under the same
            //    generation gate the arm and the launch use.
            let runtime = Arc::clone(runtime);
            std::thread::spawn(move || {
                const RECHECK_EVERY: u32 = 15; // × 4s ≈ every minute
                let mut tick: u32 = 0;
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if runtime.tray.lock().expect("host tray").is_none() {
                        return;
                    }
                    tick = tick.wrapping_add(1);
                    if runtime.armed() {
                        if !runtime.published.load(Ordering::SeqCst) {
                            let port = *runtime.port.lock().expect("host port");
                            // A LAN-only arming (no tailnet identity — the no-Tailscale path) has
                            // no publication to complete: this run's engine holds no loopback
                            // listener, and the route would proxy nothing.
                            let origin = runtime.origin.lock().expect("host origin").clone();
                            let blocked = runtime
                                .problem
                                .lock()
                                .expect("host problem")
                                .map(|p| p != Problem::ListenerPending)
                                .unwrap_or(false);
                            if let (Some(origin), Some(port), false) = (origin, port, blocked) {
                                let generation = runtime.generation.load(Ordering::SeqCst);
                                // One try, no wait: this tick only publishes when the signal
                                // is already there; failures become the typed problem, which
                                // also stops this from hammering a refusing CLI every 4s.
                                match runtime.publish_when_listening_with(
                                    &origin,
                                    port,
                                    generation,
                                    1,
                                    std::time::Duration::ZERO,
                                    &|| {
                                        ListenerPoll::Waiting(
                                            runtime.shell.engine().host_signal(),
                                        )
                                    },
                                    &|tailnet_port| runtime.listens(tailnet_port),
                                    &|args| run_tailscale(args),
                                ) {
                                    Ok(true) => runtime.set_problem(None),
                                    Ok(false) => {}
                                    Err(Problem::ListenerPending) => {}
                                    Err(problem) => runtime.not_published(problem, generation),
                                }
                            }
                        }
                        if tick % RECHECK_EVERY == 0 && (runtime.tailnet() || runtime.recorded().is_some()) {
                            runtime.look_again_with(
                                &|args| run_tailscale(args),
                                &|plan| respawn_rearmed(&runtime, Some(plan)),
                            );
                        }
                    }
                    runtime.refresh_tray_line();
                }
            });
        }
        Err(err) => {
            engine::log_line(format_args!(
                "host mode: the tray icon could not be built ({err}); host mode continues \
                 without it and the window remains the way in"
            ));
        }
    }
}

impl<R: tauri::Runtime> HostRuntime<R> {
    /// The refresher's look at Tailscale: close the door when somebody put a Funnel in front of it, or
    /// when the state could not be read [`UNREADABLE_LOOKS`] times; notice when the entry of this install
    /// is gone or replaced; and set and clear the states of Tailscale itself. The reason a door closed
    /// for is never cleared here ([`HostRuntime::close_public_door_with`]).
    fn look_again_with(&self, run: &dyn Fn(&[String]) -> CliResult, world: &dyn Fn(HostPlan)) {
        let seen = self.generation.load(Ordering::SeqCst);
        if let Some(why) = self.look_at_what_is_published(run) {
            return self.close_public_door_with(why, seen, world);
        }
        if !self.armed() || !self.tailnet() {
            return;
        }
        let current = *self.problem.lock().expect("host problem");
        let judged = |problem: Problem| {
            matches!(problem, Problem::NoCli | Problem::NotRunning | Problem::NotLoggedIn | Problem::NoDnsName)
        };
        if !current.is_none_or(judged) {
            return;
        }
        let now = probe_with(run).err();
        if now != current {
            self.set_problem(now);
        }
    }

    /// The part of a look that reads Tailscale's state, and why the loopback door has to close, if it
    /// has to. Under the lock of every publication, so an entry just being made is never taken for gone.
    fn look_at_what_is_published(&self, run: &dyn Fn(&[String]) -> CliResult) -> Option<Problem> {
        let _serialized = self.serve_ops.lock().expect("serve ops");
        let port = (*self.port.lock().expect("host port"))?;
        // An origin is what the loopback door opens with.
        let open = self.armed() && self.origin.lock().expect("host origin").is_some();
        let recorded = self.recorded();
        if !open && recorded.is_none() {
            return None;
        }
        let answer = serve_answer_with(run);
        // Looked for in anything that parses: a part this version does not know hides no Funnel.
        if open && answer.as_ref().is_ok_and(|state| on_the_internet(state, port)) {
            return Some(Problem::ServePublic);
        }
        let Some(state) = answer.ok().filter(is_known) else {
            // A Tailscale that says it is stopped or signed out publishes nothing, and the window says so.
            let quiet = matches!(probe_with(run), Err(Problem::NotRunning | Problem::NotLoggedIn));
            let unread = if open && !quiet { self.unread.fetch_add(1, Ordering::SeqCst) + 1 } else { 0 };
            self.unread.store(unread, Ordering::SeqCst);
            return (unread >= UNREADABLE_LOOKS).then_some(Problem::ServeUnreadable);
        };
        self.unread.store(0, Ordering::SeqCst);
        // Each account of Tailscale has a state of its own. Another one says nothing about this entry,
        // so nothing is forgotten and nothing published until Tailscale is back or the person presses.
        let served = self.origin.lock().expect("host origin").clone().filter(|_| open);
        if let Some(origin) = served {
            let Ok(now) = probe_with(run) else { return None };
            if !now.dns_name.eq_ignore_ascii_case(name_of(&origin)) {
                self.published.store(false, Ordering::SeqCst);
                self.set_problem(Some(Problem::ServeMoved));
                return None;
            }
            let mut problem = self.problem.lock().expect("host problem");
            *problem = problem.filter(|problem| *problem != Problem::ServeMoved);
        }
        let at = recorded?;
        if entry_in(&state, run, at, port) == Ok(None) && gone_for_certain(run, self.entry_account().as_deref(), at, port) {
            engine::log_line(format_args!("host mode: the entry on the tailnet is not there any more"));
            self.clear_entry();
            if !self.armed() {
                // Off, and what was left behind is gone. The other account's door is another matter.
                let mut problem = self.problem.lock().expect("host problem");
                *problem = problem.filter(|problem| *problem == Problem::LocalDoorRequired);
            } else if open && self.published.swap(false, Ordering::SeqCst) {
                // A free port is published on again at the next tick; one somebody took is not.
                let taken = port_use(&state, "", at, port, None) == PortUse::Taken;
                self.set_problem(taken.then_some(Problem::ServePortTaken));
            }
        }
        None
    }

    /// Take the tray down. The refresher thread notices the empty slot and ends.
    fn take_down_tray(&self) {
        if let Some(handles) = self.tray.lock().expect("host tray").take() {
            // Dropping the handle removes the icon; `set_visible(false)` first so platforms that
            // defer the drop do not leave a ghost icon until the next event-loop turn.
            let _ = handles.icon.set_visible(false);
        }
    }
}

/// Bring the main window back from the tray. On macOS the dock icon returns first — an
/// Accessory-policy app cannot take focus.
pub fn show_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Hide the main window into the tray. On macOS the dock icon withdraws too — a hidden window
/// with a dock icon reads as a hung app, and the tray is the way back.
pub fn hide_main_window<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
}

// ── The commands the window may call ─────────────────────────────────────────────────────────

/// What the window's autostart toggle reads. `None` when the platform's manager errored —
/// distinct from off, because "unknown" must not render as an unchecked box somebody re-checks.
fn autostart_enabled<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<bool> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().ok()
}

/// Host mode as the window renders it: setting, port, origin, tri-state, typed problem, and the
/// start-at-login registration.
#[tauri::command(async)]
pub fn host_state<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: tauri::State<'_, Arc<HostRuntime<R>>>,
) -> serde_json::Value {
    // While it runs, the refresher looks. Off, the window asks only when somebody opens the pane or
    // presses, and an entry removed by hand since is not to be named again.
    if !host.armed() && host.recorded().is_some() {
        host.look_again_with(&|args| run_tailscale(args), &|_| {});
    }
    host.state_json(autostart_enabled(&app))
}

/// The tailnet as it stands: `{state, dnsName, version}` on a running tailnet, or a typed
/// guided state naming what to fix. Never a stderr dump.
#[tauri::command(async)]
pub fn tailscale_status() -> serde_json::Value {
    match probe_with(&|args| run_tailscale(args)) {
        Ok(identity) => serde_json::json!({
            "state": "running",
            "dnsName": identity.dns_name,
            "version": identity.version,
        }),
        Err(problem) => serde_json::json!({ "state": problem.as_str() }),
    }
}

/// Arm host mode: probe, persist, register start-at-login, respawn the engine with its host
/// door, and — LAST, and only once the engine's own listener holds the loopback port — publish
/// the tailnet route.
///
/// The order is the security property, not a preference. `tailscale serve` proxies onto
/// `127.0.0.1:<port>` for whatever is listening there, so a route installed before the engine
/// binds would expose some unrelated loopback service to every tailnet device — and keep
/// exposing it if the engine's bind then failed. So: a refusal BEFORE anything persists (a
/// failed probe, the wrong door) changes nothing and answers with the current state plus this
/// attempt's problem; a failure AFTER the respawn leaves an armed, DEGRADED, UNPUBLISHED
/// install — safe in the only direction that matters, because no route exists until the port
/// is provably the engine's.
///
/// `autostart` is the enable ceremony's pre-checked line, passed explicitly so unchecking it is
/// part of the same arming rather than a race against it. `lan` is the ceremony's same-network
/// choice — one interface address the operator picked, or `None` for the Tailscale-only default
/// — and it is ALSO what makes the no-Tailscale path real: with a LAN address in hand, a failed
/// probe no longer refuses the arming — the engine spawns with the LAN door alone, nothing is
/// published (there is no tailnet identity to publish), and the probe's problem is reported
/// beside a serving same-network half. Without one, a failed probe refuses exactly as before.
/// `tailnet_port` is the port the person typed under Advanced, or `None` to let the shell pick.
/// `tailnet: false` is same-network access alone, by choice; it needs a LAN address, and this
/// install's own Tailscale entry is gone before the engine lets go of the port behind it.
/// `autostart: None` leaves start-at-login as it is.
#[tauri::command(async)]
pub fn tailscale_serve_arm<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: tauri::State<'_, Arc<HostRuntime<R>>>,
    port: u16,
    autostart: Option<bool>,
    lan: Option<String>,
    tailnet_port: Option<u16>,
    tailnet: Option<bool>,
) -> Result<serde_json::Value, String> {
    if let Some(why) = preview_arm_refusal(crate::variant::PREVIEW) {
        return Err(why.to_string());
    }
    if port == 0 || tailnet_port == Some(0) {
        // The frozen contract: 1–65535. Port 0 means "any free port", and the registration
        // this command creates points at ONE.
        return Err("host mode needs a fixed port between 1 and 65535".to_string());
    }
    if host.shell.config_mode() != Some(config::Mode::Local) {
        return Ok(host.refusal_json(Problem::LocalDoorRequired, autostart_enabled(&app)));
    }
    // The LAN choice, shaped only (non-empty after trim); the ENGINE rules on the value and a
    // garbage address degrades the LAN half over there with a logged reason.
    let lan = lan.map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    let tailnet = tailnet.unwrap_or(true);
    if !tailnet {
        if lan.is_none() {
            return Err("host mode needs Tailscale, a network address, or both".to_string());
        }
    }
    let settled =
        settle_tailnet_with(&host, &|args| run_tailscale(args), &|at| host.listens(at), port, tailnet_port, tailnet);
    let settled = match settled {
        Ok(settled) => settled,
        Err(problem) => return Ok(host.refusal_json(problem, autostart_enabled(&app))),
    };
    // The probed identity, or — WITH a LAN choice — the problem to report beside a LAN-only
    // arming. Without one, a probe refusal changes nothing, exactly as it always has.
    let (identity, tailnet_problem): (Option<TailnetIdentity>, Option<Problem>) =
        match settled {
            Ok(identity) => (identity, None),
            Err(problem) if lan.is_some() => (None, Some(problem)),
            Err(problem) => return Ok(host.refusal_json(problem, autostart_enabled(&app))),
        };

    // The setting first: the file and the runtime agree host mode is ON before any route can
    // exist, so a crash anywhere past this line leaves an armed, unpublished install — never a
    // route the settings deny.
    let path = host
        .settings_path
        .clone()
        .ok_or_else(|| "this computer named no place for the app to keep its settings".to_string())?;
    // `published: None` — the armed door binds this port itself, so there is nothing for a later
    // launch to HOLD.
    let last = *host.tailnet_port.lock().expect("host tailnet port");
    let tailnet_port = identity.as_ref().map(|i| tailnet_port_of(&i.origin)).or(last);
    let tailnet_entry = host.entry();
    config::write_host(
        &path,
        &config::HostSettings {
            enabled: true, port, lan: lan.clone(), published: None, tailnet_port, tailnet_entry, tailnet,
            tailnet_name: host.entry_name.lock().expect("host entry name").clone(),
            tailnet_left: host.left.lock().expect("host entries left").clone(),
        },
    )?;
    /* The setting is on disk, so a previous stand-down's "hosting may come back at the next
       start" is no longer about anything — it described a file this write has just replaced. */
    host.set_notice(None);

    if let Some(autostart) = autostart {
        use tauri_plugin_autostart::ManagerExt;
        let manager = app.autolaunch();
        let outcome = if autostart { manager.enable() } else { manager.disable() };
        if let Err(err) = outcome {
            engine::log_line(format_args!(
                "host mode: the start-at-login registration could not be updated ({err}); \
                 host mode is on regardless"
            ));
        }
    }

    // Until the engine has these doors nothing closes or opens another set of them: see
    // [`HostRuntime::close_public_door_with`].
    let serialized = host.serve_ops.lock().expect("serve ops");
    let generation = host.generation.fetch_add(1, Ordering::SeqCst) + 1;
    host.published.store(false, Ordering::SeqCst);
    host.armed.store(true, Ordering::SeqCst);
    host.tailnet.store(tailnet, Ordering::SeqCst);
    *host.port.lock().expect("host port") = Some(port);
    *host.tailnet_port.lock().expect("host tailnet port") = tailnet_port;
    host.choose(tailnet, identity.as_ref().map(|i| i.origin.as_str()));
    *host.origin.lock().expect("host origin") =
        identity.as_ref().map(|i| i.origin.clone());
    *host.lan.lock().expect("host lan") = lan.clone();
    host.set_problem(tailnet_problem);
    // The engine respawns with the host variables; the mirror and the stdio door pay one
    // ordinary restart for it, which is the same cost as choosing a door. The assets path is the
    // same resolution the launch detection performs — this bundle's packaged host-client, or
    // None on a build that carries none (the engine then serves API-only and says why).
    // Through `engine::resource_dir_of`, not `app.path().resource_dir()` directly: on Windows the
    // framework answers with an extended-length `\\?\` path, and this one ends up in the engine's
    // environment as the host client's assets root. One spelling with `ShellPaths`, so the two
    // independent resolutions of the same directory cannot disagree.
    let assets = packaged_host_client(engine::resource_dir_of(&app).as_deref());
    respawn_armed(&host, HostSpawn {
        port,
        origin: identity.as_ref().map(|i| i.origin.clone()),
        lan,
        assets,
        hold: host.may_lead_here(),
    });
    drop(serialized);
    stand_up_tray(&app, host.inner());

    // The publication, last, and ONLY with a tailnet identity in hand. This waits for the fresh
    // engine's `host_listening` — seconds, on the door the person is already using — so the
    // ceremony's answer states the finished truth. A LAN-only arming publishes nothing: no
    // loopback listener exists this run and no tailnet could route to it.
    if let Some(identity) = identity {
        match host.publish_when_listening(&identity.origin, port, generation) {
            Ok(true) => {
                host.set_problem(None);
                engine::log_line(format_args!(
                    "host mode armed: the engine's host door binds 127.0.0.1:{port} and the \
                     tailnet serves {}",
                    identity.origin
                ));
            }
            Ok(false) => { /* a stand-down won the race and already said so */ }
            Err(problem) => {
                engine::log_line(format_args!(
                    "host mode armed and NOT published ({}); no route exists until the engine \
                     holds the port",
                    problem.as_str()
                ));
                host.not_published(problem, generation);
            }
        }
    } else {
        engine::log_line(format_args!(
            "host mode armed without a tailnet identity ({}); same-network access only, on the \
             configured interface, port {port}",
            tailnet_problem.map(Problem::as_str).unwrap_or("turned off"),
        ));
    }
    host.refresh_tray_line();
    Ok(host.state_json(autostart_enabled(&app)))
}

/// Take this install's entry off the tailnet, or say why that is not settled. With none on record
/// nothing is asked. The record goes only with an entry confirmed gone: until then the loopback port
/// it leads to stays this install's to hold.
fn withdraw_entry<R: tauri::Runtime>(
    host: &HostRuntime<R>,
    run: &dyn Fn(&[String]) -> CliResult,
) -> Result<(), Problem> {
    // A publication still waiting for the engine must not put the entry back.
    host.generation.fetch_add(1, Ordering::SeqCst);
    let _serialized = host.serve_ops.lock().expect("serve ops");
    let port = *host.port.lock().expect("host port");
    if let (Some(tailnet_port), Some(port)) = (host.recorded(), port) {
        // On another account now: nothing seen or done there is about this entry. A stopped or signed-out
        // Tailscale keeps the entry and serves it again later, whatever it shows meanwhile: say which.
        let made = host.entry_account();
        if let Some(made) = &made {
            host.seen_on(made);
        }
        let now = probe_with(run)?;
        if made.as_deref().is_some_and(|made| !now.dns_name.eq_ignore_ascii_case(made)) {
            return Err(Problem::ServeEntryLeft);
        }
        let ours = host.entry() == TailnetEntry::Recorded;
        disarm_serve_with(run, tailnet_port, port, ours, made.as_deref())
            .map_err(|problem| probe_with(run).err().unwrap_or(problem))?;
        if !gone_for_certain(run, made.as_deref(), tailnet_port, port) {
            return Err(Problem::ServeEntryLeft);
        }
    }
    host.published.store(false, Ordering::SeqCst);
    host.clear_entry();
    Ok(())
}

/// Access over Tailscale goes off while same-network access stays: this install's entry goes first,
/// and one that cannot be removed keeps the switch on. The exceptions are a computer without a
/// Tailscale CLI and an entry that is not certain to be ohmail's, where the switch could otherwise
/// never be turned off: the entry stays on record and the engine holds the port it would lead to, so
/// the port has to stay the same, and the window says that it is still there.
fn leave_tailnet_with<R: tauri::Runtime>(
    host: &HostRuntime<R>,
    run: &dyn Fn(&[String]) -> CliResult,
    port: u16,
) -> Result<(), Problem> {
    match withdraw_entry(host, run) {
        Err(Problem::NoCli | Problem::ServeEntryLeft) if *host.port.lock().expect("host port") == Some(port) => {
            host.published.store(false, Ordering::SeqCst);
            Ok(())
        }
        outcome => outcome,
    }
}

/// THE TAILNET HALF OF AN ARMING, settled before anything is saved or restarted. An entry that would
/// lead to a loopback port this install lets go of, or stay beside a second one, is taken away here.
///
/// `Err` refuses the whole change, because that removal is not confirmed. Inside `Ok`, a tailnet
/// with nothing to serve as is a problem an arming with same-network access may carry.
fn settle_tailnet_with<R: tauri::Runtime>(
    host: &HostRuntime<R>,
    run: &dyn Fn(&[String]) -> CliResult,
    listens: &dyn Fn(u16) -> Result<bool, Problem>,
    port: u16,
    asked: Option<u16>,
    tailnet: bool,
) -> Result<Result<Option<TailnetIdentity>, Problem>, Problem> {
    // The port this install lets go of stays its own while an entry on any account may lead there.
    if *host.port.lock().expect("host port") != Some(port) {
        withdraw_entry(host, run)?;
        if host.may_lead_here() {
            return Err(Problem::ServeEntryLeft);
        }
    }
    if !tailnet {
        return leave_tailnet_with(host, run, port).map(|()| Ok(None));
    }
    // Who Tailscale is now, once: a later answer that names somebody else publishes nothing either.
    let now = match probe_with(run) {
        Ok(now) => now,
        Err(problem) => return Ok(Err(problem)),
    };
    // The account changed under a way in that is on. Only the switch itself, off and on again, or a start
    // goes on with the new one: a change of the other way in is no word about this one.
    let moved = host.chosen().is_some_and(|made| !made.eq_ignore_ascii_case(&now.dns_name));
    if moved && host.armed() && host.tailnet() {
        return Ok(Err(Problem::ServeMoved));
    }
    host.go_on_as(&now.dns_name)?;
    let last = *host.tailnet_port.lock().expect("host tailnet port");
    let identity = match publishable_identity_with(run, listens, port, asked, last, host.recorded().is_some()) {
        Ok(identity) if identity.dns_name.eq_ignore_ascii_case(&now.dns_name) => identity,
        Ok(_) => return Ok(Err(Problem::ServeMoved)),
        Err(problem) => return Ok(Err(problem)),
    };
    if host.recorded().is_some_and(|at| at != tailnet_port_of(&identity.origin)) {
        withdraw_entry(host, run)?;
    }
    Ok(Ok(Some(identity)))
}

/// THE SENTENCE A FAILED RECORD LEAVES ON SCREEN.
///
/// Every other thing this module reports is a word from a closed vocabulary the window maps to
/// its own copy. This one carries a reason the operating system gave the shell — a full disk, a
/// permission — which no vocabulary can hold, so it crosses finished and is rendered as it
/// stands. It says all three true things in order: hosting is off NOW (the listener is gone
/// before this is ever composed), the setting did not save and why, and what that costs at the
/// next start.
fn setting_not_saved(reason: &str) -> String {
    format!(
        "Hosting is off now. The setting could not be saved ({reason}), so hosting may come back \
         at the next start until it is."
    )
}

/// Everything a disarm does, and the two things that must be true whatever fails.
///
/// ── A STAND-DOWN IS COMPLETE, AND IT FAILS TOWARDS OFF ──────────────────────────────────────
///
/// A failed `host.json` write used to RETURN, before the caller reached the engine restart. The
/// running engine went on serving paired devices over the LAN while the window read the runtime
/// and reported hosting off. A person turned it off, was told it was off, and their mailbox was
/// still being served on their network. The defect was the early return, not the order: nothing
/// reconciled a failure between the record and the act.
///
/// So NOTHING here returns early. The record is written first and the world goes away in every
/// case: `world_off` clears the next spawn's host settings and replaces the engine, and `replan`
/// stops the old one before it spawns the new one, so when it returns this install holds no
/// listener. A write that failed is not swallowed either — it is [`setting_not_saved`], carried
/// in `host_state` and rendered by the pane.
///
/// THE RECORD IS FIRST BY FAILURE DIRECTION. Both orders leave a gap; only this one leaves the
/// gap on the safe side. Between the write and the replan the file says off while the listener is
/// still up — and a crash there kills the listener with the shell, so the file and the world
/// agree at the next start. The reverse gap spans the replan's whole blocking window, and a crash
/// inside it leaves a file that still says enabled: the LAN listener comes back at the next start
/// with no sentence anywhere.
///
/// AND THE REPORTED STATE FOLLOWS THE LISTENER, NOT THE FILE. The pane polls `host_state`, which
/// answers off on the armed flag, so the flag is flipped AFTER `world_off` returns — in between
/// the window is told this install is not serving yet, which is true, rather than that hosting is
/// off, which would be the same false state on a two-second scale.
///
/// The steps the APP owns (start-at-login, macOS's dock icon) and the world step are injected so
/// the order itself can be measured; `stand_down` below supplies the real ones. Proceeds even
/// when the CLI refuses or is gone — the setting is the user's to turn off on a machine
/// Tailscale has already left — and returns the withdraw refusal, typed, for the caller.
fn stand_down_with<R: tauri::Runtime>(
    host: &Arc<HostRuntime<R>>,
    run: &dyn Fn(&[String]) -> CliResult,
    app_side: &dyn Fn(),
    world_off: &dyn Fn(Option<u16>),
) -> Option<Problem> {
    // WHICH PORT THIS INSTALL WAS PUBLISHING. `None` on a stand-down of something that never
    // armed (nothing was published, so nothing is held); otherwise the runtime's own port, which
    // a stand-down deliberately does not clear — the pane offers it back at the next arming.
    let published = *host.port.lock().expect("host port");
    let tailnet_port = *host.tailnet_port.lock().expect("host tailnet port");
    // Nothing on record is nothing to ask. An entry that is not confirmed gone stays on record.
    let withdraw = withdraw_entry(host, run);
    if let Err(problem) = &withdraw {
        engine::log_line(format_args!(
            "host mode: withdrawing the tailnet registration failed ({}); host mode turns off \
             locally regardless",
            problem.as_str()
        ));
    }
    host.published.store(false, Ordering::SeqCst);
    app_side();
    // A fresh stand-down is a fresh reading: whatever the last one could not save is not what
    // this one is about, and the write below says so again if it fails again.
    host.set_notice(None);

    // ── THE RECORD, FIRST — so that anything which kills the app from here on leaves a file
    //    that does not host. A failure is carried, never returned. ────────────────────────────
    if let Some(path) = host.settings_path.as_deref() {
        let port = published.unwrap_or(1);
        // The ports and the LAN choice survive a disarm so re-arming offers the same ones back.
        let lan = host.lan.lock().expect("host lan").clone();
        if let Err(reason) = config::write_host(
            path,
            &config::HostSettings {
                enabled: false, port, lan, published, tailnet_port,
                tailnet_entry: host.entry(), tailnet: host.tailnet(),
                tailnet_name: host.entry_name.lock().expect("host entry name").clone(),
                tailnet_left: host.left.lock().expect("host entries left").clone(),
            },
        ) {
            engine::log_line(format_args!(
                "host mode is being turned off and the setting could not be written ({reason}); \
                 the listener goes anyway and the next launch reads a file that still says \
                 enabled"
            ));
            host.set_notice(Some(setting_not_saved(&reason)));
        }
    }

    /* ── THE WORLD, IN EVERY CASE. Past this line this install serves nothing — and it holds the
       port it published, because releasing it would leave any route that outlived its withdrawal
       pointing at whatever binds that port next. The port is an ARGUMENT rather than something
       the step reads for itself, so the order and the value are both measurable. ────────────── */
    world_off(published);

    /* AND ONLY THEN THE FLAG. `host_state` is polled by the pane while all this runs, and it
       reports off on this flag: flipped before the listener went, it would answer "hosting is
       off" about an install still serving — the same false state on a two-second scale that the
       failed write used to leave for ever. */
    host.armed.store(false, Ordering::SeqCst);
    *host.origin.lock().expect("host origin") = None;
    host.set_problem(withdraw.as_ref().err().copied());
    host.take_down_tray();
    withdraw.err()
}

/// The two things a stand-down asks of the APP rather than of host mode: the start-at-login
/// registration goes (always-on is what it existed for), and on macOS the dock icon comes back
/// — an Accessory policy outliving the tray would strand the app with no way to show a window.
fn app_side_of_stand_down<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    {
        use tauri_plugin_autostart::ManagerExt;
        if let Err(err) = app.autolaunch().disable() {
            engine::log_line(format_args!(
                "host mode: the start-at-login registration could not be removed ({err})"
            ));
        }
    }
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
}

/// THE FOUR WAYS HOST MODE REPLACES THE ENGINE, each with its own leaving reason. Arming, disarming
/// and the re-arm after a refused pairing bring the same local door back from the same data
/// directory, so they are restarts and the organizer claim is kept. A stand-down because the SHELL
/// is moving (a door switch away, a sign-out) is a quit: nothing local organizes next.
pub(crate) fn respawn_armed<R: tauri::Runtime>(host: &HostRuntime<R>, spawn: HostSpawn) {
    host.shell.set_host_plan(Some(HostPlan::Armed(spawn)));
    host.shell.replan(Leaving::Restart);
}

/// The stood-down port, held on every door while an entry may still lead to it.
fn holding<R: tauri::Runtime>(host: &HostRuntime<R>, port: u16) -> HostPlan {
    if host.may_lead_here() { HostPlan::Guarded(port) } else { HostPlan::Held(port) }
}

pub(crate) fn respawn_disarmed<R: tauri::Runtime>(host: &HostRuntime<R>, held: Option<u16>) {
    host.shell.set_host_plan(held.map(|port| holding(host, port)));
    host.shell.replan(Leaving::Restart);
}

pub(crate) fn respawn_rearmed<R: tauri::Runtime>(host: &HostRuntime<R>, plan: Option<HostPlan>) {
    host.shell.set_host_plan(plan);
    host.shell.replan(Leaving::Restart);
}

pub(crate) fn respawn_for_shell_transition<R: tauri::Runtime>(host: &HostRuntime<R>, held: Option<u16>) {
    host.shell.set_host_plan(held.map(|port| holding(host, port)));
    host.shell.replan(Leaving::Quit);
}

/// The stand-down above with this app's own halves supplied: the tailnet CLI, the start-at-login
/// registration and the dock icon, and the world step — the engine replaced without its host
/// door, which is what takes the listener away.
fn stand_down<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    host: &Arc<HostRuntime<R>>,
) -> Option<Problem> {
    stand_down_with(
        host,
        &|args| run_tailscale(args),
        &|| app_side_of_stand_down(app),
        &|held| {
            /* THE DOOR, TAKEN AWAY — and the PORT, KEPT. The replacement engine is launched with
               the stand-down knob instead of the arming ones, so it binds that port and answers
               that this computer no longer serves mail there. `replan` stops the engine before it
               spawns the replacement, so when this returns the host door of this install is gone
               rather than scheduled to go. The same door comes back: a restart. */
            respawn_disarmed(host, held);
        },
    )
}

/// Stand host mode down because the SHELL is moving under it — a door switch away from the
/// local organizer, or a sign-out. Both take the engine's host listener away, and a tailnet
/// registration outliving the listener it pointed at would proxy whatever binds that loopback
/// port next. The transition is never blocked by a settings write: the listener goes either way
/// and an unsaved setting is the sentence [`setting_not_saved`] leaves in `host_state`.
pub fn stand_down_on_shell_transition<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    host: &Arc<HostRuntime<R>>,
    why: &str,
) {
    stand_down_on_shell_transition_with(
        host,
        &|args| run_tailscale(args),
        &|| app_side_of_stand_down(app),
        /* The door-switch caller replaces the engine again a moment later with the new door's plan;
           one extra restart is what the invariant costs on that path. A QUIT: the shell is moving
           away from this door, so the claim goes back now. */
        &|held| respawn_for_shell_transition(host, held),
        why,
    );
}

/// The transition stand-down with its halves injected, so the ORDER on this path is measurable
/// too — it is the same body as a disarm's and it must not drift from it. Answers whether it
/// stood anything down: a disarmed install is left alone, which is what the caller relies on
/// when a door switch happens on a machine that never hosted.
fn stand_down_on_shell_transition_with<R: tauri::Runtime>(
    host: &Arc<HostRuntime<R>>,
    run: &dyn Fn(&[String]) -> CliResult,
    app_side: &dyn Fn(),
    world_off: &dyn Fn(Option<u16>),
    why: &str,
) -> bool {
    if !host.armed() {
        return false;
    }
    engine::log_line(format_args!("host mode stands down: {why}"));
    let _withdraw = stand_down_with(host, run, app_side, world_off);
    true
}

/// HOST MODE AS A PROVISIONAL SWITCH FINDS IT, for its record: `host.json` as it stands and the
/// start-at-login registration. Taken before the stand-down writes the file off; `None` when host
/// mode is not armed (the stand-down changes nothing then) or the file cannot be read.
pub fn snapshot_for_switch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    host: &Arc<HostRuntime<R>>,
) -> Option<config::HostSnapshot> {
    if !host.armed() {
        return None;
    }
    let file = host.settings_path.as_deref().and_then(config::read_host_file);
    if file.is_none() {
        engine::log_line(format_args!(
            "host mode is armed and its setting could not be read; a refused pairing cannot restore it"
        ));
    }
    file.map(|file| config::HostSnapshot { file, autostart: autostart_enabled(app) })
}

/// The launch's decision for a setting that is put back while the app runs. A start goes on with the account Tailscale
/// is on by then; an undo brings back what was: on `chosen`, or on the account the setting names where the runtime no
/// longer knows. On another one, with none to be read, or with no account known at all, host mode comes back on the same
/// network alone, holds its port and says so. Tailscale may change between two answers, so the whole decision hears
/// nobody but that account.
fn boot_after_restore_with(
    run: &dyn Fn(&[String]) -> CliResult,
    chosen: Option<&str>,
    path: Option<&Path>,
    mode: Option<config::Mode>,
    assets: Option<PathBuf>,
) -> HostBoot {
    let stored = path.and_then(config::read_host);
    if !stored.as_ref().is_some_and(|stored| stored.enabled && stored.tailnet) {
        return HostBoot::from_file_with(run, path, mode, assets);
    }
    let made = chosen.map(str::to_string).or_else(|| stored.as_ref().and_then(|stored| stored.tailnet_name.clone()));
    let refused = match (&made, probe_with(run)) {
        (Some(made), Ok(now)) if now.dns_name.eq_ignore_ascii_case(made) => None,
        (_, Ok(_)) => Some(Problem::ServeMoved),
        (_, Err(problem)) => Some(problem),
    };
    if let Some(problem) = refused {
        return HostBoot::detect_with(stored, mode, &|| Err(problem), assets);
    }
    let made = made.unwrap_or_default();
    let only = |args: &[String]| match run(args) {
        CliResult::Ran { code: Some(0), stdout }
            if matches!(parse_status(&stdout), Probe::Running { dns_name, .. } if !dns_name.eq_ignore_ascii_case(&made)) =>
        {
            CliResult::TimedOut
        }
        answer => answer,
    };
    HostBoot::from_file_with(&only, path, mode, assets)
}

/// The runtime half of a refused pairing's restore: `host.json` is back on disk (the record's
/// disk half), so host mode is armed from it through the launch's own decision, and
/// start-at-login is registered again when the snapshot said it was. See [`rearm_with`].
pub fn rearm_after_restore<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    host: &Arc<HostRuntime<R>>,
    snapshot: &config::HostSnapshot,
) {
    let boot = boot_after_restore_with(
        &|args| run_tailscale(args),
        host.chosen().as_deref(),
        host.settings_path.as_deref(),
        host.shell.config_mode(),
        packaged_host_client(engine::resource_dir_of(app).as_deref()),
    );
    rearm_with(
        host,
        boot,
        &|| {
            after_restore_with(snapshot, &|| enable_autostart(app), &|| stand_up_tray(app, host), "after a refused pairing");
        },
        &|plan| respawn_rearmed(host, plan),
        &|origin, port, generation| host.publish_when_listening(origin, port, generation),
    );
}

/// THE APP HALF OF AN UNDONE PAIRING, whichever undo ran it — the window's restore or the launch
/// after a kill: start-at-login registered again when the snapshot says it was, then the tray.
/// `None` (the platform could not say) registers nothing and says so. Answers the enable's verdict.
pub(crate) fn after_restore_with(
    snapshot: &config::HostSnapshot,
    enable: &dyn Fn() -> Result<(), String>,
    tray: &dyn Fn(),
    occasion: &str,
) -> Option<bool> {
    let enabled = match snapshot.autostart {
        Some(true) => Some(match enable() {
            Ok(()) => {
                engine::log_line(format_args!("start-at-login registered again {occasion}"));
                true
            }
            Err(err) => {
                engine::log_line(format_args!("host mode: start-at-login could not be registered again ({err})"));
                false
            }
        }),
        Some(false) => None,
        None => {
            engine::log_line(format_args!(
                "start-at-login was not registered again {occasion}: whether it was on before the pairing is unknown"
            ));
            None
        }
    };
    tray();
    enabled
}

/// THE LAUNCH'S HALF, for a pairing the last run did not finish: `recover_door_switch` already put
/// `host.json` back and the boot armed from it, so what is left is the app half. Only on an armed
/// boot, as the live restore re-arms only from an arming setting.
pub(crate) fn complete_launch_undo_with(
    armed: bool,
    undone: &config::Undone,
    enable: &dyn Fn() -> Result<(), String>,
    tray: &dyn Fn(),
) -> Option<bool> {
    match (&undone.host, armed) {
        (Some(snapshot), true) => after_restore_with(snapshot, enable, tray, "after the launch undo"),
        _ => None,
    }
}

fn enable_autostart<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().enable().map_err(|err| err.to_string())
}

/// Arm the runtime from a launch-shaped decision, in the arming's order: flags and plan, then the
/// engine replaced WITH its host door, then the app's half, and the tailnet route LAST, only with
/// an identity and only once the engine holds the port. A decision that does not arm changes
/// nothing. Answers whether host mode is armed afterwards.
fn rearm_with<R: tauri::Runtime>(
    host: &Arc<HostRuntime<R>>,
    boot: HostBoot,
    app_side: &dyn Fn(),
    world_on: &dyn Fn(Option<HostPlan>),
    publish: &dyn Fn(&str, u16, u64) -> Result<bool, Problem>,
) -> bool {
    if !boot.armed {
        engine::log_line(format_args!("host mode stays off after the restore: the restored setting does not arm it"));
        return false;
    }
    let serialized = host.serve_ops.lock().expect("serve ops");
    let generation = host.generation.fetch_add(1, Ordering::SeqCst) + 1;
    host.published.store(false, Ordering::SeqCst);
    host.set_notice(None);
    *host.port.lock().expect("host port") = boot.port;
    *host.tailnet_port.lock().expect("host tailnet port") = boot.tailnet_port;
    *host.entry.lock().expect("host entry") = boot.tailnet_entry;
    *host.entry_name.lock().expect("host entry name") = boot.tailnet_name.clone();
    *host.left.lock().expect("host entries left") = boot.tailnet_left.clone();
    host.tailnet.store(boot.tailnet, Ordering::SeqCst);
    host.choose(boot.tailnet, boot.spawn.as_ref().and_then(|s| s.origin.as_deref()));
    *host.origin.lock().expect("host origin") = boot.spawn.as_ref().and_then(|s| s.origin.clone());
    *host.lan.lock().expect("host lan") = boot.lan.clone();
    host.set_problem(boot.problem);
    host.armed.store(true, Ordering::SeqCst);
    world_on(boot.plan());
    drop(serialized);
    app_side();
    if let Some((origin, port)) = boot.spawn.and_then(|s| Some((s.origin?, s.port))) {
        match publish(&origin, port, generation) {
            Ok(true) => {
                host.set_problem(None);
                engine::log_line(format_args!("host mode is back after a refused pairing, published"));
            }
            Ok(false) => { /* a stand-down won the race and already said so */ }
            Err(problem) => host.not_published(problem, generation),
        }
    }
    host.refresh_tray_line();
    true
}

/// Disarm host mode. The stand-down takes the listener away itself and the answer is composed
/// after it, so nothing here can report hosting off while an engine of this install is serving.
#[tauri::command(async)]
pub fn tailscale_serve_disarm<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: tauri::State<'_, Arc<HostRuntime<R>>>,
) -> Result<serde_json::Value, String> {
    // `stand_down` already records the withdraw refusal, if any, as the runtime problem, and it
    // has already replaced the engine — the answer below describes a shell with no listener up.
    let _withdraw = stand_down(&app, host.inner());
    // A person turned it off: the next press chooses the account it is made on.
    host.choose(false, None);
    engine::log_line(format_args!("host mode disarmed; the engine restarts without its host door"));
    Ok(host.state_json(autostart_enabled(&app)))
}

/// Whether this install starts at login.
#[tauri::command(async)]
pub fn autostart_get<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|err| err.to_string())
}

/// Set the start-at-login registration — the enable ceremony's checkbox, honoured after the
/// ceremony too. Returns the state as the platform then reports it.
///
/// ENABLING requires host mode armed: start-at-login exists here only in service of the
/// always-on role, and a disarmed install registering itself to start with somebody's computer
/// would be new disarmed behaviour — the thing this feature must never add. Disabling is
/// unconditional, because turning a registration OFF is safe from any state.
#[tauri::command(async)]
pub fn autostart_set<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    host: tauri::State<'_, Arc<HostRuntime<R>>>,
    enabled: bool,
) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    if enabled && !host.armed() {
        return Err(
            "start-at-login belongs to host mode; turn host mode on to start ohmail at login"
                .to_string(),
        );
    }
    let manager = app.autolaunch();
    let outcome = if enabled { manager.enable() } else { manager.disable() };
    outcome.map_err(|err| err.to_string())?;
    manager.is_enabled().map_err(|err| err.to_string())
}

/// Open Tailscale's download page in the user's own browser — the guided way out of the
/// [`Problem::NoCli`] state. The address is [`TAILSCALE_DOWNLOAD_URL`], a constant: the window
/// names an intent, never a URL, which is the same rule every other opener in this shell keeps.
#[tauri::command(async)]
pub fn open_tailscale_download() -> Result<(), String> {
    engine::spawn_opener(TAILSCALE_DOWNLOAD_URL)
}
