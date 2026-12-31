//! HOST MODE, held to its contract.
//!
//! Three invariants carry this module, and each has a test written by WATCHING it fail:
//!
//!  · **serve, never funnel** — every `tailscale` invocation this shell can compose is checked
//!    for the word that would publish somebody's mail to the public internet. Shown red by
//!    editing `serve_arm_args` to spell `funnel`, then restored.
//!  · **other services keep their ports** — the stand-in daemon ([`Tailnet`]) replaces and removes
//!    as the real CLI does, so an entry that is not ohmail's is seen to survive.
//!  · **the spawn contract is three variables always, plus the assets path when the bundle
//!    packages a host client** — names, values, and the rule that a disarmed launch is
//!    BYTE-IDENTICAL to one from a build that predates host mode. Shown red by changing the
//!    armed value to "true" (the engine arms on "1" exactly), then restored.
//!  · **disarmed is today's lifecycle** — the decision table's disarmed column stops the engine
//!    on a destroyed window and touches nothing on a close request, which is the behaviour every
//!    install without the setting keeps. Shown red by making the disarmed Destroyed cell do
//!    nothing, then restored.

use super::*;
use std::cell::RefCell;
use std::collections::HashMap;

// ── The spawn contract ────────────────────────────────────────────────────────────────────────

fn env_map(pairs: &[(OsString, OsString)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
        .collect()
}

#[test]
fn the_armed_spawn_composes_exactly_three_variables_with_the_frozen_spellings() {
    // …when the bundle packages no host client. The assets pair is the ONE optional member of
    // the contract; the frozen three never move.
    let spawn =
        HostSpawn { port: 3311, origin: Some("https://mac.tail1234.ts.net".to_string()), lan: None, assets: None, hold: false };
    let pairs = env_for(&HostPlan::Armed(spawn.clone()));
    assert_eq!(pairs.len(), 3);
    let env = env_map(&pairs);
    // "1" EXACTLY — the engine arms on that string and nothing else, so "true" here would be a
    // host mode that silently never turns on. Watch it fail: change the value in `env_for`.
    assert_eq!(env.get("OHMAIL_HOST_MODE").map(String::as_str), Some("1"));
    assert_eq!(env.get("OHMAIL_HOST_PORT").map(String::as_str), Some("3311"));
    assert_eq!(
        env.get("OHMAIL_HOST_ORIGIN").map(String::as_str),
        Some("https://mac.tail1234.ts.net")
    );
    assert!(env.get("OHMAIL_HOST_ASSETS").is_none());
}

#[test]
fn a_packaged_host_client_adds_the_assets_variable_and_only_that() {
    let spawn = HostSpawn {
        port: 3311,
        origin: Some("https://mac.tail1234.ts.net".to_string()),
        lan: None,
        assets: Some(PathBuf::from("/bundle/resources/host-client")), hold: false,
    };
    let pairs = env_for(&HostPlan::Armed(spawn.clone()));
    assert_eq!(pairs.len(), 4);
    let env = env_map(&pairs);
    assert_eq!(
        env.get("OHMAIL_HOST_ASSETS").map(String::as_str),
        Some("/bundle/resources/host-client")
    );
    // The frozen three ride unchanged beside it.
    assert_eq!(env.get("OHMAIL_HOST_MODE").map(String::as_str), Some("1"));
    assert_eq!(env.get("OHMAIL_HOST_PORT").map(String::as_str), Some("3311"));
}

#[test]
fn the_packaged_host_client_is_found_by_its_index_and_absent_otherwise() {
    // A real directory, because the probe is a filesystem fact: resources with a host-client
    // holding index.html answer the dir; an empty host-client, or no resources, answer None —
    // the engine then serves API-only, which is the safe branch by construction.
    let resources = std::env::temp_dir().join(format!("ohmail-host-assets-{}", std::process::id()));
    let dir = resources.join("host-client");
    std::fs::create_dir_all(&dir).expect("mkdir");
    assert_eq!(packaged_host_client(Some(&resources)), None, "no index.html yet");
    std::fs::write(dir.join("index.html"), "<!doctype html>").expect("write");
    assert_eq!(packaged_host_client(Some(&resources)), Some(dir.clone()));
    assert_eq!(packaged_host_client(None), None);
    let _ = std::fs::remove_dir_all(&resources);
}

#[test]
fn the_origin_is_passed_through_verbatim_and_never_validated_here() {
    // The engine owns validation and degrades host mode over garbage with a logged reason; a
    // shell-side check would be a second copy of the engine's rules. So garbage crosses AS IS.
    let spawn = HostSpawn { port: 1, origin: Some("not a url at all".to_string()), lan: None, assets: None, hold: false };
    let env = env_map(&env_for(&HostPlan::Armed(spawn.clone())));
    assert_eq!(env.get("OHMAIL_HOST_ORIGIN").map(String::as_str), Some("not a url at all"));
}

fn a_launch() -> engine::Launch {
    engine::Launch {
        program: std::path::PathBuf::from("/usr/bin/node"),
        args: vec![OsString::from("/apps/engine.mjs")],
        env: vec![(OsString::from("OHMAIL_DATA_DIR"), OsString::from("/data"))],
        unset: Vec::new(),
    }
}

fn a_spawn() -> HostSpawn {
    HostSpawn { port: 3311, origin: Some("https://mac.tail1234.ts.net".to_string()), lan: None, assets: None, hold: false }
}

#[test]
fn a_disarmed_spawn_on_a_stored_door_CLEARS_the_inherited_host_environment() {
    // ── WHAT THIS REPLACED, AND WHY THE OLD CONTRACT WAS HALF THE RULE ────────────────────
    //
    // This asserted byte-IDENTITY for every door, on the premise that "disarmed is today's
    // launch". `Launch.env` overlays the desktop's OWN inherited environment, so a disarmed
    // plan that adds nothing and clears nothing hands the engine whatever the shell was
    // launched with: an install started from an environment carrying OHMAIL_HOST_MODE=1 and
    // OHMAIL_LAN_BIND=<addr> kept BOTH across a disarm — `stand_down` stops arming the spawn
    // and respawns — so the engine bound the network door the pane had just turned off and
    // reported off. The armed test below already named exactly this failure for the variables
    // an ARMED spawn omits; the disarmed side of the same `if` was the other half of it.
    //
    // The new consumer: a disarm (and a door switch) must leave an engine that cannot serve.
    for mode in [config::Mode::Local, config::Mode::Cloud] {
        let extended = extend_plan(Plan::Spawn(a_launch()), Some(mode), None);
        let Plan::Spawn(launch) = extended else { panic!("the plan stopped spawning") };
        for var in HOST_ENV_VARS {
            assert!(
                launch.unset.iter().any(|k| k == var),
                "{var} must be cleared from a disarmed spawn on the {mode:?} door"
            );
        }
        // CLEARED, AND NOTHING ADDED — the positive control on the ordinary case. A disarmed
        // plan that grew a host pair would be an arming by another name.
        assert_eq!(launch.env, a_launch().env, "a disarmed spawn adds no host pair");
        assert_eq!(launch.program, a_launch().program);
        assert_eq!(launch.args, a_launch().args);
    }
}

#[test]
fn with_no_stored_door_the_plan_is_still_byte_identical() {
    // The development env fallback: on a checkout with no configured door the engine reads the
    // host variables directly, so clearing them here would take that path away. Arming cannot
    // reach this state — host mode refuses every door but LOCAL, so a disarm is always
    // Some(Local) and is covered above. Equality, so any drift fails here.
    let plan = Plan::Spawn(a_launch());
    assert_eq!(extend_plan(plan.clone(), None, None), plan);
    assert_eq!(extend_plan(plan.clone(), None, Some(&HostPlan::Armed(a_spawn()))), plan);
}

#[test]
fn an_armed_plan_grows_the_three_variables_on_the_local_door_only() {
    let spawn = a_spawn();
    let extended =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Local), Some(&HostPlan::Armed(spawn)));
    let Plan::Spawn(launch) = extended else { panic!("the plan stopped spawning") };
    assert_eq!(launch.env.len(), a_launch().env.len() + 3);
    let env = env_map(&launch.env);
    assert_eq!(env.get("OHMAIL_HOST_MODE").map(String::as_str), Some("1"));
    assert_eq!(env.get("OHMAIL_HOST_PORT").map(String::as_str), Some("3311"));
    // …and the launch it grew FROM is intact — program, args, the data directory.
    assert_eq!(launch.program, a_launch().program);
    assert_eq!(launch.args, a_launch().args);
}

#[test]
fn the_cloud_door_never_gets_a_host_door_even_armed() {
    // The cloud door mirrors a hosted account; an armed setting left over from the local door
    // must not follow the user through a door switch — and it DID follow, through the inherited
    // environment, which is why this now asserts cleared-and-nothing-added rather than
    // byte-identity. No host pair is composed for it under any spawn.
    let spawn = a_spawn();
    let extended =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Cloud), Some(&HostPlan::Armed(spawn)));
    let Plan::Spawn(launch) = extended else { panic!("the plan stopped spawning") };
    assert_eq!(launch.env, a_launch().env, "the cloud door composes no host pair");
    for var in HOST_ENV_VARS {
        assert!(launch.unset.iter().any(|k| k == var), "{var} must be cleared on the cloud door");
    }
}

#[test]
fn a_disarmed_local_plan_HOLDS_the_port_host_mode_published() {
    // ── A DOOR THAT STOPPED SAYS SO, RATHER THAN LEAVING A FREE PORT ────────────────────────
    //
    // The engine has held a stood-down port since `maybeHoldStoodDownPort` existed, and nothing
    // ever armed it: a disarm cleared every `OHMAIL_HOST_*` variable and added none, so the
    // loopback port went back to the kernel while a `tailscale serve` registration that outlived
    // its withdrawal still pointed at it — and whatever bound that port next inherited a
    // published route to somebody's tailnet.
    //
    // Watch it fail: drop the `HostPlan::Held` arm from `env_for`, or the `Held` composition
    // from the disarm's world step, and this reads no knob.
    let extended =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Local), Some(&HostPlan::Held(3311)));
    let Plan::Spawn(launch) = extended else { panic!("the plan stopped spawning") };
    let env = env_map(&launch.env);
    assert_eq!(env.get(HOST_STAND_DOWN_VAR).map(String::as_str), Some("3311"));
    // ONE pair, and never the arming flag: the engine refuses the knob beside `OHMAIL_HOST_MODE`
    // by name, because the armed door would bind that port itself.
    assert_eq!(launch.env.len(), a_launch().env.len() + 1);
    assert_eq!(env.get(HOST_MODE_VAR), None);
    assert_eq!(env.get(HOST_PORT_VAR), None);
    // …and the contract's variables are still CLEARED first, so an inherited knob for a port
    // this install never published cannot survive into the child.
    for var in HOST_ENV_VARS {
        assert!(launch.unset.iter().any(|k| k == var), "{var} must be cleared before the hold");
    }
}

#[test]
fn nothing_is_held_for_an_install_that_never_armed_or_for_the_cloud_door() {
    // THE POSITIVE CONTROL for the case above, both halves of it. A launch that composes no host
    // plan adds no knob — an install that never armed published no port, and holding one would
    // bind a port on nobody's behalf. And the CLOUD door composes none either, armed or held:
    // it mirrors a hosted account and has no host door of this install's to stand down from.
    let never_armed =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Local), None);
    let Plan::Spawn(launch) = never_armed else { panic!("the plan stopped spawning") };
    assert_eq!(launch.env, a_launch().env, "a never-armed install holds nothing");

    let cloud =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Cloud), Some(&HostPlan::Held(3311)));
    let Plan::Spawn(launch) = cloud else { panic!("the plan stopped spawning") };
    assert_eq!(launch.env, a_launch().env, "the cloud door holds no port of the local door's");
    assert!(launch.unset.iter().any(|k| k == HOST_STAND_DOWN_VAR));
}

/// The entry could not be taken away, and then the person moved to another account: its engine holds
/// the port the entry leads to, now and at every start, until the entry is confirmed gone.
#[test]
fn a_port_an_entry_may_still_lead_to_is_held_on_every_door() {
    let held_by = |plan: Option<HostPlan>, mode: config::Mode| {
        let Plan::Spawn(launch) = extend_plan(Plan::Spawn(a_launch()), Some(mode), plan.as_ref()) else { panic!("inert") };
        env_map(&launch.env).get(HOST_STAND_DOWN_VAR).cloned()
    };
    for mode in [config::Mode::Cloud, config::Mode::Local] {
        assert_eq!(held_by(Some(HostPlan::Guarded(3311)), mode).as_deref(), Some("3311"));
    }

    let (dir, path) = a_settings_dir("across-the-switch");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    on_record(&host, 443);
    // The switch as `engine_configure` runs it: the withdrawal fails, and the plan the next door's
    // engine is started with still names the port.
    let respawn = |held| {
        engine::plan_double::next(|| Plan::Inert(EngineState::Stopped));
        respawn_for_shell_transition(&host, held);
    };
    assert!(stand_down_on_shell_transition_with(&host, &|_| ran(1, ""), &|| {}, &respawn, "another account"));
    assert_eq!(held_by(host.shell.host_plan(), config::Mode::Cloud).as_deref(), Some("3311"));
    let boot = |tailnet_entry, enabled| {
        let setting = config::HostSettings { tailnet_entry, enabled, ..config::read_host(&path).expect("recorded") };
        HostBoot::detect_with(Some(setting), Some(config::Mode::Cloud), &probe_ok, None).plan()
    };
    for enabled in [false, true] {
        for entry in [TailnetEntry::Recorded, TailnetEntry::Unconfirmed] {
            assert_eq!(held_by(boot(entry, enabled), config::Mode::Cloud).as_deref(), Some("3311"), "{entry:?}");
        }
        assert_eq!(held_by(boot(TailnetEntry::Gone, enabled), config::Mode::Cloud), None, "confirmed gone");
    }

    // The control: with the entry removed the other door holds nothing.
    let host = Arc::new(armed_runtime());
    on_record(&host, 443);
    let tailnet = Tailnet::publishing(ours_on_443());
    let respawn = |held| {
        engine::plan_double::next(|| Plan::Inert(EngineState::Stopped));
        respawn_for_shell_transition(&host, held);
    };
    stand_down_on_shell_transition_with(&host, &|args| tailnet.run(args), &|| {}, &respawn, "another account");
    assert_eq!(held_by(host.shell.host_plan(), config::Mode::Cloud), None);
    unseal_and_remove(&dir);
}

#[test]
fn the_setting_carries_the_published_port_across_a_quit_and_an_arming_clears_it() {
    // The hold has to survive the app closing — a route outlives a process — so the port lives
    // in `host.json` beside the one re-arming offers back, and `HostBoot` reads it on the
    // DISARMED branch, which is the only branch it can be true on.
    let stood_down =
        config::HostSettings { enabled: false, port: 3311, lan: None, published: Some(3311), tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(stood_down), Some(config::Mode::Local), &probe_ok, None);
    assert!(!boot.armed, "a stood-down install is not armed");
    assert_eq!(boot.held, Some(3311));
    assert_eq!(boot.plan(), Some(HostPlan::Held(3311)));

    // An install that never armed has no file at all, and one whose file predates this field
    // reads `published: None` — both hold nothing.
    assert_eq!(HostBoot::detect_with(None, Some(config::Mode::Local), &probe_ok, None).plan(), None);
    let legacy = config::HostSettings { enabled: false, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    assert_eq!(
        HostBoot::detect_with(Some(legacy), Some(config::Mode::Local), &probe_ok, None).plan(),
        None
    );

    // ARMED wins, always: a door that is serving is never also a door that has stopped.
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: Some(3311), tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &probe_ok, None);
    assert_eq!(boot.held, None);
    assert!(matches!(boot.plan(), Some(HostPlan::Armed(_))));
}

#[test]
fn an_inert_plan_stays_inert() {
    let inert = Plan::Inert(EngineState::Stopped);
    assert_eq!(
        extend_plan(inert.clone(), Some(config::Mode::Local), Some(&HostPlan::Armed(a_spawn()))),
        inert
    );
}

// ── The invocations: serve, never funnel ─────────────────────────────────────────────────────

#[test]
fn the_arm_invocation_is_serve_bg_https_onto_the_loopback_literal() {
    // EXACT equality — the invocation is the security boundary, so it is pinned character for
    // character rather than by properties alone.
    assert_eq!(
        serve_arm_args(8443, 3311),
        [
            "serve".to_string(),
            "--bg".to_string(),
            "--https=8443".to_string(),
            "http://127.0.0.1:3311".to_string(),
        ]
    );
}

#[test]
fn the_disarm_invocation_is_the_clis_documented_off_switch() {
    // The path is named: without it the CLI removes every handler on the port.
    assert_eq!(
        serve_disarm_args(8443),
        ["serve".to_string(), "--https=8443".to_string(), "--set-path=/".to_string(), "off".to_string()]
    );
    assert_eq!(status_args(), ["status", "--json"]);
    assert_eq!(serve_status_args(), ["serve", "status", "--json"]);
}

#[test]
fn no_invocation_this_shell_can_compose_says_funnel() {
    // `tailscale funnel` publishes to the PUBLIC INTERNET — one word away from falsifying
    // "reachable only by your own devices". Every composable invocation is swept, and the sweep
    // was watched failing: spell `serve_arm_args`'s first element "funnel" and the assertion
    // names it.
    for port in [1u16, 443, 3311, 65535] {
        let all: Vec<String> = serve_arm_args(port, port)
            .into_iter()
            .chain(serve_disarm_args(port))
            .chain(status_args().iter().map(|s| s.to_string()))
            .chain(serve_status_args().iter().map(|s| s.to_string()))
            .collect();
        for word in &all {
            assert!(!word.contains("funnel"), "an invocation contains {word:?}");
        }
        assert!(all.iter().any(|w| w == "serve" || w == "status"));
    }
}

#[test]
fn the_published_target_is_loopback_and_carries_the_exact_port() {
    // The bind census, at the spawn config: what Tailscale proxies TO is the loopback literal
    // and nothing else — never 0.0.0.0, never a tailnet interface, never a hostname a resolver
    // could move.
    for port in [1u16, 8080, 65535] {
        let target = serve_arm_args(443, port)[3].clone();
        assert_eq!(target, format!("http://127.0.0.1:{port}"));
    }
}

