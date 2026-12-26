// THE COMMANDS THE WINDOW MAY CALL — declared here, or no capability can grant them.
//
// Tauri resolves a capability against a manifest built at compile time, and a command that is not
// named here has no `allow-…` permission for anything to reference. That makes this list the real
// boundary rather than the capability files: it is not possible to grant what was never declared.
//
// It is conditional on the same feature that compiles the engine's lifetime in, and the two halves
// have to agree. With the feature off this declares nothing, `main.rs` registers no handler and no
// capability is added, so the published shell's window can still call nothing at all — a property
// of the binary rather than of a list somebody could edit. A build script reads a feature as
// `CARGO_FEATURE_<NAME>`, upper-cased with hyphens turned into underscores.
/// Every command the window may call — the whole list, in one place.
///
/// Each name here becomes an `allow-…`/`deny-…` permission pair in the manifest tauri compiles;
/// `LOCAL_ENGINE_CAPABILITY` in `engine.rs` grants the `allow-…` half at runtime. The two lists
/// have to agree, and the failure when they do not is NOT a refused command: tauri resolves a
/// runtime capability with an internal `unwrap()`, so a granted permission this list never
/// produced used to be an abort at launch, on every install, before the window existed — 0.9.7
/// shipped exactly that, with `open_external`/`open_attachment` granted and not declared. Two
/// defences now, one at each end: this list is baked into the binary (`OHMAIL_WINDOW_COMMANDS`
/// below) so `engine.rs` checks the grant BEFORE tauri sees it and degrades instead of dying,
/// and `every_granted_permission_is_declared_by_the_build` in `engine_tests.rs` holds the two
/// lists together at test time.
const WINDOW_COMMANDS: &[&str] = &[
    "engine_status",
    "open_secondary_window",
    "close_secondary_window",
    "title_secondary_window",
    "window_outbox_lock",
    "engine_request",
    "engine_configure",
    // A pairing started from a door settles the provisional switch it made: the other computer
    // accepted (keep its door, retire the replaced one) or did not (put the replaced door back).
    // Both take nothing; the shell's own record says which door was replaced.
    "engine_switch_commit",
    "engine_switch_restore",
    "engine_logout",
    // The failure card's one recovery press: remove the engine's own stale data-directory lock
    // (the shell resolves the path; the window names none) and start the engine again.
    "engine_unlock_retry",
    // …and its sibling for a store the engine could not open: move the store aside (kept, the
    // shell resolves the path) and start the engine again, which reads the mail from its source.
    "engine_start_over",
    // …and the card's Try again for every other class: start the given-up engine again, removing
    // nothing. Refused until the shell has given up, like both presses above.
    "engine_retry",
    // THE CANDIDATE WALK'S ONE STEP IN THIS PROCESS. The paired door's first question — is the
    // computer at this address the one the pairing link came from — is answered by the ENGINE,
    // whose pin ceremony is the only one in this repository; a fresh install has no engine, so
    // this starts one for the CANDIDATE in a directory of its own and asks. It takes the origin
    // and the pin from the link and NO token: the token is spent once, at the redeem, over
    // `engine_request`. Nothing is configured, and the candidate's directory is removed after.
    "host_candidate_probe",
    // The two pieces of native chrome the WINDOW drives: what is unread is a fact about
    // mail, so the client decides and the shell performs.
    "notify",
    // THE CALENDAR'S ALERTS, SET AHEAD (`src/alerts.rs`): one account's alerts as a set of numbers,
    // ids and labels, replaced whole; an empty set clears, and the answer lists the ids now held.
    // The shell takes a set only under the mailbox it serves, asks again at each alert's minute,
    // and writes the words itself. No title and body, no path, no address, no sound to name.
    "alerts_set",
    "set_badge",
    // The window's own performance numbers — startup marks, open/switch/search percentiles, long
    // frames — written into the engine's log beside `renderer_vitals`. The window reports an
    // object of NUMBERS and `vitals.rs` composes the line from a fixed vocabulary, so no text the
    // page holds can leave through it.
    "ui_vitals",
    // Settings → About's diagnostic file: the log's newest lines for the window's builder (no
    // argument), and the save of what it built beside that log (the shell names the file and
    // refuses any text that is not the builder's JSON). Nothing is sent anywhere.
    "diagnostic_facts",
    "diagnostic_save",
    // The one place this window may reach the WEB, and it may not name it: the command
    // takes a key and `engine.rs`'s table decides which of a handful of ohmail.app pages
    // that means.
    "open_link",
    // THE LINKS ON SCREEN (`src/rendered_links.rs`): the window's renderers report the http/https
    // links their surfaces draw, in batches, and the shell keeps them in a bounded list. It opens
    // nothing, and no command here takes an address to open: a link leaves only as the webview's
    // own new-window request on the person's click (`src/link_gate.rs`).
    "rendered_links_batch",
    // …and the one answer to a press the shell held because the link's label names another site:
    // the token it handed the window with the ask, never an address (`src/engine.rs`, `link:ask`).
    "link_ask_open",
    // One attachment, named by its id with a display name, saved into the PERSON'S Downloads
    // folder — the desktop's answer to the `<a download>` a webview cancels. The engine streams
    // the part to a file `engine.rs` names; it owns the folder, the sanitiser and the numbering.
    "save_attachment",
    // The in-app preview by id: the shell stages the part and answers a token on its own preview
    // scheme (an image) or the text under a cap; the release removes the staged file.
    "stage_attachment_preview",
    "read_attachment_preview",
    "release_attachment_preview",
    // FILES DROPPED ON THE WINDOW FROM ANOTHER PROGRAM (`src/dropped_files.rs`): the take, which
    // takes nothing and answers the latest drop's names, sizes and types once, and the chunk read by
    // the take's token. The shell saw the drop itself; no command names a path.
    "dropped_files_take",
    "dropped_file_chunk",
    "calendar_file_claim",
    // HOST MODE — publishing the engine's loopback door to the user's OWN tailnet, driven
    // entirely through this shell's commands (`src/host.rs` carries the reasoning). The window
    // reads a typed state, probes the tailnet, arms and disarms (the serve invocation is
    // composed from constants and pinned by test to serve-never-funnel), toggles start-at-login
    // through the shell rather than the autostart plugin's own permissions, and can open
    // Tailscale's download page — one more CONSTANT address the shell owns, no URL argument.
    "host_state",
    "tailscale_status",
    "tailscale_serve_arm",
    "tailscale_serve_disarm",
    "autostart_get",
    "autostart_set",
    "open_tailscale_download",
    // The mailto activation the shell is holding, taken exactly once — a cold-start click
    // launches the app before the window can hear any event, so the window ASKS instead of
    // listening. The answer is the raw link; `src/mailto.ts` in the window is its one parser.
    "mailto_claim",
    // THE OS'S DEFAULT MAIL APP (`src/default_mail.rs`). A read of the current handler's state
    // in a three-word vocabulary, and a request that takes each platform's own sanctioned path
    // — macOS's consent dialog, the Windows Settings page (a constant address, the window still
    // naming no URL), `xdg-settings set` on Linux — and never writes a registry value.
    "default_mail_status",
    "default_mail_request",
    // THE OMARCHY THEME (`src/omarchy.rs`). The window's pull half of the live theme feed:
    // on an Omarchy system it answers the active theme's raw material (its colors.toml, the
    // system font and gap facts), everywhere else `None`. Read-only, no argument, no path the
    // window may name; the push half is the `omarchy:theme` event over the listen grant the
    // menu already uses.
    "omarchy_theme",
    // …and the word back when the window could not map that theme: a reason CODE from a closed
    // list; the shell adds the theme's name itself and writes one log line.
    "omarchy_theme_refused",
    // THE UPDATER, from the settings pane (`src/updater.rs`). Two commands that name nothing:
    // a read of the flow's own state — installed version, what the last check found and when —
    // and a press that does exactly what picking the menu item does. They exist because the
    // menu bar is not always there: on a tiling Wayland compositor the app draws none
    // (`src/frame.rs`), and an update item that lives only in a bar is then no update
    // interface at all. The feed, the signature check, the version guard and the install stay
    // in the shell.
    "update_state",
    "update_press",
    // …and the third, which is the SAME check the app makes at launch, on a schedule.
    // It is a separate command rather than an argument because a press is a person asking,
    // and this shell treats that as licence to speak: a press that finds nothing says so in
    // a dialog. Routing a daily cadence through the press would put that dialog over
    // somebody's mail every day. `src/updater.rs` carries the reasoning.
    "update_poll",
    // …and two that take one bool each and can only delay an install, never cause one: Settings'
    // "Install updates automatically" (install at the next quit or launch, or wait for a press),
    // and the window's word that a send waits, which holds every install while it does.
    "update_set_auto",
    "update_hold",
    // The window's word that its open editors are written after a quit or close asked: no
    // argument, and it can only let a leave already under way go before its bound.
    "leave_saved",
    "window_ready",
    // SETTINGS → TEXT SIZE (`src/text_scale.rs`): one of five percentages, which the shell turns
    // into the main window's page zoom and keeps for the next launch. Any other number is refused.
    "set_text_size",
    // THE SHELL'S LANGUAGE (`src/shell_language.rs`): one of two tags exactly, kept in one file the
    // shell names for the words it draws from the next launch. Any other text is refused.
    "set_shell_language",
    // THE ENGINE'S MENU OVER A LETTER (`src/letter_menu.rs`): one bool, whether the page's own
    // document holds selected text, which the shell reads only so a right-click on that text keeps
    // the system's Copy while one inside a letter's frame gets the page's menu.
    "page_selection",
];