// ── Finding the CLI ──────────────────────────────────────────────────────────────────────────

fn no_env(_: &str) -> Option<String> {
    None
}

fn fs_with(paths: &'static [&'static str]) -> impl Fn(&Path) -> Found {
    move |p: &Path| {
        if paths.iter().any(|q| Path::new(q) == p) {
            Found::Runnable
        } else {
            Found::Nothing
        }
    }
}

#[test]
fn an_operators_override_wins_over_every_packaged_location() {
    let get = |name: &str| (name == TAILSCALE_PATH_VAR).then(|| "/opt/ts/tailscale".to_string());
    let look = fs_with(&["/opt/ts/tailscale"]);
    assert_eq!(find_tailscale(&get, &look), Some(PathBuf::from("/opt/ts/tailscale")));
}

#[test]
fn the_platforms_usual_locations_are_probed_before_path() {
    // The FIRST platform location wins over a PATH entry, because on macOS the app-store install
    // puts the CLI inside the app bundle and on no PATH at all — a PATH-first probe would call a
    // working install absent.
    let first = TAILSCALE_LOCATIONS[0];
    let get = |name: &str| (name == "PATH").then(|| "/somewhere/bin".to_string());
    let both = move |p: &Path| {
        if p == Path::new(first) || p == Path::new("/somewhere/bin").join(tailscale_file_name()) {
            Found::Runnable
        } else {
            Found::Nothing
        }
    };
    assert_eq!(find_tailscale(&get, &both), Some(PathBuf::from(first)));
}

#[test]
fn path_is_the_fallback_and_nothing_found_is_none() {
    let get = |name: &str| (name == "PATH").then(|| "/somewhere/bin".to_string());
    let on_path = fs_with(&[]);
    assert_eq!(find_tailscale(&get, &on_path), None);
    let look = move |p: &Path| {
        if p == Path::new("/somewhere/bin").join(tailscale_file_name()) {
            Found::Runnable
        } else {
            Found::Nothing
        }
    };
    assert_eq!(
        find_tailscale(&get, &look),
        Some(Path::new("/somewhere/bin").join(tailscale_file_name()))
    );
    assert_eq!(find_tailscale(&no_env, &fs_with(&[])), None);
}

#[cfg(target_os = "macos")]
#[test]
fn the_first_macos_location_is_the_app_bundles_cli() {
    // The system-extension install registers NO path anywhere a shell looks; the CLI lives
    // inside the bundle. This being first is the difference between finding a normal install
    // and telling its owner to install what they already have.
    assert_eq!(TAILSCALE_LOCATIONS[0], "/Applications/Tailscale.app/Contents/MacOS/Tailscale");
}

// ── Reading the probe ────────────────────────────────────────────────────────────────────────

const STATUS_RUNNING: &str = r#"{
  "Version": "1.86.2-t1234",
  "BackendState": "Running",
  "Self": { "DNSName": "mac.tail1234.ts.net.", "Online": true }
}"#;

const STATUS_STOPPED: &str = r#"{ "Version": "1.86.2", "BackendState": "Stopped", "Self": { "DNSName": "" } }"#;

const STATUS_NEEDS_LOGIN: &str = r#"{ "Version": "1.86.2", "BackendState": "NeedsLogin" }"#;

const STATUS_NO_SELF: &str = r#"{ "Version": "1.86.2", "BackendState": "Running" }"#;

#[test]
fn a_running_tailnet_yields_its_magicdns_name_without_the_trailing_dot() {
    assert_eq!(
        parse_status(STATUS_RUNNING),
        Probe::Running { dns_name: "mac.tail1234.ts.net".to_string(), version: "1.86.2-t1234".to_string() }
    );
    assert_eq!(origin_for("mac.tail1234.ts.net."), "https://mac.tail1234.ts.net");
}

#[test]
fn every_other_backend_state_maps_to_its_guided_answer() {
    assert_eq!(parse_status(STATUS_STOPPED), Probe::NotRunning);
    assert_eq!(parse_status(STATUS_NEEDS_LOGIN), Probe::NotLoggedIn);
    assert_eq!(
        parse_status(r#"{ "BackendState": "NeedsMachineAuth" }"#),
        Probe::NotLoggedIn
    );
    // Running with no Self (or an empty name) is its own state: there is nothing to serve AS.
    assert_eq!(parse_status(STATUS_NO_SELF), Probe::NoDnsName { version: "1.86.2".to_string() });
    // Unreadable answers guide toward "start Tailscale" rather than pretending to know more.
    assert_eq!(parse_status("not json"), Probe::NotRunning);
    assert_eq!(parse_status(r#"{ "BackendState": "SomethingNew" }"#), Probe::NotRunning);
}

// ── The guided-state mapping, through an injected runner ─────────────────────────────────────

/// A runner as a script: each call pops the next answer and records the arguments it got.
struct FakeCli {
    calls: RefCell<Vec<Vec<String>>>,
    answer: Box<dyn Fn(&[String]) -> CliResult>,
}

impl FakeCli {
    fn answering(answer: impl Fn(&[String]) -> CliResult + 'static) -> FakeCli {
        FakeCli { calls: RefCell::new(Vec::new()), answer: Box::new(answer) }
    }
    fn run(&self, args: &[String]) -> CliResult {
        self.calls.borrow_mut().push(args.to_vec());
        (self.answer)(args)
    }
}

fn ran(code: i32, stdout: &str) -> CliResult {
    CliResult::Ran { code: Some(code), stdout: stdout.to_string() }
}

const MAC: &str = "mac.tail1234.ts.net";
const MAC_ORIGIN: &str = "https://mac.tail1234.ts.net";

/// A Tailscale daemon as far as this module meets one: its published state, and the CLI's own rules
/// for changing it. `serve` REPLACES what the port has at `/` and drops a Funnel on that port;
/// `off` removes the named path, or every path of the port when none is named.
struct Tailnet {
    state: RefCell<serde_json::Value>,
    changes: RefCell<Vec<Vec<String>>>,
}

impl Tailnet {
    fn publishing(state: serde_json::Value) -> Tailnet {
        Tailnet { state: RefCell::new(state), changes: RefCell::new(Vec::new()) }
    }
    fn run(&self, args: &[String]) -> CliResult {
        let words: Vec<&str> = args.iter().map(String::as_str).collect();
        match words.as_slice() {
            ["status", "--json"] => return ran(0, STATUS_RUNNING),
            ["serve", "status", "--json"] => return ran(0, &self.state.borrow().to_string()),
            _ => self.changes.borrow_mut().push(args.to_vec()),
        }
        let mut state = self.state.borrow_mut();
        let port = |flag: &str| flag.trim_start_matches("--https=").to_string();
        match words.as_slice() {
            ["serve", "--bg", https, target] => {
                let (port, at) = (port(https), format!("{MAC}:{}", port(https)));
                state["TCP"][&port] = serde_json::json!({ "HTTPS": true });
                state["Web"][&at]["Handlers"]["/"] = serde_json::json!({ "Proxy": target });
                state.get_mut("AllowFunnel").and_then(|all| all.as_object_mut()).map(|all| all.remove(&at));
            }
            ["serve", https, rest @ .., "off"] => {
                let (port, at) = (port(https), format!("{MAC}:{}", port(https)));
                let handlers = state["Web"][&at]["Handlers"].as_object_mut().expect("handler does not exist");
                match rest {
                    [] => handlers.clear(),
                    [path] => { handlers.remove(path.trim_start_matches("--set-path=")).expect("handler does not exist"); }
                    other => panic!("not a command of the CLI: {other:?}"),
                }
                if handlers.is_empty() {
                    for (map, key) in [("Web", &at), ("TCP", &port), ("AllowFunnel", &at)] {
                        state.get_mut(map).and_then(|all| all.as_object_mut()).map(|all| all.remove(key));
                    }
                }
            }
            other => panic!("not a command of the CLI: {other:?}"),
        }
        ran(0, "")
    }
    fn identity(&self, asked: Option<u16>, last: Option<u16>, entry: bool) -> Result<TailnetIdentity, Problem> {
        publishable_identity_with(&|args| self.run(args), &nobody_listens, 3311, asked, last, entry)
    }
    /// One publication, as an install with `recorded` on record makes it.
    fn arm(&self, origin: &str, recorded: Option<u16>) -> Result<(), Problem> {
        arm_serve_with(&|args| self.run(args), origin, 3311, recorded, &|_| Ok(()), &|| {})
    }
    fn unchanged(&self) {
        assert!(self.changes.borrow().is_empty(), "nothing to change: {:?}", self.changes.borrow());
    }
}

fn nobody_listens(_: u16) -> Result<bool, Problem> {
    Ok(false)
}

/// An entry of this install is on record at `tailnet_port`.
fn on_record(host: &HostRuntime<tauri::Wry>, tailnet_port: u16) {
    *host.tailnet_port.lock().unwrap() = Some(tailnet_port);
    *host.entry.lock().unwrap() = TailnetEntry::Recorded;
}

/// The CLI with every change refused, and every read answered from `state`.
fn refusing_changes(state: serde_json::Value) -> impl Fn(&[String]) -> CliResult {
    move |args| match args[0].as_str() {
        "status" => ran(0, STATUS_RUNNING),
        _ if args.contains(&"status".to_string()) => ran(0, &state.to_string()),
        _ => ran(1, ""),
    }
}

/// A media server published on 443 to the public internet, as `tailscale funnel` leaves it.
fn a_media_server_on_443() -> serde_json::Value {
    serde_json::json!({
        "TCP": { "443": { "HTTPS": true } },
        "Web": { "mac.tail1234.ts.net:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:8096" } } } },
        "AllowFunnel": { "mac.tail1234.ts.net:443": true },
    })
}

/// What every version before the port could be chosen left behind: 443, onto the engine's port.
fn ours_on_443() -> serde_json::Value {
    serde_json::json!({
        "TCP": { "443": { "HTTPS": true } },
        "Web": { "mac.tail1234.ts.net:443": { "Handlers": { "/": { "Proxy": "http://127.0.0.1:3311" } } } },
    })
}

#[test]
fn a_missing_cli_is_no_cli_everywhere() {
    let cli = FakeCli::answering(|_| CliResult::Missing);
    assert_eq!(probe_with(&|args| cli.run(args)), Err(Problem::NoCli));
    assert_eq!(arm_serve_with(&|args| cli.run(args), MAC_ORIGIN, 3311, None, &|_| Ok(()), &|| {}), Err(Problem::NoCli));
    assert_eq!(disarm_serve_with(&|args| cli.run(args), 443, 3311, true, None), Err(Problem::NoCli));
}

#[test]
fn a_daemon_that_does_not_answer_is_not_running() {
    // The CLI's own words for this case are "failed to connect to local tailscaled", on stderr;
    // the log gets them at the run site, this mapping sees only the exit.
    let cli = FakeCli::answering(|_| ran(1, ""));
    assert_eq!(probe_with(&|args| cli.run(args)), Err(Problem::NotRunning));
}

// ── A CLI that never answers is stopped at the bound ──────────────────────────────────────────
//
// A wedged daemon that accepts the connection and never answers held the launch (the probe runs
// from `HostBoot::detect`) and every host-mode press. The stubs are real processes, because the
// defect was a real `wait` on one.

#[cfg(unix)]
fn stub_cli(name: &str, body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("ohmail-ts-stub-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("stub dir");
    let cli = dir.join("tailscale");
    std::fs::write(&cli, format!("#!/bin/sh\n{body}\n")).expect("stub");
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).expect("exec bit");
    cli
}

#[cfg(unix)]
#[test]
fn a_tailscale_cli_that_never_answers_is_stopped_at_the_bound() {
    let cli = stub_cli("silent", "exec sleep 600");
    // Run the stub THROUGH /bin/sh rather than exec'ing the freshly-written file: under a parallel
    // `cargo test` a sibling that forked mid-write briefly holds our write fd, so a direct execve
    // of the stub can fail ETXTBSY (os error 26), which the runner reports as Missing — a false
    // red for this bound. /bin/sh only READS the script, so there is no exec race; what is under
    // test — a process that never answers being stopped at the bound — is unchanged.
    let args = vec![cli.to_string_lossy().into_owned(), "status".to_string(), "--json".to_string()];
    let started = std::time::Instant::now();
    let got = run_cli_bounded(std::path::Path::new("/bin/sh"), &args, std::time::Duration::from_millis(300));
    assert!(matches!(got, CliResult::TimedOut), "a CLI that never answered was not stopped");
    assert!(started.elapsed() < std::time::Duration::from_secs(5), "the bound did not hold");
    let _ = std::fs::remove_dir_all(cli.parent().expect("stub dir"));
}

#[cfg(unix)]
#[test]
fn a_tailscale_cli_that_answers_is_read_whole() {
    // The ordinary case: the bound must not cut an answer that arrives in time. The stub runs
    // through /bin/sh (see the bound test above) so the freshly-written file is never exec'd and
    // the ETXTBSY race cannot occur; the answer read back is unchanged.
    let cli = stub_cli("answers", &format!("printf '%s' '{STATUS_RUNNING}'"));
    let args = vec![cli.to_string_lossy().into_owned(), "status".to_string()];
    let got = run_cli_bounded(std::path::Path::new("/bin/sh"), &args, std::time::Duration::from_secs(5));
    match got {
        CliResult::Ran { code: Some(0), stdout } => assert_eq!(stdout, STATUS_RUNNING),
        _ => panic!("an answering CLI was not read as its answer"),
    }
    let _ = std::fs::remove_dir_all(cli.parent().expect("stub dir"));
}

#[cfg(unix)]
#[test]
fn the_launch_probe_returns_when_the_cli_never_answers() {
    // Through the SHIPPED runner, the one `HostBoot::detect` passes: the stub is found by the
    // same variable an operator would set, and the probe must come back as a guided state.
    let cli = stub_cli("launch", "exec sleep 600");
    // The SHIPPED runner exec's this file directly, so it cannot go through /bin/sh like the two
    // tests above. Clear the ETXTBSY window the stub's write opened (a sibling that forked mid-
    // write holds our write fd until its own exec) by exec'ing the stub once here, retrying on
    // ETXTBSY (os error 26) up to 5 x 50 ms, then killing the warmup child. Once it exec's clean
    // no process holds the file open for writing, so the probe's own exec cannot see ETXTBSY.
    for attempt in 0..5 {
        match std::process::Command::new(&cli)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            Ok(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            Err(e) if e.raw_os_error() == Some(26) && attempt < 4 => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => panic!("the stub could not be exec'd to clear the ETXTBSY window: {e}"),
        }
    }
    std::env::set_var(TAILSCALE_PATH_VAR, &cli);
    let (done, answered) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = done.send(probe_with(&|args| run_tailscale(args)));
    });
    let got = answered.recv_timeout(TAILSCALE_BOUND + std::time::Duration::from_secs(10));
    std::env::remove_var(TAILSCALE_PATH_VAR);
    let _ = std::fs::remove_dir_all(cli.parent().expect("stub dir"));
    assert_eq!(got.expect("the launch probe never returned"), Err(Problem::NotRunning));
}

#[test]
fn the_probe_runs_status_json_and_yields_the_identity() {
    let cli = FakeCli::answering(|_| ran(0, STATUS_RUNNING));
    let identity = probe_with(&|args| cli.run(args)).expect("a running tailnet");
    assert_eq!(identity.origin, "https://mac.tail1234.ts.net");
    assert_eq!(identity.dns_name, "mac.tail1234.ts.net");
    assert_eq!(cli.calls.borrow().as_slice(), [vec!["status".to_string(), "--json".to_string()]]);
}

#[test]
fn signed_out_and_nameless_tailnets_are_their_own_guided_states() {
    let cli = FakeCli::answering(|_| ran(0, STATUS_NEEDS_LOGIN));
    assert_eq!(probe_with(&|args| cli.run(args)), Err(Problem::NotLoggedIn));
    let cli = FakeCli::answering(|_| ran(0, STATUS_NO_SELF));
    assert_eq!(probe_with(&|args| cli.run(args)), Err(Problem::NoDnsName));
}

#[test]
fn arming_runs_the_pinned_invocation_and_a_refusal_is_serve_refused() {
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    assert_eq!(tailnet.arm(MAC_ORIGIN, None), Ok(()));
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_arm_args(443, 3311).to_vec()]);
    assert_eq!(*tailnet.state.borrow(), ours_on_443());

    // "CLI present but serve refused" is a FIRST-CLASS state: the daemon answered and said no —
    // an operator policy, an unsupported version — and the guidance for it is different from
    // both "not installed" and "not running". The refusal's text goes to the log, never here.
    let cli = FakeCli::answering(refusing_changes(serde_json::json!({})));
    assert_eq!(arm_serve_with(&|args| cli.run(args), MAC_ORIGIN, 3311, None, &|_| Ok(()), &|| {}), Err(Problem::ServeRefused));
}

#[test]
fn port_zero_is_refused_before_anything_runs() {
    // The frozen contract says 1–65535: port 0 is "any free port", and a registration pointing
    // at a port the kernel picked is a registration pointing at nothing.
    let cli = FakeCli::answering(|_| ran(0, ""));
    assert_eq!(arm_serve_with(&|args| cli.run(args), MAC_ORIGIN, 0, None, &|_| Ok(()), &|| {}), Err(Problem::ServeRefused));
    assert!(cli.calls.borrow().is_empty(), "port 0 reached the CLI");
}

#[test]
fn disarming_runs_the_pinned_off_switch() {
    let tailnet = Tailnet::publishing(ours_on_443());
    assert_eq!(disarm_serve_with(&|args| tailnet.run(args), 443, 3311, true, None), Ok(()));
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_disarm_args(443).to_vec()]);
    assert_eq!(*tailnet.state.borrow(), serde_json::json!({ "TCP": {}, "Web": {} }));
}

// ── Other services on this computer keep their ports ─────────────────────────────────────────