fn main() {
    // PACKAGING GATE — never ship an updater that would trust an unsigned feed.
    //
    // The auto-updater fetches and executes new code, so it MUST verify every
    // payload against `plugins.updater.pubkey`. A build whose pubkey is missing
    // or empty would silently accept whatever the feed served — remote code
    // execution to every user. This runs on every `cargo build`/`cargo check`
    // (and therefore every `tauri build`), before any of the heavy compile, so
    // an empty pubkey fails packaging fast and loudly rather than producing an
    // installer that trusts nobody's signature. Its negative control lives in
    // `test/desktop-shell.test.ts` — empty the pubkey and the guard bites.
    assert_updater_pubkey();

    let engine = std::env::var_os("CARGO_FEATURE_LOCAL_ENGINE").is_some();
    let mut attributes = tauri_build::Attributes::new();
    if engine {
        attributes =
            attributes.app_manifest(tauri_build::AppManifest::new().commands(WINDOW_COMMANDS));
    }
    // The same list, baked into the binary so `engine.rs` can compare the runtime grant
    // against what was actually declared instead of letting tauri abort over the difference.
    // Emitted in every build — empty with the feature off, matching the manifest above, and
    // so that `env!` resolves regardless of features.
    println!(
        "cargo:rustc-env=OHMAIL_WINDOW_COMMANDS={}",
        if engine { WINDOW_COMMANDS.join(",") } else { String::new() }
    );
    // WHICH COMMIT THIS SHELL WAS BUILT FROM, baked so the engine it spawns can say the same
    // thing. See [`build_commit`].
    println!("cargo:rustc-env=OHMAIL_BUILD_COMMIT={}", build_commit());
    // THE AT-SPI BRIDGE THE .deb, THE .rpm AND THE FLATPAK CARRY. libgtk-3 loads
    // libatk-bridge-2.0.so.0 as its own dependency, which only a DT_RPATH on the executable reaches
    // (a DT_RUNPATH does not): the bundled build in <exe dir>/../lib/ohmail/atk-bridge wins over the
    // distribution's. A directory that is absent costs one failed lookup; linuxdeploy replaces this
    // with the AppImage's own RUNPATH.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,--disable-new-dtags,-rpath,$ORIGIN/../lib/ohmail/atk-bridge");
    }
    tauri_build::try_build(attributes).expect("ohmail: failed to build the Tauri context");
}

/// THE COMMIT THIS ARTIFACT WAS BUILT FROM — one value, baked into the shell and handed to the
/// engine at every spawn (`config::env_for`), so `/health` and the About pane name the same
/// build. Without it the two halves of one download could only be compared by trusting that
/// whoever built them built them together.
///
/// The order is the ONE SOURCE first: `OHMAIL_BUILD_SHA` is what `vite.config.ts` folds into the
/// window's own build label, and the release workflow sets it once for the whole job — so asking
/// it here makes About's commit and the engine's the same value by construction rather than by
/// two variables that happen to agree. `OHMAIL_BUILD_COMMIT` is the explicit override for a build
/// that sets this variable alone; `GITHUB_SHA` is the platform's own. `git rev-parse HEAD` is the
/// developer's checkout — and it is LAST because a `git archive` extraction has no `.git` and a
/// packager's tree may be a different commit from the environment's. `unknown` when nothing
/// answers, spelled out rather than left empty: the repro gate refuses that word by name, which
/// is a different verdict from a health document that names no build at all.
fn build_commit() -> String {
    for var in ["OHMAIL_BUILD_SHA", "OHMAIL_BUILD_COMMIT", "GITHUB_SHA"] {
        println!("cargo:rerun-if-env-changed={var}");
        if let Some(value) = std::env::var(var).ok().map(|v| v.trim().to_string()) {
            if !value.is_empty() {
                return value;
            }
        }
    }
    std::process::Command::new("git")
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|sha| !sha.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

/// Fail the build unless `plugins.updater.pubkey` in tauri.conf.json is a
/// non-empty, base64-shaped minisign public key. Deliberately does not pull a
/// JSON parser into the build graph: the config is machine-formatted and the
/// only value named `pubkey` is the updater's, so a targeted scan is enough and
/// keeps the build-dependency list at exactly `tauri-build`.
fn assert_updater_pubkey() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    let conf = std::fs::read_to_string("tauri.conf.json")
        .expect("ohmail: cannot read tauri.conf.json to verify the updater pubkey");

    let key = extract_json_string(&conf, "pubkey").unwrap_or_else(|| {
        panic!(
            "ohmail: plugins.updater.pubkey is missing from tauri.conf.json — \
             refusing to package an updater that would trust an unsigned feed"
        )
    });

    assert!(
        key.len() >= 40 && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')),
        "ohmail: plugins.updater.pubkey is empty or malformed ({} chars) — \
         refusing to package an updater that would trust an unsigned feed",
        key.len()
    );
}

/// Return the string value of the first `"<field>": "<value>"` in `src`.
fn extract_json_string(src: &str, field: &str) -> Option<String> {
    let needle = format!("\"{field}\"");
    let start = src.find(&needle)? + needle.len();
    let rest = &src[start..];
    let colon = rest.find(':')?;
    let after = &rest[colon + 1..];
    let open = after.find('"')?;
    let value = &after[open + 1..];
    let close = value.find('"')?;
    Some(value[..close].to_string())
}