/// THE REPORTED LOSS: turning host mode on, and every start after it, took 443 from a media server
/// and switched its Funnel off.
#[test]
fn a_service_on_443_is_left_alone_and_ohmail_publishes_beside_it() {
    let tailnet = Tailnet::publishing(a_media_server_on_443());
    let theirs = a_media_server_on_443();
    let mut last = None;
    for start in ["turned on", "started again", "and again"] {
        let identity = tailnet.identity(None, last, last.is_some()).expect("a free port beside it");
        assert_eq!(identity.origin, "https://mac.tail1234.ts.net:8443", "{start}");
        tailnet.arm(&identity.origin, last).expect("published");
        last = Some(8443);
    }
    // One command in three starts, and none of it on 443.
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_arm_args(8443, 3311).to_vec()]);
    let state = tailnet.state.borrow().clone();
    assert_eq!(state["TCP"]["443"], theirs["TCP"]["443"]);
    assert_eq!(state["Web"]["mac.tail1234.ts.net:443"], theirs["Web"]["mac.tail1234.ts.net:443"]);
    assert_eq!(state["AllowFunnel"], theirs["AllowFunnel"], "only their port is public, and still is");

    // Turned off, ohmail's entry goes and theirs is what it was.
    disarm_serve_with(&|args| tailnet.run(args), 8443, 3311, true, None).expect("withdrawn");
    assert_eq!(*tailnet.state.borrow(), theirs);
}

#[test]
fn an_older_versions_entry_on_443_stays_and_so_does_the_address() {
    // Paired devices and links name the address without a port. An older version's file says that it
    // was on, and no port: it always used 443.
    let (dir, path) = a_settings_dir("older-file");
    for file in [r#"{ "enabled": true, "port": 3311 }"#, r#"{ "enabled": false, "port": 3311, "published": 3311 }"#] {
        std::fs::write(&path, file).expect("write");
        let older = config::read_host(&path).expect("read");
        assert_eq!((older.tailnet_port, older.tailnet_entry), (Some(443), TailnetEntry::Unconfirmed), "{file}");
    }
    let tailnet = Tailnet::publishing(ours_on_443());
    let identity = tailnet.identity(None, Some(443), true).expect("our own entry");
    assert_eq!(identity.origin, MAC_ORIGIN);
    assert_eq!(tailnet.arm(&identity.origin, Some(443)), Ok(()));
    tailnet.unchanged();
    // A file that never says host mode was on is no evidence of anything.
    std::fs::write(&path, r#"{ "enabled": false, "port": 3311 }"#).expect("write");
    let never = config::read_host(&path).expect("read");
    assert_eq!((never.tailnet_port, never.tailnet_entry), (None, TailnetEntry::Gone));
    unseal_and_remove(&dir);
}

/// An older file says that host mode was on, and it said the same after its entry was removed. So a
/// matching entry is used as it is and never removed, and whatever would need it gone is refused.
#[test]
fn an_entry_an_older_file_only_suggests_is_used_and_never_removed() {
    let (dir, path) = a_settings_dir("unconfirmed");
    let suggested = |state: serde_json::Value| {
        std::fs::write(&path, r#"{ "enabled": true, "port": 3311 }"#).expect("write");
        let older = config::read_host(&path).expect("read");
        let host = Arc::new(armed_runtime_at(Some(path.clone())));
        *host.tailnet_port.lock().unwrap() = older.tailnet_port;
        *host.entry.lock().unwrap() = older.tailnet_entry;
        (host, Tailnet::publishing(state))
    };
    let (host, tailnet) = suggested(ours_on_443());
    let run = |args: &[String]| tailnet.run(args);
    assert_eq!(settle(&host, &run, 3311, None).unwrap().unwrap().unwrap().origin, MAC_ORIGIN);
    let publish = |host: &HostRuntime<tauri::Wry>, run: &dyn Fn(&[String]) -> CliResult| {
        let generation = host.generation.load(Ordering::SeqCst);
        host.publish_when_listening_with(MAC_ORIGIN, 3311, generation, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, run)
    };
    assert_eq!(publish(&host, &run), Ok(true));
    assert_eq!(settle(&host, &run, 4400, None), Err(Problem::ServeEntryLeft), "another loopback port");
    assert_eq!(settle(&host, &run, 3311, Some(8443)), Err(Problem::ServeEntryLeft), "another tailnet port");
    assert_eq!(leave_tailnet_with(&host, &run, 4400), Err(Problem::ServeEntryLeft));

    // Tailscale may go off beside the same network, with the port held and the entry named.
    assert_eq!(leave_tailnet_with(&host, &run, 3311), Ok(()));
    assert_eq!(host.recorded(), Some(443));
    // Turned off, it is said, remembered as no more than it is, and the port stays held.
    assert_eq!(stand_down_with(&host, &run, &|| {}, &|_| {}), Some(Problem::ServeEntryLeft));
    assert_eq!(holding(&host, 3311), HostPlan::Guarded(3311));
    assert_eq!(config::read_host(&path).map(|s| (s.enabled, s.tailnet_entry)), Some((false, TailnetEntry::Unconfirmed)));
    tailnet.unchanged();

    // Not there any more is an answer as well, and the next entry is one ohmail wrote down itself.
    let (host, tailnet) = suggested(serde_json::json!({}));
    let run = |args: &[String]| tailnet.run(args);
    assert_eq!(settle(&host, &run, 3311, None).unwrap().unwrap().unwrap().origin, MAC_ORIGIN);
    assert_eq!(publish(&host, &run), Ok(true));
    assert_eq!(host.entry(), TailnetEntry::Recorded);
    assert_eq!(withdraw_entry(&host, &run), Ok(()));
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_arm_args(443, 3311).to_vec(), serve_disarm_args(443).to_vec()]);
    unseal_and_remove(&dir);
}

/// What points at ohmail's port is ohmail's only where this install put it there: a person may have
/// published it by hand, before or after.
#[test]
fn an_entry_nobody_recorded_is_not_ohmails() {
    let tailnet = Tailnet::publishing(ours_on_443());
    assert_eq!(tailnet.identity(None, None, false).expect("beside it").origin, "https://mac.tail1234.ts.net:8443");
    assert_eq!(tailnet.identity(None, Some(443), false).expect("beside it").origin, "https://mac.tail1234.ts.net:8443");
    assert_eq!(tailnet.arm(MAC_ORIGIN, None), Err(Problem::ServePortTaken));
    let host = armed_runtime();
    assert_eq!(withdraw_entry(&host, &|args| tailnet.run(args)), Ok(()));
    tailnet.unchanged();
}

/// Recorded, and still only the exact entry: machine name, port and `/` to the engine together.
#[test]
fn a_recorded_entry_is_recognised_by_name_port_and_root_together() {
    let entry = |name: &str, handlers: serde_json::Value| serde_json::json!({
        "TCP": { "443": { "HTTPS": true } }, "Web": { format!("{name}:443"): { "Handlers": handlers } },
    });
    let own = serde_json::json!({ "Proxy": "http://127.0.0.1:3311" });
    let at = |state: &serde_json::Value| port_use(state, MAC, 443, 3311, Some(443));
    assert_eq!(at(&entry(MAC, serde_json::json!({ "/": own }))), PortUse::Ours);
    for (what, state) in [
        ("another machine name", entry("old-mac.tail1234.ts.net", serde_json::json!({ "/": own }))),
        ("a path of its own", entry(MAC, serde_json::json!({ "/mail": own }))),
        ("another loopback port", entry(MAC, serde_json::json!({ "/": { "Proxy": "http://127.0.0.1:8096" } }))),
    ] {
        assert_eq!(at(&state), PortUse::Taken, "{what}");
        let tailnet = Tailnet::publishing(state);
        assert_eq!(disarm_serve_with(&|args| tailnet.run(args), 443, 3311, true, None), Ok(()), "{what}");
        tailnet.unchanged();
    }
}

#[test]
fn a_port_taken_back_from_ohmail_is_not_taken_again() {
    // The person put their service back on 443 while this install still remembers 443 as its own.
    let tailnet = Tailnet::publishing(a_media_server_on_443());
    assert_eq!(tailnet.identity(None, Some(443), true).expect("another port").origin, "https://mac.tail1234.ts.net:8443");
    // Between the choice and the publication, the last look decides.
    assert_eq!(tailnet.arm(MAC_ORIGIN, Some(443)), Err(Problem::ServePortTaken));
    // And turning host mode off has nothing of ohmail's to remove there.
    assert_eq!(disarm_serve_with(&|args| tailnet.run(args), 443, 3311, true, None), Ok(()));
    assert!(tailnet.changes.borrow().is_empty(), "{:?}", tailnet.changes.borrow());
}

#[test]
fn a_port_the_person_typed_is_used_or_refused_and_never_swapped() {
    let tailnet = Tailnet::publishing(a_media_server_on_443());
    assert_eq!(tailnet.identity(Some(443), None, false), Err(Problem::ServePortTaken));
    assert_eq!(tailnet.identity(Some(7000), Some(8443), true).expect("free").origin, "https://mac.tail1234.ts.net:7000");
}

#[test]
fn everything_that_is_not_ohmails_own_entry_counts_as_taken() {
    let at = |state: serde_json::Value| port_use(&state, MAC, 443, 3311, None);
    let web = |handlers: serde_json::Value| serde_json::json!({
        "TCP": { "443": { "HTTPS": true } },
        "Web": { "mac.tail1234.ts.net:443": { "Handlers": handlers } },
    });
    let own = serde_json::json!({ "Proxy": "http://127.0.0.1:3311" });
    for (what, state) in [
        ("a raw TCP forward", serde_json::json!({ "TCP": { "443": { "TCPForward": "127.0.0.1:22" } } })),
        ("a serve running in a terminal", serde_json::json!({ "Foreground": { "session": a_media_server_on_443() } })),
        ("a Funnel with nothing behind it", serde_json::json!({ "AllowFunnel": { "mac.tail1234.ts.net:443": true } })),
        ("a folder", web(serde_json::json!({ "/": { "Path": "/srv/photos" } }))),
        ("only a path", web(serde_json::json!({ "/photos": { "Proxy": "http://127.0.0.1:2342" } }))),
        ("another loopback port", web(serde_json::json!({ "/": { "Proxy": "http://127.0.0.1:33110" } }))),
        ("ours beside a path that is public", {
            let mut both = web(serde_json::json!({ "/": own, "/photos": { "Proxy": "http://127.0.0.1:2342" } }));
            both["AllowFunnel"] = serde_json::json!({ "mac.tail1234.ts.net:443": true });
            both
        }),
    ] {
        assert_eq!(at(state), PortUse::Taken, "{what}");
    }
    // Another port's entries say nothing about this one.
    let elsewhere = serde_json::json!({ "TCP": { "8443": { "HTTPS": true } }, "Web": { "mac.tail1234.ts.net:8443": { "Handlers": {} } } });
    assert_eq!(at(elsewhere), PortUse::Free);
    assert_eq!(at(serde_json::Value::Null), PortUse::Free);
}

#[test]
fn a_path_the_person_added_beside_ohmail_survives_a_stand_down() {
    let mut state = ours_on_443();
    state["Web"]["mac.tail1234.ts.net:443"]["Handlers"]["/photos"] = serde_json::json!({ "Proxy": "http://127.0.0.1:2342" });
    let tailnet = Tailnet::publishing(state);
    assert_eq!(tailnet.identity(None, Some(443), true).expect("still ours").origin, MAC_ORIGIN);
    disarm_serve_with(&|args| tailnet.run(args), 443, 3311, true, None).expect("withdrawn");
    assert_eq!(
        tailnet.state.borrow()["Web"]["mac.tail1234.ts.net:443"]["Handlers"],
        serde_json::json!({ "/photos": { "Proxy": "http://127.0.0.1:2342" } })
    );
}

/// A Funnel that leads to ohmail's port, on whatever port, path or name: no origin means no loopback
/// listener, so nothing answers the internet, and the Funnel is the person's to turn off.
#[test]
fn ohmail_does_not_start_behind_a_funnel() {
    let funnel = |at: &str, tcp: serde_json::Value, handlers: serde_json::Value| serde_json::json!({
        "TCP": { "443": tcp }, "Web": { at: { "Handlers": handlers } }, "AllowFunnel": { at: true },
    });
    let https = serde_json::json!({ "HTTPS": true });
    let (here, media) = ("mac.tail1234.ts.net:443", serde_json::json!({ "Proxy": "http://127.0.0.1:8096" }));
    let to = |target: &str| serde_json::json!({ "Proxy": target });
    for (what, state) in [
        ("its own entry", funnel(here, https.clone(), serde_json::json!({ "/": to("http://127.0.0.1:3311") }))),
        ("a path beside another service", funnel(here, https.clone(), serde_json::json!({ "/": media, "/mail": to("http://localhost:3311/x") }))),
        ("a forward of raw connections", funnel(here, serde_json::json!({ "TCPForward": "127.0.0.1:3311" }), serde_json::Value::Null)),
        ("one running in a terminal", serde_json::json!({
            "Foreground": { "session": funnel(here, https.clone(), serde_json::json!({ "/": to("https+insecure://127.0.0.1:3311") })) },
        })),
    ] {
        let tailnet = Tailnet::publishing(state);
        assert_eq!(tailnet.identity(None, Some(443), true), Err(Problem::ServePublic), "{what}");
        assert_eq!(tailnet.identity(Some(8443), None, false), Err(Problem::ServePublic), "{what}, asked for another port");
        assert_eq!(tailnet.arm("https://mac.tail1234.ts.net:8443", None), Err(Problem::ServePublic), "{what}");
        tailnet.unchanged();
    }
    // Tailscale looks across the terminal sessions and the background state, and minds no letters.
    let mut split = ours_on_443();
    split["Foreground"] = serde_json::json!({ "session": { "AllowFunnel": { "MAC.tail1234.ts.net:443": true } } });
    assert!(on_the_internet(&split, 3311));
    // The control: a Funnel to somebody else's service is none of ohmail's business.
    assert!(!on_the_internet(&a_media_server_on_443(), 3311));
    assert!(!on_the_internet(&ours_on_443(), 3311), "the tailnet is not the internet");

    let on = |lan: Option<&str>| config::HostSettings {
        enabled: true, port: 3311, lan: lan.map(str::to_string), published: None,
        tailnet_port: Some(443), tailnet_entry: TailnetEntry::Recorded, tailnet: true, tailnet_name: None, tailnet_left: Vec::new()
    };
    let public = || Err(Problem::ServePublic);
    let boot = HostBoot::detect_with(Some(on(None)), Some(config::Mode::Local), &public, None);
    assert_eq!((boot.problem, boot.plan()), (Some(Problem::ServePublic), Some(HostPlan::Guarded(3311))));
    // Held as well where no entry is on record: the Funnel leads there all the same.
    let unrecorded = config::HostSettings { tailnet_entry: TailnetEntry::Gone, ..on(None) };
    let boot = HostBoot::detect_with(Some(unrecorded), Some(config::Mode::Local), &public, None);
    assert_eq!(boot.plan(), Some(HostPlan::Held(3311)));
    let boot = HostBoot::detect_with(Some(on(Some("192.168.1.23"))), Some(config::Mode::Local), &public, None);
    assert_eq!(boot.spawn.expect("the same network stays").origin, None);
}

fn ours_on_443_in_public() -> serde_json::Value {
    let mut state = ours_on_443();
    state["AllowFunnel"] = serde_json::json!({ "mac.tail1234.ts.net:443": true });
    state
}

/// Switched on while ohmail is serving: the door the Funnel leads to closes, the port and the same
/// network stay, and no later look opens it again, whatever that look can or cannot read.
#[test]
fn a_funnel_added_while_serving_closes_the_door_it_leads_to() {
    let lan = Some("192.168.1.23".to_string());
    for (network, plan) in [
        (None, HostPlan::Guarded(3311)),
        (lan.clone(), HostPlan::Armed(HostSpawn { port: 3311, origin: None, lan: lan.clone(), assets: None, hold: true })),
    ] {
        let host = armed_runtime();
        on_record(&host, 443);
        host.published.store(true, Ordering::SeqCst);
        *host.origin.lock().unwrap() = Some(MAC_ORIGIN.to_string());
        host.shell.set_host_plan(Some(HostPlan::Armed(HostSpawn {
            port: 3311, origin: Some(MAC_ORIGIN.to_string()), lan: network, assets: None, hold: false,
        })));
        let problem = || *host.problem.lock().unwrap();
        let worlds = RefCell::new(Vec::new());
        let look = |run: &dyn Fn(&[String]) -> CliResult| host.look_again_with(run, &|plan| worlds.borrow_mut().push(plan));
        let tailnet = Tailnet::publishing(ours_on_443());
        let tailscale = |args: &[String]| tailnet.run(args);
        let generation = host.generation.load(Ordering::SeqCst);

        look(&tailscale);
        look(&|args| if args[0] == "status" { ran(0, STATUS_RUNNING) } else { ran(0, "[]") });
        assert!(worlds.borrow().is_empty(), "closed without a Funnel in sight");
        // Whatever else is wrong with this arming, a Funnel in front of an open door is looked for.
        host.set_problem(Some(Problem::ServeRefused));
        *tailnet.state.borrow_mut() = ours_on_443_in_public();
        look(&tailscale);
        assert_eq!(worlds.borrow().as_slice(), [plan]);
        assert_eq!(host.state_json(None)["origin"], serde_json::Value::Null);
        assert_eq!((problem(), host.armed(), host.recorded()), (Some(Problem::ServePublic), true, Some(443)));

        // The same Funnel, a state nobody can read, no answer, and the Funnel gone: still closed, and
        // a publication from before is none any more.
        for run in [&tailscale as &dyn Fn(&[String]) -> CliResult, &|_| ran(0, "[]"), &|_| CliResult::Missing] {
            look(run);
        }
        *tailnet.state.borrow_mut() = ours_on_443();
        look(&tailscale);
        assert_eq!((worlds.borrow().len(), problem()), (1, Some(Problem::ServePublic)));
        let late = host.publish_when_listening_with(
            MAC_ORIGIN, 3311, generation, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &tailscale,
        );
        assert_eq!(late, Ok(false));
        tailnet.unchanged();

        // Turned on again, it needs a state that can be read and has no Funnel in it.
        assert_eq!(settle(&host, &|args| if args[0] == "status" { ran(0, STATUS_RUNNING) } else { ran(0, "[]") }, 3311, None), Ok(Err(Problem::ServeRefused)));
        assert_eq!(settle(&host, &tailscale, 3311, None).unwrap().unwrap().unwrap().origin, MAC_ORIGIN);
    }
}

/// Serving, with its own entry on record and the engine's loopback door open.
fn serving_runtime(settings_path: Option<PathBuf>, entry: TailnetEntry) -> HostRuntime<tauri::Wry> {
    let host = armed_runtime_at(settings_path);
    on_record(&host, 443);
    *host.entry.lock().unwrap() = entry;
    host.published.store(true, Ordering::SeqCst);
    *host.origin.lock().unwrap() = Some(MAC_ORIGIN.to_string());
    host
}

/// Tailscale updates itself while ohmail runs for weeks, and answers in a way this version cannot read.
/// A Funnel is looked for in it all the same; without one the door closes at the third look in a row.
#[test]
fn a_state_nobody_can_read_does_not_keep_the_door_open() {
    let newer = |mut state: serde_json::Value| {
        state["Web"]["mac.tail1234.ts.net:443"]["Handlers"]["/new"] = serde_json::json!({ "Proxy": { "Target": "x" } });
        state.to_string()
    };
    let answers = |code: i32, serve: String| move |args: &[String]| {
        if args[0] == "status" { ran(0, STATUS_RUNNING) } else { ran(code, &serve) }
    };
    let looks_until_closed = |host: &HostRuntime<tauri::Wry>, run: &dyn Fn(&[String]) -> CliResult| {
        let closed = Cell::new(None);
        for look in 1..=60 {
            host.look_again_with(run, &|_| closed.set(closed.get().or(Some(look))));
        }
        (closed.get(), *host.problem.lock().unwrap())
    };
    let serving = || serving_runtime(None, TailnetEntry::Recorded);
    let in_public = answers(0, newer(ours_on_443_in_public()));
    assert_eq!(looks_until_closed(&serving(), &in_public), (Some(1), Some(Problem::ServePublic)));
    for unreadable in [answers(0, newer(ours_on_443())), answers(0, "no config".into()), answers(1, String::new())] {
        assert_eq!(looks_until_closed(&serving(), &unreadable), (Some(3), Some(Problem::ServeUnreadable)));
    }
    assert_eq!(looks_until_closed(&serving(), &|_| CliResult::Missing), (Some(3), Some(Problem::ServeUnreadable)));

    // In a row: one readable answer starts the count again. A stopped Tailscale publishes nothing.
    let (host, look) = (serving(), Cell::new(0));
    let fine = answers(0, ours_on_443().to_string());
    let torn = answers(0, "[]".into());
    let mostly = |args: &[String]| {
        look.set(look.get() + usize::from(args[0] == "serve"));
        if look.get() % 3 == 0 { fine(args) } else { torn(args) }
    };
    assert_eq!(looks_until_closed(&host, &mostly).0, None);
    let stopped = |args: &[String]| if args[0] == "status" { ran(0, STATUS_STOPPED) } else { ran(1, "") };
    assert_eq!(looks_until_closed(&serving(), &stopped), (None, Some(Problem::NotRunning)));

    // Closed for that reason it stays closed, and turning it on again starts a fresh count.
    let host = serving();
    looks_until_closed(&host, &torn);
    assert_eq!(looks_until_closed(&host, &fine), (None, Some(Problem::ServeUnreadable)));
    assert_eq!(host.unread.load(Ordering::SeqCst), 0);
}

/// The person puts their own service back on the port, as the change note says, or removes the entry.
#[test]
fn an_entry_that_is_gone_or_replaced_is_noticed_while_ohmail_serves() {
    let (dir, path) = a_settings_dir("entry-replaced");
    for entry in [TailnetEntry::Recorded, TailnetEntry::Unconfirmed] {
        let on = config::HostSettings { tailnet_port: Some(443), tailnet_entry: entry, ..armed_setting(None) };
        config::write_host(&path, &on).expect("write");
        let host = serving_runtime(Some(path.clone()), entry);
        let tailnet = Tailnet::publishing(ours_on_443());
        let look = || host.look_again_with(&|args| tailnet.run(args), &|_| panic!("the engine was replaced"));
        look();
        assert_eq!((host.published.load(Ordering::SeqCst), host.entry()), (true, entry), "its own entry");

        *tailnet.state.borrow_mut() = a_media_server_on_443();
        look();
        look();
        assert_eq!(*host.problem.lock().unwrap(), Some(Problem::ServePortTaken));
        assert_eq!((host.published.load(Ordering::SeqCst), host.recorded()), (false, None));
        assert_eq!(config::read_host(&path).map(|s| s.tailnet_entry), Some(TailnetEntry::Gone));
        assert_eq!(settle(&host, &|args| tailnet.run(args), 3311, None).unwrap().unwrap().unwrap().origin, "https://mac.tail1234.ts.net:8443");
        tailnet.unchanged();
    }
    // Only removed: nothing is in the way, so the next tick publishes again.
    let host = serving_runtime(None, TailnetEntry::Recorded);
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    host.look_again_with(&|args| tailnet.run(args), &|_| panic!("the engine was replaced"));
    assert_eq!((host.published.load(Ordering::SeqCst), *host.problem.lock().unwrap()), (false, None));
    let again = host.publish_when_listening_with(
        MAC_ORIGIN, 3311, host.generation.load(Ordering::SeqCst), 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &|args| tailnet.run(args),
    );
    assert_eq!((again, host.entry()), (Ok(true), TailnetEntry::Recorded));
    unseal_and_remove(&dir);
}

/// Tailscale keeps one published state for each account. Switched to another one while ohmail serves, it
/// shows that account's: nothing is forgotten, nothing is published there, and the settings say so.
#[test]
fn another_account_of_tailscale_gets_nothing_without_a_press() {
    let (dir, path) = a_settings_dir("another-account");
    let host = serving_runtime(Some(path.clone()), TailnetEntry::Recorded);
    let on = config::HostSettings { tailnet_port: Some(443), tailnet_entry: TailnetEntry::Recorded, ..armed_setting(None) };
    config::write_host(&path, &on).expect("write");
    let (home, work) = (Tailnet::publishing(ours_on_443()), Tailnet::publishing(serde_json::json!({})));
    let at_work = Cell::new(false);
    let run = |args: &[String]| match (at_work.get(), args[0].as_str()) {
        (true, "status") => ran(0, &STATUS_RUNNING.replace("tail1234", "work-net")),
        (true, _) => work.run(args),
        (false, _) => home.run(args),
    };
    let problem = || *host.problem.lock().unwrap();
    // What the refresher does: a look, then a publication where none stands and nothing is in the way.
    let minute = || {
        host.look_again_with(&run, &|_| panic!("the engine was replaced"));
        if !host.published.load(Ordering::SeqCst) && problem().is_none() {
            let generation = host.generation.load(Ordering::SeqCst);
            host.publish_when_listening_with(MAC_ORIGIN, 3311, generation, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &run)
                .expect("published");
        }
    };
    at_work.set(true);
    for _ in 0..3 {
        minute();
        assert_eq!((problem(), host.published.load(Ordering::SeqCst)), (Some(Problem::ServeMoved), false));
        assert_eq!((host.recorded(), host.entry()), (Some(443), TailnetEntry::Recorded));
        assert_eq!(config::read_host(&path).map(|s| s.tailnet_entry), Some(TailnetEntry::Recorded));
    }
    // Back again, it is served as before, and nothing had to be written for it.
    at_work.set(false);
    minute();
    assert_eq!((problem(), host.published.load(Ordering::SeqCst)), (None, true));
    // Back again, and the port is somebody else's by now.
    at_work.set(true);
    minute();
    at_work.set(false);
    *home.state.borrow_mut() = a_media_server_on_443();
    host.look_again_with(&run, &|_| panic!("the engine was replaced"));
    assert_eq!(host.recorded(), None);
    let publish = || host.publish_when_listening_with(
        MAC_ORIGIN, 3311, host.generation.load(Ordering::SeqCst), 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &run,
    );
    assert_eq!(publish(), Err(Problem::ServePortTaken));
    // A publication still waiting when the account changes goes nowhere either.
    *home.state.borrow_mut() = serde_json::json!({});
    at_work.set(true);
    assert_eq!(publish(), Err(Problem::ServeMoved));
    assert_eq!(host.recorded(), None, "an entry on record that was never made");
    home.unchanged();
    work.unchanged();
    unseal_and_remove(&dir);
}

const WORK: &str = "mac.work-net.ts.net";

/// Two accounts of Tailscale on one computer, each with what it publishes, and the one it is on now.
struct TwoAccounts {
    home: Tailnet,
    work: Tailnet,
    at_work: Cell<bool>,
}

impl TwoAccounts {
    fn run(&self, args: &[String]) -> CliResult {
        if !self.at_work.get() {
            return self.home.run(args);
        }
        match self.work.run(args) {
            CliResult::Ran { code, stdout } => CliResult::Ran { code, stdout: stdout.replace("tail1234", "work-net") },
            other => other,
        }
    }
}

/// Serving at home, published there under its name, and then Tailscale goes to work.
fn gone_to_work(name: &str, at_work: serde_json::Value) -> (PathBuf, PathBuf, Arc<HostRuntime<tauri::Wry>>, TwoAccounts) {
    let (dir, path) = a_settings_dir(name);
    let host = Arc::new(serving_runtime(Some(path.clone()), TailnetEntry::Recorded));
    *host.entry_name.lock().unwrap() = Some(MAC.to_string());
    *host.lan.lock().unwrap() = Some("192.168.1.23".to_string());
    let on = config::HostSettings {
        tailnet_port: Some(443), tailnet_entry: TailnetEntry::Recorded, tailnet_name: Some(MAC.to_string()),
        ..armed_setting(Some("192.168.1.23"))
    };
    config::write_host(&path, &on).expect("write");
    let accounts = TwoAccounts { home: Tailnet::publishing(ours_on_443()), work: Tailnet::publishing(at_work), at_work: Cell::new(true) };
    host.look_again_with(&|args| accounts.run(args), &|_| panic!("the engine was replaced"));
    assert_eq!(*host.problem.lock().unwrap(), Some(Problem::ServeMoved), "the premise: the change was seen");
    (dir, path, host, accounts)
}

/// Same-network access is turned off, or on, while Tailscale is on another account: that is no word about
/// Tailscale, so nothing is published on the new one.
#[test]
fn a_change_of_same_network_access_publishes_on_no_other_account() {
    let (dir, path, host, accounts) = gone_to_work("lan-alone", serde_json::json!({}));
    for _ in 0..2 {
        assert_eq!(settle(&host, &|args| accounts.run(args), 3311, None).map(|settled| settled.err()), Ok(Some(Problem::ServeMoved)));
    }
    assert_eq!((host.recorded(), host.entry()), (Some(443), TailnetEntry::Recorded));
    assert_eq!(config::read_host(&path).and_then(|s| s.tailnet_name), Some(MAC.to_string()));
    accounts.home.unchanged();
    accounts.work.unchanged();
    unseal_and_remove(&dir);
}

/// What the other account shows is no proof that the entry at home is gone, and an entry there that looks like
/// this one is somebody else's. Turned off there, the port stays held and the record stays.
#[test]
fn turning_tailscale_off_on_another_account_keeps_the_port_and_touches_nothing() {
    for there in [serde_json::json!({}), ours_on_443()] {
        let (dir, path, host, accounts) = gone_to_work("off-elsewhere", there);
        assert_eq!(leave_tailnet_with(&host, &|args| accounts.run(args), 3311), Ok(()), "the switch could not go off");
        assert_eq!((host.recorded(), host.may_lead_here()), (Some(443), true), "the port was let go");
        assert_eq!(leave_tailnet_with(&host, &|args| accounts.run(args), 4400), Err(Problem::ServeEntryLeft));
        host.tailnet.store(false, Ordering::SeqCst);
        host.look_again_with(&|args| accounts.run(args), &|_| panic!("the engine was replaced"));
        assert_eq!(host.recorded(), Some(443), "a look at the other account forgot the entry");
        assert_eq!(config::read_host(&path).map(|s| s.may_lead_here()), Some(true));
        accounts.home.unchanged();
        accounts.work.unchanged();
        // Home again, the entry can be removed, and only then the port is free.
        accounts.at_work.set(false);
        assert_eq!(leave_tailnet_with(&host, &|args| accounts.run(args), 3311), Ok(()));
        assert_eq!((host.recorded(), host.may_lead_here()), (None, false));
        assert!(!has_entry(&accounts.home.state.borrow(), MAC, 443, 3311));
        unseal_and_remove(&dir);
    }
}

/// The door was opened on one account and Tailscale is on another. Whatever became of the entry, a change of the other
/// way in publishes nothing there: an entry from an older version with no name on it, one that somebody replaced, a
/// door that closed for now, and a first answer that did not come.
#[test]
fn an_account_once_chosen_stays_chosen_without_its_entry() {
    type Change = (&'static str, fn(&HostRuntime<tauri::Wry>));
    let changes: [Change; 3] = [
        ("an entry with no name", |host| {
            *host.entry.lock().unwrap() = TailnetEntry::Unconfirmed;
            *host.entry_name.lock().unwrap() = None;
        }),
        ("an entry that was replaced", |host| host.clear_entry()),
        ("a door that closed for now", |host| {
            host.clear_entry();
            host.choose(true, Some(MAC_ORIGIN));
            *host.origin.lock().unwrap() = None;
        }),
    ];
    for (what, change) in changes {
        let (dir, _, host, accounts) = gone_to_work("chosen", serde_json::json!({}));
        change(&host);
        let run = |args: &[String]| accounts.run(args);
        assert_eq!(settle(&host, &run, 3311, None).map(|settled| settled.err()), Ok(Some(Problem::ServeMoved)), "{what}");
        accounts.home.unchanged();
        accounts.work.unchanged();
        // At home again the same change goes through.
        accounts.at_work.set(false);
        *accounts.home.state.borrow_mut() = serde_json::json!({});
        assert_eq!(settle(&host, &run, 3311, None).unwrap().unwrap().unwrap().dns_name, MAC, "{what}");
        unseal_and_remove(&dir);
    }
    // The first answer does not come, the next ones do: nobody was asked, so nobody is served.
    let (dir, _, host, accounts) = gone_to_work("no-first-answer", serde_json::json!({}));
    let asked = Cell::new(0);
    let late = |args: &[String]| {
        asked.set(asked.get() + 1);
        if asked.get() == 1 { CliResult::TimedOut } else { accounts.run(args) }
    };
    assert!(settle(&host, &late, 3311, None).expect("carried").is_err());
    accounts.work.unchanged();
    // And one that changes between two answers.
    accounts.at_work.set(false);
    asked.set(0);
    let between = |args: &[String]| {
        asked.set(asked.get() + 1);
        accounts.at_work.set(asked.get() > 1);
        accounts.run(args)
    };
    assert_eq!(settle(&host, &between, 3311, None).map(|settled| settled.err()), Ok(Some(Problem::ServeMoved)));
    accounts.work.unchanged();
    unseal_and_remove(&dir);
}

/// Nothing seen is no proof where it is not certain whose nothing it is: an entry with no name turned off elsewhere,
/// a Tailscale that is stopped or signed out and shows an empty state, and an account that changes between two answers.
#[test]
fn an_empty_answer_lets_no_port_go_unless_it_is_the_right_account_s() {
    let (dir, path, host, accounts) = gone_to_work("empty-elsewhere", serde_json::json!({}));
    *host.entry.lock().unwrap() = TailnetEntry::Unconfirmed;
    *host.entry_name.lock().unwrap() = None;
    assert_eq!(leave_tailnet_with(&host, &|args| accounts.run(args), 3311), Ok(()));
    assert!(host.may_lead_here(), "the port was let go for an entry at home");
    unseal_and_remove(&dir);

    for (status, problem) in [(STATUS_STOPPED, Problem::NotRunning), (STATUS_NEEDS_LOGIN, Problem::NotLoggedIn)] {
        for empty in ["{}", "null"] {
            let host = serving_runtime(None, TailnetEntry::Recorded);
            let quiet = |args: &[String]| if args[0] == "status" { ran(0, status) } else { ran(0, empty) };
            assert_eq!(leave_tailnet_with(&host, &quiet, 3311), Err(problem));
            assert!(host.may_lead_here(), "{empty}");
        }
    }

    // The state is work's, and both answers around it are home's: a second look decides.
    let (dir, _, host, accounts) = gone_to_work("one-look", serde_json::json!({}));
    let states = Cell::new(0);
    let flips = |args: &[String]| {
        let state = args[0] == "serve";
        states.set(states.get() + usize::from(state));
        accounts.at_work.set(state && states.get() == 1);
        accounts.run(args)
    };
    host.look_again_with(&flips, &|_| panic!("the engine was replaced"));
    assert_eq!((host.recorded(), host.entry()), (Some(443), TailnetEntry::Recorded), "a look at another account forgot it");
    accounts.home.unchanged();
    accounts.work.unchanged();
    unseal_and_remove(&dir);
    let _ = path;
}

/// While an entry on an earlier account may lead to the port, no change lets it go: neither another port with the same
/// network alone, nor a hosted mailbox that takes this computer's place.
#[test]
fn a_port_older_accounts_may_reach_is_let_go_by_no_change() {
    let host = serving_runtime(None, TailnetEntry::Gone);
    host.left.lock().unwrap().push(format!("{MAC_ORIGIN}:443"));
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let settled = settle_tailnet_with(&host, &|args| tailnet.run(args), &nobody_listens, 4400, None, false);
    assert_eq!(settled.map(|_| ()), Err(Problem::ServeEntryLeft));
    assert_eq!(holding(&host, 3311), HostPlan::Guarded(3311));
}

/// An undone pairing brings back what was. On another account by then, or with none to be read, the same network
/// comes back alone and nothing is asked of Tailscale; at home it is served as before.
#[test]
fn an_undone_pairing_publishes_on_no_other_account() {
    let (dir, path, host, accounts) = gone_to_work("undone", serde_json::json!({}));
    let run = |args: &[String]| accounts.run(args);
    let back = |run: &dyn Fn(&[String]) -> CliResult| {
        boot_after_restore_with(run, host.chosen().as_deref(), Some(&path), Some(config::Mode::Local), None)
    };
    let stored = config::read_host(&path);
    let origin = |boot: &HostBoot| boot.spawn.as_ref().and_then(|spawn| spawn.origin.clone());
    let elsewhere = back(&run);
    assert_eq!((elsewhere.armed, elsewhere.problem, origin(&elsewhere)), (true, Some(Problem::ServeMoved), None));
    assert!(elsewhere.spawn.as_ref().is_some_and(|spawn| spawn.hold && spawn.lan.is_some()), "the port is held");
    let silent = back(&|_| CliResult::TimedOut);
    assert!(silent.problem.is_some() && origin(&silent).is_none());
    assert_eq!(config::read_host(&path), stored, "the record moved to another account");
    accounts.work.unchanged();
    accounts.at_work.set(false);
    assert_eq!(origin(&back(&run)).as_deref(), Some(MAC_ORIGIN));
    // The runtime lost the account with its entry: the restored setting still names it, and a setting that names
    // none publishes nowhere.
    accounts.at_work.set(true);
    let restored = |chosen: Option<&str>| boot_after_restore_with(&run, chosen, Some(&path), Some(config::Mode::Local), None);
    assert_eq!((restored(None).problem, origin(&restored(None))), (Some(Problem::ServeMoved), None));
    let named = stored.clone().expect("the setting");
    let unnamed = config::HostSettings { tailnet_entry: TailnetEntry::Unconfirmed, tailnet_name: None, ..named.clone() };
    config::write_host(&path, &unnamed).expect("write");
    let nobody = restored(None);
    assert_eq!((nobody.problem, origin(&nobody)), (Some(Problem::ServeMoved), None));
    // Home answers first and work every time after.
    config::write_host(&path, &named).expect("write");
    let asked = Cell::new(0);
    let turns = |args: &[String]| {
        asked.set(asked.get() + 1);
        accounts.at_work.set(asked.get() > 1);
        accounts.run(args)
    };
    let turned = boot_after_restore_with(&turns, Some(MAC), Some(&path), Some(config::Mode::Local), None);
    assert!(turned.problem.is_some() && origin(&turned).is_none(), "the undo went on with another account");
    assert_eq!(config::read_host(&path), stored);
    accounts.work.unchanged();
    unseal_and_remove(&dir);
}

/// An entry from an older version has no name beside it. Seen once on its account, it is looked for there and nowhere
/// else: turned off on another account it is still held after a look, a start, and the switch that goes on there. Back
/// home it is no surer than before, so it is not touched.
#[test]
fn an_older_version_s_entry_is_held_wherever_tailscale_goes() {
    let (dir, path, host, accounts) = gone_to_work("older-entry", serde_json::json!({}));
    *host.entry.lock().unwrap() = TailnetEntry::Unconfirmed;
    *host.entry_name.lock().unwrap() = None;
    let older = config::read_host(&path).expect("the setting");
    config::write_host(&path, &config::HostSettings { tailnet_entry: TailnetEntry::Unconfirmed, tailnet_name: None, ..older }).expect("write");
    let run = |args: &[String]| accounts.run(args);
    // Off, as the command leaves it: the entry on record, no open door and no choice.
    assert_eq!(leave_tailnet_with(&host, &run, 3311), Ok(()));
    let left = config::read_host(&path).expect("the setting");
    assert_eq!((left.tailnet_entry, left.tailnet_name.as_deref()), (TailnetEntry::Unconfirmed, Some(MAC)));
    config::write_host(&path, &config::HostSettings { tailnet: false, ..left }).expect("write");
    host.tailnet.store(false, Ordering::SeqCst);
    host.choose(false, None);
    *host.origin.lock().unwrap() = None;
    host.look_again_with(&run, &|_| panic!("the engine was replaced"));
    assert!(host.may_lead_here(), "a look at work forgot it");
    let started = HostBoot::from_file_with(&run, Some(&path), Some(config::Mode::Local), None);
    assert!(started.spawn.as_ref().is_some_and(|spawn| spawn.hold), "a start at work let the port go");
    // On again at work: held beside the new entry.
    settle(&host, &run, 3311, None).expect("settled").expect("served");
    assert_eq!((host.recorded(), host.may_lead_here()), (None, true));
    // Home again: the same entry, as unsure as it was.
    accounts.at_work.set(false);
    settle(&host, &run, 3311, None).expect("settled").expect("served");
    assert_eq!((host.recorded(), host.entry()), (Some(443), TailnetEntry::Unconfirmed));
    assert_eq!(leave_tailnet_with(&host, &run, 3311), Ok(()));
    assert!(host.may_lead_here());
    accounts.home.unchanged();
    accounts.work.unchanged();
    unseal_and_remove(&dir);
}

/// Off and on again is the person's word for the new account. The entry at home stays on record beside the new
/// one, so the port they lead to is held until both are gone, across a start as well.
#[test]
fn the_switch_goes_on_with_the_new_account_and_remembers_the_old_entry() {
    let (dir, path, host, accounts) = gone_to_work("goes-on", serde_json::json!({}));
    let run = |args: &[String]| accounts.run(args);
    leave_tailnet_with(&host, &run, 3311).expect("off");
    host.tailnet.store(false, Ordering::SeqCst);
    let identity = settle(&host, &run, 3311, None).expect("settled").expect("served").expect("an identity");
    assert_eq!(name_of(&identity.origin), WORK);
    host.tailnet.store(true, Ordering::SeqCst);
    *host.origin.lock().unwrap() = Some(identity.origin.clone());
    let generation = host.generation.load(Ordering::SeqCst);
    let publish = host.publish_when_listening_with(
        &identity.origin, 3311, generation, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &run,
    );
    assert_eq!(publish, Ok(true));
    let stored = config::read_host(&path).expect("the setting");
    assert_eq!((stored.tailnet_name.as_deref(), stored.tailnet_left.as_slice()), (Some(WORK), &[format!("{MAC_ORIGIN}:443")][..]));
    // Off at work: that entry goes, and the port stays held for the one at home.
    assert_eq!(leave_tailnet_with(&host, &run, 3311), Ok(()));
    assert_eq!((host.recorded(), host.may_lead_here()), (None, true));
    assert_eq!(settle(&host, &run, 4400, None).map(|_| ()), Err(Problem::ServeEntryLeft), "the port was let go");
    accounts.home.unchanged();
    // Home again and on: the entry there is this install's, and off it goes with the switch.
    accounts.at_work.set(false);
    host.tailnet.store(false, Ordering::SeqCst);
    settle(&host, &run, 3311, None).expect("settled").expect("served");
    assert_eq!((host.recorded(), host.entry()), (Some(443), TailnetEntry::Recorded));
    assert_eq!(leave_tailnet_with(&host, &run, 3311), Ok(()));
    assert_eq!((host.may_lead_here(), config::read_host(&path).map(|s| s.may_lead_here())), (false, Some(false)));
    unseal_and_remove(&dir);
}

/// An entry left behind is named for as long as it is there, across a restart, and no longer than that.
#[test]
fn an_entry_left_behind_is_named_until_it_is_removed() {
    let (dir, path) = a_settings_dir("named-until-removed");
    let beside = config::HostSettings {
        enabled: true, port: 3311, lan: Some("192.168.1.23".to_string()), published: None,
        tailnet_port: Some(443), tailnet_entry: TailnetEntry::Unconfirmed, tailnet: false, tailnet_name: None, tailnet_left: Vec::new()
    };
    let off = config::HostSettings { enabled: false, published: Some(3311), tailnet: true, ..beside.clone() };
    for (what, setting) in [("beside the same network", beside), ("all off", off)] {
        config::write_host(&path, &setting).expect("write");
        let tailnet = Tailnet::publishing(ours_on_443());
        let run = |args: &[String]| tailnet.run(args);
        let start = || HostBoot::from_file_with(&run, Some(&path), Some(config::Mode::Local), None);
        let boot = start();
        assert_eq!(boot.tailnet_entry, TailnetEntry::Unconfirmed, "{what}");
        if !setting.enabled {
            assert_eq!((boot.problem, boot.plan()), (Some(Problem::ServeEntryLeft), Some(HostPlan::Guarded(3311))), "{what}");
        }

        let host = armed_runtime_at(Some(path.clone()));
        on_record(&host, 443);
        host.armed.store(setting.enabled, Ordering::SeqCst);
        host.tailnet.store(setting.tailnet, Ordering::SeqCst);
        host.set_problem(boot.problem);
        let look = || host.look_again_with(&run, &|_| panic!("the engine was replaced"));
        look();
        assert_eq!((host.recorded(), *host.problem.lock().unwrap()), (Some(443), boot.problem), "{what}");
        *tailnet.state.borrow_mut() = serde_json::json!({});
        look();
        assert_eq!((host.recorded(), *host.problem.lock().unwrap()), (None, None), "{what}, removed by hand");
        assert_eq!(config::read_host(&path).map(|s| s.tailnet_entry), Some(TailnetEntry::Gone), "{what}");

        // Removed while the app was closed: the start looks once. What it cannot read it keeps.
        config::write_host(&path, &setting).expect("write");
        let unread = HostBoot::from_file_with(&|_| ran(1, ""), Some(&path), Some(config::Mode::Local), None);
        assert_eq!(unread.tailnet_entry, TailnetEntry::Unconfirmed, "{what}");
        let boot = start();
        assert_eq!((boot.tailnet_entry, boot.problem), (TailnetEntry::Gone, None), "{what}, after a restart");
        tailnet.unchanged();
    }
    unseal_and_remove(&dir);
}

/// The look read a Funnel, and meanwhile the person turned host mode off: nothing comes back.
#[test]
fn a_door_that_closes_never_undoes_what_the_person_just_changed() {
    let host = armed_runtime();
    *host.origin.lock().unwrap() = Some(MAC_ORIGIN.to_string());
    let turned_off = |args: &[String]| {
        host.generation.fetch_add(1, Ordering::SeqCst);
        Tailnet::publishing(ours_on_443_in_public()).run(args)
    };
    host.look_again_with(&turned_off, &|_| panic!("the engine was replaced"));
    host.armed.store(false, Ordering::SeqCst);
    host.close_public_door_with(Problem::ServePublic, host.generation.load(Ordering::SeqCst), &|_| panic!("the engine was replaced"));
    assert_eq!(*host.problem.lock().unwrap(), None);
}

#[test]
fn the_look_sets_and_clears_only_what_tailscale_itself_says() {
    let host = armed_runtime();
    let tailnet = Tailnet::publishing(ours_on_443());
    let look = |run: &dyn Fn(&[String]) -> CliResult| {
        host.look_again_with(run, &|_| panic!("the engine was replaced"));
        *host.problem.lock().unwrap()
    };
    assert_eq!(look(&|_| CliResult::Missing), Some(Problem::NoCli));
    assert_eq!(look(&|args| tailnet.run(args)), None);
    host.set_problem(Some(Problem::ListenerFailed));
    assert_eq!(look(&|args| tailnet.run(args)), Some(Problem::ListenerFailed));
}

/// The question about the port and the record of the entry take their time, and a state from before
/// them would replace whatever arrived meanwhile. The last read stands directly before the write.
#[test]
fn a_service_that_arrives_before_the_write_is_not_replaced() {
    let (dir, path) = a_settings_dir("arrives");
    let host = armed_runtime_at(Some(path.clone()));
    config::write_host(&path, &armed_setting(None)).expect("write");
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let calls = RefCell::new(Vec::new());
    let run = |args: &[String]| {
        calls.borrow_mut().push(args.to_vec());
        tailnet.run(args)
    };
    let publish = |arrives: Option<serde_json::Value>| {
        let listens = |_: u16| {
            if let Some(state) = &arrives {
                *tailnet.state.borrow_mut() = state.clone();
            }
            Ok(false)
        };
        host.publish_when_listening_with(MAC_ORIGIN, 3311, 0, 1, Duration::ZERO, &|| listening(3311), &listens, &run)
    };
    for (theirs, problem) in [
        (a_media_server_on_443(), Problem::ServePortTaken),
        (ours_on_443(), Problem::ServePortTaken),
        (ours_on_443_in_public(), Problem::ServePublic),
        (serde_json::json!([]), Problem::ServeRefused),
    ] {
        *tailnet.state.borrow_mut() = serde_json::json!({});
        assert_eq!(publish(Some(theirs.clone())), Err(problem));
        assert_eq!(*tailnet.state.borrow(), theirs, "replaced");
        // Nothing was made, so nothing is on record.
        assert_eq!(host.recorded(), None);
        assert_eq!(config::read_host(&path).map(|s| s.tailnet_entry), Some(TailnetEntry::Gone));
    }
    tailnet.unchanged();
    *tailnet.state.borrow_mut() = serde_json::json!({});
    calls.borrow_mut().clear();
    assert_eq!(publish(None), Ok(true));
    let calls = calls.borrow();
    let write = calls.iter().position(|args| *args == serve_arm_args(443, 3311)).expect("published");
    assert_eq!(calls[write - 1], serve_status_args(), "something stands between the last read and the write");
    unseal_and_remove(&dir);
}

/// Somebody publishes on the same port between that read and the write: the look afterwards sees
/// them and ohmail's entry goes again.
#[test]
fn a_service_that_arrives_during_the_publication_is_left_alone() {
    let theirs = serde_json::json!({ "Proxy": "http://127.0.0.1:2342" });
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let run = |args: &[String]| {
        if args.contains(&"--bg".to_string()) {
            *tailnet.state.borrow_mut() = serde_json::json!({
                "TCP": { "443": { "HTTPS": true } },
                "Web": { "mac.tail1234.ts.net:443": { "Handlers": { "/photos": theirs } } },
            });
        }
        tailnet.run(args)
    };
    let armed = arm_serve_with(&run, MAC_ORIGIN, 3311, None, &|_| Ok(()), &|| {});
    assert_eq!(armed, Err(Problem::ServePortTaken));
    assert_eq!(
        tailnet.state.borrow()["Web"]["mac.tail1234.ts.net:443"]["Handlers"], serde_json::json!({ "/photos": theirs })
    );
}

/// A web server that holds the port itself is not in Tailscale's state, and publishing there would
/// take its place for every other device.
#[test]
fn a_port_a_program_listens_on_itself_is_taken() {
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let web_server = |port: u16| Ok(port == 443);
    let identity = publishable_identity_with(&|args| tailnet.run(args), &web_server, 3311, None, None, false);
    assert_eq!(identity.expect("beside it").origin, "https://mac.tail1234.ts.net:8443");
    let asked = publishable_identity_with(&|args| tailnet.run(args), &web_server, 3311, Some(443), None, false);
    assert_eq!(asked, Err(Problem::ServePortTaken));
    // At a start nobody can be asked yet, so the publication asks, and does not go on a guess.
    let host = armed_runtime();
    let publish = |listens: &dyn Fn(u16) -> Result<bool, Problem>| host.publish_when_listening_with(
        MAC_ORIGIN, 3311, 0, 1, Duration::ZERO, &|| listening(3311), listens, &|args| tailnet.run(args),
    );
    assert_eq!(publish(&web_server), Err(Problem::ServePortTaken));
    // Without an answer nothing is published either, and the reason says which answer was missing.
    for unanswered in [Problem::EngineNotServing, Problem::ServePortUnknown] {
        assert_eq!(publish(&|_| Err(unanswered)), Err(unanswered));
    }
    tailnet.unchanged();
    assert_eq!(host.entry(), TailnetEntry::Gone, "an entry was recorded that was never made");
}

#[test]
fn a_state_that_cannot_be_read_changes_nothing() {
    // Unknown shapes included: read as empty, each of these is a port that looks free.
    for answer in [
        "", "No serve config", "[]", r#"{"TCP":[]}"#, r#"{"TCP":{"443":true}}"#, r#"{"TCP":{"https":{}}}"#, r#"{"Web":"x"}"#,
        r#"{"Web":{"mac.tail1234.ts.net":{}}}"#, r#"{"Web":{"mac.tail1234.ts.net:443":{"Handlers":[]}}}"#,
        r#"{"Web":{"mac.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":["http://127.0.0.1:3311"]}}}}}"#,
        r#"{"AllowFunnel":{"mac.tail1234.ts.net:443":"yes"}}"#, r#"{"Foreground":{"session":[]}}"#,
        r#"{"Foreground":{"session":{"TCP":[443]}}}"#,
    ] {
        let cli = FakeCli::answering(move |args| if args[0] == "status" { ran(0, STATUS_RUNNING) } else { ran(0, answer) });
        let run = |args: &[String]| cli.run(args);
        assert_eq!(publishable_identity_with(&run, &nobody_listens, 3311, None, None, false), Err(Problem::ServeRefused));
        assert_eq!(arm_serve_with(&run, MAC_ORIGIN, 3311, None, &|_| Ok(()), &|| {}), Err(Problem::ServeRefused));
        assert_eq!(disarm_serve_with(&run, 443, 3311, true, None), Err(Problem::ServeRefused));
        assert!(cli.calls.borrow().iter().all(|call| call.contains(&"status".to_string())), "{answer:?}");
    }
}

fn settle(
    host: &HostRuntime<tauri::Wry>,
    run: &dyn Fn(&[String]) -> CliResult,
    port: u16,
    asked: Option<u16>,
) -> Result<Result<Option<TailnetIdentity>, Problem>, Problem> {
    settle_tailnet_with(host, run, &nobody_listens, port, asked, true)
}

#[test]
fn arming_on_another_port_takes_the_last_entry_away() {
    let host = armed_runtime();
    on_record(&host, 443);
    let tailnet = Tailnet::publishing(ours_on_443());
    let run = |args: &[String]| tailnet.run(args);
    assert_eq!(settle(&host, &run, 3311, None).unwrap().unwrap().unwrap().origin, MAC_ORIGIN);
    tailnet.unchanged();
    // Another loopback port, and then another port on the tailnet.
    assert_eq!(settle(&host, &run, 4400, None).unwrap().unwrap().unwrap().origin, MAC_ORIGIN);
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_disarm_args(443).to_vec()]);
    assert_eq!(host.recorded(), None, "confirmed gone");
    *tailnet.state.borrow_mut() = ours_on_443();
    on_record(&host, 443);
    settle(&host, &run, 3311, Some(8443)).unwrap().unwrap();
    assert_eq!(tailnet.changes.borrow().len(), 2);
}

/// The old entry would lead to a port this install lets go of, so nothing changes until it is gone.
#[test]
fn a_change_waits_until_the_old_entry_is_confirmed_gone() {
    let host = armed_runtime();
    on_record(&host, 443);
    let refused = refusing_changes(ours_on_443());
    // The command says it worked, and the entry is still there.
    let ignored = |args: &[String]| match refused(args) { CliResult::Ran { code: Some(1), .. } => ran(0, ""), read => read };
    for (what, run, problem) in [
        ("refused", &refused as &dyn Fn(&[String]) -> CliResult, Problem::ServeRefused),
        ("not carried out", &ignored, Problem::ServeRefused),
        ("no answer", &|_: &[String]| CliResult::TimedOut, Problem::NotRunning),
        ("no CLI", &|_: &[String]| CliResult::Missing, Problem::NoCli),
    ] {
        assert_eq!(settle(&host, run, 4400, None), Err(problem), "{what}: another loopback port");
        if problem == Problem::ServeRefused {
            assert_eq!(settle(&host, run, 3311, Some(8443)), Err(problem), "{what}: another tailnet port");
        }
        assert_eq!(host.recorded(), Some(443), "{what}: forgotten");
    }
}

/// Turned off while Tailscale does not answer: the entry stays on record with the port held, across a
/// restart, and the next arming on another port has to remove it first.
#[test]
fn a_stand_down_that_could_not_remove_the_entry_remembers_it() {
    let (dir, path) = a_settings_dir("entry-stays");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    on_record(&host, 8443);
    let held = Cell::new(None);
    assert_eq!(stand_down_with(&host, &|_| ran(1, ""), &|| {}, &|port| held.set(port)), Some(Problem::NotRunning));
    assert_eq!(held.get(), Some(3311));
    let off = config::read_host(&path).expect("recorded");
    assert_eq!((off.enabled, off.tailnet_port, off.tailnet_entry, off.published), (false, Some(8443), TailnetEntry::Recorded, Some(3311)));
    let boot = HostBoot::detect_with(Some(off), Some(config::Mode::Local), &probe_ok, None);
    assert_eq!((boot.tailnet_entry, boot.plan()), (TailnetEntry::Recorded, Some(HostPlan::Guarded(3311))));
    assert_eq!(settle(&host, &|_| ran(1, ""), 4400, None), Err(Problem::NotRunning));
    unseal_and_remove(&dir);
}

/// The record is in the file before the entry exists, and an entry that cannot be recorded is not made.
#[test]
fn an_entry_is_on_record_before_it_is_made() {
    let (dir, path) = a_settings_dir("record-first");
    let host = armed_runtime_at(Some(path.clone()));
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let publish = |run: &dyn Fn(&[String]) -> CliResult| host.publish_when_listening_with(
        MAC_ORIGIN, 3311, 0, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, run,
    );
    std::fs::remove_file(&path).expect("no file to record it in");
    assert_eq!(publish(&|args| tailnet.run(args)), Err(Problem::ServeRefused));
    tailnet.unchanged();
    config::write_host(&path, &armed_setting(None)).expect("write");
    let on_file = || config::read_host(&path).map(|s| (s.enabled, s.tailnet_port, s.tailnet_entry));
    let looks = |args: &[String]| {
        if args.contains(&"--bg".to_string()) {
            assert_eq!(on_file(), Some((true, Some(443), TailnetEntry::Recorded)));
        }
        tailnet.run(args)
    };
    assert_eq!(publish(&looks), Ok(true));
    assert_eq!(withdraw_entry(&host, &|args| tailnet.run(args)), Ok(()));
    assert_eq!(on_file(), Some((true, Some(443), TailnetEntry::Gone)));
    unseal_and_remove(&dir);
}

// ── The two ways in, each on or off by itself ────────────────────────────────────────────────

#[test]
fn same_network_access_alone_starts_without_asking_tailscale() {
    let lan = Some("192.168.1.23".to_string());
    let setting = config::HostSettings {
        enabled: true, port: 3311, lan: lan.clone(), published: None, tailnet_port: Some(8443), tailnet_entry: TailnetEntry::Gone, tailnet: false, tailnet_name: None, tailnet_left: Vec::new()
    };
    let boot = HostBoot::detect_with(Some(setting), Some(config::Mode::Local), &|| panic!("probed"), None);
    assert_eq!(boot.spawn, Some(HostSpawn { port: 3311, origin: None, lan, assets: None, hold: false }));
    // Chosen, so nothing is wrong: no problem to report about a tailnet nobody asked for.
    assert_eq!((boot.armed, boot.problem, boot.tailnet), (true, None, false));
}

#[test]
fn turning_tailscale_off_takes_only_ohmails_entry_and_stops_a_waiting_publication() {
    let host = armed_runtime();
    on_record(&host, 8443);
    let tailnet = Tailnet::publishing(a_media_server_on_443());
    let origin = "https://mac.tail1234.ts.net:8443";
    tailnet.arm(origin, None).expect("published");
    let generation = host.generation.load(Ordering::SeqCst);
    assert_eq!(leave_tailnet_with(&host, &|args| tailnet.run(args), 3311), Ok(()));
    assert_eq!(*tailnet.state.borrow(), a_media_server_on_443());
    let late = host.publish_when_listening_with(
        origin, 3311, generation, 1, Duration::ZERO, &|| listening(3311), &nobody_listens, &|args| tailnet.run(args),
    );
    assert_eq!(late, Ok(false));
    assert_eq!(*tailnet.state.borrow(), a_media_server_on_443(), "the entry came back");
}

#[test]
fn an_entry_that_cannot_be_removed_keeps_tailscale_on() {
    // An entry left behind would lead the tailnet to whatever binds the loopback port next.
    let host = armed_runtime();
    on_record(&host, 443);
    let refused = refusing_changes(ours_on_443());
    assert_eq!(leave_tailnet_with(&host, &refused, 3311), Err(Problem::ServeRefused));
    assert_eq!(leave_tailnet_with(&host, &|_| ran(1, ""), 3311), Err(Problem::NotRunning));
    assert_eq!(host.recorded(), Some(443));
    // Nothing on record is nothing to remove, and Tailscale is not asked.
    *host.entry.lock().unwrap() = TailnetEntry::Gone;
    assert_eq!(leave_tailnet_with(&host, &|_| panic!("asked"), 3311), Ok(()));
}

/// Without a CLI the entry cannot be removed or looked for. The switch may still go off, because the
/// port it would lead to stays held; so that port cannot change.
#[test]
fn without_a_cli_tailscale_goes_off_and_the_port_stays_held() {
    let host = armed_runtime();
    on_record(&host, 443);
    let no_cli = |_: &[String]| CliResult::Missing;
    assert_eq!(leave_tailnet_with(&host, &no_cli, 4400), Err(Problem::NoCli));
    assert_eq!(leave_tailnet_with(&host, &no_cli, 3311), Ok(()));
    assert_eq!(host.recorded(), Some(443), "still on record");

    let lan = Some("192.168.1.23".to_string());
    let setting = config::HostSettings {
        enabled: true, port: 3311, lan, published: None, tailnet_port: Some(443), tailnet_entry: TailnetEntry::Recorded, tailnet: false, tailnet_name: None, tailnet_left: Vec::new()
    };
    let boot = HostBoot::detect_with(Some(setting), Some(config::Mode::Local), &|| panic!("probed"), None);
    let env = env_map(&env_for(&boot.plan().expect("a door")));
    assert_eq!(env.get(HOST_STAND_DOWN_VAR).map(String::as_str), Some("3311"));
    assert_eq!((env.get(HOST_MODE_VAR).map(String::as_str), env.get(HOST_ORIGIN_VAR)), (Some("1"), None));
}

#[test]
fn an_entry_left_by_a_refused_stand_down_goes_before_the_same_network_is_used_alone() {
    // Off, the app started again, and Tailscale still leads to the port: the start remembers it.
    let off = config::HostSettings { enabled: false, port: 3311, lan: None, published: Some(3311), tailnet_port: Some(443), tailnet_entry: TailnetEntry::Recorded, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(off), Some(config::Mode::Local), &probe_ok, None);
    assert_eq!((boot.armed, boot.port, boot.plan()), (false, Some(3311), Some(HostPlan::Guarded(3311))));
    let host = armed_runtime();
    *host.port.lock().unwrap() = boot.port;
    on_record(&host, boot.tailnet_port.filter(|_| boot.tailnet_entry.may_exist()).expect("on record"));
    let tailnet = Tailnet::publishing(ours_on_443());
    assert_eq!(leave_tailnet_with(&host, &|args| tailnet.run(args), 3311), Ok(()));
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_disarm_args(443).to_vec()]);
}

#[test]
fn a_stand_down_of_same_network_access_alone_does_not_ask_tailscale() {
    let (dir, path) = a_settings_dir("lan-alone");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    host.tailnet.store(false, Ordering::SeqCst);
    *host.lan.lock().unwrap() = Some("192.168.1.23".to_string());
    assert_eq!(stand_down_with(&host, &|_| panic!("asked"), &|| {}, &|_| {}), None);
    assert_eq!(config::read_host(&path).map(|s| (s.enabled, s.tailnet)), Some((false, false)));
    assert_eq!(host.state_json(None)["tailnet"], serde_json::json!(false));
    unseal_and_remove(&dir);
}

#[test]
fn the_tailnet_port_is_remembered_across_a_stand_down() {
    let (dir, path) = a_settings_dir("tailnet-port");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    on_record(&host, 8443);
    let tailnet = Tailnet::publishing(a_media_server_on_443());
    tailnet.arm("https://mac.tail1234.ts.net:8443", None).expect("published");
    assert_eq!(stand_down_with(&host, &|args| tailnet.run(args), &|| {}, &|_| {}), None);
    assert_eq!(*tailnet.state.borrow(), a_media_server_on_443());
    let off = config::read_host(&path).expect("recorded");
    assert_eq!((off.enabled, off.tailnet_port, off.tailnet_entry), (false, Some(8443), TailnetEntry::Gone));
    assert_eq!(HostBoot::detect_with(Some(off), Some(config::Mode::Local), &probe_ok, None).tailnet_port, Some(8443));
    unseal_and_remove(&dir);
}

// ── The engine's listener signals, off its diagnostic lines ──────────────────────────────────

#[test]
fn the_four_listener_events_are_read_and_everything_else_is_not() {
    // The exact line shape the engine's logger emits: one JSON object, `event` naming what
    // happened, payload fields at the top level.
    let listening = r#"{"ts":"2026-08-18T10:00:00.000Z","level":"info","service":"sidecar","event":"host_listening","port":3311}"#;
    assert_eq!(signal_of_line(listening), Some(HostSignal::Listening { port: 3311 }));
    let skipped = r#"{"level":"info","service":"sidecar","event":"host_listener_skipped","reason":"armed with a port but no origin"}"#;
    assert_eq!(signal_of_line(skipped), Some(HostSignal::Skipped));
    let failed = r#"{"level":"error","service":"sidecar","event":"host_listen_failed","errorClass":"Error"}"#;
    assert_eq!(signal_of_line(failed), Some(HostSignal::Failed));
    let invalid = r#"{"level":"info","service":"sidecar","event":"host_config_invalid","reason":"port"}"#;
    assert_eq!(signal_of_line(invalid), Some(HostSignal::ConfigInvalid));

    // Everything else the engine says — including lines that merely mention the words — is not
    // a signal. A signal is an EVENT, not a substring.
    assert_eq!(signal_of_line(r#"{"event":"sync_complete","count":9}"#), None);
    assert_eq!(signal_of_line(r#"{"event":"send_failed","route":"/host_listening"}"#), None);
    assert_eq!(signal_of_line("plain prose mentioning host_listening"), None);
    // A listening claim without a usable port is refused rather than read as port 0.
    assert_eq!(signal_of_line(r#"{"event":"host_listening"}"#), None);
    assert_eq!(signal_of_line(r#"{"event":"host_listening","port":0}"#), None);
    assert_eq!(signal_of_line(r#"{"event":"host_listening","port":70000}"#), None);
}

// ── The lifecycle table ──────────────────────────────────────────────────────────────────────

#[test]
fn disarmed_is_todays_lifecycle_cell_for_cell() {
    // THE CONTRACT CELL: a destroyed main window stops the engine. This is the line every
    // install without host mode lives by, and the one an armed build must not change for them.
    // Watch it fail: make the disarmed Destroyed arm return Nothing.
    assert_eq!(
        lifecycle_action(false, WindowSignal::MainDestroyed),
        LifecycleAction::StopEngine
    );
    // A close request passes through untouched — no prevent, no hide — exactly as before this
    // module existed, when nothing listened for it at all.
    assert_eq!(lifecycle_action(false, WindowSignal::MainCloseRequested), LifecycleAction::Nothing);
    assert_eq!(lifecycle_action(false, WindowSignal::Exit), LifecycleAction::StopEngine);
}

#[test]
fn armed_hides_on_close_leaves_the_engine_on_destroy_and_still_reaps_on_exit() {
    assert_eq!(
        lifecycle_action(true, WindowSignal::MainCloseRequested),
        LifecycleAction::HideInsteadOfClose
    );
    // Armed, the engine's lifetime belongs to the app: a destroyed window (a platform path that
    // skirts the close request) must not take the phone's mail down with it.
    assert_eq!(lifecycle_action(true, WindowSignal::MainDestroyed), LifecycleAction::Nothing);
    // Quit reaps, armed or not. There is no cell in which Exit leaves an engine behind.
    assert_eq!(lifecycle_action(true, WindowSignal::Exit), LifecycleAction::StopEngine);
}

// ── The boot decision ────────────────────────────────────────────────────────────────────────

fn probe_ok() -> Result<TailnetIdentity, Problem> {
    Ok(TailnetIdentity {
        dns_name: "mac.tail1234.ts.net".to_string(),
        origin: "https://mac.tail1234.ts.net".to_string(),
        version: "1.86.2".to_string(),
    })
}

#[test]
fn no_setting_and_a_disabled_setting_both_boot_disarmed() {
    let boot = HostBoot::detect_with(None, Some(config::Mode::Local), &probe_ok, None);
    assert!(!boot.armed);
    assert!(boot.spawn.is_none() && boot.problem.is_none());
    let off = config::HostSettings { enabled: false, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(off), Some(config::Mode::Local), &probe_ok, None);
    assert!(!boot.armed && boot.spawn.is_none());
}

#[test]
fn enabled_on_the_wrong_door_is_off_with_its_reason_and_probes_nothing() {
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let probe_must_not_run = || -> Result<TailnetIdentity, Problem> {
        panic!("the probe ran for a door that has no host mode")
    };
    for mode in [Some(config::Mode::Cloud), None] {
        let boot = HostBoot::detect_with(Some(on.clone()), mode, &probe_must_not_run, None);
        assert!(!boot.armed);
        assert_eq!(boot.problem, Some(Problem::LocalDoorRequired));
        assert!(boot.spawn.is_none());
    }
}

#[test]
fn enabled_on_the_local_door_arms_with_the_probed_origin() {
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &probe_ok, None);
    assert!(boot.armed);
    assert_eq!(
        boot.spawn,
        Some(HostSpawn { port: 3311, origin: Some("https://mac.tail1234.ts.net".to_string()), lan: None, assets: None, hold: false })
    );
    assert_eq!(boot.problem, None);
}

#[test]
fn the_packaged_assets_ride_the_armed_spawn() {
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let assets = Some(PathBuf::from("/bundle/resources/host-client"));
    let boot =
        HostBoot::detect_with(Some(on), Some(config::Mode::Local), &probe_ok, assets.clone());
    assert_eq!(boot.spawn.expect("armed").assets, assets);
}

#[test]
fn a_failed_probe_arms_degraded_and_spawns_the_safe_branch() {
    // The user chose an always-on role, so the lifecycle and the tray follow the CHOICE — armed
    // — while the engine spawns WITHOUT the host variables, because a host door with no origin
    // to guard against is a door the engine would refuse anyway. The problem is what the tray
    // and the window report.
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &|| {
        Err(Problem::NotLoggedIn)
    }, None);
    assert!(boot.armed);
    assert!(boot.spawn.is_none());
    assert_eq!(boot.problem, Some(Problem::NotLoggedIn));
}

// ── The constants the guided states hang off ─────────────────────────────────────────────────

#[test]
fn the_download_page_is_the_vendors_and_the_wire_names_are_a_closed_vocabulary() {
    assert_eq!(TAILSCALE_DOWNLOAD_URL, "https://tailscale.com/download");
    // The wire spellings the window's union closes over. A rename here is a rename THERE.
    let names: Vec<&str> = [
        Problem::NoCli,
        Problem::NotRunning,
        Problem::NotLoggedIn,
        Problem::NoDnsName,
        Problem::ServeRefused,
        Problem::ServePortTaken,
        Problem::ServePublic,
        Problem::ServePortUnknown,
        Problem::ServeUnreadable,
        Problem::ServeMoved,
        Problem::ServeEntryLeft,
        Problem::LocalDoorRequired,
        Problem::EngineNotServing,
        Problem::ListenerPending,
        Problem::ListenerSkipped,
        Problem::ListenerFailed,
        Problem::HostConfigInvalid,
    ]
    .iter()
    .map(|p| p.as_str())
    .collect();
    assert_eq!(
        names,
        [
            "no-cli",
            "not-running",
            "not-logged-in",
            "no-dns-name",
            "serve-refused",
            "serve-port-taken",
            "serve-public",
            "serve-port-unknown",
            "serve-unreadable",
            "serve-moved",
            "serve-entry-left",
            "local-door-required",
            "engine-not-serving",
            "listener-pending",
            "listener-skipped",
            "listener-failed",
            "host-config-invalid",
        ]
    );
}

// ── The publication order: no route until the engine holds the port ──────────────────────────

use std::cell::Cell;
use std::sync::atomic::{AtomicU32, AtomicU64};
use std::time::Duration;

/// An armed runtime with no app behind it. The publication path under test reads the ENGINE
/// through an injected poll and the CLI through an injected runner, so the shell here is inert
/// scaffolding — only the generation, the lock and the flags are real.
fn armed_runtime() -> HostRuntime<tauri::Wry> {
    armed_runtime_at(None)
}

/// The same, with a place for `host.json` — what the stand-down's record step writes to.
fn armed_runtime_at(settings_path: Option<PathBuf>) -> HostRuntime<tauri::Wry> {
    HostRuntime {
        shell: Arc::new(engine::Shell::inert_for_tests()),
        settings_path,
        armed: AtomicBool::new(true),
        generation: AtomicU64::new(0),
        published: AtomicBool::new(false),
        serve_ops: Mutex::new(()),
        port: Mutex::new(Some(3311)),
        origin: Mutex::new(None),
        tailnet_port: Mutex::new(None),
        entry: Mutex::new(TailnetEntry::Gone),
        entry_name: Mutex::new(None),
        left: Mutex::new(Vec::new()),
        account: Mutex::new(None),
        unread: AtomicU32::new(0),
        tailnet: AtomicBool::new(true),
        lan: Mutex::new(None),
        problem: Mutex::new(None),
        notice: Mutex::new(None),
        tray: Mutex::new(None),
    }
}

fn listening(port: u16) -> ListenerPoll {
    ListenerPoll::Waiting(Some(HostSignal::Listening { port }))
}

#[test]
fn no_route_is_published_until_the_engine_holds_the_port() {
    // THE ORDER IS THE SECURITY PROPERTY. `tailscale serve` proxies onto the loopback port for
    // WHATEVER is listening there; published before the engine's bind, a route would expose an
    // unrelated loopback service to the whole tailnet — and keep exposing it after the engine's
    // bind then failed. So a failed listener must mean the runner was NEVER CALLED.
    //
    // Watched failing: reorder `publish_when_listening_with` to run serve before the await and
    // this test names the invocation that ran.
    let runtime = armed_runtime();
    let cli = FakeCli::answering(|_| ran(0, ""));
    let outcome = runtime.publish_when_listening_with(
        MAC_ORIGIN,
        3311,
        0,
        3,
        Duration::ZERO,
        &|| ListenerPoll::Waiting(Some(HostSignal::Failed)),
        &nobody_listens,
        &|args| cli.run(args),
    );
    assert_eq!(outcome, Err(Problem::ListenerFailed));
    assert!(cli.calls.borrow().is_empty(), "a route was published for a listener that failed");
    assert!(!runtime.published.load(Ordering::SeqCst));
}

#[test]
fn a_publication_whose_generation_moved_publishes_nothing() {
    // The disarm race: a publication scheduled at launch (or by a slow arm) must lose to a
    // stand-down that happened while it waited — otherwise the shell reports host mode off
    // while Tailscale still proxies the port. The stand-down bumps the generation; a
    // publication carrying the old one runs NOTHING.
    let runtime = armed_runtime();
    runtime.generation.fetch_add(1, Ordering::SeqCst); // the stand-down happened
    let cli = FakeCli::answering(|_| ran(0, ""));
    let outcome = runtime.publish_when_listening_with(
        MAC_ORIGIN,
        3311,
        0, // started under the old generation
        1,
        Duration::ZERO,
        &|| listening(3311),
        &nobody_listens,
        &|args| cli.run(args),
    );
    assert_eq!(outcome, Ok(false));
    assert!(cli.calls.borrow().is_empty(), "a stale publication ran the CLI");
    assert!(!runtime.published.load(Ordering::SeqCst));
}

#[test]
fn a_current_publication_runs_the_pinned_invocation_once_and_marks_published() {
    let runtime = armed_runtime();
    let tailnet = Tailnet::publishing(serde_json::json!({}));
    let outcome = runtime.publish_when_listening_with(
        MAC_ORIGIN,
        3311,
        0,
        1,
        Duration::ZERO,
        &|| listening(3311),
        &nobody_listens,
        &|args| tailnet.run(args),
    );
    assert_eq!(outcome, Ok(true));
    assert_eq!(tailnet.changes.borrow().as_slice(), [serve_arm_args(443, 3311).to_vec()]);
    assert!(runtime.published.load(Ordering::SeqCst));
}

#[test]
fn a_listener_on_a_different_port_never_publishes() {
    // Configuration drift: the engine announced a bind, on a port this arming did not ask for.
    // A route onto the asked-for port would proxy whatever else sits there.
    let runtime = armed_runtime();
    let cli = FakeCli::answering(|_| ran(0, ""));
    let outcome = runtime.publish_when_listening_with(
        MAC_ORIGIN,
        3311,
        0,
        1,
        Duration::ZERO,
        &|| listening(4400),
        &nobody_listens,
        &|args| cli.run(args),
    );
    assert_eq!(outcome, Err(Problem::HostConfigInvalid));
    assert!(cli.calls.borrow().is_empty());
}

#[test]
fn a_serve_refusal_after_a_good_listener_is_typed_and_unpublished() {
    let runtime = armed_runtime();
    let cli = FakeCli::answering(|_| ran(1, ""));
    let outcome = runtime.publish_when_listening_with(
        MAC_ORIGIN,
        3311,
        0,
        1,
        Duration::ZERO,
        &|| listening(3311),
        &nobody_listens,
        &|args| cli.run(args),
    );
    assert_eq!(outcome, Err(Problem::ServeRefused));
    assert!(!runtime.published.load(Ordering::SeqCst));
}

// ── Waiting on the listener ──────────────────────────────────────────────────────────────────

#[test]
fn the_wait_reads_every_signal_and_expiry_is_pending() {
    assert_eq!(await_listening_with(1, Duration::ZERO, &|| listening(3311)), Ok(3311));
    assert_eq!(
        await_listening_with(1, Duration::ZERO, &|| ListenerPoll::Waiting(Some(
            HostSignal::Skipped
        ))),
        Err(Problem::ListenerSkipped)
    );
    assert_eq!(
        await_listening_with(1, Duration::ZERO, &|| ListenerPoll::Waiting(Some(
            HostSignal::ConfigInvalid
        ))),
        Err(Problem::HostConfigInvalid)
    );
    assert_eq!(
        await_listening_with(1, Duration::ZERO, &|| ListenerPoll::EngineGone),
        Err(Problem::EngineNotServing)
    );
    // Nothing said within the budget is PENDING — armed, unpublished, safe — never a route.
    assert_eq!(
        await_listening_with(3, Duration::ZERO, &|| ListenerPoll::Waiting(None)),
        Err(Problem::ListenerPending)
    );
}

#[test]
fn a_listener_that_takes_a_few_polls_is_still_found() {
    let polls = Cell::new(0u32);
    let outcome = await_listening_with(5, Duration::ZERO, &|| {
        polls.set(polls.get() + 1);
        if polls.get() < 3 {
            ListenerPoll::Waiting(None)
        } else {
            listening(3311)
        }
    });
    assert_eq!(outcome, Ok(3311));
    assert_eq!(polls.get(), 3);
}

// ── The LAN fallback: the spawn's optional halves, the boot's no-Tailscale branch ────────────

#[test]
fn a_lan_only_spawn_composes_mode_port_and_lan_and_no_origin() {
    // The no-Tailscale path: the probe found nothing, the operator chose an interface. The
    // engine must NOT receive OHMAIL_HOST_ORIGIN (there is no served origin to allow-list) and
    // MUST receive the LAN address verbatim.
    let spawn = HostSpawn {
        port: 3311,
        origin: None,
        lan: Some("192.168.1.23".to_string()),
        assets: None, hold: false,
    };
    let pairs = env_for(&HostPlan::Armed(spawn.clone()));
    assert_eq!(pairs.len(), 3);
    let env = env_map(&pairs);
    assert_eq!(env.get("OHMAIL_HOST_MODE").map(String::as_str), Some("1"));
    assert_eq!(env.get("OHMAIL_HOST_PORT").map(String::as_str), Some("3311"));
    assert_eq!(env.get("OHMAIL_LAN_BIND").map(String::as_str), Some("192.168.1.23"));
    assert!(env.get("OHMAIL_HOST_ORIGIN").is_none());
}

#[test]
fn a_tailnet_spawn_with_a_lan_choice_carries_both_doors() {
    let spawn = HostSpawn {
        port: 3311,
        origin: Some("https://mac.tail1234.ts.net".to_string()),
        lan: Some("10.0.0.7".to_string()),
        assets: None, hold: false,
    };
    let env = env_map(&env_for(&HostPlan::Armed(spawn.clone())));
    assert_eq!(
        env.get("OHMAIL_HOST_ORIGIN").map(String::as_str),
        Some("https://mac.tail1234.ts.net")
    );
    assert_eq!(env.get("OHMAIL_LAN_BIND").map(String::as_str), Some("10.0.0.7"));
}

#[test]
fn a_failed_probe_with_a_lan_choice_still_spawns_the_lan_door_and_keeps_the_problem() {
    // The fallback's whole point: no Tailscale, same-network access anyway. Armed, the LAN-only spawn
    // exists — origin None, the chosen address riding — and the tailnet problem is REPORTED
    // rather than swallowed, because the user also asked for a tailnet half that is not serving.
    let on = config::HostSettings {
        enabled: true,
        port: 3311,
        lan: Some("192.168.1.23".to_string()),
        published: None,
        tailnet_port: None,
        tailnet_entry: TailnetEntry::Gone,
        tailnet: true, tailnet_name: None, tailnet_left: Vec::new()
    };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &|| {
        Err(Problem::NoCli)
    }, None);
    assert!(boot.armed);
    assert_eq!(boot.problem, Some(Problem::NoCli));
    assert_eq!(boot.lan.as_deref(), Some("192.168.1.23"));
    assert_eq!(
        boot.spawn,
        Some(HostSpawn {
            port: 3311,
            origin: None,
            lan: Some("192.168.1.23".to_string()),
            assets: None, hold: false,
        })
    );
}

#[test]
fn a_failed_probe_without_a_lan_choice_still_spawns_nothing() {
    // The pre-LAN contract, re-pinned beside its new sibling: with neither a tailnet identity
    // nor a LAN choice there is no door anybody could reach, so the safe branch spawns the
    // engine with no host variables at all.
    let on = config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &|| {
        Err(Problem::NoCli)
    }, None);
    assert!(boot.armed && boot.spawn.is_none());
    assert_eq!(boot.problem, Some(Problem::NoCli));
}

#[test]
fn the_lan_choice_rides_a_healthy_tailnet_boot_too() {
    let on = config::HostSettings {
        enabled: true,
        port: 3311,
        lan: Some("10.0.0.7".to_string()),
        published: None,
        tailnet_port: None,
        tailnet_entry: TailnetEntry::Gone,
        tailnet: true, tailnet_name: None, tailnet_left: Vec::new()
    };
    let boot = HostBoot::detect_with(Some(on), Some(config::Mode::Local), &probe_ok, None);
    let spawn = boot.spawn.expect("armed");
    assert_eq!(spawn.origin.as_deref(), Some("https://mac.tail1234.ts.net"));
    assert_eq!(spawn.lan.as_deref(), Some("10.0.0.7"));
    assert_eq!(boot.problem, None);
}

// ── The LAN signal: its own slot, its own grammar ─────────────────────────────────────────────

#[test]
fn lan_signal_lines_parse_into_their_own_vocabulary() {
    assert_eq!(
        lan_signal_of_line(r#"{"event":"host_lan_listening","address":"192.168.1.23","port":3311}"#),
        Some(LanSignal::Listening { port: 3311 })
    );
    assert_eq!(
        lan_signal_of_line(r#"{"event":"host_lan_listen_failed"}"#),
        Some(LanSignal::Failed)
    );
    assert_eq!(
        lan_signal_of_line(r#"{"event":"host_lan_config_invalid"}"#),
        Some(LanSignal::ConfigInvalid)
    );
    assert_eq!(
        lan_signal_of_line(r#"{"event":"host_lan_skipped"}"#),
        Some(LanSignal::ConfigInvalid)
    );
    // Garbage ports and everything else stay None.
    assert_eq!(lan_signal_of_line(r#"{"event":"host_lan_listening","port":0}"#), None);
    assert_eq!(lan_signal_of_line(r#"{"event":"host_lan_firewall_blocked","port":0}"#), None);
    assert_eq!(lan_signal_of_line(r#"{"event":"host_listening","port":3311}"#), None);
    assert_eq!(lan_signal_of_line("plain text"), None);
}

/// THE BLOCKED ARM — bound, serving, and the machine's own firewall admitting nothing.
///
/// Without this arm the line parses to `None`, the slot keeps the `host_lan_listening` that
/// arrived a moment earlier, and the pane goes on saying "serving" over a door no phone can
/// reach — the exact overclaim the engine went to the trouble of detecting, folded back into a
/// flattering default. That is the same shape as `CredentialState::parse`'s `Unknown` mapping,
/// and it is why a new engine state is never only a TypeScript change.
#[test]
fn a_firewalled_lan_door_parses_as_blocked_and_is_still_a_listening_socket() {
    assert_eq!(
        lan_signal_of_line(r#"{"event":"host_lan_firewall_blocked","port":6245,"reason":"…"}"#),
        Some(LanSignal::Blocked { port: 6245 })
    );
    // It arrives AFTER the listening line and outranks it: the door is up either way, and this
    // one carries the fact the earlier line could not know.
    let listening = lan_signal_of_line(r#"{"event":"host_lan_listening","port":6245}"#);
    let blocked = lan_signal_of_line(r#"{"event":"host_lan_firewall_blocked","port":6245}"#);
    assert_eq!(listening, Some(LanSignal::Listening { port: 6245 }));
    assert_ne!(listening, blocked);
    // And it is NOT a bind failure. Nothing about the app went wrong.
    assert_ne!(blocked, Some(LanSignal::Failed));

    // THE TRAY'S QUESTION IS NOT THE SOCKET'S, and this calls the SHIPPED predicate.
    //
    // `lan_serves_network` gates the tray line "Serving your network only". A first draft widened
    // it to include `Blocked` on the reasoning that the door is genuinely up, which made the tray
    // claim service to a network that could not reach it.
    //
    // The first version of this assertion re-implemented the match here instead of calling the
    // real thing, and **widening the real thing left it green** — a guard that watched a copy of
    // itself. That is why the predicate is now a free function and why this line calls it.
    assert!(lan_serves_network(listening));
    assert!(
        !lan_serves_network(blocked),
        "a firewalled door must not read as serving a network"
    );
}

#[test]
fn the_two_signal_slots_never_read_each_others_lines() {
    // One launch can hold BOTH listeners, and the tailnet publication gates on the loopback
    // slot — a LAN line read into it would publish a route against the wrong evidence.
    let lan_line = r#"{"event":"host_lan_listening","address":"192.168.1.23","port":3311}"#;
    assert_eq!(signal_of_line(lan_line), None);
    let host_line = r#"{"event":"host_listening","port":3311}"#;
    assert_eq!(lan_signal_of_line(host_line), None);
    assert_eq!(signal_of_line(host_line), Some(HostSignal::Listening { port: 3311 }));
}

// ── The armed spawn's environment is EXACTLY the spawn's pairs — inherited values cleared ─────

#[test]
fn an_armed_spawn_unsets_every_host_variable_it_does_not_define() {
    // `Launch.env` OVERLAYS the shell's own inherited environment (engine.rs applies `unset`
    // first, then `env`), so a pair the spawn merely OMITS would otherwise be filled by a stale
    // value in the desktop's own environment — an inherited OHMAIL_LAN_BIND opening a LAN
    // listener the UI reports as off, or an inherited OHMAIL_HOST_ORIGIN steering a LAN-only
    // arming's request guard. The contract: an armed extension unsets ALL host variables, and
    // the ones the spawn defines come back through `env` (remove-first-then-set).
    let lan_only = HostSpawn {
        port: 3311,
        origin: None,
        lan: Some("192.168.1.23".to_string()),
        assets: None, hold: false,
    };
    let extended =
        extend_plan(Plan::Spawn(a_launch()), Some(config::Mode::Local), Some(&HostPlan::Armed(lan_only)));
    let Plan::Spawn(launch) = extended else { panic!("the plan stopped spawning") };
    for var in ["OHMAIL_HOST_MODE", "OHMAIL_HOST_PORT", "OHMAIL_HOST_ORIGIN", "OHMAIL_LAN_BIND", "OHMAIL_HOST_ASSETS"] {
        assert!(
            launch.unset.iter().any(|k| k == var),
            "{var} must be cleared from the inherited environment on an armed spawn"
        );
    }
    // The defined pairs still arrive — remove-first-then-set keeps the composed values.
    let env = env_map(&launch.env);
    assert_eq!(env.get("OHMAIL_LAN_BIND").map(String::as_str), Some("192.168.1.23"));
    assert!(env.get("OHMAIL_HOST_ORIGIN").is_none());
}

// ── A STAND-DOWN IS COMPLETE, AND IT FAILS TOWARDS OFF ───────────────────────────────────────
//
// The acceptance for turning hosting off is THE LISTENER — a connect to the port refused — and
// never `host.json` and never the armed flag. The world step the real stand-down fills with
// `set_host_plan(Held)` + `replan()` is filled here with a real socket being closed, so a body
// that returns on a failed write leaves that socket answering and the case names it. Two things
// are held: the world goes away in EVERY case, and what is on disk when it goes is a file that
// does not host — so the crash the order is chosen for cannot bring hosting back. The engine's
// own replan is beyond a unit test's reach; what a unit test CAN hold is that nothing may stand
// between the person's press and the world going away.

use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};

/// A stand-in for the engine's host door: a real loopback socket, and the port it holds.
fn a_live_socket() -> (TcpListener, u16) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
    let port = listener.local_addr().expect("the bound address").port();
    (listener, port)
}

/// Whether anything answers on that port right now. A refused connect is the stand-down's
/// acceptance; a successful one is a listener still up.
fn socket_answers(port: u16) -> bool {
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().expect("a loopback address");
    match TcpStream::connect_timeout(&addr, Duration::from_millis(250)) {
        Ok(stream) => {
            let _ = stream.shutdown(Shutdown::Both);
            true
        }
        Err(_) => false,
    }
}

/// Whether the port REFUSES a connect within `within`, polled rather than asked once. On a loaded
/// runner one connect right after the drop read a listener as still up (rc4 x86, 2026-09-23); the
/// likeliest holder is a child a concurrent test forked, which keeps the fd until its exec. A
/// listener that is really up answers every attempt for the whole bound.
fn socket_refuses_within(port: u16, within: Duration) -> bool {
    let deadline = std::time::Instant::now() + within;
    loop {
        if !socket_answers(port) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A directory of this test's own, named for the case so two cases cannot share one, holding the
/// `host.json` an ARMED install has: `enabled: true`. Seeded rather than absent because an absent
/// file reads as disabled, which would let a stand-down that wrote nothing pass for one that did.
fn a_settings_dir(case: &str) -> (PathBuf, PathBuf) {
    let dir = std::env::temp_dir()
        .join(format!("ohmail-host-standdown-{}-{case}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("mkdir");
    let path = dir.join("host.json");
    config::write_host(&path, &config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() })
        .expect("seed the armed setting");
    (dir, path)
}

/// Close the setting to writes, so the record step meets a real refusal from the operating
/// system with the operating system's own words.
///
/// The bite is in a DIFFERENT PLACE on each platform, and a seal in the wrong place is a no-op
/// that lets both cases pass for the wrong reason — which is what they did on Windows until
/// 0.19.1. `write_private` stages a sibling and renames it over the target, so on Unix taking the
/// DIRECTORY's write bit away refuses the staging open. Windows honours the readonly attribute
/// for FILES and not for directories, and `fs::rename` there is `MoveFileExW`, which refuses to
/// replace a readonly TARGET — so the seal goes on `host.json` itself. Both arms fail loudly if
/// there is nothing to seal: a seal that could not bite must refuse, never shrug.
fn seal(dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(dir).expect("stat").permissions();
        perms.set_mode(0o500);
        std::fs::set_permissions(dir, perms).expect("chmod");
    }
    #[cfg(windows)]
    {
        let path = dir.join(config::HOST_FILE_NAME);
        let mut perms =
            std::fs::metadata(&path).expect("the setting to seal").permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms).expect("set readonly");
    }
}

fn unseal_and_remove(dir: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = std::fs::metadata(dir).expect("stat").permissions();
        perms.set_mode(0o700);
        let _ = std::fs::set_permissions(dir, perms);
    }
    // `remove_dir_all` refuses a readonly file on Windows, so the attribute comes off first.
    #[cfg(windows)]
    {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    let mut perms = meta.permissions();
                    if perms.readonly() {
                        perms.set_readonly(false);
                        let _ = std::fs::set_permissions(entry.path(), perms);
                    }
                }
            }
        }
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_stand_down_whose_setting_cannot_be_saved_still_takes_the_listener_away() {
    // ── THE DEFECT THIS PINS SHUT ───────────────────────────────────────────────────────────
    // With LAN hosting live, press Turn off on a machine where `host.json` cannot be written:
    // the old body marked host mode off, cleared the NEXT spawn's host settings and returned
    // the write error BEFORE the engine was replaced. The running engine went on serving paired
    // devices over the LAN while the window read the runtime and reported hosting OFF.
    let (dir, path) = a_settings_dir("unwritable");
    // The write fails for a real reason, from the operating system, in a real directory.
    seal(&dir);

    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    let (socket, port) = a_live_socket();
    assert!(socket_answers(port), "the stand-in listener never came up");
    let world = RefCell::new(Some(socket));

    let withdrawn = stand_down_with(
        &host,
        &|_| ran(0, "{}"),
        &|| {},
        &|_held| {
            // What the real one does here is `set_host_plan(Held)` + `replan()`; what this one
            // does is close the socket. Both answer the same question: is anything listening?
            drop(world.borrow_mut().take());
        },
    );

    assert_eq!(withdrawn, None, "the tailnet withdrawal answered cleanly");
    assert!(
        socket_refuses_within(port, Duration::from_secs(5)),
        "hosting reports off while a listener is still up"
    );
    assert!(!host.armed());

    // And the failure is a SENTENCE, not a swallowed error: the pane renders this.
    let state = host.state_json(None);
    let notice = state["notice"].as_str().expect("a failed record with nothing said about it");
    assert!(notice.starts_with("Hosting is off now."), "{notice}");
    assert!(notice.contains("could not be saved"), "{notice}");
    assert!(notice.contains("may come back at the next start"), "{notice}");
    assert_eq!(state["enabled"], serde_json::json!(false));
    // And the file really did not take the write — which is what the sentence is about.
    assert_eq!(config::read_host(&path).map(|h| h.enabled), Some(true));

    unseal_and_remove(&dir);
}

#[test]
fn an_ordinary_stand_down_stops_serving_and_says_nothing_it_does_not_have_to() {
    // THE POSITIVE CONTROL. A stand-down that refuses everything would pass the case above; this
    // is the ordinary Turn off — the listener goes, the setting saves, and there is no sentence
    // because nothing went wrong.
    let (dir, path) = a_settings_dir("writable");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    let (socket, port) = a_live_socket();
    let world = RefCell::new(Some(socket));
    let reported_at_the_world_step = RefCell::new(serde_json::Value::Null);

    let withdrawn = stand_down_with(
        &host,
        &|_| ran(0, "{}"),
        &|| {},
        &|_held| {
            /* WHAT THE PANE WOULD BE TOLD WHILE THE LISTENER IS GOING. `host_state` answers off
               on the armed flag, and the pane polls it: the flag may not flip until the world
               step has returned, or the window is told hosting is off about an install still
               serving — the same false state the failed write used to leave for ever. */
            *reported_at_the_world_step.borrow_mut() = host.state_json(None);
            drop(world.borrow_mut().take());
        },
    );

    assert_eq!(
        reported_at_the_world_step.borrow()["enabled"],
        serde_json::json!(true),
        "the runtime reported hosting off while the listener was still up"
    );

    assert_eq!(withdrawn, None);
    assert!(
        socket_refuses_within(port, Duration::from_secs(5)),
        "the ordinary stand-down left a listener up"
    );
    let state = host.state_json(None);
    assert!(state["notice"].is_null(), "a sentence about a write that worked");
    assert_eq!(state["enabled"], serde_json::json!(false));
    assert_eq!(
        config::read_host(&path).map(|h| h.enabled),
        Some(false),
        "the setting was not written"
    );
    unseal_and_remove(&dir);
}

#[test]
fn a_stand_down_records_the_published_port_and_hands_it_to_the_world_step() {
    // The runtime half of the hold. The record is what carries the port across a quit, and the
    // world step is what carries it into the replacement engine — so both are measured here,
    // from one real `stand_down_with` over a writable settings file.
    //
    // Watched failing: write `published: None` in the record block and the file reads nothing;
    // pass `None` to `world_off` and the world step is handed no port.
    let (dir, path) = a_settings_dir("holds-the-port");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    let (socket, port) = a_live_socket();
    let world = RefCell::new(Some(socket));
    let handed: RefCell<Option<Option<u16>>> = RefCell::new(None);

    let _ = stand_down_with(
        &host,
        &|_| ran(0, "{}"),
        &|| {},
        &|held| {
            *handed.borrow_mut() = Some(held);
            drop(world.borrow_mut().take());
        },
    );

    // 3311 is the port `armed_runtime_at` is serving on — the runtime's own, not a constant
    // repeated here: a stand-down holds what THIS install published.
    assert_eq!(handed.borrow().expect("the world step never ran"), Some(3311));
    let settings = config::read_host(&path).expect("the setting was not written");
    assert_eq!(settings.enabled, false);
    assert_eq!(settings.published, Some(3311));
    // …and what the NEXT launch does with exactly that file: hold the port, arm nothing.
    assert_eq!(
        HostBoot::detect_with(Some(settings), Some(config::Mode::Local), &probe_ok, None).plan(),
        Some(HostPlan::Held(3311))
    );
    assert!(
        socket_refuses_within(port, Duration::from_secs(5)),
        "the listener outlived the stand-down"
    );

    unseal_and_remove(&dir);
}

#[test]
fn the_record_is_written_before_the_world_so_a_crash_between_them_cannot_host() {
    // ── CONTROL (d): WHICH WAY THIS FAILS ───────────────────────────────────────────────────
    //
    // Both orders leave a gap between the setting and the listener. This one leaves it on the
    // safe side: at the moment the world step runs, `host.json` already says off, so anything
    // that kills the app from here on — the crash the gap is about — leaves a file the next
    // launch reads as disabled, and the listener dies with the shell. The reverse order leaves
    // `enabled: true` across the whole of `replan`'s blocking window (a stop grace and a
    // respawn), and a crash there brings the LAN listener back at the next start with no
    // sentence anywhere.
    //
    // The crash is not simulated; what it would leave IS. The world step reads the setting as it
    // stands at that instant and the boot decision — the real one, `HostBoot::detect_with` — is
    // asked what the next launch would do with it.
    //
    // Watched failing: move the record block below `world_off()` and this reads `enabled: true`
    // at the world step and an ARMED boot.
    let (dir, path) = a_settings_dir("crash-gap");
    let host = Arc::new(armed_runtime_at(Some(path.clone())));
    let (socket, port) = a_live_socket();
    let world = RefCell::new(Some(socket));
    let at_the_world_step: RefCell<Option<Option<config::HostSettings>>> = RefCell::new(None);

    let _ = stand_down_with(
        &host,
        &|_| ran(0, "{}"),
        &|| {},
        &|_held| {
            *at_the_world_step.borrow_mut() = Some(config::read_host(&path));
            drop(world.borrow_mut().take());
        },
    );

    let settings = at_the_world_step
        .borrow_mut()
        .take()
        .expect("the world step never ran");
    assert_eq!(
        settings.as_ref().map(|h| h.enabled),
        Some(false),
        "the setting still says enabled where a crash would leave it"
    );
    // What the next launch would do with exactly that file.
    let boot = HostBoot::detect_with(settings, Some(config::Mode::Local), &probe_ok, None);
    assert!(!boot.armed, "a crash in the gap comes back hosting");
    assert!(boot.spawn.is_none());
    assert!(
        socket_refuses_within(port, Duration::from_secs(5)),
        "the listener outlived the stand-down"
    );

    unseal_and_remove(&dir);
}

#[test]
fn the_shell_transition_stands_down_in_the_same_order_and_leaves_a_disarmed_install_alone() {
    // The other way in: a door switch or a sign-out. Same body, same order — and the same
    // sentence when the record cannot be saved, because "best effort" may not mean "serving".
    let (dir, path) = a_settings_dir("transition");
    seal(&dir);

    let host = Arc::new(armed_runtime_at(Some(path)));
    let (socket, port) = a_live_socket();
    let world = RefCell::new(Some(socket));
    let stood = stand_down_on_shell_transition_with(
        &host,
        &|_| ran(0, "{}"),
        &|| {},
        &|_held| { drop(world.borrow_mut().take()); },
        "the install is switching to a door with no host listener",
    );
    assert!(stood, "an armed install must stand down on a shell transition");
    assert!(
        socket_refuses_within(port, Duration::from_secs(5)),
        "the door switch left the host listener up"
    );
    let notice = host.state_json(None)["notice"].as_str().map(str::to_string);
    assert!(
        notice.as_deref().unwrap_or("").contains("could not be saved"),
        "the transition swallowed the failed record: {notice:?}"
    );

    // A DISARMED install is left alone — the early return that keeps a door switch on a machine
    // that never hosted from touching anything.
    let quiet = Arc::new(armed_runtime_at(None));
    quiet.armed.store(false, Ordering::SeqCst);
    let (socket, port) = a_live_socket();
    let untouched = RefCell::new(Some(socket));
    let stood = stand_down_on_shell_transition_with(
        &quiet,
        &|_| -> CliResult { panic!("the CLI ran for an install that was not hosting") },
        &|| { panic!("the app was asked to change for an install that was not hosting"); },
        &|_held| { drop(untouched.borrow_mut().take()); },
        "a door switch on an install that never hosted",
    );
    assert!(!stood);
    assert!(socket_answers(port), "a disarmed install's stand-down touched the world");

    unseal_and_remove(&dir);
}

// ── A refused pairing puts host mode back ────────────────────────────────────────────────────

/// A runtime as a provisional switch's stand-down leaves it: disarmed, nothing published.
fn stood_down_runtime() -> Arc<HostRuntime<tauri::Wry>> {
    let host = Arc::new(armed_runtime());
    host.armed.store(false, Ordering::SeqCst);
    host
}

fn armed_setting(lan: Option<&str>) -> config::HostSettings {
    config::HostSettings { enabled: true, port: 3311, lan: lan.map(str::to_string), published: None, tailnet_port: None, tailnet_entry: TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() }
}

#[test]
fn a_restored_pairing_re_arms_host_mode_with_the_engine_first_and_the_route_last() {
    // THE ARMING'S ORDER, again, on the way back from a refused pairing: the engine replaced WITH
    // its host door, then start-at-login and the tray, and the tailnet route last, under the
    // arming's own generation.
    let host = stood_down_runtime();
    let boot = HostBoot::detect_with(Some(armed_setting(None)), Some(config::Mode::Local), &probe_ok, None);
    let order = RefCell::new(Vec::<String>::new());
    let armed = rearm_with(
        &host,
        boot,
        &|| order.borrow_mut().push("app".into()),
        &|plan| {
            let port = match plan { Some(HostPlan::Armed(s)) => s.port, other => panic!("not an armed plan: {other:?}") };
            order.borrow_mut().push(format!("world {port}"));
        },
        &|origin, port, generation| {
            assert_eq!(origin, MAC_ORIGIN);
            order.borrow_mut().push(format!("publish {port} gen {generation}"));
            Ok(true)
        },
    );
    assert!(armed && host.armed());
    let generation = host.generation.load(Ordering::SeqCst);
    assert_eq!(*order.borrow(), vec!["world 3311".to_string(), "app".into(), format!("publish 3311 gen {generation}")]);
    let state = host.state_json(None);
    assert_eq!(state["port"], serde_json::json!(3311));
    assert_eq!(state["origin"], serde_json::json!("https://mac.tail1234.ts.net"));
}

#[test]
fn a_restore_publishes_nothing_without_an_identity_and_arms_nothing_from_an_off_setting() {
    // LAN-only (the tailnet probe fails, a LAN address is chosen): the engine comes back with its
    // LAN door and NO route is published; the tailnet's problem is what the pane is told.
    let host = stood_down_runtime();
    let no_tailnet = || -> Result<TailnetIdentity, Problem> { Err(Problem::NotRunning) };
    let boot = HostBoot::detect_with(Some(armed_setting(Some("192.168.1.24"))), Some(config::Mode::Local), &no_tailnet, None);
    let worlds = Cell::new(0);
    assert!(rearm_with(&host, boot, &|| {}, &|_| worlds.set(worlds.get() + 1), &|_, _, _| panic!("published without an identity")));
    assert_eq!(worlds.get(), 1);
    assert_eq!(host.state_json(None)["problem"], serde_json::json!("not-running"));

    // A restored setting that does not arm (off, or not the local door) touches nothing at all.
    let quiet = stood_down_runtime();
    for (setting, mode) in [
        (config::HostSettings { enabled: false, ..armed_setting(None) }, Some(config::Mode::Local)),
        (armed_setting(None), Some(config::Mode::Cloud)),
    ] {
        let boot = HostBoot::detect_with(Some(setting), mode, &probe_ok, None);
        assert!(!rearm_with(&quiet, boot, &|| panic!("app side"), &|_| panic!("world"), &|_, _, _| panic!("publish")));
    }
    assert!(!quiet.armed());
}

// ── Which replacement tells the engine it is a restart ───────────────────────────────────────

/// The frames the stand-in engine read before one respawn replaced it. The shell runs the `record`
/// engine, the replacement is inert, and `replan` has stopped (and reaped) the old one by the time
/// the respawn returns, so its record is complete.
fn frames_read_before(respawn: &dyn Fn(&HostRuntime<tauri::Wry>)) -> Vec<serde_json::Value> {
    use crate::engine::tests::{unhurried, wait_for, Fixture};
    let _live = crate::inherited_fds::tests::live_process();
    let fixture = Fixture::new("host-respawn");
    let mut host = armed_runtime();
    host.shell = Arc::new(engine::Shell::around(engine::Engine::spawn_with(fixture.launch("record"), unhurried())));
    wait_for(
        || matches!(host.shell.engine().state(), EngineState::Serving { .. }),
        std::time::Duration::from_secs(20),
        "the engine to announce itself",
    );
    engine::plan_double::next(|| Plan::Inert(EngineState::Stopped));
    respawn(&host);
    assert_eq!(fixture.exits(), 1, "the replaced engine did not leave: {:?}", fixture.frames());
    fixture.frames()
}

/// ARMING, DISARMING AND THE RE-ARM AFTER A REFUSED PAIRING bring the same local door back from the
/// same data directory, so each tells the engine it is a restart and the organizer claim is kept.
#[test]
fn arming_disarming_and_rearming_tell_the_engine_it_is_a_restart() {
    use crate::engine::tests::is_the_restart_frame;
    let spawn = || HostSpawn { port: 3311, origin: None, lan: None, assets: None, hold: false };
    let respawns: [(&str, Box<dyn Fn(&HostRuntime<tauri::Wry>)>); 3] = [
        ("arm", Box::new(move |h| respawn_armed(h, spawn()))),
        ("disarm", Box::new(|h| respawn_disarmed(h, Some(3311)))),
        ("rearm", Box::new(move |h| respawn_rearmed(h, Some(HostPlan::Armed(spawn()))))),
    ];
    for (what, respawn) in respawns {
        let frames = frames_read_before(&*respawn);
        assert!(frames.last().is_some_and(is_the_restart_frame), "{what}: {frames:?}");
    }
}

/// A STAND-DOWN BECAUSE THE SHELL IS MOVING — a switch away from the local door, or a sign-out — is
/// a quit: nothing local organizes next, so the engine is told nothing and gives its claim back.
#[test]
fn a_stand_down_for_a_shell_transition_is_a_quit_and_tells_the_engine_nothing() {
    let frames = frames_read_before(&|h| respawn_for_shell_transition(h, Some(3311)));
    assert_eq!(frames, Vec::<serde_json::Value>::new(), "a switch-away or sign-out kept the claim");
}

/// The tailnet route is one per computer. A preview that armed it would take an installed
/// ohmail's, so it refuses, and the released app is not asked the question.
#[test]
fn a_preview_does_not_take_this_computers_tailnet_route() {
    assert!(preview_arm_refusal(true).is_some_and(|why| why.contains("preview")));
    assert_eq!(preview_arm_refusal(false), None);
}
