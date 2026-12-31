//! The engine lifecycle, against a real child process.
//!
//! Nothing here is a mock. Every test that says "the engine" starts an actual operating-system
//! process, over an actual pipe, and the assertions are about processes: whether one is running,
//! whether it is gone, how many times it was started. A supervisor tested against a fake process
//! table would prove nothing about the failure this module exists to prevent — an engine left
//! running after the app has quit, holding an authenticated IMAP connection against a server that
//! caps them.
//!
//! The stand-in engine is Node, which is what the real engine is. It speaks the same frames and
//! honours the same stdin-EOF contract, so a test that passes here is a test about this shell's
//! half of the protocol rather than about a script that was written to agree with it.

use super::*;
// Every test here that starts a child process holds it for its whole body; see its home.
use crate::inherited_fds::tests::live_process;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

/// The stand-in engine. Modes, in the order the tests use them:
///
///  · `serve`           — announce ready, then leave when stdin ends. What the real one does.
///  · `serve-then-die`  — announce ready, then exit non-zero after a moment.
///  · `serve-deaf`      — announce ready and then ignore stdin entirely. Never leaves.
///  · `die`             — exit 1 without ever announcing. What a locked data directory looks like.
///  · `noise`           — announce ready, then write a line of prose to the frame stream.
///  · `echo`            — answer every request with a response describing what it received.
///  · `mute`            — accept requests and answer none. A wedged engine, which is what the
///                        run-end drain exists for.
///  · `unnamed`         — `echo`, but `ready` names no mailbox, and before its first answer it
///                        names one in `mailbox` frames: a malformed id, `mbx-2`, then `mbx-3`.
///  · `renamed`         — the same frames after a `ready` that named `mbx-1`.
///
/// The three request modes decode frames the same way the real engine does — an 8-byte preamble
/// then a JSON header then a body — so a test that passes is a test about this shell's half of the
/// protocol rather than about a script written to agree with it.
///
/// Every mode appends a line to `$FAKE_LOG` on start and on exit, which is how a test counts
/// starts and proves an exit independently of anything this shell reports about itself.
const FAKE_ENGINE_JS: &str = r#"
const fs = require("node:fs");
const mode = process.argv[2];
const log = process.env.FAKE_LOG;
const note = (what) => { if (log) fs.appendFileSync(log, what + " " + process.pid + "\n"); };
note("start");
process.on("exit", () => note("exit"));

// WHAT THIS CHILD ACTUALLY INHERITED, for the one test that is about inheritance. Off unless the
// test asks for it, so every other test's log lines are unchanged and its counts still mean what
// they meant.
if (process.env.FAKE_REPORT_ENV) {
  for (const name of process.env.FAKE_REPORT_ENV.split(",")) {
    note("env " + name + "=" + (process.env[name] ?? "<unset>"));
  }
}

// One line on stderr, in the shape the real engine's logger emits: a JSON object per line, already
// redacted by the time it leaves that process. It is here so a test can prove the shell forwards
// the engine's own diagnostics to the log file rather than only its own account of them.
process.stderr.write(JSON.stringify({ level: "info", msg: "fake engine up", mode }) + "\n");

// The host door's own announcement, in the exact line shape the engine's logger emits. Only in
// the mode that asks for it, so every other test's diagnostic stream is unchanged.
if (mode === "serve-host") {
  process.stderr.write(JSON.stringify({
    ts: "2026-01-01T00:00:00.000Z", level: "info", service: "sidecar",
    event: "host_listening", port: 3311,
  }) + "\n");
}

function frame(header, body) {
  const h = Buffer.from(JSON.stringify(header), "utf8");
  const b = body ?? Buffer.alloc(0);
  const pre = Buffer.alloc(8);
  pre.writeUInt32BE(h.length, 0);
  pre.writeUInt32BE(b.length, 4);
  process.stdout.write(Buffer.concat([pre, h, b]));
}
const ready = () => frame({
  v: 1, t: "ready", baseUrl: "http://sidecar",
  sessionToken: "tok_" + "a".repeat(24),
  accountId: "acc-1", userId: "usr-1", mailboxId: mode === "unnamed" ? "" : "mbx-1",
  credentialState: "ready",
});

if (mode === "die") { process.exit(1); }

// A RUNTIME THAT DIES BEFORE THE ENGINE'S LOGGER EXISTS — the shape of the Windows main-module
// failure, and the one the give-up message has to quote. Nothing reaches the frame stream, so the
// shell never sees `ready`; all it has is these lines. The order matters to the test: the useful
// line is neither the first nor the last.
//
// `fs.writeSync` rather than `process.stderr.write`, because stderr is a PIPE here and a pipe
// write is asynchronous — `process.exit` immediately after one truncates it, which would make this
// a test that passes or fails on scheduling.
if (mode === "die-loudly") {
  fs.writeSync(2, "node:fs:2749\n");
  fs.writeSync(2, "    const out = binding.lstat(base, false, undefined, true);\n");
  fs.writeSync(2, "                        ^\n\n");
  fs.writeSync(2, "Error: EISDIR: illegal operation on a directory, lstat 'C:'\n");
  fs.writeSync(2, "    at Object.realpathSync (node:fs:2749:25)\n");
  fs.writeSync(2, "    at resolveMainPath (node:internal/modules/run_main:39:23)\n");
  // A SECOND line that also names an error, AFTER the one that matters. This is what makes
  // "the first, not the last" a property with teeth rather than a claim: a process falling over
  // reports the consequences of its first failure too, and quoting the last of them diagnoses the
  // symptom. Without this line the two rules are indistinguishable.
  fs.writeSync(2, "Error: the connection closed while the first error was being reported\n");
  fs.writeSync(2, "Node.js v22.23.4\n");
  process.exit(1);
}

// SPEAKS ON ITS FIRST START AND IS SILENT ON EVERY ONE AFTER. A permission problem on the mirror
// looks exactly like this: the first process to reach the directory says why, and the ones behind
// it die earlier and quieter. The give-up message must still be able to quote the one that spoke,
// four attempts later. It counts its own previous starts out of the shared log rather than keeping
// state, because each attempt is a new process.
if (mode === "loud-once") {
  const starts = log
    ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("start ")).length
    : 0;
  if (starts <= 1) {
    fs.writeSync(2, "Error: EACCES: permission denied, open 'ohmail.db'\n");
  }
  process.exit(1);
}

// A boot that narrates itself, the way the real engine does while it opens its store: `phase`
// frames strictly before `ready`. One malformed on purpose — the shell's reader must refuse it —
// then a real one, then a beat before `ready` so a test can read the status of an engine that is
// still starting.
// THE DATA DIRECTORY'S LOCK, taken before the engine announces itself as the real one takes it:
// one record with a nonce in `$OHMAIL_DATA_DIR/sidecar.lock`. `serve-locked-drops-witness` then
// closes the witness descriptor it was handed (found through /proc, so Linux only) and serves.
if (mode === "serve-locked" || mode === "serve-locked-drops-witness" || mode === "serve-locked-drops-witness-late") {
  const dir = process.env.OHMAIL_DATA_DIR;
  fs.writeFileSync(dir + "/sidecar.lock", JSON.stringify({ pid: process.pid, nonce: String(Math.random()) }) + "\n");
  if (mode === "serve-locked-drops-witness") {
    for (const fd of fs.readdirSync("/proc/self/fd")) {
      try {
        if (fs.readlinkSync("/proc/self/fd/" + fd).endsWith("/engine.hold")) fs.closeSync(Number(fd));
      } catch {}
    }
  }
}

// `serve-locked-drops-witness-late` closes it half a second AFTER serving, which no shipped engine
// does: the witness then reads free over an engine that still runs.
if (mode === "serve-locked-drops-witness-late") {
  setTimeout(() => {
    for (const fd of fs.readdirSync("/proc/self/fd")) {
      try {
        if (fs.readlinkSync("/proc/self/fd/" + fd).endsWith("/engine.hold")) fs.closeSync(Number(fd));
      } catch {}
    }
  }, 500);
}

if (mode === "phased") {
  frame({ v: 1, t: "phase", phase: "NOT_A_PHASE!" });
  frame({ v: 1, t: "phase", phase: "replaying_wal" });
  setTimeout(ready, 150);
} else if (mode === "counted" || mode === "counted-bad") {
  // THE SCHEMA UPGRADE'S OWN COUNT, which the window renders as "(3 of 12)" instead of a still
  // sentence. `counted-bad` is the same frame with a pair that describes no pass in progress —
  // the shell must keep the phase and drop the numbers. `ready` is far enough out that the status
  // under test is stable for the whole of it: a test that has to catch a state before the next
  // frame replaces it is a test about scheduling. The stdin-EOF contract ends the process.
  frame(mode === "counted"
    ? { v: 1, t: "phase", phase: "migrating", applied: 3, pending: 12 }
    : { v: 1, t: "phase", phase: "migrating", applied: 13, pending: 12 });
  setTimeout(ready, 30_000);
} else {
  ready();
}

// The real engine leaves when its stdin ends; `serve-deaf` is the one that does not.
if (mode !== "serve-deaf") {
  process.stdin.on("end", () => process.exit(0));
}

// `record` notes every frame's header and body length, so a test reads what crossed the pipe
// before the EOF: the `exit` line follows the last frame.
// `stage` answers a streamed save as the real engine does: it writes `$FAKE_STAGE_BYTES` bytes
// (byte i is i*31 mod 256) into the file the base64 target header names, with `wx`, and says so.
// `$FAKE_STAGE_STATUS` answers that status with the engine's refusal envelope instead.
if (mode === "stage") {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 8) return;
      const hl = buf.readUInt32BE(0);
      const bl = buf.readUInt32BE(4);
      if (buf.length < 8 + hl + bl) return;
      const header = JSON.parse(buf.subarray(8, 8 + hl).toString("utf8"));
      buf = buf.subarray(8 + hl + bl);
      const answer = (status, body) => frame({ v: 1, t: "res", id: header.id, status, statusText: "",
        h: [["content-type", "application/json"]], sc: [] }, Buffer.from(JSON.stringify(body), "utf8"));
      const refusal = Number(process.env.FAKE_STAGE_STATUS || 0);
      if (refusal) { answer(refusal, { error: { code: "payload_too_large", message: "no", retryable: false } }); continue; }
      const target = (header.h || []).find(([k]) => k === "x-ohmail-file-target");
      if (header.method !== "POST" || !/\/attachments\/[0-9a-f-]{36}\/file$/.test(header.url) || !target) { answer(404, {}); continue; }
      const n = Number(process.env.FAKE_STAGE_BYTES);
      const bytes = Buffer.alloc(n);
      for (let i = 0; i < n; i++) bytes[i] = (i * 31) & 255;
      fs.writeFileSync(Buffer.from(target[1], "base64").toString("utf8"), bytes, { flag: "wx" });
      answer(200, { bytes: n });
    }
  });
}

if (mode === "echo" || mode === "mute" || mode === "unnamed" || mode === "renamed" || mode === "record") {
  let buf = Buffer.alloc(0);
  let named = mode === "echo" || mode === "mute";
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 8) return;
      const hl = buf.readUInt32BE(0);
      const bl = buf.readUInt32BE(4);
      if (buf.length < 8 + hl + bl) return;
      const header = JSON.parse(buf.subarray(8, 8 + hl).toString("utf8"));
      const body = buf.subarray(8 + hl, 8 + hl + bl);
      buf = buf.subarray(8 + hl + bl);
      if (mode === "record") { note("frame " + JSON.stringify({ header, bodyBytes: bl })); continue; }
      if (mode === "mute") continue;
      if (!named) {
        named = true;
        frame({ v: 1, t: "mailbox", mailboxId: "not an id!" });
        frame({ v: 1, t: "mailbox", mailboxId: "mbx-2" });
        frame({ v: 1, t: "mailbox", mailboxId: "mbx-3" });
      }
      // The answer describes the request, so a test can prove what actually crossed the pipe —
      // the method, the URL, every header the shell composed, and the body's bytes.
      const said = Buffer.from(JSON.stringify({
        method: header.method, url: header.url, h: header.h, body: body.toString("utf8"),
      }), "utf8");
      frame({
        v: 1, t: "res", id: header.id, status: 200, statusText: "OK",
        h: [["content-type", "application/json"]], sc: [],
      }, said);
    }
  });
}
process.stdin.resume();

if (mode === "serve-then-die") { setTimeout(() => process.exit(9), 60); }

// A run that SERVED, logged something it survived, and then died of something else. The order is
// the point: the recoverable line comes FIRST and must LOSE to the fatal one, which is the exact
// reverse of the rule that applies before `ready`. Reported by review — without this, a mailbox
// that failed one request at 09:00 and crashed at 17:00 would be diagnosed as the 09:00 request.
if (mode === "serve-then-loud-die") {
  setTimeout(() => {
    fs.writeSync(2, JSON.stringify({ level: "error", event: "request_failed" }) + "\n");
    fs.writeSync(2, "Error: ENOSPC: no space left on device, write\n");
    process.exit(9);
  }, 200);
}
if (mode === "noise") { setTimeout(() => process.stdout.write("a stray console.log\n"), 30); }
setInterval(() => {}, 1000);
"#;

/// Node, which the engine is written in and which every build of this app already needs.
fn node() -> String {
    std::env::var("OHMAIL_TEST_NODE").unwrap_or_else(|_| "node".to_string())
}

static SEQ: AtomicU32 = AtomicU32::new(0);

pub(crate) struct Fixture {
    pub(crate) dir: PathBuf,
    script: PathBuf,
    log: PathBuf,
    /// This process made the directory, and removes it when done.
    owned: bool,
}

impl Fixture {
    pub(crate) fn new(name: &str) -> Fixture {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("ohmail-engine-test-{}-{name}-{n}", std::process::id()));
        fs::create_dir_all(&dir).expect("temp dir");
        let script = dir.join("fake-engine.cjs");
        fs::write(&script, FAKE_ENGINE_JS).expect("write fake engine");
        let log = dir.join("starts.log");
        Fixture { dir, script, log, owned: true }
    }

    /// A fixture a parent test process made: the same script and log, and nothing removed here.
    #[cfg(unix)]
    fn adopt(dir: PathBuf) -> Fixture {
        Fixture { script: dir.join("fake-engine.cjs"), log: dir.join("starts.log"), dir, owned: false }
    }

    pub(crate) fn launch(&self, mode: &str) -> Launch {
        Launch {
            program: PathBuf::from(node()),
            args: vec![self.script.clone().into_os_string(), OsString::from(mode)],
            env: vec![(OsString::from("FAKE_LOG"), self.log.clone().into_os_string())],
            unset: Vec::new(),
        }
    }

    /// [`Fixture::launch`] with a data directory, as every real engine plan names one.
    fn launch_in(&self, data: &Path, mode: &str) -> Launch {
        let mut launch = self.launch(mode);
        launch.env.push((OsString::from(DATA_DIR_VAR), data.as_os_str().to_os_string()));
        launch
    }

    fn lines(&self) -> Vec<String> {
        fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }

    fn starts(&self) -> usize {
        self.lines().iter().filter(|l| l.starts_with("start ")).count()
    }

    pub(crate) fn exits(&self) -> usize {
        self.lines().iter().filter(|l| l.starts_with("exit ")).count()
    }

    /// The frames a `record` engine read, in order — each `{ header, bodyBytes }`.
    pub(crate) fn frames(&self) -> Vec<serde_json::Value> {
        self.lines()
            .iter()
            .filter_map(|l| l.strip_prefix("frame "))
            .filter_map(|rest| rest.rsplit_once(' '))
            .filter_map(|(json, _pid)| serde_json::from_str(json).ok())
            .collect()
    }
}

/// The one frame a restart writes, as the `record` engine reads it back.
pub(crate) fn is_the_restart_frame(frame: &serde_json::Value) -> bool {
    frame["header"] == serde_json::json!({ "v": 1, "t": "leaving", "reason": "restart" })
        && frame["bodyBytes"] == serde_json::json!(0)
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self.owned {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}

/// Fast timings. The behaviour under test is the ordering and the bounds, not the numbers —
/// [`default_timings_are_the_shipped_ones`] is what pins the numbers.
pub(crate) fn quick() -> Timings {
    Timings {
        stop_grace: Duration::from_millis(400),
        healthy_for: Duration::from_secs(60),
        backoff_base: Duration::from_millis(20),
        backoff_cap: Duration::from_millis(40),
    }
}

/// `quick`, with time to leave: an engine that is asked to go writes its record before it goes, and on a busy machine
/// that can take longer than `quick`'s 400 ms before the kill. The stop still ends as soon as the engine has left.
pub(crate) fn unhurried() -> Timings {
    Timings { stop_grace: Duration::from_secs(15), ..quick() }
}

pub(crate) fn wait_for(mut done: impl FnMut() -> bool, within: Duration, what: &str) {
    let deadline = Instant::now() + within;
    while Instant::now() < deadline {
        if done() {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out after {within:?} waiting for {what}");
}

/// Is this process id one the operating system still knows about?
///
/// `kill -0` is the portable probe — it asks the kernel and changes nothing. Unix only, and it
/// shells out rather than take a dependency on libc for one line in one test.
///
/// It PANICS when the probe itself cannot be run. An earlier version used `ps -p` and returned
/// `false` when the command failed, which made `assert!(!alive(pid))` pass on a machine where the
/// probe did not work — a guard that cannot fail, asserting nothing, in the one test that exists
/// to catch a leaked process. A probe that cannot run must be a red test, not a quiet true.
#[cfg(unix)]
fn alive(pid: u32) -> bool {
    for kill in ["/bin/kill", "/usr/bin/kill"] {
        let status = Command::new(kill)
            .arg("-0")
            .arg(pid.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        match status {
            Ok(status) => return status.success(),
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(err) => panic!("could not run {kill} to probe pid {pid}: {err}"),
        }
    }
    panic!("no kill(1) to probe pid {pid} with — this test cannot tell a live process from a dead one");
}

// ── The plan: what runs, and whether anything runs at all ───────────────────────────────────

fn env_of(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect()
}

/// The app's resource directory in these tests, and the two paths under it the plan composes.
const RES: &str = "/apps/ohmail/resources";
fn res() -> &'static Path {
    Path::new(RES)
}
fn engine_at() -> PathBuf {
    engine_path_in(res())
}
fn node_at() -> PathBuf {
    vendored_node_in(res())
}

/// A filesystem, as a list. `Runnable` for everything named, `Nothing` for everything else.
///
/// The probe is a parameter to `plan_with` precisely so this can exist: every branch below —
/// including the two that only happen on a broken install — is reachable without a temp directory,
/// and none of them depends on what happens to be installed on the machine running the suite.
fn fs_with(paths: &[PathBuf]) -> impl Fn(&Path) -> Found + '_ {
    move |p: &Path| {
        if paths.iter().any(|q| q == p) {
            Found::Runnable
        } else {
            Found::Nothing
        }
    }
}

/// The ordinary shipped install: an engine and a vendored runtime, both in the app's resources.
fn packaged() -> Vec<PathBuf> {
    vec![engine_at(), node_at()]
}

fn full_env() -> HashMap<String, String> {
    env_of(&[
        ("OHMAIL_IMAP_HOST", "imap.example.org"),
        ("OHMAIL_IMAP_USER", "someone@example.org"),
        // A key, not a password. The engine seals the password into its own store under this and
        // reads it back on later launches, so the environment never has to carry one.
        ("OHMAIL_KEK", &"0".repeat(64)),
    ])
}

#[test]
fn an_explicit_engine_path_wins_over_the_one_in_the_apps_resources() {
    let mut env = full_env();
    let elsewhere = PathBuf::from("/opt/ohmail/engine.mjs");
    env.insert(ENGINE_PATH_VAR.to_string(), elsewhere.display().to_string());
    let there = vec![elsewhere.clone(), node_at()];
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&there));
    match plan {
        Plan::Spawn(launch) => {
            assert_eq!(launch.args, vec![elsewhere.into_os_string()]);
            assert_eq!(launch.env, vec![(OsString::from(DATA_DIR_VAR), OsString::from("/data"))]);
        }
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

/// THE LAUNCH SHAPE, AND IT IS THE WHOLE POINT OF THIS SLICE.
///
/// The engine is not executed; a Node runtime is, with the engine as its argument. It used to be the
/// other way round — `Launch::program` was the bundle itself, run through its `#!` line — and that
/// shape has no Windows implementation at all: there is no shebang mechanism there, and `plan`
/// composed `ohmail-engine.exe`, a file the bundler has never produced. One shape on all three
/// platforms is what this asserts.
#[test]
fn the_runtime_is_spawned_and_the_engine_is_its_argument() {
    let env = full_env();
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged()));
    match plan {
        Plan::Spawn(launch) => {
            assert_eq!(launch.program, node_at(), "the program must be the Node runtime");
            assert_eq!(launch.args, vec![engine_at().into_os_string()], "the engine is the argument");
        }
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

/// The two paths under the resource directory, pinned. They are a contract with
/// `scripts/stage-desktop-resources.mjs` and with `bundle.resources` in the engine build's config
/// overlay: a change on either side that is not made on the other produces an app that packages
/// cleanly and reports "no engine" when it is opened.
#[test]
fn the_packaged_layout_is_the_one_the_bundler_stages() {
    assert!(engine_at().ends_with("engine/bin/ohmail-engine.mjs"), "{}", engine_at().display());
    assert_eq!(engine_at().parent().unwrap().parent().unwrap(), Path::new(RES).join("engine"));
    assert!(node_at().starts_with(Path::new(RES).join("runtime")));
    // `.mjs` rather than an extensionless file: the bundle is ESM and is now handed to node BY NAME,
    // where an extensionless file's module type is Node's syntax heuristic rather than a fact.
    assert_eq!(ENGINE_FILE_NAME, "ohmail-engine.mjs");
}

#[test]
fn a_missing_mailbox_is_named_and_nothing_is_started() {
    let mut env = full_env();
    env.remove("OHMAIL_IMAP_HOST");
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged()));
    assert_eq!(
        plan,
        Plan::Inert(EngineState::NotConfigured { missing: vec!["OHMAIL_IMAP_HOST".to_string()], door: None })
    );
}

#[test]
fn without_a_key_nothing_is_started() {
    // The engine WOULD start without one. It would also refuse to store the password the user is
    // about to type, which is a mailbox that works until the app is closed — so the shell treats
    // a missing key as a reason not to start rather than as a reason to start and hope.
    let mut env = full_env();
    env.remove("OHMAIL_KEK");
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged()));
    assert_eq!(
        plan,
        Plan::Inert(EngineState::NotConfigured { missing: vec!["OHMAIL_KEK".to_string()], door: None })
    );
}

#[test]
fn the_mailbox_password_is_never_required_and_never_composed() {
    // It was required, and requiring it is what put a password in process state on every launch.
    // The engine still accepts one; this shell does not hand one over, and a launch without one
    // is the ordinary case rather than a first-run exception.
    assert!(!REQUIRED_ENGINE_VARS.contains(&"OHMAIL_IMAP_PASS"));
    let env = full_env();
    assert!(!env.contains_key("OHMAIL_IMAP_PASS"));
    match plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged())) {
        Plan::Spawn(launch) => {
            let names: Vec<&OsString> = launch.env.iter().map(|(k, _)| k).collect();
            assert_eq!(names, vec![&OsString::from(DATA_DIR_VAR)]);
        }
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

#[test]
fn a_launch_prints_the_names_of_its_environment_and_none_of_the_values() {
    // The keystore slice puts a key in this field. A derived Debug would put that key in the
    // first panic message that formats a plan.
    let launch = Launch {
        program: PathBuf::from("/apps/ohmail/resources/runtime/node"),
        args: vec![],
        env: vec![(OsString::from("OHMAIL_KEK"), OsString::from("deadbeef-do-not-print"))],
        unset: Vec::new(),
    };
    let printed = format!("{launch:?}");
    assert!(printed.contains("OHMAIL_KEK"));
    assert!(!printed.contains("deadbeef-do-not-print"), "an environment value was printed: {printed}");
}

#[test]
fn an_empty_credential_counts_as_missing() {
    let mut env = full_env();
    env.insert("OHMAIL_IMAP_USER".to_string(), "   ".to_string());
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged()));
    assert_eq!(
        plan,
        Plan::Inert(EngineState::NotConfigured { missing: vec!["OHMAIL_IMAP_USER".to_string()], door: None })
    );
}

#[test]
fn with_no_data_directory_from_either_source_nothing_is_started() {
    let env = full_env();
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), None, &fs_with(&packaged()));
    assert_eq!(
        plan,
        Plan::Inert(EngineState::NotConfigured { missing: vec![DATA_DIR_VAR.to_string()], door: None })
    );
}

#[test]
fn an_environment_data_directory_beats_the_shells_own() {
    let mut env = full_env();
    env.insert(DATA_DIR_VAR.to_string(), "/elsewhere".to_string());
    let plan = plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &fs_with(&packaged()));
    match plan {
        Plan::Spawn(launch) => {
            assert_eq!(launch.env, vec![(OsString::from(DATA_DIR_VAR), OsString::from("/elsewhere"))]);
        }
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

#[test]
fn a_build_with_no_engine_beside_it_is_not_an_error() {
    let _live = live_process();
    // Nothing at that path, and nothing retries: this is the interface preview, which is what the
    // shell has shipped since it existed.
    let engine = Engine::spawn_with(
        Launch {
            program: PathBuf::from("/nonexistent/ohmail/node"),
            args: vec![],
            env: vec![],
            unset: Vec::new(),
        },
        quick(),
    );
    wait_for(|| matches!(engine.state(), EngineState::Absent { .. }), Duration::from_secs(5), "the absent state");
    engine.stop(Leaving::Quit);
}

// ── Finding a Node to run the engine with ───────────────────────────────────────────────────
//
// The engine is a Node program, and until this slice the shell relied on the bundle's
// `#!/usr/bin/env node` line plus whatever was on the child's PATH. That is true in a terminal and
// false in every way a shipped app is actually opened: a Finder or launchd launch on macOS gets
// `/usr/bin:/bin:/usr/sbin:/sbin` — no Homebrew, no nvm, no node — and Windows has no shebang
// mechanism at all. So the runtime is resolved explicitly, and the order is the thing under test.

#[test]
fn the_vendored_runtime_wins_over_anything_installed_on_the_machine() {
    // THE ONE THAT MAKES THE DOWNLOAD STANDALONE. A machine with its own node must still run the
    // node that shipped inside the app: it is a known version, and preferring the user's would make
    // "it works on a clean machine" depend on the machine.
    let env = env_of(&[("PATH", "/usr/local/bin:/usr/bin")]);
    let there = vec![node_at(), PathBuf::from("/usr/local/bin/node"), PathBuf::from("/opt/homebrew/bin/node")];
    let found = resolve_node(&|k| env.get(k).cloned(), Some(&node_at()), &fs_with(&there));
    assert_eq!(found, Some(node_at()));
}

#[test]
fn an_operators_override_wins_over_the_vendored_runtime() {
    let mine = PathBuf::from("/opt/node22/bin/node");
    let env = env_of(&[(NODE_PATH_VAR, "/opt/node22/bin/node")]);
    let there = vec![mine.clone(), node_at()];
    let look = fs_with(&there);
    assert_eq!(resolve_node(&|k| env.get(k).cloned(), Some(&node_at()), &look), Some(mine));
}

#[test]
fn an_override_that_is_not_runnable_falls_through_rather_than_failing() {
    // An override naming something that is not there is a mistake, not an instruction to give up:
    // the vendored runtime is still the right answer and the app still works. The alternative —
    // refusing outright — turns a typo in an environment variable into an app that will not start.
    let env = env_of(&[(NODE_PATH_VAR, "/opt/nothing-here/node")]);
    let there = vec![node_at()];
    let look = fs_with(&there);
    assert_eq!(resolve_node(&|k| env.get(k).cloned(), Some(&node_at()), &look), Some(node_at()));
}

#[test]
fn a_development_build_with_no_vendored_runtime_finds_one_on_the_path() {
    // No resources, which is what `cargo run` from the workspace looks like.
    //
    // BOTH HALVES OF THE PATH ARE COMPOSED, NOT SPELLED. `resolve_node` splits PATH on the
    // platform's own separator and looks for the platform's own executable name — `;` and
    // `node.exe` on Windows, `:` and `node` everywhere else. Writing either by hand asserts a
    // Unix-only fact: with a literal `:` the Windows split returned ONE entry, `/nope:/opt/…`,
    // and looked in it for a `node.exe` that was never going to be there, so this test failed on
    // Windows for a reason that has nothing to do with the branch it is named after.
    //
    // The directory is deliberately NOT one of DEFAULT_NODE_LOCATIONS. It used to be
    // `/usr/local/bin`, which IS a default on both macOS and Linux, so `resolve_node` answered
    // from the defaults loop and returned before PATH was ever consulted — the test passed on
    // those platforms without exercising the fallback it exists to prove.
    let dir = Path::new("/opt/dev-tools/bin");
    let on_path = dir.join(node_file_name());
    let path_var =
        std::env::join_paths([Path::new("/nope"), dir]).expect("neither entry contains a separator");
    let env = env_of(&[("PATH", path_var.to_str().expect("the composed PATH is utf-8"))]);
    let there = vec![on_path.clone()];
    assert_eq!(
        resolve_node(&|k| env.get(k).cloned(), None, &fs_with(&there)),
        Some(on_path),
    );
}

#[test]
fn present_but_not_executable_is_not_a_runtime() {
    // RUNNABLE, NOT MERELY PRESENT. A file without the execute bit fails the spawn with a permission
    // error rather than NotFound — a different sentence for the same absence, and one that sends
    // whoever reads it looking for the wrong thing. This is also the shape of the real packaging
    // failure being guarded against: a bundler that copies the vendored node WITHOUT its mode.
    let env = env_of(&[("PATH", "/usr/local/bin")]);
    let look = |p: &Path| if p == node_at() { Found::File } else { Found::Nothing };
    assert_eq!(resolve_node(&|k| env.get(k).cloned(), Some(&node_at()), &look), None);
}

#[test]
fn a_build_whose_runtime_was_stripped_says_so_and_names_the_way_out() {
    // The engine is there and the runtime is not — a modified or half-copied install. It must not
    // report "not configured" at somebody whose environment is perfectly fine, and it must not
    // report "no engine" about an engine that is right there.
    let env = full_env();
    let there = vec![engine_at()];
    let look = fs_with(&there);
    match plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &look) {
        Plan::Inert(EngineState::Failed { reason, last }) => {
            assert!(last.is_none(), "nothing ran, so there is no exit to report");
            assert!(reason.contains(NODE_PATH_VAR), "the escape hatch is not named: {reason}");
            assert!(reason.contains("Node"), "{reason}");
        }
        other => panic!("expected a failed plan naming the runtime, got {other:?}"),
    }
}

#[test]
fn a_build_with_no_engine_in_its_resources_is_the_preview_and_not_a_failure() {
    // The interface preview is a real artifact, not a broken one. It has a runtime available and no
    // engine, and the honest state is `Absent` with the path it looked at — the same state this
    // shell reported for its whole life before the engine was packaged with it.
    //
    // It cannot be discovered by spawning any more, which is why the check exists at all: the spawn
    // is now `node`, and `node` is there. A missing engine would surface as a module error and a
    // non-zero exit, i.e. as a crash loop against a build that is behaving exactly as intended.
    let env = full_env();
    let there = vec![node_at()];
    let look = fs_with(&there);
    match plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &look) {
        Plan::Inert(EngineState::Absent { looked_for }) => {
            assert_eq!(looked_for, engine_at().display().to_string());
        }
        other => panic!("expected an absent plan, got {other:?}"),
    }
}

#[test]
fn the_engine_does_not_need_the_execute_bit_because_nothing_executes_it() {
    // It is handed to node BY NAME. Requiring the bit would report "no engine" about an engine that
    // is present and perfectly usable — a real risk, since the bit survives four repackagers
    // (dmg, deb, AppImage, NSIS) and only three of them have a mode field at all.
    let env = full_env();
    let look = |p: &Path| {
        if p == engine_at() { Found::File } else if p == node_at() { Found::Runnable } else { Found::Nothing }
    };
    match plan(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &look) {
        Plan::Spawn(launch) => assert_eq!(launch.args, vec![engine_at().into_os_string()]),
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

#[test]
fn with_no_resource_directory_at_all_nothing_is_started() {
    let env = full_env();
    match plan(&|k| env.get(k).cloned(), None, Some(Path::new("/data")), &fs_with(&packaged())) {
        Plan::Inert(EngineState::Absent { looked_for }) => {
            assert!(looked_for.contains(ENGINE_PATH_VAR), "{looked_for}");
        }
        other => panic!("expected an absent plan, got {other:?}"),
    }
}

// ── The Windows path the shell hands to Node ─────────────────────────────────────────────────
//
// ohmail 0.13.0 and 0.13.1 could not start their engine on Windows at all, and nothing in this
// file noticed. The whole chain is written out on `without_verbatim_prefix`; the short version is
// that Tauri's `resource_dir()` answers with `canonicalize`'s extended-length form,
// `\\?\C:\Users\…`, every Rust-side guard here accepts it happily, and Node then splits the root
// off it as the two characters `C:` and dies `EISDIR` before it has loaded a line of the engine.
//
// THESE RUN ON LINUX, ON PURPOSE. The transformation is over the path's TEXT rather than behind
// `#[cfg(windows)]`, because a `#[cfg(windows)]` version — or `dunce::simplified`, which is
// already linked in — is inert on the CI that exists, so a test feeding it a Windows path would
// pass whether or not the fix was there. That is the shape of guard this repository keeps finding
// out about the expensive way.

/// The exact string Tauri's `resource_dir()` returned inside a Windows 11 guest, measured from the
/// spawned process's own command line rather than reasoned about.
const WINDOWS_RESOURCES: &str = r"\\?\C:\Users\ohmail\AppData\Local\ohmail";
const VERBATIM: &str = r"\\?\";

#[test]
fn windows_verbatim_paths_lose_their_prefix() {
    assert_eq!(
        without_verbatim_prefix(Path::new(WINDOWS_RESOURCES)),
        PathBuf::from(r"C:\Users\ohmail\AppData\Local\ohmail"),
    );
    // The other prefix that has an ordinary spelling.
    assert_eq!(
        without_verbatim_prefix(Path::new(r"\\?\UNC\fileserver\apps\ohmail")),
        PathBuf::from(r"\\fileserver\apps\ohmail"),
    );
}

#[test]
fn simplifying_an_ordinary_path_changes_nothing() {
    // Every shape that must survive untouched, including the POSIX ones this runs on.
    for path in [
        r"C:\Program Files\ohmail",
        r"\\fileserver\apps\ohmail",
        "/usr/lib/ohmail",
        "/opt/homebrew/bin/node",
        "relative/engine/bin",
        "",
    ] {
        assert_eq!(without_verbatim_prefix(Path::new(path)), PathBuf::from(path), "{path}");
    }
    // Idempotent — which is what makes applying it at the boundary AND in `engine_path_in` a
    // no-op rather than a second transformation to reason about.
    let once = without_verbatim_prefix(Path::new(WINDOWS_RESOURCES));
    assert_eq!(without_verbatim_prefix(&once), once);
}

/// A verbatim prefix with no ordinary spelling is LEFT ALONE. Rewriting it would invent a path
/// that names a different thing, which is worse than the one Node cannot open.
#[test]
fn a_verbatim_prefix_that_cannot_be_simplified_is_kept() {
    for path in [
        r"\\?\Volume{b75e2c83-0000-0000-0000-602f00000000}\ohmail",
        r"\\?\C:relative-to-the-drive",
        r"\\?\",
    ] {
        assert_eq!(without_verbatim_prefix(Path::new(path)), PathBuf::from(path), "{path}");
    }
}

/// THE GUARD THAT WOULD HAVE CAUGHT IT: the two paths that become the child's program and its
/// `argv[1]`, composed from the resource directory Windows actually hands this shell.
///
/// Not a test of `without_verbatim_prefix` — a test of `engine_path_in` and `vendored_node_in`,
/// the functions the shipped shell calls. Removing the simplification from either one turns this
/// red on Linux.
#[test]
fn the_windows_engine_path_is_one_node_can_resolve() {
    let resources = Path::new(WINDOWS_RESOURCES);

    let engine = engine_path_in(resources);
    let engine = engine.to_str().expect("a path composed from ASCII");
    assert!(!engine.starts_with(VERBATIM), "Node cannot resolve this as a main module: {engine}");
    assert!(engine.starts_with(r"C:\Users\ohmail\"), "the drive letter must survive: {engine}");
    assert!(engine.ends_with(ENGINE_FILE_NAME), "{engine}");

    let node = vendored_node_in(resources);
    let node = node.to_str().expect("a path composed from ASCII");
    assert!(!node.starts_with(VERBATIM), "{node}");
    assert!(node.starts_with(r"C:\Users\ohmail\"), "{node}");
}

/// And the same property through the whole decision, because the plan is what actually reaches
/// the spawn. A `Plan::Spawn` composed from a Windows resource directory must carry no verbatim
/// path in either half of the launch.
#[test]
fn a_plan_made_from_a_windows_resource_directory_spawns_ordinary_paths() {
    let env = full_env();
    let resources = Path::new(WINDOWS_RESOURCES);
    let installed = vec![engine_path_in(resources), vendored_node_in(resources)];
    // Bound before the match: the injected filesystem borrows `installed`, and a match scrutinee's
    // temporaries outlive the locals the block declares.
    let decided = plan(
        &|k| env.get(k).cloned(),
        Some(resources),
        Some(Path::new(r"C:\Users\ohmail\AppData\Roaming\io.ohmail.desktop")),
        &fs_with(&installed),
    );
    match decided {
        Plan::Spawn(launch) => {
            let program = launch.program.to_string_lossy().into_owned();
            assert!(!program.starts_with(VERBATIM), "the runtime: {program}");
            let arg = launch.args[0].to_string_lossy().into_owned();
            assert!(!arg.starts_with(VERBATIM), "the engine bundle: {arg}");
        }
        other => panic!("expected a spawn plan, got {other:?}"),
    }
}

/// The line the give-up message quotes. Both eras of the child's life: a bare runtime dying before
/// the engine's logger exists, and the engine's own structured record afterwards.
#[test]
fn the_error_line_recogniser_picks_the_line_that_names_the_cause() {
    // The real Windows failure, verbatim from the guest, and the lines around it that must lose.
    assert_eq!(error_line("node:fs:2749"), None);
    assert_eq!(error_line("    const out = binding.lstat(base, false, undefined, true);"), None);
    assert_eq!(error_line("                        ^"), None);
    assert_eq!(error_line("   "), None);
    assert_eq!(
        error_line("Error: EISDIR: illegal operation on a directory, lstat 'C:'").as_deref(),
        Some("Error: EISDIR: illegal operation on a directory, lstat 'C:'"),
    );
    // The engine's own logger, both spacings its serialiser can emit.
    assert!(error_line(r#"{"level":"error","event":"start_failed"}"#).is_some());
    assert!(error_line(r#"{"level": "error", "event": "start_failed"}"#).is_some());
    assert_eq!(error_line(r#"{"level":"info","msg":"serving"}"#), None);

    // Bounded, and bounded by characters — a byte slice would panic mid-codepoint here.
    let long = format!("Error: {}", "é".repeat(400));
    let quoted = error_line(&long).expect("names an error");
    assert_eq!(quoted.chars().count(), ERROR_LINE_MAX + 1, "{ERROR_LINE_MAX} chars and an ellipsis");
    assert!(quoted.ends_with('…'));
}

/// THE RULE THAT PICKS THE LINE, DRIVEN DIRECTLY RATHER THAN RACED.
///
/// `a_run_that_served_is_diagnosed_by_its_last_error_not_its_first` exercises this through a real
/// child, which can only reach the timings that child happens to produce. The race a review found
/// — `ready` being read on the stderr thread while the frame reader was still setting it — is
/// closed by the rule taking the run's SETTLED outcome as an argument, so all four combinations
/// are reachable here with no scheduling involved.
#[test]
fn the_diagnosis_of_a_run_is_chosen_by_what_the_run_did() {
    let first = || Some("Error: EISDIR, lstat 'C:'".to_string());
    let latest = || Some("Error: ENOSPC, write".to_string());

    // Never served: the startup failure's first error, and everything after it is consequence.
    assert_eq!(diagnosis(false, first(), latest()), first());
    // Served and then died: the newest, because the earlier one is something it came through.
    assert_eq!(diagnosis(true, first(), latest()), latest());

    // One line only — it sits in both slots in the real thing, and either side falls back anyway.
    assert_eq!(diagnosis(false, None, latest()), latest());
    assert_eq!(diagnosis(true, first(), None), first());
    // Nothing said at all is what makes the give-up message admit it does not know.
    assert_eq!(diagnosis(true, None, None), None);
    assert_eq!(diagnosis(false, None, None), None);
}

/// The real probe, against a real file, in both directions. Everything above injects a filesystem;
/// this is the one test that pins what the SHIPPED predicate actually answers — without it the
/// injected tests would all be consistent with a `look` that was wrong.
#[test]
#[cfg(unix)]
fn the_shipped_probe_tells_runnable_from_merely_present() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new("probe");
    let plain = fixture.dir.join("plain.mjs");
    fs::write(&plain, "// not executable\n").expect("write");
    fs::set_permissions(&plain, fs::Permissions::from_mode(0o644)).expect("chmod");
    assert_eq!(look(&plain), Found::File);

    let runnable = fixture.dir.join("runnable");
    fs::write(&runnable, "#!/bin/sh\n").expect("write");
    fs::set_permissions(&runnable, fs::Permissions::from_mode(0o755)).expect("chmod");
    assert_eq!(look(&runnable), Found::Runnable);

    assert_eq!(look(&fixture.dir), Found::Nothing, "a directory is not a file");
    assert_eq!(look(&fixture.dir.join("nothing-here")), Found::Nothing);
}

// ── Starting, and what "running" means ──────────────────────────────────────────────────────

#[test]
fn the_engine_is_running_when_it_says_it_is_serving() {
    let _live = live_process();
    let fixture = Fixture::new("serving");
    let engine = Engine::spawn_with(fixture.launch("serve"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    assert_eq!(engine.state(), EngineState::Serving { mailbox_id: "mbx-1".to_string() });
    assert_eq!(fixture.starts(), 1);

    let ready = engine.ready().expect("a serving engine has said ready");
    assert_eq!(ready.base_url, "http://sidecar");
    assert_eq!(ready.mailbox_id, "mbx-1");
    assert_eq!(ready.session_token.expose(), format!("tok_{}", "a".repeat(24)));

    #[cfg(unix)]
    assert!(alive(engine.pid().expect("a running engine has a pid")), "the engine process is running");

    // AND IT KEEPS RUNNING, because this process is holding its stdin open.
    //
    // Added after a mutation went the wrong colour: replacing the piped stdin with `Stdio::null()`
    // left every behavioural test green, because a null stdin is EOF and the engine leaving
    // immediately looks like the engine leaving politely. The pipe being OPEN — and privately
    // held — is the invariant, and this is the line that can see it.
    thread::sleep(Duration::from_millis(300));
    assert_eq!(
        engine.state(),
        EngineState::Serving { mailbox_id: "mbx-1".to_string() },
        "still serving a moment later"
    );
    assert!(engine.last_exit().is_none(), "nothing has ended: {:?}", engine.last_exit());
    assert_eq!(fixture.exits(), 0, "the engine has not left: {:?}", fixture.lines());

    engine.stop(Leaving::Quit);
}

#[test]
fn a_process_that_never_says_ready_is_never_reported_as_serving() {
    let _live = live_process();
    // The whole reason `ready` is the signal: a locked data directory, a missing credential or a
    // failed migration all produce a process that exists and will never serve.
    let fixture = Fixture::new("never-ready");
    let engine = Engine::spawn_with(fixture.launch("die"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(30),
        "the restart budget to run out",
    );
    assert!(engine.ready().is_none(), "nothing ever announced itself");
    match engine.state() {
        EngineState::Failed { last: Some(exit), .. } => {
            assert!(!exit.served, "the run never served");
            assert_eq!(exit.code, Some(1));
        }
        other => panic!("expected a failed state carrying the last exit, got {other:?}"),
    }
    engine.stop(Leaving::Quit);
}

// ── Quitting: the defect this slice exists to prevent ───────────────────────────────────────

/// HOST MODE'S TWO PROCESS-LEVEL CLAIMS, against a real child.
///
/// What is proven here, stated exactly: the lifecycle DECISIONS (the same
/// `host::lifecycle_action` calls `main.rs` maps window events into) leave a serving engine
/// untouched on an armed close, and the quit decision's `stop()` reaps it — a real process,
/// observed via the kernel. What is NOT proven here: that tauri delivers `CloseRequested` and
/// `Exit` to the fifteen mapping lines in `main.rs` on each platform — that is the live
/// rehearsal's row, because it needs a windowing system.
#[cfg(unix)]
#[test]
fn with_host_mode_armed_a_closed_window_leaves_the_engine_serving_and_quit_reaps_it() {
    let _live = live_process();
    use crate::host::{lifecycle_action, LifecycleAction, WindowSignal};
    let fixture = Fixture::new("armed-close");
    let engine = Engine::spawn_with(fixture.launch("serve"), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(10),
        "the engine to serve",
    );
    let pid = engine.pid().expect("a serving engine has a pid");
    assert!(alive(pid));

    // The armed close: HIDE, and the engine is never told anything — there is no call to make.
    assert_eq!(
        lifecycle_action(true, WindowSignal::MainCloseRequested),
        LifecycleAction::HideInsteadOfClose
    );
    assert_eq!(lifecycle_action(true, WindowSignal::MainDestroyed), LifecycleAction::Nothing);
    thread::sleep(Duration::from_millis(150));
    assert!(alive(pid), "the engine died over a close it was never supposed to hear about");
    assert!(engine.last_exit().is_none(), "a run was reaped over the close");

    // Quit — the tray's, or the platform's — is StopEngine in EVERY column, and stop reaps.
    assert_eq!(lifecycle_action(true, WindowSignal::Exit), LifecycleAction::StopEngine);
    engine.stop(Leaving::Quit);
    // THE REAP IS READ OFF waitpid, NEVER OFF THE FAKE'S EXIT LINE. On a loaded runner the child
    // can outlast quick()'s 400 ms grace, and stop then kills it: a reap that writes no exit line
    // (rc4 arm64, 2026-09-23, "killing it" 3 ms before this assertion read 0). `last_exit` is the
    // status the supervisor's wait returned, and kill -0 is the kernel's half.
    wait_for(|| !alive(pid), Duration::from_secs(10), "the engine to be reaped");
    let exit = engine.last_exit().expect("stop returned with no reaped status");
    assert!(exit.served, "the reaped run is not the one that served");
    assert_eq!(engine.state(), EngineState::Stopped, "the quit was followed by a restart");
}

/// The listener's announcement crosses from the engine's diagnostic stream into the state the
/// window can read — and an engine that says nothing leaves the slot honestly empty.
#[test]
fn the_host_listener_signal_is_read_off_the_diagnostic_stream() {
    let _live = live_process();
    let fixture = Fixture::new("host-signal");
    let engine = Engine::spawn_with(fixture.launch("serve-host"), quick());
    wait_for(|| engine.host_signal().is_some(), Duration::from_secs(10), "the host signal");
    assert_eq!(engine.host_signal(), Some(crate::host::HostSignal::Listening { port: 3311 }));
    engine.stop(Leaving::Quit);

    let plain = Engine::spawn_with(fixture.launch("serve"), quick());
    wait_for(
        || matches!(plain.state(), EngineState::Serving { .. }),
        Duration::from_secs(10),
        "the plain engine to serve",
    );
    assert_eq!(plain.host_signal(), None, "a signal appeared out of nothing");
    plain.stop(Leaving::Quit);
}

#[test]
fn quitting_leaves_no_engine_behind() {
    let _live = live_process();
    let fixture = Fixture::new("quit");
    // A grace the child cannot outlast on a loaded runner: past quick()'s 400 ms stop kills it,
    // and a kill is exactly what this test says did not happen (rc4 arm64, 2026-09-23).
    let timings = Timings { stop_grace: Duration::from_secs(5), ..quick() };
    let engine = Engine::spawn_with(fixture.launch("serve"), timings);
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = engine.pid().expect("a running engine has a pid");

    engine.stop(Leaving::Quit);

    assert_eq!(engine.state(), EngineState::Stopped);
    // Three independent proofs, because "the supervisor says it stopped it" is the claim under
    // test rather than evidence for it: the kernel's exit status is a clean 0 (a signal gives
    // None), the reaped run is the one that served, and the kernel no longer has the process.
    let exit = engine.last_exit().expect("the run ended");
    assert_eq!(exit.code, Some(0), "the engine was killed rather than left: {:?}", fixture.lines());
    assert!(exit.served, "the reaped run is not the one that served");
    #[cfg(unix)]
    assert!(!alive(pid), "process {pid} is gone");
    let _ = pid;
}

#[test]
fn quitting_closes_the_engines_input_rather_than_killing_it() {
    let _live = live_process();
    // The distinction matters: EOF on stdin is what makes the engine finish its in-flight work,
    // close IMAP and close its database in that order. A kill skips all three.
    let fixture = Fixture::new("graceful");
    let timings = Timings { stop_grace: Duration::from_secs(5), ..quick() };
    let engine = Engine::spawn_with(fixture.launch("serve"), timings);
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );

    let began = Instant::now();
    engine.stop(Leaving::Quit);

    // It left of its own accord, well inside the grace period — it was asked, not killed: the
    // kernel's status is a clean 0, read off waitpid rather than off the fake's exit line.
    assert!(
        began.elapsed() < timings.stop_grace,
        "left in {:?}, which is inside the {:?} grace period",
        began.elapsed(),
        timings.stop_grace
    );
    assert_eq!(engine.last_exit().expect("the run ended").code, Some(0));
}

#[test]
fn an_engine_that_ignores_the_ask_is_killed_rather_than_left_running() {
    let _live = live_process();
    let fixture = Fixture::new("deaf");
    let engine = Engine::spawn_with(fixture.launch("serve-deaf"), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = engine.pid().expect("a running engine has a pid");

    let began = Instant::now();
    engine.stop(Leaving::Quit);

    assert!(began.elapsed() >= quick().stop_grace, "the grace period was waited out before killing");
    assert_eq!(engine.state(), EngineState::Stopped);
    // No exit line: a killed process does not run its own exit handler, which is exactly why this
    // case needs the operating system's account of it rather than the engine's.
    assert_eq!(fixture.exits(), 0);
    #[cfg(unix)]
    assert_eq!(
        engine.last_exit().expect("the run ended").code,
        None,
        "a signal ended it, and the kernel reaped it"
    );
    #[cfg(unix)]
    assert!(!alive(pid), "process {pid} is gone");
    let _ = pid;
}

#[test]
fn stopping_twice_is_the_same_as_stopping_once() {
    let _live = live_process();
    // The shell stops the engine when the window is destroyed and again when the app exits, and
    // on Windows and Linux both fire.
    let fixture = Fixture::new("twice");
    let engine = Engine::spawn_with(fixture.launch("serve"), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    engine.stop(Leaving::Quit);
    engine.stop(Leaving::Quit);
    assert_eq!(engine.state(), EngineState::Stopped);
    assert_eq!(fixture.starts(), 1, "nothing was restarted by the second stop");
}

#[test]
fn a_stopped_engine_is_not_restarted() {
    let _live = live_process();
    let fixture = Fixture::new("no-resurrect");
    let engine = Engine::spawn_with(fixture.launch("serve"), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    engine.stop(Leaving::Quit);
    thread::sleep(Duration::from_millis(300));
    assert_eq!(fixture.starts(), 1);
    assert_eq!(engine.state(), EngineState::Stopped);
}

/// THE SUPERVISOR SLEEPS THROUGH AN IDLE ENGINE, which is the whole of the idle-cost change.
///
/// It counts TURNS of the supervisor's wait rather than watching a clock: the cost of the old
/// shape was never wall-clock time, it was forty wake-ups a second learning that nothing had
/// happened — on every platform, and on the laptops' batteries. Watched fail by putting
/// `LIVENESS_BACKSTOP` back to 25 ms, which reads about four hundred turns over the same ten
/// seconds.
#[test]
fn the_supervisor_sleeps_through_an_idle_engine() {
    let _live = live_process();
    let fixture = Fixture::new("idle");
    let engine = Engine::spawn_with(fixture.launch("serve"), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );

    let before = engine.supervisor_turns();
    thread::sleep(Duration::from_secs(10));
    let turns = engine.supervisor_turns() - before;

    assert!(turns < 15, "the supervisor came round {turns} times in ten idle seconds");
    engine.stop(Leaving::Quit);
}

/// A CHILD THAT LEAVES IS NOTICED AT ONCE, AND NOT AT THE END OF A TIMER.
///
/// The supervisor sleeps now, so something has to wake it, and that something is the end of the
/// child's pipes: a process exit closes them, both readers return, and `reader_finished` says so.
/// Proved by structure, not by a clock: no turn of the supervisor's wait may end on its timeout
/// between the quit and the reaped exit. The grace is twenty seconds, so only a missing wake can
/// reach the deadline. Watched fail by taking the notify out of `reader_finished`: the wait then
/// ends on the deadline, `try_wait` reaps the child that had already gone, and nothing is killed,
/// so the timeout count is the only thing that tells the two apart.
#[test]
fn a_child_that_leaves_is_noticed_without_waiting_for_a_timer() {
    let _live = live_process();
    let fixture = Fixture::new("prompt");
    let timings = Timings { stop_grace: Duration::from_secs(20), ..quick() };
    let engine = Engine::spawn_with(fixture.launch("serve"), timings);
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );

    let timer_wakes = engine.supervisor_timer_wakes();
    engine.stop(Leaving::Quit);

    assert_eq!(
        engine.supervisor_timer_wakes(),
        timer_wakes,
        "the supervisor waited on its timer for a child that left at once"
    );
    // It was asked, not killed: the kernel had a clean status for the run that served.
    let exit = engine.last_exit().expect("the run ended");
    assert_eq!(exit.code, Some(0));
    assert!(exit.served, "the reaped run is not the one that served");
}

/// THE CLOSE PRESS DOES NOT WAIT FOR THE ENGINE, AND THE EXIT DOES.
///
/// The freeze this repairs, measured on Omarchy: the press reached `Destroyed`'s `stop()` in
/// 11 ms and that call returned 3 004 ms later, with the window on screen the whole time. Both
/// halves are here, against an engine that ignores the ask and therefore takes the WHOLE grace
/// period. Proved by order, not by a clock: the test holds the shell's engine slot, which the stop
/// thread takes first, so nothing can reach the engine until the press has come back; a press that
/// waited for the stop could only come back once the stop had ended. Watched fail by making
/// `begin_stop` wait on its own stop (`finish_stop(SHUTDOWN_BOUND)` after `start_stop`): the press
/// then comes back after the bound with no stop under way.
#[test]
fn the_close_press_hands_the_engine_off_and_the_exit_waits_for_it() {
    let _live = live_process();
    let fixture = Fixture::new("quit-off-thread");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve-deaf"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");
    let engine = shell.engine();

    // Never `shell.engine()` while this is held: that would wait on this thread's own lock.
    let held = shell.engine.lock().expect("shell engine");
    let (came_back_tx, came_back) = mpsc::channel();
    {
        let shell = Arc::clone(&shell);
        thread::spawn(move || { let _ = came_back_tx.send(shell.begin_stop(Leaving::Quit)); });
    }
    let came_back = came_back.recv_timeout(Duration::from_secs(20));
    let under_way = a_stop_is_under_way(&shell);
    let state = engine.state();
    let released = Instant::now();
    drop(held);

    assert_eq!(came_back, Ok(true), "the press did not come back, having started the stop, before the engine was reached");
    assert!(under_way, "the press came back with no stop under way: it waited for the stop");
    assert!(matches!(state, EngineState::Serving { .. }), "the engine was stopped before the press came back: {state:?}");

    // The exit is where the waiting belongs, and by then there is no window to freeze.
    assert!(shell.finish_stop(Duration::from_secs(20)), "the shutdown did not finish inside the bound");
    assert!(released.elapsed() >= quick().stop_grace, "a deaf engine was not held to the grace period");
    assert_eq!(shell.engine().state(), EngineState::Stopped);
    #[cfg(unix)]
    assert!(!alive(pid), "process {pid} is gone");
    let _ = pid;
}

/// AN EXIT THAT NOBODY WARNED IS STILL A STOP. A platform that ends the app without a close
/// request — and the tray's own Quit — reaches `finish_stop` with nothing in flight, and the
/// engine must still be reaped there rather than left behind.
#[test]
fn an_exit_with_no_press_before_it_still_stops_the_engine() {
    let _live = live_process();
    let fixture = Fixture::new("quit-unwarned");
    let timings = Timings { stop_grace: Duration::from_secs(5), ..quick() };
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve"), timings)));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");

    assert!(shell.finish_stop(Duration::from_secs(20)));

    assert_eq!(shell.engine().state(), EngineState::Stopped);
    let exit = shell.engine().last_exit().expect("the run ended");
    assert_eq!(exit.code, Some(0), "it was killed rather than asked to leave: {:?}", fixture.lines());
    #[cfg(unix)]
    assert!(!alive(pid), "process {pid} is gone");
    let _ = pid;
}

/// THE RESTART DOOR'S RED CONTROL. Tauri's restart started the new copy while this engine still
/// ran, and an engine that ignores the ask is the hard case: only the kill past its grace ends
/// it. The new copy must start only after the engine has gone.
#[cfg(unix)]
#[test]
fn a_restart_starts_the_new_copy_only_after_the_engine_has_left() {
    let _live = live_process();
    let fixture = Fixture::new("restart-deaf");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve-deaf"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");

    let began = Instant::now();
    let idle = fence_for_tests(Duration::from_secs(30));
    let running_when_the_copy_started = restart_after(&shell, idle, || alive(pid));

    assert!(!running_when_the_copy_started, "the new copy started beside engine {pid}");
    assert!(began.elapsed() >= quick().stop_grace, "a deaf engine was not held to its grace");
    assert_eq!(shell.engine().state(), EngineState::Stopped);
}

/// A restart that did not happen — the Windows installer did not start after the engine left for
/// it — leaves an app with an engine again and a quit that still stops it.
#[test]
fn a_restart_that_did_not_happen_starts_the_engine_again_and_a_quit_still_stops_it() {
    let _live = live_process();
    let fixture = Fixture::new("restart-resume");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let before = shell.engine();

    assert!(shell.stop_for_restart(), "the engine did not leave inside the bound");
    assert_eq!(before.state(), EngineState::Stopped);
    assert_eq!(
        shell.resume_after_failed_restart(SHUTDOWN_BOUND),
        Resume::Resumed,
        "a restart nobody closed the app during did not resume"
    );

    assert!(!Arc::ptr_eq(&before, &shell.engine()), "the slot still holds the stopped engine");
    assert_eq!(
        shell.leaving.lock().stage,
        LeaveStage::NotStarted,
        "the quit was spent by a restart that never happened"
    );
}

/// A RESTART TELLS THE ENGINE BEFORE ITS INPUT CLOSES. The `leaving` frame is the last thing the
/// engine reads, and the engine still leaves on the EOF after it (exit 0, never the kill): that frame
/// is what makes the engine keep its organizer claim for the relaunch (`engine.ts`, the latch).
#[test]
fn a_restart_sends_the_leaving_frame_last_and_the_engine_still_leaves_on_the_eof() {
    let _live = live_process();
    let fixture = Fixture::new("restart-frame");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("record"), unhurried())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );

    assert!(shell.stop_for_restart(), "the engine did not leave inside the bound");

    let frames = fixture.frames();
    assert!(
        frames.last().is_some_and(is_the_restart_frame),
        "the last frame before the EOF was not the restart's: {frames:?}"
    );
    assert_eq!(frames.iter().filter(|f| is_the_restart_frame(f)).count(), 1, "{frames:?}");
    assert_eq!(fixture.exits(), 1, "the engine did not leave: {:?}", fixture.lines());
    let exit = shell.engine().last_exit().expect("the run ended");
    assert_eq!(exit.code, Some(0), "it was killed rather than asked to leave");
}

/// AND A QUIT SAYS NOTHING — the control. A close press, the app's own exit and every stop that is
/// not the same door coming back give the claim back, so the engine reads no frame at all.
#[test]
fn a_quit_sends_no_leaving_frame() {
    let _live = live_process();
    let fixture = Fixture::new("quit-no-frame");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("record"), unhurried())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );

    assert!(shell.begin_stop(Leaving::Quit));
    assert!(shell.finish_stop(Duration::from_secs(20)), "the shutdown did not finish inside the bound");

    assert_eq!(fixture.frames(), Vec::<serde_json::Value>::new(), "a quit told the engine something");
    assert_eq!(fixture.exits(), 1, "the engine did not leave: {:?}", fixture.lines());
}

/// A CLOSE PRESSED WHILE A RESTART'S STOP HAS NOT YET TOLD THE ENGINE WINS: the Quit replaces the
/// pending Restart, so the engine reads no `leaving` frame and gives its claim back. The stop thread
/// reaches the engine through the shell's engine slot; holding it keeps the restart untold.
#[test]
fn a_quit_pressed_before_the_restart_reaches_the_engine_wins() {
    let _live = live_process();
    let fixture = Fixture::new("quit-wins-restart");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("record"), unhurried())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    {
        let held = shell.engine.lock().expect("shell engine");
        assert!(shell.begin_stop(Leaving::Restart));
        assert!(!shell.begin_stop(Leaving::Quit), "a second stop was started beside the restart's");
        drop(held);
    }
    assert!(shell.finish_stop(Duration::from_secs(20)), "the shutdown did not finish inside the bound");
    assert_eq!(fixture.frames(), Vec::<serde_json::Value>::new(), "the engine was told it is restarting");
    assert_eq!(fixture.exits(), 1, "the engine did not leave: {:?}", fixture.lines());
}

/// AND A RESTART NEVER OVERRIDES A QUIT — the control, under the same hold.
#[test]
fn a_restart_pressed_during_a_quits_stop_stays_a_quit() {
    let _live = live_process();
    let fixture = Fixture::new("restart-after-quit");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("record"), unhurried())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    {
        let held = shell.engine.lock().expect("shell engine");
        assert!(shell.begin_stop(Leaving::Quit));
        assert!(!shell.begin_stop(Leaving::Restart), "a second stop was started beside the quit's");
        drop(held);
    }
    assert!(shell.finish_stop(Duration::from_secs(20)), "the shutdown did not finish inside the bound");
    assert_eq!(fixture.frames(), Vec::<serde_json::Value>::new(), "a quit told the engine it is restarting");
    assert_eq!(fixture.exits(), 1, "the engine did not leave: {:?}", fixture.lines());
}

/// Has a stop begun? Read without waiting: a lock somebody holds is a stop under way, which is
/// what the defect below looked like from outside.
fn a_stop_is_under_way(shell: &Shell) -> bool {
    match shell.leaving.state.try_lock() {
        Ok(slot) => slot.stage == LeaveStage::InFlight,
        Err(std::sync::TryLockError::WouldBlock) => true,
        Err(std::sync::TryLockError::Poisoned(_)) => panic!("the shutdown lock is poisoned"),
    }
}

/// A CLOSE PRESSED WHILE A RESTART STOPS THE ENGINE IS ANSWERED AT ONCE. The restart's wait held
/// the shutdown lock, so the press (and the window's own Destroyed and Exit) blocked the thread
/// that draws for the whole stop, and the close was then dropped. Now the window goes at the press,
/// the close adds no exit of its own because the restart is the exit, and the new copy still
/// starts only after the engine has left. Proved by order, not by a clock: the test holds the
/// shell's engine slot, so the restart's stop cannot reach the engine, and the press must come back
/// while that stop is still under way. Watched fail by making `stop_for_restart` wait inside the
/// shutdown lock: the press then comes back only after the restart's bound, with the restart done.
#[cfg(unix)]
#[test]
fn a_close_during_a_restarts_stop_is_answered_at_once_and_the_restart_still_waits_for_the_engine() {
    let _live = live_process();
    let fixture = Fixture::new("close-during-restart");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve-deaf"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");
    let idle = fence_for_tests(Duration::from_secs(30));

    // Never `shell.engine()` while this is held: that would wait on this thread's own lock.
    let held = shell.engine.lock().expect("shell engine");
    let (restarted_tx, restarted) = mpsc::channel();
    let restarting = {
        let shell = Arc::clone(&shell);
        thread::spawn(move || restart_after(&shell, idle, move || { let _ = restarted_tx.send(alive(pid)); }))
    };
    wait_for(|| a_stop_is_under_way(&shell), Duration::from_secs(10), "the restart to begin its stop");

    let (hid_tx, hid) = mpsc::channel();
    let (exit_tx, exited) = mpsc::channel();
    let (came_back_tx, came_back) = mpsc::channel();
    {
        let shell = Arc::clone(&shell);
        thread::spawn(move || {
            let started = shell.begin_stop(Leaving::Quit);
            shell.leave_with(idle, SHUTDOWN_BOUND, || {}, move || { let _ = hid_tx.send(()); }, move || { let _ = exit_tx.send(()); });
            let _ = came_back_tx.send(started);
        });
    }
    let came_back = came_back.recv_timeout(Duration::from_secs(20));
    let under_way = a_stop_is_under_way(&shell);
    let restart_done = restarted.try_recv().is_ok();
    let hidden = hid.try_recv().is_ok();
    drop(held);

    assert_eq!(came_back, Ok(false), "the press did not come back, starting no second stop, while the restart's stop was under way");
    assert!(under_way, "the press came back only after the restart's stop had ended");
    assert!(!restart_done, "the restart went before the engine could be reached");
    assert!(hidden, "the press did not take the window away itself");

    let engine_alive = restarted.recv_timeout(Duration::from_secs(20)).expect("the restart never went");
    assert!(!engine_alive, "the new copy started beside engine {pid}");
    restarting.join().unwrap();
    assert!(exited.try_recv().is_err(), "the close ran an exit of its own beside the restart's");
    assert!(shell.leaving.lock().quitting, "the close was not recorded");
}

/// A CLOSE IS NOTED AT THE PRESS, before the window's save: a restart that fails during that save
/// starts no engine behind a window that is going.
#[test]
fn a_close_noted_at_the_press_starts_no_engine_after_a_failed_restart() {
    let shell = Arc::new(Shell::inert_for_tests());
    assert!(shell.stop_for_restart());
    shell.note_quitting();
    assert_eq!(shell.resume_after_failed_restart(SHUTDOWN_BOUND), Resume::Quitting);
}

/// A RESTART THAT DOES NOT HAPPEN AFTER A CLOSE STARTS NO ENGINE. The Windows installer can fail to
/// start after the engine left for it, and the engine came back behind a window the close had
/// already taken away. The close is recorded under the shutdown lock, and the resume then starts
/// nothing and answers that the app is going.
#[test]
fn a_restart_that_does_not_happen_after_a_close_starts_no_engine() {
    let _live = live_process();
    let fixture = Fixture::new("restart-then-close");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let before = shell.engine();
    assert!(shell.stop_for_restart(), "the engine did not leave inside the bound");
    let idle = fence_for_tests(Duration::from_secs(30));
    let (hid_tx, hid) = mpsc::channel();
    let (exit_tx, exited) = mpsc::channel();
    shell.leave_with(idle, SHUTDOWN_BOUND, || {}, move || { let _ = hid_tx.send(()); }, move || { let _ = exit_tx.send(()); });
    hid.try_recv().expect("the press did not take the window away itself");

    assert_eq!(
        shell.resume_after_failed_restart(SHUTDOWN_BOUND),
        Resume::Quitting,
        "the engine was resumed for an app the person closed"
    );
    assert!(Arc::ptr_eq(&before, &shell.engine()), "an engine was started behind the closed window");
    assert_eq!(before.state(), EngineState::Stopped);
    assert_ne!(shell.leaving.lock().stage, LeaveStage::NotStarted, "the quit was handed back");
    assert!(exited.try_recv().is_err(), "the close ran an exit of its own beside the restart's");
}

/// A RESUME THAT GAVE UP ON A STOP STILL UNDER WAY LEAVES A CLOSE ITS EXIT. The stop for the
/// installer ran past its bound and so did the resume's wait, so no engine started again; the stage
/// left behind then answered a later close as a stop already under way, and the close hid the
/// window and never exited. The close now owns a stop of its own, and the app ends once it is done.
#[cfg(unix)]
#[test]
fn a_close_after_a_resume_that_gave_up_on_the_stop_still_ends_the_app() {
    let _live = live_process();
    let fixture = Fixture::new("resume-gave-up");
    // Deaf, and killed only past this grace, which outlasts both bounds below.
    let timings = Timings { stop_grace: Duration::from_secs(2), ..quick() };
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve-deaf"), timings)));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");
    // The hook's stop (`stop_for_restart`) with its bound run out, then the resume's.
    shell.begin_stop(Leaving::Restart);
    assert!(!shell.finish_stop(Duration::from_millis(100)), "a deaf engine left inside 100 ms");
    assert_eq!(shell.resume_after_failed_restart(Duration::from_millis(100)), Resume::StillLeaving);

    let idle = fence_for_tests(Duration::from_secs(30));
    let (hid_tx, hid) = mpsc::channel();
    let (exit_tx, exited) = mpsc::channel();
    shell.leave_with(idle, Duration::from_secs(10), || {}, move || { let _ = hid_tx.send(()); }, move || { let _ = exit_tx.send(alive(pid)); });

    hid.try_recv().expect("the press did not take the window away itself");
    let engine_alive = exited.recv_timeout(Duration::from_secs(8)).expect("the close never ended the app");
    assert!(!engine_alive, "the app ended before engine {pid} had gone");
    assert_eq!(fixture.starts(), 1, "an engine was started again: {:?}", fixture.lines());
}

/// EVERY WAIT ON ONE STOP SHARES THE FIRST ONE'S BOUND. A wait that joins a stop already being
/// waited for ends when the first one gives up, never after a bound of its own.
#[cfg(unix)]
#[test]
fn a_second_wait_on_one_stop_ends_with_the_first_ones_bound() {
    let _live = live_process();
    let fixture = Fixture::new("shared-bound");
    let timings = Timings { stop_grace: Duration::from_secs(2), ..quick() };
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve-deaf"), timings)));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let began = Instant::now();
    let first = {
        let shell = Arc::clone(&shell);
        thread::spawn(move || shell.finish_stop(Duration::from_millis(200)))
    };
    wait_for(|| shell.leaving.lock().ends_by.is_some(), Duration::from_secs(10), "the first wait to set its bound");
    let second = shell.finish_stop(Duration::from_secs(20));
    let waited = began.elapsed();

    assert!(!second, "a stop past its bound was reported as having left");
    assert!(!first.join().unwrap(), "a deaf engine was reported gone inside 200 ms");
    assert!(waited < Duration::from_secs(1), "the second wait took {waited:?}, a bound of its own");
    wait_for(
        || shell.engine().state() == EngineState::Stopped,
        Duration::from_secs(20),
        "the stop to finish behind the waits",
    );
}

// ── The install fence, on the close and the restart ─────────────────────────────────────────
//
// The stub, the probes and the fences are `updater_tests.rs`'s: the plugin's AppImage install
// parked between its rename and its chmod, and exits that record whether the image was whole.

use crate::updater::tests::{exit_probe, fence_for_tests, StubInstall, HELD_FOR};

/// THE CLOSE DURING AN INSTALL keeps the window, saying so, until the install returns; then the
/// window goes and the app exits. Without the fence read in `leave_with` the window went at the
/// press and the app exited mid-write, which left the AppImage truncated and not executable.
#[test]
fn a_close_during_an_install_keeps_the_window_and_exits_only_once_the_install_has_returned() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "close");
    let shell = Arc::new(Shell::inert_for_tests());
    let (told_tx, told) = mpsc::channel();
    let (hidden, hide) = exit_probe(stub.image());
    let (exited, exit) = exit_probe(stub.image());

    shell.leave_with(fence, Duration::from_secs(5), move || { let _ = told_tx.send(()); }, hide, exit);

    assert!(hidden.recv_timeout(HELD_FOR).is_err(), "the window went while the install was writing");
    assert!(exited.try_recv().is_err(), "the app exited while the install was writing");
    told.try_recv().expect("the window was not told the close waits for the install");
    assert!(fence.quit_waits(), "the report would not say a quit waits");
    stub.finish();
    let whole = hidden.recv_timeout(Duration::from_secs(10)).expect("the window was never hidden");
    assert!(whole, "the window went before the image was whole");
    let whole = exited.recv_timeout(Duration::from_secs(10)).expect("the app never exited");
    assert!(whole, "the app exited before the image was whole and executable");
}

/// THE POSITIVE ARM: with nothing installing, a close is what it was — the window hidden by the
/// press itself, the app gone as soon as the engine has left, and nothing said.
#[cfg(unix)]
#[test]
fn a_close_with_no_install_in_flight_hides_at_the_press_and_exits_once_the_engine_has_left() {
    let _live = live_process();
    let fixture = Fixture::new("close-no-install");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let pid = shell.engine().pid().expect("a running engine has a pid");
    let fence = fence_for_tests(Duration::from_secs(30));
    let told = Arc::new(AtomicU32::new(0));
    let counted = Arc::clone(&told);
    let (hid_tx, hid) = mpsc::channel();
    let (exit_tx, exited) = mpsc::channel();
    let began = Instant::now();

    shell.leave_with(
        fence,
        Duration::from_secs(5),
        move || { counted.fetch_add(1, Ordering::SeqCst); },
        move || { let _ = hid_tx.send(()); },
        move || { let _ = exit_tx.send((began.elapsed(), alive(pid))); },
    );

    hid.try_recv().expect("the press did not hide the window itself");
    let (at, engine_alive) = exited.recv_timeout(Duration::from_secs(10)).expect("the app never exited");
    assert!(!engine_alive, "the app exited before engine {pid} had left");
    assert!(at < Duration::from_secs(2), "a close with nothing installing took {at:?}");
    assert_eq!(told.load(Ordering::SeqCst), 0, "the window was told about an install that is not there");
}

/// THE BOUND ARM, on the close: an install that never returns keeps the window to the bound and no
/// longer, and the line is written once.
#[test]
fn a_close_during_an_install_that_never_returns_goes_at_the_bound() {
    static OUTLIVED: AtomicU32 = AtomicU32::new(0);
    fn counted(_: Duration) {
        OUTLIVED.fetch_add(1, Ordering::SeqCst);
    }
    let bound = Duration::from_millis(600);
    let fence: &'static InstallFence = Box::leak(Box::new(InstallFence::new(bound, counted)));
    let stuck = fence.begin_install().expect("the fence is open");
    let shell = Arc::new(Shell::inert_for_tests());
    let (hid_tx, hid) = mpsc::channel();
    let (exit_tx, exited) = mpsc::channel();
    let began = Instant::now();

    shell.leave_with(
        fence,
        Duration::from_secs(5),
        || {},
        move || { let _ = hid_tx.send(began.elapsed()); },
        move || { let _ = exit_tx.send(began.elapsed()); },
    );

    let hidden_at = hid.recv_timeout(Duration::from_secs(10)).expect("the window was never hidden");
    let exited_at = exited.recv_timeout(Duration::from_secs(10)).expect("the app never exited");
    assert!(hidden_at >= bound, "the window went before the bound: {hidden_at:?}");
    assert!(exited_at >= bound && exited_at < bound + Duration::from_secs(2), "exited at {exited_at:?}");
    assert_eq!(OUTLIVED.load(Ordering::SeqCst), 1, "install_outlived_quit_bound was not said exactly once");
    drop(stuck);
}

/// A RESTART DURING AN INSTALL — the relaunch card's, or any — waits for the install before it
/// stops the engine: the engine serves until then, and the new copy starts from a whole image.
#[test]
fn a_restart_during_an_install_waits_for_it_before_it_stops_the_engine() {
    let _live = live_process();
    let fixture = Fixture::new("restart-install");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("serve"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "restart-after");
    let (restarted, restart) = exit_probe(stub.image());
    let restarting = {
        let shell = Arc::clone(&shell);
        thread::spawn(move || restart_after(&shell, fence, restart))
    };

    assert!(restarted.recv_timeout(HELD_FOR).is_err(), "the restart went while the install was writing");
    assert!(
        matches!(shell.engine().state(), EngineState::Serving { .. }),
        "the engine was stopped while the restart waited for the install"
    );
    stub.finish();
    let whole = restarted.recv_timeout(Duration::from_secs(20)).expect("the restart never went");
    assert!(whole, "the new copy started before the image was whole");
    restarting.join().unwrap();
    assert_eq!(shell.engine().state(), EngineState::Stopped);
}

// ── The Windows installer's start, against a real engine ─────────────────────────────────────
//
// The plugin's Windows install runs the hook between preparing the installer and starting it, and
// `StubPayload` keeps that order. Each guard is driven through the shipped door (`ShellDoor`), so
// the stop and the resume under test are the ones the app makes.

use crate::updater::tests::{Start, StubPayload};
use crate::updater::{attempt, Attempt, InstallHook, Resumed, ShellDoor, Waiting};

/// THE ORDER: the hook returns only once the engine has gone, proved by the resource it
/// held, its witness, which the kernel lets go when the engine and everything it started have
/// exited. The plugin starts the installer as soon as the hook returns. An engine that ignores the
/// ask is the hard case: only the kill past its grace ends it.
#[cfg(unix)]
#[test]
fn the_install_hook_returns_only_once_the_engine_has_let_go_of_its_witness() {
    let _live = live_process();
    let fixture = Fixture::new("hook-order");
    let (data, engine) = witnessed(&fixture, "serve-deaf");
    let pid = engine.pid().expect("a running engine has a pid");
    let shell = Arc::new(Shell::around(engine));
    assert!(matches!(witness::read(&data), witness::Reading::Held), "the engine did not hold its witness");
    let hook = InstallHook::new(Arc::new(ShellDoor(Arc::clone(&shell))));

    let began = Instant::now();
    hook.run();

    assert!(
        matches!(witness::read(&data), witness::Reading::Free { .. }),
        "the installer could start while the engine still held its witness"
    );
    assert!(!alive(pid), "engine {pid} was still running when the installer could start");
    assert!(began.elapsed() >= quick().stop_grace, "a deaf engine was not held to its grace: {:?}", began.elapsed());
}

/// A START THAT FAILED: the engine comes back ONCE, only after its stop completed, and
/// through the spawn every engine takes, so the new one takes the witness the old one let go and
/// two engines on one directory cannot happen. The hard case is a stop that has NOT completed when
/// the hook gives up: a wait already under way set a bound shorter than the deaf engine's grace.
#[cfg(unix)]
#[test]
fn a_failed_start_brings_the_engine_back_once_after_its_stop_completed_through_the_witness() {
    let _live = live_process();
    let fixture = Fixture::new("hook-resume");
    let (data, engine) = witnessed(&fixture, "serve-deaf");
    let gone = engine.pid().expect("a running engine has a pid");
    let shell = Arc::new(Shell::around(engine));
    shell.begin_stop(Leaving::Quit);
    let short = {
        let shell = Arc::clone(&shell);
        thread::spawn(move || shell.finish_stop(Duration::from_millis(100)))
    };
    wait_for(|| shell.leaving.lock().ends_by.is_some(), Duration::from_secs(10), "the short wait to set its bound");
    let (planned_tx, planned) = mpsc::channel();
    let next = fixture.launch_in(&data, "serve-locked");
    plan_double::next(move || {
        let _ = planned_tx.send(alive(gone));
        Plan::Spawn(next)
    });
    let hook = Arc::new(InstallHook::new(Arc::new(ShellDoor(Arc::clone(&shell)))));
    let pending = Mutex::new(Some(Waiting::new(StubPayload::new(&hook, true, Start::Fails), b"v1".to_vec(), hook)));

    let outcome = attempt(&AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)), &pending, |_| {});

    assert!(matches!(outcome, Attempt::NotStarted(_, Resumed::Running)), "{outcome:?}");
    let beside = planned.recv_timeout(Duration::from_secs(10)).expect("the resume planned no engine");
    assert!(!beside, "the engine was started again while engine {gone} still ran");
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine started again to serve",
    );
    assert!(
        matches!(witness::read(&data), witness::Reading::Held),
        "the engine started again holds no witness, so it was spawned beside the old one"
    );
    assert_eq!(fixture.starts(), 2, "the engine was not started again exactly once: {:?}", fixture.lines());
    assert_eq!(shell.resume_after_failed_restart(SHUTDOWN_BOUND), Resume::NothingStopped, "a second resume");
    assert_eq!(fixture.starts(), 2, "a second resume started another engine: {:?}", fixture.lines());
    assert!(!short.join().unwrap(), "the short wait read a deaf engine as gone");
    shell.stop(Leaving::Quit);
}

/// Where the parent below tells its child which fixture to run in.
#[cfg(unix)]
const HOOK_CHILD_DIR: &str = "OHMAIL_TEST_HOOK_CHILD_DIR";

/// THE CHILD HALF of the test below and nothing else: it returns at once unless its parent named a
/// fixture. It presses the way the plugin's Windows install ends when the installer starts: the
/// hook, then the process exit, with a real engine and a resume that would show if one ran.
#[cfg(unix)]
#[test]
#[ignore = "the child process of a_started_installer_ends_the_app_and_nothing_starts_the_engine_again"]
fn child_the_plugins_windows_install_that_starts_its_installer() {
    let Some(dir) = std::env::var_os(HOOK_CHILD_DIR) else { return };
    let fixture = Fixture::adopt(PathBuf::from(dir));
    let (data, engine) = witnessed(&fixture, "serve-locked");
    let shell = Arc::new(Shell::around(engine));
    // A resume plans its engine before it spawns one, so the mark is down before any exit can win.
    let (next, mark) = (fixture.launch_in(&data, "serve-locked"), fixture.dir.join("planned-again"));
    plan_double::next(move || {
        let _ = fs::write(&mark, b"planned");
        Plan::Spawn(next)
    });
    let hook = Arc::new(InstallHook::new(Arc::new(ShellDoor(Arc::clone(&shell)))));
    let pending = Mutex::new(Some(Waiting::new(StubPayload::new(&hook, true, Start::Exits), b"v1".to_vec(), hook)));
    let _ = attempt(&AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)), &pending, |_| {});
    // The stub exits inside the install; reaching this line means the plugin's order was not kept.
    std::process::exit(3);
}

/// A START THAT SUCCEEDED: the plugin ends the process right after the hook, and nothing
/// starts the engine again. In a child process, because the exit is the subject: one engine
/// started, it left before the exit, nothing started another, and no engine outlived the app.
#[cfg(unix)]
#[test]
fn a_started_installer_ends_the_app_and_nothing_starts_the_engine_again() {
    let _live = live_process();
    let fixture = Fixture::new("hook-success");
    let child = Command::new(std::env::current_exe().expect("the test binary"))
        .args(["engine::tests::child_the_plugins_windows_install_that_starts_its_installer", "--exact", "--ignored", "--test-threads=1"])
        .env(HOOK_CHILD_DIR, &fixture.dir)
        .stdin(Stdio::null())
        .output()
        .expect("the child could not be started");

    let said = String::from_utf8_lossy(&child.stdout);
    assert!(said.contains("1 test"), "the child ran nothing: {said}");
    assert_eq!(child.status.code(), Some(0), "the child did not end as the plugin ends it: {said}");
    assert!(!fixture.dir.join("planned-again").exists(), "an engine was planned again after the installer started");
    assert_eq!(fixture.starts(), 1, "an engine was started again: {:?}", fixture.lines());
    assert_eq!(fixture.exits(), 1, "the engine did not leave before the exit: {:?}", fixture.lines());
    assert!(
        matches!(witness::read(&fixture.dir.join("data")), witness::Reading::Free { .. }),
        "an engine outlived the app"
    );
}

// ── Supervision: noticing, restarting, and knowing when to stop ─────────────────────────────

#[test]
fn an_engine_that_dies_is_noticed_and_restarted_a_bounded_number_of_times() {
    let _live = live_process();
    let fixture = Fixture::new("crashloop");
    let engine = Engine::spawn_with(fixture.launch("serve-then-die"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(30),
        "the restart budget to run out",
    );
    assert_eq!(fixture.starts(), MAX_STARTS as usize, "one start and three restarts: {:?}", fixture.lines());

    match engine.state() {
        EngineState::Failed { reason, last: Some(exit) } => {
            assert!(exit.served, "each run did serve before dying");
            assert_eq!(exit.code, Some(9));
            assert!(reason.contains("stopped restarting"), "the reason says it gave up: {reason}");
            // This mode dies QUIETLY — one INFO line on stderr and an exit — so the shell has
            // nothing of the child's to quote. That is the branch where the duplicate-copy guess
            // is still offered, and it is offered as one thing that does this rather than as the
            // cause. `giving_up_quotes_what_the_engine_actually_said` holds the other branch.
            assert!(reason.contains("wrote nothing that named a cause"), "{reason}");
            assert!(reason.contains("another copy"), "the fallback still offers the guess: {reason}");
        }
        other => panic!("expected a failed state, got {other:?}"),
    }

    // And it stays down. A supervisor that gave up and then quietly tried again would be the
    // restart loop with extra steps.
    thread::sleep(Duration::from_millis(400));
    assert_eq!(fixture.starts(), MAX_STARTS as usize);
    engine.stop(Leaving::Quit);
}

/// THE SENTENCE THE USER GETS NAMES THE CAUSE THE CHILD NAMED, AND GUESSES NOTHING.
///
/// For two releases this message asserted that another running copy of ohmail *was* the cause of
/// any crash loop. On Windows the cause was a main module Node could not resolve — the child said
/// so, four times, on a stream this shell was already teeing to its log file — and the app told
/// the user to go looking for a second copy that did not exist.
#[test]
fn giving_up_quotes_what_the_engine_actually_said() {
    let _live = live_process();
    let fixture = Fixture::new("loud-crashloop");
    let engine = Engine::spawn_with(fixture.launch("die-loudly"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(30),
        "the restart budget to run out",
    );
    assert_eq!(fixture.starts(), MAX_STARTS as usize, "{:?}", fixture.lines());

    match engine.state() {
        EngineState::Failed { reason, .. } => {
            assert!(
                reason.contains("Error: EISDIR: illegal operation on a directory, lstat 'C:'"),
                "the child's own words: {reason}"
            );
            assert!(
                !reason.contains("another copy"),
                "a cause was known, so nothing is guessed: {reason}"
            );
            // The FIRST line that named an error, not the last one — the child also reported the
            // consequence of its failure, and quoting that would diagnose the symptom.
            assert!(!reason.contains("the connection closed"), "the first error, not the last: {reason}");
            assert!(!reason.contains("Node.js v22"), "not the sign-off banner: {reason}");
            assert!(!reason.contains("binding.lstat"), "not the source echo either: {reason}");
        }
        other => panic!("expected a failed state, got {other:?}"),
    }
    engine.stop(Leaving::Quit);
}

/// ONCE THE ENGINE HAS SERVED, THE NEWEST ERROR IS THE ONE THAT MATTERS.
///
/// The rule above — quote the first error line — is right for a run that never started, where
/// everything after the first error is its consequence. It is WRONG for a run that was healthy and
/// then stopped being healthy: an engine that failed one request hours earlier and then died of a
/// full disk would be reported as that request. `ready` is what tells the two apart.
#[test]
fn a_run_that_served_is_diagnosed_by_its_last_error_not_its_first() {
    let _live = live_process();
    let fixture = Fixture::new("served-crashloop");
    let engine = Engine::spawn_with(fixture.launch("serve-then-loud-die"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(40),
        "the restart budget to run out",
    );

    match engine.state() {
        EngineState::Failed { reason, .. } => {
            assert!(reason.contains("ENOSPC"), "the error it died of: {reason}");
            assert!(
                !reason.contains("request_failed"),
                "not the one it survived hours earlier: {reason}"
            );
        }
        other => panic!("expected a failed state, got {other:?}"),
    }
    engine.stop(Leaving::Quit);
}

/// AN ATTEMPT THAT SAID NOTHING DOES NOT ERASE ONE THAT DID.
///
/// `Shared::last_error` is per RUN, so a status read between children cannot report the previous
/// one's error as this one's. The give-up message needs the other lifetime: attempts do not have
/// to fail identically, and here only the FIRST of four says why. Clearing the diagnostic with the
/// child would make the shell announce that the engine "wrote nothing that named a cause" about a
/// crash loop whose cause it had been told — the same false diagnosis this change removes, one
/// layer up. Reported by review.
#[test]
fn a_later_silent_attempt_does_not_erase_the_reason_an_earlier_one_gave() {
    let _live = live_process();
    let fixture = Fixture::new("loud-once-crashloop");
    let engine = Engine::spawn_with(fixture.launch("loud-once"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(30),
        "the restart budget to run out",
    );
    assert_eq!(fixture.starts(), MAX_STARTS as usize, "{:?}", fixture.lines());

    match engine.state() {
        EngineState::Failed { reason, .. } => {
            assert!(
                reason.contains("EACCES: permission denied"),
                "the first attempt's reason survives three silent ones: {reason}"
            );
            assert!(!reason.contains("wrote nothing"), "{reason}");
            assert!(!reason.contains("another copy"), "{reason}");
        }
        other => panic!("expected a failed state, got {other:?}"),
    }
    engine.stop(Leaving::Quit);
}

#[test]
fn a_stray_write_to_the_frame_stream_is_fatal_to_that_run() {
    let _live = live_process();
    // The engine goes to some length to keep its stdout pure, because a length-prefixed stream
    // has no resync point. If prose ever reaches it anyway, the only correct response is to end
    // the run — and to say so, because the symptom otherwise appears nowhere near the cause.
    let fixture = Fixture::new("noise");
    let engine = Engine::spawn_with(fixture.launch("noise"), quick());

    wait_for(
        || matches!(engine.state(), EngineState::Failed { .. }),
        Duration::from_secs(30),
        "the restart budget to run out",
    );
    assert_eq!(fixture.starts(), MAX_STARTS as usize);
    // Every run ended: the budget is spent only by reaped runs, and the last one reaped is a run
    // that served before its stray write — read off waitpid, since a run the shell kills writes no
    // exit line of its own.
    let exit = engine.last_exit().expect("the last run was reaped");
    assert!(exit.served, "the reaped run never reached ready: {:?}", fixture.lines());
    engine.stop(Leaving::Quit);
}

#[test]
fn stopping_during_a_restart_delay_does_not_wait_the_delay_out() {
    let _live = live_process();
    let mut timings = quick();
    timings.backoff_base = Duration::from_secs(30);
    timings.backoff_cap = Duration::from_secs(30);
    let fixture = Fixture::new("interrupt-backoff");
    let engine = Engine::spawn_with(fixture.launch("die"), timings);

    wait_for(
        || matches!(engine.state(), EngineState::Restarting { .. }),
        Duration::from_secs(20),
        "the supervisor to enter its restart delay",
    );
    let began = Instant::now();
    engine.stop(Leaving::Quit);
    assert!(began.elapsed() < Duration::from_secs(5), "stop returned in {:?}", began.elapsed());
    assert_eq!(engine.state(), EngineState::Stopped);
}

#[test]
fn the_restart_delay_backs_off_and_is_capped() {
    let t = Timings::default();
    assert_eq!(backoff(2, t), Duration::from_secs(1));
    assert_eq!(backoff(3, t), Duration::from_secs(2));
    assert_eq!(backoff(4, t), Duration::from_secs(4));
    assert_eq!(backoff(9, t), RESTART_BACKOFF_CAP);
}

// ── The contract, and the things that must never be printed ─────────────────────────────────

#[test]
fn the_session_token_is_not_printable() {
    // The `ready` frame carries the credential the UI authenticates with. It travels in-band on a
    // pipe nobody else holds, and it stays private only if nothing formats it.
    let ready = Ready {
        base_url: "http://sidecar".to_string(),
        account_id: "acc-1".to_string(),
        user_id: "usr-1".to_string(),
        mailbox_id: "mbx-1".to_string(),
        session_token: Secret("tok_do_not_print_me".to_string()),
        credential_state: CredentialState::Ready,
    };
    let printed = format!("{ready:?}");
    assert!(!printed.contains("tok_do_not_print_me"), "the token reached a Debug output: {printed}");
    assert!(printed.contains("<redacted>"));
    assert_eq!(ready.session_token.expose(), "tok_do_not_print_me");
}

#[test]
fn the_serving_state_names_the_mailbox_and_nothing_else() {
    // Deliberately not the data directory: a path under the user's home carries their account
    // name, and the shell that set it already knows what it is.
    let state = EngineState::Serving { mailbox_id: "mbx-1".to_string() };
    let printed = format!("{state:?}");
    assert!(printed.contains("mbx-1"));
    assert!(!printed.to_lowercase().contains("token"));
}

#[test]
fn frame_contract_is_the_engines() {
    // These four numbers belong to the engine's codec, not to this shell. They are asserted here
    // so that changing one is a deliberate act with a red test attached — this file cannot reach
    // the engine's own source, so it cannot do better than that, and saying so is the point.
    assert_eq!(PROTOCOL_VERSION, 1);
    assert_eq!(PREAMBLE_BYTES, 8);
    assert_eq!(MAX_HEADER_BYTES, 64 * 1024);
    assert_eq!(MAX_BODY_BYTES, 64 * 1024 * 1024);
}

#[test]
fn the_main_window_owns_install_changes_and_companions_keep_their_account_routes() {
    for label in ["main", "secondary-mail-2-example", "secondary-cal-2-example",
                  "secondary-reader-2-example", "secondary-compose-2-example"] {
        let main = label == "main";
        let compose = label.starts_with("secondary-compose-");
        let product = main || label.starts_with("secondary-mail-") || label.starts_with("secondary-cal-");
        for (method, route) in [
            ("DELETE", "/cloud/session"),
            ("DELETE", "/cloud/session?revoke=host"),
            ("DELETE", "http://localhost/api/mail/../cloud/session"),
            ("POST", "/cloud/signin"),
            ("POST", "/cloud/pair-redeem"),
            ("POST", "/auth/logout"),
            ("POST", "/auth/refresh/logout"),
            ("DELETE", "/local/stored-login"),
            ("DELETE", "/devices/example"),
            ("POST", "/local/organizer/takeover"),
            ("POST", "/mailboxes/example/release"),
            ("POST", "/%6dailboxes/example/release"),
            ("POST", "/%61pi/mailboxes/example/release"),
            ("POST", "/api//mailboxes/example/release"),
            ("POST", "/api/mailboxes/example/organize"),
            ("POST", "/mailboxes/example/resync"),
            ("POST", "/mailboxes/oauth/microsoft/start"),
            ("PATCH", "/mailboxes/example"),
            ("DELETE", "/mailboxes/example"),
            ("GET", "/mailboxes/example/organizer"),
            ("POST", "/mailboxes/example/profile-import/replace"),
            ("GET", "/mailboxes/example/profile-import"),
            ("POST", "/mailboxes/example/profile-import"),
            ("POST", "/mailboxes/example/filings/retry"),
            ("GET", "/local/mailboxes/connections"),
            ("PATCH", "/local/mailboxes/example"),
            ("PUT", "/local/ai"),
            ("PUT", "/away-responder"),
            ("PUT", "/api/away-responder"),
            ("PATCH", "/account/ai"),
            ("DELETE", "/account"),
            ("PATCH", "/api/account/screening"),
            ("PATCH", "/consent/settings"),
            ("POST", "/consent/reset"),
            ("POST", "/consent/seed"),
            ("PATCH", "/calendar/settings"),
            ("POST", "/calendar/connections"),
            ("DELETE", "/calendar/connections/example"),
            ("POST", "/calendar/connections/example/sign-in"),
            ("POST", "/notify-rules"),
            ("POST", "/workflows"),
            ("PATCH", "/account/storage"),
            ("POST", "/account/manage-link/change"),
            ("DELETE", "/auth/2fa/totp"),
            ("PATCH", "/unlisted-route"),
            ("GET", "/unlisted-route"),
        ] {
            assert_eq!(window_engine_request_allowed(label, method, route), main,
                "{label} {method} {route}");
        }
        for (method, route) in [
            ("GET", "/cloud/session/wait"),
            ("POST", "/cloud/session/renew"),
            ("GET", "/auth/session"),
            ("GET", "/mailboxes?counts=1"),
            ("GET", "/away-responder"),
            ("POST", "/local/window/outbox"),
            ("POST", "/drafts/example/send"),
            ("PUT", "/cloud/staged-upload/example"),
        ] {
            assert!(window_engine_request_allowed(label, method, route), "{label} {method} {route}");
        }
        for (method, route) in [
            ("POST", "/local/mailboxes/connections/retry"),
            ("POST", "/mailboxes/example/gap-letters"),
            ("POST", "/mailboxes/example/organizer-notice/dismiss"),
            ("GET", "/trash/window"),
            ("GET", "/search"),
            ("GET", "/mirror/freshness"),
            ("PATCH", "/calendar/calendars/example"),
            ("POST", "/calendar/connections/example/check"),
            ("POST", "/sync/pull"),
        ] {
            assert_eq!(window_engine_request_allowed(label, method, route), product, "{label} {method} {route}");
        }
        for route in ["/messages/example/triage", "/calendar/writes"] {
            assert_eq!(window_engine_request_allowed(label, "POST", route), !compose, "{label} POST {route}");
        }
    }
}

#[test]
fn companion_windows_only_have_the_commands_for_their_work() {
    use std::collections::BTreeSet;

    let shared = [
        "allow-close-secondary-window", "allow-dropped-file-chunk", "allow-dropped-files-take",
        "allow-engine-request", "allow-engine-status", "allow-host-state", "allow-leave-saved",
        "allow-link-ask-open", "allow-omarchy-theme", "allow-open-link", "allow-open-secondary-window", "allow-page-selection",
        "allow-read-attachment-preview", "allow-release-attachment-preview", "allow-rendered-links-batch", "allow-save-attachment",
        "allow-stage-attachment-preview", "allow-title-secondary-window", "allow-window-outbox-lock",
        "core:event:allow-listen",
    ];
    for (capability, windows, extra) in [
        (SECONDARY_PRODUCT_CAPABILITY, ["secondary-mail-*", "secondary-cal-*"], &["allow-omarchy-theme-refused", "allow-ui-vitals"][..]),
        (READING_WRITING_CAPABILITY, ["secondary-reader-*", "secondary-compose-*"], &[][..]),
    ] {
        let capability: serde_json::Value = serde_json::from_str(capability).unwrap();
        assert_eq!(capability["windows"], serde_json::json!(windows));
        let entries = capability["permissions"].as_array().unwrap();
        let actual: BTreeSet<_> = entries.iter().map(|permission| permission.as_str().unwrap()).collect();
        let expected: BTreeSet<_> = shared.iter().chain(extra).copied().collect();
        assert_eq!(entries.len(), actual.len(), "duplicate grants for {windows:?}");
        assert_eq!(actual, expected, "{windows:?}");
    }
}

#[test]
fn detached_mail_panes_only_use_the_routes_their_work_needs() {
    let main = "main";
    let reader = "secondary-reader-2-example";
    let compose = "secondary-compose-2-example";
    for (method, route) in [
        ("POST", "/mailboxes/example/release"),
        ("POST", "/mailboxes/example/resync"),
        ("GET", "/mailboxes/example/organizer"),
        ("DELETE", "/account"),
        ("PATCH", "/calendar/settings"),
        ("PATCH", "/unlisted-route"),
    ] {
        assert!(window_engine_request_allowed(main, method, route));
        assert!(!window_engine_request_allowed(reader, method, route), "reader: {method} {route}");
        assert!(!window_engine_request_allowed(compose, method, route), "composer: {method} {route}");
    }
    assert!(window_engine_request_allowed(reader, "POST", "/messages/example/triage"));
    assert!(!window_engine_request_allowed(compose, "POST", "/messages/example/triage"));
    assert!(window_engine_request_allowed(reader, "GET", "/messages/example/live-body"));
    assert!(!window_engine_request_allowed(compose, "GET", "/messages/example/live-body"));
    assert!(window_engine_request_allowed(compose, "POST", "/drafts/example/send"));
    assert!(window_engine_request_allowed(reader, "PUT", "/cloud/staged-upload/example"));
    // The files of the letter a window writes: announced, handed over, read back and taken off, and nothing beside them.
    for window in [reader, compose] {
        for (method, route) in [
            ("POST", "/drafts/example/files"),
            ("POST", "/drafts/example/files/one/pieces"),
            ("GET", "/drafts/example/files/one"),
            ("DELETE", "/drafts/example/files/one"),
        ] {
            assert!(window_engine_request_allowed(window, method, route), "{window}: {method} {route}");
        }
        assert!(!window_engine_request_allowed(window, "PUT", "/drafts/example/files/one"));
        assert!(!window_engine_request_allowed(window, "DELETE", "/drafts/example/files"));
    }
}

#[test]
fn the_window_request_body_reads_each_of_its_three_spellings() {
    assert_eq!(window_request_body(None, None, None).unwrap(), Vec::<u8>::new());
    assert_eq!(window_request_body(Some(vec![1, 2, 255]), None, None).unwrap(), vec![1, 2, 255]);
    assert_eq!(window_request_body(None, Some("{\"a\":\"é\"}".into()), None).unwrap(), "{\"a\":\"é\"}".as_bytes());
    // "AAEC/w==" is the bytes 0, 1, 2, 255.
    assert_eq!(window_request_body(None, None, Some("AAEC/w==".into())).unwrap(), vec![0, 1, 2, 255]);
}

#[test]
fn a_window_request_body_in_two_forms_or_bad_base64_is_refused() {
    assert!(window_request_body(Some(vec![1]), Some("x".into()), None).unwrap_err().contains("more than one form"));
    assert!(window_request_body(None, Some("x".into()), Some("eA==".into())).unwrap_err().contains("more than one form"));
    assert!(window_request_body(None, None, Some("not base64!".into())).unwrap_err().contains("not base64"));
}

#[test]
fn default_timings_are_the_shipped_ones() {
    let t = Timings::default();
    assert_eq!(t.stop_grace, STOP_GRACE);
    assert_eq!(t.healthy_for, HEALTHY_FOR);
    assert_eq!(t.backoff_base, RESTART_BACKOFF_BASE);
    assert_eq!(t.backoff_cap, RESTART_BACKOFF_CAP);
    assert_eq!(MAX_STARTS, 4);
}

// ── The bridge: a request down the pipe, an answer back ─────────────────────────────────────
//
// The transport is what makes `engine.rs` load-bearing rather than a lifecycle nobody consults.
// Everything below runs against a real child over a real pipe, for the reason stated at the top of
// this file: a correlation map tested against a fake stream would prove nothing about the failure
// that matters, which is a UI waiting for ever on an engine that is not going to answer.

/// Wait until the engine reports `Serving`, or fail saying what it reported instead.
fn serving(engine: &Engine) {
    wait_for(|| matches!(engine.state(), EngineState::Serving { .. }), Duration::from_secs(10), "Serving");
}

fn get(path: &str) -> EngineRequest {
    EngineRequest {
        method: "GET".to_string(),
        url: format!("http://sidecar{path}"),
        headers: vec![("accept".to_string(), "application/json".to_string())],
        body: Vec::new(),
    }
}

#[test]
fn a_request_crosses_the_pipe_and_the_answer_comes_back() {
    let _live = live_process();
    let f = Fixture::new("echo");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);

    let answer = engine.request(get("/mailboxes")).expect("the engine answered");
    assert_eq!(answer.status, 200);
    assert_eq!(answer.status_text, "OK");
    assert!(answer.headers.iter().any(|(k, v)| k == "content-type" && v == "application/json"));

    // The body is the engine's own account of what it received, so this asserts what crossed the
    // pipe rather than what this process believes it sent.
    let said: serde_json::Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(said["method"], "GET");
    assert_eq!(said["url"], "http://sidecar/mailboxes");

    engine.stop(Leaving::Quit);
}

/// THE MAILBOX A PAIRED LAUNCH NAMES AFTER `ready`. A paired install's `ready` names none (it has no
/// address), and the window opens mail only under a named one, so without this frame it waited on
/// "Opening your mailbox…" until a relaunch. The name is read before the answer that follows it on
/// the one reader, so no sleep stands between the request and the assertion; a malformed id is
/// refused, and a second name moves nothing.
#[test]
fn a_mailbox_named_after_ready_fills_the_empty_id_before_the_next_answer() {
    let _live = live_process();
    let f = Fixture::new("unnamed");
    let engine = Engine::spawn_with(f.launch("unnamed"), quick());
    serving(&engine);
    assert_eq!(engine.state(), EngineState::Serving { mailbox_id: String::new() });

    let answer = engine.request(get("/cloud/pair-redeem")).expect("the engine answered");
    assert_eq!(answer.status, 200);
    assert_eq!(engine.state(), EngineState::Serving { mailbox_id: "mbx-2".to_string() });
    assert_eq!(engine.ready().expect("ready").mailbox_id, "mbx-2");

    engine.stop(Leaving::Quit);
}

/// …and a launch whose `ready` named its mailbox keeps it: the frame fills an empty id, never moves one.
#[test]
fn a_mailbox_frame_never_moves_a_mailbox_ready_named() {
    let _live = live_process();
    let f = Fixture::new("renamed");
    let engine = Engine::spawn_with(f.launch("renamed"), quick());
    serving(&engine);

    let answer = engine.request(get("/health")).expect("the engine answered");
    assert_eq!(answer.status, 200);
    assert_eq!(engine.state(), EngineState::Serving { mailbox_id: "mbx-1".to_string() });
    assert_eq!(engine.ready().expect("ready").mailbox_id, "mbx-1");

    engine.stop(Leaving::Quit);
}

#[test]
fn the_shell_adds_the_authorization_and_the_caller_cannot() {
    let _live = live_process();
    // THE POINT OF THE WHOLE ARRANGEMENT. The per-launch session token is the engine's credential;
    // it reaches the child and never the caller. A caller that could set the header could also read
    // back what it set, which is the one way a token gets out of this process.
    let f = Fixture::new("auth");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);

    let mut req = get("/health");
    req.headers.push(("Authorization".to_string(), "Bearer i-chose-this".to_string()));
    let answer = engine.request(req).expect("the engine answered");

    let said: serde_json::Value = serde_json::from_slice(&answer.body).expect("json");
    let headers = said["h"].as_array().expect("headers");
    let auth: Vec<&str> = headers
        .iter()
        .filter(|pair| pair[0].as_str().is_some_and(|k| k.eq_ignore_ascii_case("authorization")))
        .map(|pair| pair[1].as_str().unwrap_or(""))
        .collect();
    assert_eq!(auth.len(), 1, "exactly one authorization reached the engine: {auth:?}");
    assert_eq!(auth[0], format!("Bearer tok_{}", "a".repeat(24)));
    assert!(!auth[0].contains("i-chose-this"), "the caller's authorization was forwarded");

    engine.stop(Leaving::Quit);
}

#[test]
fn a_root_relative_path_is_composed_against_the_engines_own_base() {
    let _live = live_process();
    // THE JOIN NOBODY WAS TESTING, and it was broken.
    //
    // The window's client addresses the engine with root-relative paths — `/sync?since=0`,
    // `/mailboxes` — because naming a host in the webview's bundle is the one thing that bundle
    // must never do. The engine parses what arrives with the platform's `Request`, which requires
    // an absolute URL and throws on a relative one; the whole point of the `baseUrl` in the ready
    // frame is that this side owns the composition.
    //
    // Every layer was tested with its own convention and nothing tested the seam: the Rust tests
    // below compose absolute URLs by hand, and the engine's own end-to-end suite drives a client
    // that already carries a base. So a root-relative request — the only kind the window actually
    // sends — reached the engine verbatim and came back as a transport failure.
    let f = Fixture::new("relative");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);

    let answer = engine
        .request(EngineRequest {
            method: "GET".to_string(),
            url: "/sync?since=0".to_string(),
            headers: Vec::new(),
            body: Vec::new(),
        })
        .expect("the engine answered");
    let said: serde_json::Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(said["url"], "http://sidecar/sync?since=0");

    // An absolute URL is passed through untouched — the shell composes, it does not rewrite.
    let answer = engine.request(get("/mailboxes")).expect("the engine answered");
    let said: serde_json::Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(said["url"], "http://sidecar/mailboxes");

    engine.stop(Leaving::Quit);
}

#[test]
fn a_request_body_reaches_the_engine_intact() {
    let _live = live_process();
    let f = Fixture::new("body");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);

    let answer = engine
        .request(EngineRequest {
            method: "POST".to_string(),
            url: "http://sidecar/rules".to_string(),
            headers: vec![("content-type".to_string(), "application/json".to_string())],
            body: br#"{"from":"petra@nordlys.example"}"#.to_vec(),
        })
        .expect("the engine answered");
    let said: serde_json::Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(said["method"], "POST");
    assert_eq!(said["body"], r#"{"from":"petra@nordlys.example"}"#);

    engine.stop(Leaving::Quit);
}

#[test]
fn an_engine_that_dies_mid_request_fails_the_caller_instead_of_hanging() {
    let _live = live_process();
    // THE ACCEPTANCE FOR THE WHOLE CORRELATION MAP, and the reason there is no timer in this file.
    //
    // `mute` accepts the request and answers nothing. Killing it must fail the caller — a promise
    // that never settles is a spinner for ever with no log line near the cause. Mutate
    // `drain_waiting` out of the run-end path and this test hangs until the harness kills it,
    // which is exactly what a user would experience.
    let f = Fixture::new("mute");
    let engine = Arc::new(Engine::spawn_with(f.launch("mute"), quick()));
    serving(&engine);

    let asking = Arc::clone(&engine);
    let caller = thread::spawn(move || asking.request(get("/sync")));

    // Give the request time to be written and registered before the engine is taken away.
    thread::sleep(Duration::from_millis(150));
    let pid = engine.pid().expect("a running engine");
    // Taken away the way the platform takes a process away. Windows ships no `kill`, so this
    // shelled out to a program that does not exist there and failed with "could not kill the
    // engine" — a message about the test's own tooling, not about the shell under test. What is
    // asserted is unchanged: a request in flight when the engine dies must FAIL the caller rather
    // than hang for ever. Only the manner of the killing is per-platform. `/T` takes the process
    // tree, which is what `kill -9` on the child amounts to here.
    let killed = if cfg!(windows) {
        std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .status()
            .expect("taskkill runs")
    } else {
        std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .status()
            .expect("kill runs")
    };
    assert!(killed.success(), "could not kill the engine");

    let answer = caller.join().expect("the calling thread did not panic");
    let err = answer.expect_err("a killed engine answered a request");
    assert!(!err.is_empty(), "the failure said nothing");

    engine.stop(Leaving::Quit);
}

#[test]
fn a_request_before_serving_is_refused_by_name() {
    // Every state that is not `Serving` gets its own sentence, because "the request failed" is the
    // one answer that helps nobody decide what to render.
    let engine = Engine::inert(EngineState::Absent { looked_for: "/nowhere/ohmail-engine".to_string() });
    let err = engine.request(get("/sync")).expect_err("an absent engine answered");
    assert!(err.contains("no local engine"), "{err}");

    let engine = Engine::inert(EngineState::NoKey { reason: "the keystore is locked".to_string() });
    let err = engine.request(get("/sync")).expect_err("a keyless engine answered");
    assert_eq!(err, "the keystore is locked");
}

#[test]
fn the_credential_state_rides_on_the_ready_frame() {
    let _live = live_process();
    let f = Fixture::new("cred");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);
    assert_eq!(engine.ready().expect("ready").credential_state, CredentialState::Ready);
    engine.stop(Leaving::Quit);
}

#[test]
fn an_engine_that_says_nothing_about_credentials_is_unknown_and_not_absent() {
    // An older engine sends no `credentialState`. Reading that as "no password" would put a
    // password prompt in front of somebody whose mailbox is working.
    assert_eq!(CredentialState::parse(None), CredentialState::Unknown);
    assert_eq!(CredentialState::parse(Some("nonsense")), CredentialState::Unknown);
    assert_eq!(CredentialState::parse(Some("absent")), CredentialState::Absent);
    assert_eq!(CredentialState::parse(Some("unreadable")), CredentialState::Unreadable);
    assert_eq!(CredentialState::parse(Some("ready")), CredentialState::Ready);
}

#[test]
fn the_boot_contracts_refusal_survives_the_trip_through_this_shell() {
    // THE HALF OF THE BOOT CONTRACT THAT IS RUST. The engine withholds a credential proved against
    // a different server than it was configured for and reports `foreign-host`; this shell is the
    // only thing between that word and the window, and it re-emits what it parsed rather than
    // forwarding the raw frame. So a missing arm here does not fail loudly — it degrades to
    // `Unknown`, whose surface treatment is "the engine is newer than this window, nothing is
    // wrong", printed over a mailbox that has stopped syncing.
    //
    // Both directions, because only the pair is the claim: `parse` recognises the word, and
    // `as_str` gives back the SAME word the window switches on. A one-sided test would pass with a
    // variant that parses correctly and re-emits under a spelling no surface has a case for.
    assert_eq!(CredentialState::parse(Some("foreign-host")), CredentialState::ForeignHost);
    assert_eq!(CredentialState::ForeignHost.as_str(), "foreign-host");
    // Not folded into the neighbour it would most plausibly be confused with. `unreadable` says
    // the keystore will not open the credential, which here it opens perfectly.
    assert_ne!(CredentialState::parse(Some("foreign-host")), CredentialState::Unreadable);
    assert_ne!(CredentialState::parse(Some("foreign-host")), CredentialState::Unknown);
    // And the underscore spelling is NOT the wire spelling. Rust names it `ForeignHost` and the
    // wire is hyphenated; an engine that ever sent the other one would be an unknown state, which
    // is the correct answer to a word this shell was not taught.
    assert_eq!(CredentialState::parse(Some("foreign_host")), CredentialState::Unknown);
}

#[test]
fn the_status_the_window_can_read_carries_no_token() {
    let _live = live_process();
    // `engine_status` is the one thing a page may read about the engine, and the token is the one
    // thing it must never contain. Asserted on the serialization rather than on the struct, because
    // the serialization is what crosses.
    let f = Fixture::new("status");
    let engine = Engine::spawn_with(f.launch("echo"), quick());
    serving(&engine);

    let printed = status_json(&engine).to_string();
    assert!(printed.contains("\"state\":\"serving\""), "{printed}");
    assert!(printed.contains("mbx-1"));
    assert!(printed.contains("\"credentialState\":\"ready\""), "{printed}");
    assert!(!printed.contains("tok_"), "the session token reached the window: {printed}");
    assert!(!printed.to_lowercase().contains("sessiontoken"), "{printed}");

    engine.stop(Leaving::Quit);
}

#[test]
fn a_starting_engine_names_its_phase_and_a_serving_one_carries_none() {
    let _live = live_process();
    // The boot narration: the engine writes `phase` frames while it is still starting — "opening
    // the store", "replaying the log" — and the window reads the latest off `engine_status` to put
    // words on a wait that is otherwise one sentence for everything. Three claims, one run:
    //
    //  · the phase reaches the status WHILE the state is `starting`, which is the only time it
    //    means anything;
    //  · a frame whose phase is not a short lowercase identifier is refused at the reader — it
    //    ends up in a status object the webview renders from, so the grammar is the gate;
    //  · `ready` clears it. A phase outliving the boot would caption a wait that is over.
    let f = Fixture::new("phased");
    let engine = Engine::spawn_with(f.launch("phased"), quick());

    wait_for(
        || status_json(&engine).to_string().contains("\"bootPhase\":\"replaying_wal\""),
        Duration::from_secs(10),
        "the boot phase to reach the status of a starting engine",
    );
    let printed = status_json(&engine).to_string();
    assert!(printed.contains("\"state\":\"starting\""), "{printed}");
    assert!(!printed.contains("NOT_A_PHASE"), "a malformed phase crossed the reader: {printed}");

    serving(&engine);
    let after = status_json(&engine).to_string();
    assert!(!after.contains("bootPhase"), "the narration outlived the boot: {after}");

    engine.stop(Leaving::Quit);
}

#[test]
fn the_schema_upgrade_carries_its_count_and_a_pair_that_says_nothing_carries_none() {
    let _live = live_process();
    // The launch behind this: a large store spent minutes applying migrations behind one
    // motionless sentence. The engine now says how far it has got with the phase, and the window
    // renders "(3 of 12)" — so the two numbers have to reach `engine_status` beside the phase they
    // qualify, and a pair that cannot describe a pass in progress must reach nothing at all: it
    // came off a pipe, it ends up in a status object the webview renders from, and a count is only
    // worth showing when it is one.
    let f = Fixture::new("counted");
    let engine = Engine::spawn_with(f.launch("counted"), quick());
    wait_for(
        || status_json(&engine).to_string().contains("\"bootApplied\":3"),
        Duration::from_secs(10),
        "the migration count to reach the status of a starting engine",
    );
    let printed = status_json(&engine).to_string();
    assert!(printed.contains("\"bootPhase\":\"migrating\""), "{printed}");
    assert!(printed.contains("\"bootPending\":12"), "{printed}");
    engine.stop(Leaving::Quit);

    let g = Fixture::new("counted-bad");
    let refused = Engine::spawn_with(g.launch("counted-bad"), quick());
    wait_for(
        || status_json(&refused).to_string().contains("\"bootPhase\":\"migrating\""),
        Duration::from_secs(10),
        "the phase of the engine whose count says nothing",
    );
    let after = status_json(&refused).to_string();
    assert!(!after.contains("bootApplied"), "a count larger than its own total crossed: {after}");
    assert!(!after.contains("bootPending"), "{after}");
    refused.stop(Leaving::Quit);
}

#[test]
fn a_key_is_sixty_four_hex_characters_and_nothing_else() {
    assert!(is_key(&"a".repeat(64)));
    assert!(is_key(&"0123456789abcdef".repeat(4)));
    assert!(!is_key(&"a".repeat(63)));
    assert!(!is_key(&"a".repeat(65)));
    assert!(!is_key(&"g".repeat(64)));
    assert!(!is_key(""));
}

// ── Adopting the key an earlier version of this app stored ──────────────────────────────────
//
// The order is the correctness, and it is driven here rather than against a keychain: the real
// keystore on the machine running these tests holds that person's real key, so a test that used it
// would either be asserting things about their install or writing over it. `resolve_install_key`
// exists as a separate function for exactly this reason — everything it can do, it does through the
// four closures below, and there is no fifth closure that could delete anything.

/// What a run of [`resolve_install_key`] did, in order.
#[derive(Default)]
struct Keystore {
    calls: Mutex<Vec<String>>,
}

impl Keystore {
    fn note(&self, what: &str) {
        self.calls.lock().expect("calls").push(what.to_string());
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().expect("calls").clone()
    }
}

fn a_key(seed: char) -> String {
    seed.to_string().repeat(64)
}

/// The key a resolution chose. The order tests read only this; the store it names is read apart.
fn resolve(k: &Keystores) -> Result<String, String> {
    resolve_install_key(k).map(|r| r.key)
}

#[test]
fn this_apps_own_key_wins_and_nothing_else_is_consulted() {
    let store = Keystore::default();
    let key = a_key('a');
    let got = resolve(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Empty
        },
        own: &|| {
            store.note("own");
            Stored::Key(key.clone())
        },
        older: &|| {
            store.note("older");
            Stored::Key(a_key('b'))
        },
        write_keystore: &|_| {
            store.note("adopt");
            Ok(())
        },
        write_file: &|_| {
            store.note("mirror");
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(a_key('c'))
        },
    });
    assert_eq!(got, Ok(key));
    // Not merely "the right key": the older item is not even READ on the ordinary launch, which is
    // what keeps a migration from costing a keychain round trip on every start for ever. The file is
    // read before it and written after it — the mirror is what makes the NEXT launch promptless once
    // this app's signature changes, and it is the only extra work an ordinary launch does.
    assert_eq!(store.calls(), vec!["file", "own", "mirror"]);
}

#[test]
fn a_key_in_the_file_is_used_and_the_keystore_is_not_consulted_at_all() {
    // THE ANTI-FLIP-FLOP. Once the file holds a key, a password has been sealed under it. A launch
    // that asked the keystore first and got the PRE-fallback key back would seal the next password
    // under a key that does not open the last one — the exact silent orphaning the whole of
    // `resolve_install_key` is arranged to prevent, arrived at from the other direction.
    let store = Keystore::default();
    let key = a_key('d');
    let got = resolve(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Key(key.clone())
        },
        own: &|| {
            store.note("own");
            Stored::Key(a_key('b'))
        },
        older: &|| {
            store.note("older");
            Stored::Key(a_key('e'))
        },
        ..Default::default()
    });
    assert_eq!(got, Ok(key));
    assert_eq!(store.calls(), vec!["file"], "nothing but the file was touched");
}

#[test]
fn a_keystore_that_will_not_give_up_this_apps_key_falls_back_to_the_file() {
    // THE DEFECT THIS EXISTS TO PREVENT, and it is a loop rather than a single failure.
    //
    // An ad-hoc signed app has no Team ID, so macOS records which code may read a keychain item as
    // `cdhash:…` — the hash of that exact binary. Every rebuild changes it, so every update is a
    // different application as far as the keychain is concerned, and it is refused the item the
    // previous version wrote. Refusing the launch there meant: the engine never started, so no
    // password could be sealed, so typing the password again did not stick, so the next restart
    // failed identically. There was no way out from inside the app.
    let store = Keystore::default();
    let minted = a_key('a');
    let got = resolve(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Empty
        },
        own: &|| {
            store.note("own");
            Stored::Refused("Platform failure: UNIX[No space left on device]".to_string())
        },
        older: &|| {
            store.note("older");
            panic!("a keystore that refused this app's own item cannot answer for an older one")
        },
        write_keystore: &|_| {
            store.note("adopt");
            panic!("a key written back into a keystore that just refused would be unreadable again")
        },
        write_file: &|key| {
            store.note(&format!("mirror {key}"));
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(minted.clone())
        },
    });
    assert_eq!(got, Ok(minted.clone()), "the launch continues with a key it can keep");
    assert_eq!(
        store.calls(),
        vec!["file".to_string(), "own".to_string(), "mint".to_string(), format!("mirror {minted}")],
        "the fresh key went to the file and nowhere near the keystore that refused"
    );
}

#[test]
fn a_refused_keystore_and_an_unwritable_file_says_so_rather_than_starting_without_a_key() {
    // The one remaining way to have no key at all. It must name BOTH halves: a message that blamed
    // only the keychain would send somebody to fix the thing that is no longer the obstacle.
    let got = resolve(&Keystores {
        own: &|| Stored::Refused("the keychain is locked".to_string()),
        write_file: &|_| Err("the disk is read-only".to_string()),
        mint: &|| Ok(a_key('c')),
        ..Default::default()
    });
    let err = got.expect_err("a launch with nowhere to keep its key reported success");
    assert!(err.contains("the keychain is locked"), "the keystore's refusal is named: {err}");
    assert!(err.contains("the disk is read-only"), "the file's refusal is named too: {err}");
}

#[test]
fn the_key_an_earlier_version_stored_is_adopted_rather_than_replaced() {
    // THE DEFECT THIS EXISTS TO PREVENT. Without the older lookup, an install whose key was minted
    // by the previous version of this app finds nothing, mints a fresh key, and the engine reports
    // the mailbox password stored months ago as unreadable — with nothing on screen able to say
    // why.
    let store = Keystore::default();
    let existing = a_key('7');
    let got = resolve(&Keystores {
        own: &|| {
            store.note("own");
            Stored::Empty
        },
        older: &|| {
            store.note("older");
            Stored::Key(existing.clone())
        },
        write_keystore: &|key| {
            store.note(&format!("adopt {key}"));
            Ok(())
        },
        write_file: &|key| {
            store.note(&format!("mirror {key}"));
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(a_key('c'))
        },
        ..Default::default()
    });
    assert_eq!(got, Ok(existing.clone()), "the launch uses the key that opens the stored password");
    assert_eq!(
        store.calls(),
        vec![
            "own".to_string(),
            "older".to_string(),
            format!("adopt {existing}"),
            format!("mirror {existing}"),
        ],
        "the older key was read, copied to both places, and nothing was minted"
    );
}

#[test]
fn a_copy_that_fails_does_not_cost_the_launch() {
    // The key is in hand and it opens what it opened before. Refusing to start over a bookkeeping
    // failure would trade a working mailbox for a syscall saved on the next launch.
    let existing = a_key('9');
    let got = resolve(&Keystores {
        older: &|| Stored::Key(existing.clone()),
        write_keystore: &|_| Err("the keystore is read-only".to_string()),
        write_file: &|_| Err("the folder is read-only".to_string()),
        mint: &|| panic!("nothing may be minted once an existing key has been read"),
        ..Default::default()
    });
    assert_eq!(got, Ok(existing), "neither copy failing costs the launch");
}

#[test]
fn nothing_older_and_nothing_of_ours_mints_exactly_one_key() {
    let store = Keystore::default();
    let minted = a_key('f');
    let got = resolve(&Keystores {
        own: &|| {
            store.note("own");
            Stored::Empty
        },
        older: &|| {
            store.note("older");
            Stored::Empty
        },
        write_keystore: &|_| {
            store.note("adopt");
            Ok(())
        },
        write_file: &|_| {
            store.note("mirror");
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(minted.clone())
        },
        ..Default::default()
    });
    assert_eq!(got, Ok(minted));
    // A first run on a working keystore still puts the key THERE first. The file is a mirror of it,
    // not a replacement for it, on every machine where the keystore does its job.
    assert_eq!(store.calls(), vec!["own", "older", "mint", "adopt", "mirror"]);
}

#[test]
fn a_first_run_whose_keystore_will_not_take_the_key_refuses_rather_than_running_without_one() {
    // `write_keystore` failing here is not the bookkeeping failure that `a_copy_that_fails` covers:
    // there is no existing key in hand, so a launch that shrugged this off would serve, accept a
    // password, and have nowhere to put it.
    let got = resolve(&Keystores {
        write_keystore: &|_| Err("the keystore would not store a key".to_string()),
        mint: &|| Ok(a_key('c')),
        ..Default::default()
    });
    let err = got.expect_err("a mint that was never stored was reported as success");
    assert!(err.contains("would not store a key"), "the refusal says what failed: {err}");
}

#[test]
fn an_item_of_ours_that_is_not_a_key_refuses_without_looking_further() {
    // Something wrote it. Minting over it, or quietly using a different key instead, would seal the
    // next password under a key that does not open the last one.
    let store = Keystore::default();
    let got = resolve(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Empty
        },
        own: &|| {
            store.note("own");
            Stored::Foreign
        },
        older: &|| {
            store.note("older");
            Stored::Key(a_key('b'))
        },
        write_keystore: &|_| {
            store.note("adopt");
            Ok(())
        },
        write_file: &|_| {
            store.note("mirror");
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(a_key('c'))
        },
    });
    let err = got.expect_err("a foreign item was accepted");
    assert!(err.contains(KEYSTORE_ENTRY), "the refusal names the item to remove: {err}");
    assert_eq!(store.calls(), vec!["file", "own"]);
}

#[test]
fn a_key_file_of_the_wrong_shape_is_stepped_over_rather_than_obeyed() {
    // Unlike the keystore item above, junk in the file is not evidence that something sealed a
    // password under it — the file is this app's own and nothing else writes there. Refusing would
    // turn a stray edit or a truncated write into an app that will not open at all.
    let store = Keystore::default();
    let key = a_key('b');
    let got = resolve(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Foreign
        },
        own: &|| {
            store.note("own");
            Stored::Key(key.clone())
        },
        write_file: &|_| {
            store.note("mirror");
            Ok(())
        },
        ..Default::default()
    });
    assert_eq!(got, Ok(key));
    assert_eq!(store.calls(), vec!["file", "own", "mirror"], "the good key overwrites the junk");
}

#[test]
fn an_older_item_that_will_not_be_read_stops_the_launch_rather_than_minting_over_it() {
    // The one branch where minting is actively harmful. The first lookup already proved the
    // keystore answers, so an error on the second means there IS an item here that this binary was
    // not allowed to read — and a fresh key would silently orphan whatever it seals.
    let got = resolve(&Keystores {
        older: &|| Stored::Refused("access denied".to_string()),
        mint: &|| panic!("a key was minted over an item that could not be read"),
        ..Default::default()
    });
    let err = got.expect_err("a refused older item was ignored");
    assert!(err.contains("unreadable"), "the refusal says what minting would cost: {err}");
}

#[test]
fn an_older_item_of_the_wrong_shape_is_not_adopted() {
    let store = Keystore::default();
    let minted = a_key('e');
    let got = resolve(&Keystores {
        older: &|| Stored::Foreign,
        write_keystore: &|key| {
            store.note(&format!("adopt {key}"));
            Ok(())
        },
        write_file: &|key| {
            store.note(&format!("mirror {key}"));
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(minted.clone())
        },
        ..Default::default()
    });
    assert_eq!(got, Ok(minted.clone()));
    assert_eq!(
        store.calls(),
        vec!["mint".to_string(), format!("adopt {minted}"), format!("mirror {minted}")],
        "the minted key is stored, and nothing that is not a key is copied anywhere"
    );
}

#[cfg(target_os = "macos")]
#[test]
fn the_older_coordinates_are_the_ones_the_earlier_version_wrote() {
    // These two strings are the previous version's, not this file's, and a disagreement is a
    // migration that finds nothing. Asserted so that changing one is a deliberate act with a red
    // test attached.
    assert_eq!(LEGACY_KEYSTORE_SERVICE, "io.ohmail.desktop");
    assert_eq!(LEGACY_KEYSTORE_ENTRY, "kek.v1");
    // And they are not this app's own, or the "look one place further" would be looking at itself.
    assert_ne!(LEGACY_KEYSTORE_SERVICE, KEYSTORE_SERVICE);
}

/// A preview runs beside a released install, so it keeps its key under a name of its own and
/// never asks for an earlier version's. The released app's name is a name a device already
/// carries and stays what it was.
#[test]
fn a_preview_keeps_its_own_key_and_never_reads_an_installs() {
    assert_eq!(keystore_service(false), "ohmail");
    assert_eq!(keystore_service(true), "ohmail-preview");
    assert_eq!(KEYSTORE_SERVICE, keystore_service(cfg!(feature = "preview")));
    let installed = a_key('c');
    assert_eq!(older_key(false, || Stored::Key(installed.clone())), Stored::Key(installed));
    assert_eq!(
        older_key(true, || panic!("a preview asked for the released install's key")),
        Stored::Empty
    );
}

/// With no stored door the data directory may come from the environment, and a shell that still
/// names the released install's folder there must not hand it to a preview.
#[test]
fn a_preview_opens_its_own_data_directory_whatever_the_environment_names() {
    let installed = "/home/someone/.local/share/io.ohmail.desktop";
    let shell = |name: &str| -> Option<String> {
        match name {
            DATA_DIR_VAR => Some(installed.to_string()),
            "OHMAIL_MODE" => Some("local".to_string()),
            _ => None,
        }
    };
    assert_eq!(launch_env(DATA_DIR_VAR, true, &shell), None);
    assert_eq!(launch_env("OHMAIL_MODE", true, &shell), Some("local".to_string()));
    // The released app keeps the development path: the environment names the directory.
    assert_eq!(launch_env(DATA_DIR_VAR, false, &shell), Some(installed.to_string()));

    // And the plan a preview's reading leads to opens the app's own folder.
    let own = PathBuf::from("/home/someone/.local/share/io.ohmail.preview");
    let read = |name: &str| -> Option<String> {
        match name {
            ENGINE_PATH_VAR => Some("/opt/ohmail/engine.mjs".to_string()),
            NODE_PATH_VAR => Some("/opt/ohmail/node".to_string()),
            other => launch_env(other, true, &shell),
        }
    };
    let look = |_: &Path| Found::Runnable;
    match plan_with(&read, None, Some(&own), &[], None, &look) {
        Plan::Spawn(launch) => assert_eq!(
            launch.env,
            vec![(OsString::from(DATA_DIR_VAR), own.into_os_string())],
        ),
        other => panic!("the preview's plan did not start an engine: {other:?}"),
    }
}

// ── The key file ────────────────────────────────────────────────────────────────────────────
//
// Driven against a real directory rather than through closures, because the things that can go
// wrong here are the file's own properties: its mode, and whether what was written comes back.

#[test]
fn the_key_file_is_written_private_and_reads_back() {
    let f = Fixture::new("keyfile");
    let key = a_key('3');
    write_key_file(Some(&f.dir), &key).expect("write the key file");

    assert_eq!(look_up_file(Some(&f.dir)), Stored::Key(key.clone()), "what went in comes back");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(f.dir.join(KEYSTORE_FILE)).expect("stat").permissions().mode();
        // The key that opens the stored mailbox password. Group and other get nothing at all.
        assert_eq!(mode & 0o777, 0o600, "the key file is readable only by its owner");
    }
}

#[test]
fn a_key_file_left_readable_by_others_is_tightened_when_it_is_rewritten() {
    // A backup tool that restores permissions, or an earlier build that was less careful, must not
    // leave the key world-readable for the rest of the install's life.
    let f = Fixture::new("keyfile-mode");
    let path = f.dir.join(KEYSTORE_FILE);
    fs::write(&path, a_key('1')).expect("an existing, wide-open key file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).expect("widen it");
        write_key_file(Some(&f.dir), &a_key('2')).expect("rewrite");
        let mode = fs::metadata(&path).expect("stat").permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "rewriting a wide-open key file closes it");
    }
}

#[test]
fn no_key_file_and_no_data_directory_are_both_simply_empty() {
    let f = Fixture::new("keyfile-absent");
    assert_eq!(look_up_file(Some(&f.dir)), Stored::Empty, "a directory with no key file");
    assert_eq!(look_up_file(None), Stored::Empty, "no directory at all");
    // And a file that is not a key is stepped over rather than refused — see the resolver test.
    fs::write(f.dir.join(KEYSTORE_FILE), "not a key").expect("write junk");
    assert_eq!(look_up_file(Some(&f.dir)), Stored::Foreign);
}

#[test]
fn a_key_file_survives_the_restart_that_the_keychain_did_not() {
    // THE WHOLE POINT, end to end and against a real directory: a keystore that refuses this app's
    // own item leaves a key behind that the NEXT launch finds without asking anyone anything. The
    // second resolve is given a keystore that refuses just as hard, and must not mint again — a
    // second mint would be a second key, and the password sealed under the first would not open.
    let f = Fixture::new("keyfile-restart");
    let refuses = || Stored::Refused("Platform failure: UNIX[No space left on device]".to_string());

    let first = resolve(&Keystores {
        file: &|| look_up_file(Some(&f.dir)),
        own: &refuses,
        write_file: &|key| write_key_file(Some(&f.dir), key),
        mint: &|| Ok(a_key('c')),
        ..Default::default()
    })
    .expect("the first launch recovers");

    let second = resolve(&Keystores {
        file: &|| look_up_file(Some(&f.dir)),
        own: &refuses,
        write_file: &|_| panic!("the second launch wrote a key file it should have read"),
        mint: &|| panic!("the second launch minted a second key"),
        ..Default::default()
    })
    .expect("the restart works");

    assert_eq!(first, second, "the restart uses the same key, so what was sealed still opens");
}

// ── A keystore that cannot be opened, and one that is locked ────────────────────────────────
//
// Two answers a Linux session gives that the macOS-shaped order above never met. No Secret
// Service (no bus, a window manager without one) is ABSENT: there is no store, so the file is it.
// A locked one is PRESENT: the key that opens the stored password may be behind it.

#[test]
fn a_keystore_that_cannot_be_opened_keeps_a_fresh_key_in_the_file() {
    let store = Keystore::default();
    let minted = a_key('5');
    let got = resolve_install_key(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Empty
        },
        own: &|| {
            store.note("own");
            Stored::Unavailable("no secret service provider or dbus session found".to_string())
        },
        older: &|| panic!("a keystore that could not be opened was asked for an older item"),
        write_keystore: &|_| panic!("a key minted with no keystore open was written to one"),
        write_file: &|key| {
            store.note(&format!("file-write {key}"));
            Ok(())
        },
        mint: &|| {
            store.note("mint");
            Ok(minted.clone())
        },
    });
    assert_eq!(got, Ok(Resolved { key: minted.clone(), from: KeySource::File }));
    assert_eq!(
        store.calls(),
        vec!["file".to_string(), "own".to_string(), "mint".to_string(), format!("file-write {minted}")],
        "the fresh key went to the file and to no keystore"
    );
}

#[test]
fn a_keystore_that_cannot_be_opened_and_an_unwritable_file_names_both() {
    let got = resolve(&Keystores {
        own: &|| Stored::Unavailable("no secret service provider or dbus session found".to_string()),
        write_file: &|_| Err("the disk is read-only".to_string()),
        mint: &|| Ok(a_key('c')),
        ..Default::default()
    });
    let err = got.expect_err("a launch with nowhere to keep its key reported success");
    assert!(err.contains("could not be opened"), "the keystore half is named: {err}");
    assert!(err.contains("no secret service provider"), "in the platform's words: {err}");
    assert!(err.contains("the disk is read-only"), "and the file half: {err}");
}

#[test]
fn a_locked_keyring_stops_the_launch_by_name_and_mints_nothing() {
    // A second key minted into the file here would seal the next password under the wrong key
    // while the one that opens the last password sits behind the lock.
    let store = Keystore::default();
    let got = resolve_install_key(&Keystores {
        file: &|| {
            store.note("file");
            Stored::Empty
        },
        own: &|| {
            store.note("own");
            Stored::Locked("Couldn't access platform storage: SS error: prompt dismissed".to_string())
        },
        older: &|| panic!("a locked keyring was stepped past to an older item"),
        write_keystore: &|_| panic!("a key was written into a locked keyring"),
        write_file: &|_| panic!("a locked keyring fell through to the key file"),
        mint: &|| panic!("a key was minted over a locked keyring"),
    });
    let err = got.expect_err("a locked keyring started the engine");
    assert!(err.contains("keyring is locked"), "the refusal says locked by name: {err}");
    assert!(err.contains("prompt dismissed"), "and carries the platform's words: {err}");
    assert_eq!(store.calls(), vec!["file", "own"]);
}

#[test]
fn each_answer_names_the_store_that_served_it() {
    fn from(k: &Keystores) -> Result<KeySource, String> {
        resolve_install_key(k).map(|r| r.from)
    }
    let key = a_key('6');
    assert_eq!(from(&Keystores { file: &|| Stored::Key(key.clone()), ..Default::default() }), Ok(KeySource::File));
    assert_eq!(from(&Keystores { own: &|| Stored::Key(key.clone()), ..Default::default() }), Ok(KeySource::Platform));
    assert_eq!(from(&Keystores { older: &|| Stored::Key(key.clone()), ..Default::default() }), Ok(KeySource::Platform));
    assert_eq!(from(&Keystores { mint: &|| Ok(key.clone()), ..Default::default() }), Ok(KeySource::Platform));
    let refused = Keystores {
        own: &|| Stored::Refused("refused".to_string()),
        mint: &|| Ok(key.clone()),
        ..Default::default()
    };
    assert_eq!(from(&refused), Ok(KeySource::File));
    // The words the launch line prints (`key source …`), which a support read greps for.
    assert_eq!(KeySource::File.to_string(), "file");
    assert_eq!(KeySource::Env.to_string(), "env");
    assert_eq!(KeySource::Platform.to_string(), format!("platform:{PLATFORM_STORE}"));
    #[cfg(target_os = "linux")]
    assert_eq!(KeySource::Platform.to_string(), "platform:secret-service");
}

#[test]
fn only_a_secret_service_that_will_not_give_access_reads_as_locked() {
    let no_access = keyring::Error::NoStorageAccess(Box::new(io::Error::other("SS error: prompt dismissed")));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    assert!(is_locked(&no_access), "the Secret Service's locked or dismissed-prompt answer");
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    assert!(!is_locked(&no_access), "macOS and Windows keep the refusal fallback");
    let failure = keyring::Error::PlatformFailure(Box::new(io::Error::other("zbus error")));
    assert!(!is_locked(&failure), "a platform failure is a refusal, not a lock");
    assert!(!is_locked(&keyring::Error::NoEntry));
    assert!(!is_locked(&keyring::Error::NoDefaultStore), "no store is absent, not locked");
}

#[test]
fn with_no_keystore_to_open_the_launch_mints_into_the_file_and_the_restart_reads_it() {
    // THE DEFECT, through the function the launch calls: `Entry::new` failing returned before the
    // file was read, so a session with no Secret Service never started its engine.
    let f = Fixture::new("keyfile-no-store");
    let unopened = "no secret service provider or dbus session found";
    let first = install_key_in(Some(&f.dir), Err(unopened)).expect("the launch starts from the file");
    assert_eq!(first.from, KeySource::File);
    assert!(is_key(&first.key), "a real key was minted");
    assert_eq!(look_up_file(Some(&f.dir)), Stored::Key(first.key.clone()), "and kept in the file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(f.dir.join(KEYSTORE_FILE)).expect("stat").permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "readable only by its owner");
    }
    let second = install_key_in(Some(&f.dir), Err(unopened)).expect("the restart starts");
    assert_eq!(second, first, "the restart reads the same key from the same store");
}

#[test]
fn with_no_keystore_to_open_a_key_file_already_there_is_read_and_not_rewritten() {
    let f = Fixture::new("keyfile-there");
    let key = a_key('4');
    write_key_file(Some(&f.dir), &key).expect("a key file");
    let path = f.dir.join(KEYSTORE_FILE);
    let before = fs::metadata(&path).and_then(|m| m.modified()).expect("mtime");
    let got = install_key_in(Some(&f.dir), Err("no bus")).expect("the launch starts");
    assert_eq!(got, Resolved { key: key.clone(), from: KeySource::File });
    assert_eq!(fs::metadata(&path).and_then(|m| m.modified()).expect("mtime"), before, "read, not rewritten");
    assert_eq!(fs::read_to_string(&path).expect("read"), key);
}

#[cfg(target_os = "macos")]
#[test]
fn a_keychain_lookup_cannot_put_a_dialog_on_screen_and_the_setting_is_put_back() {
    // The hang this prevents is not hypothetical: with interaction allowed, reading an item this
    // binary is not permitted to read blocks on a login-password dialog instead of returning an
    // error, and the key is resolved before the app has a window of its own to show it in.
    fn allowed() -> u8 {
        let mut state: u8 = 9;
        unsafe { security_ffi::SecKeychainGetUserInteractionAllowed(&mut state) };
        state
    }

    let before = allowed();
    {
        let _quiet = NoKeychainPrompts::hold();
        assert_eq!(allowed(), 0, "a lookup under this guard cannot block on a dialog");
    }
    // Process-wide, so leaving it off would quietly change every later keychain call in this
    // process — including ones that legitimately want to ask.
    assert_eq!(allowed(), before, "the setting is put back when the guard drops");
}

#[test]
fn the_message_for_a_refused_keychain_does_not_send_anybody_to_free_up_disk_space() {
    // macOS reports a keychain item it will not hand over as `errSecErrnoBase + ENOSPC`, so the
    // keyring crate renders a refusal as "No space left on device" on a machine with plenty. The
    // raw string is kept — it is what a search engine will match — and the correction travels with
    // it, because the fix for a full disk cannot fix this and wastes the one person who can.
    let plain = plainly("Platform failure: UNIX[No space left on device]");
    assert!(plain.contains("No space left on device"), "the platform's own words are kept: {plain}");
    assert!(plain.contains("does not mean the disk is full"), "and contradicted: {plain}");
    assert!(plain.contains("keychain"), "and attributed to the keychain: {plain}");

    // Everything else is passed through untouched — a message this does not understand must not be
    // decorated with a guess.
    assert_eq!(plainly("the keychain is locked"), "the keychain is locked");
}

// ── The log file ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_log_rolls_over_at_the_cap_and_keeps_one_generation() {
    let f = Fixture::new("rotate");
    let path = f.dir.join("engine.log");
    let mut log = LogFile::open(path.clone()).expect("open");

    // Just under the cap, then one more line, so the rotation is caused by the cap rather than by
    // an arbitrary call.
    let chunk = vec![b'x'; 64 * 1024];
    let mut written = 0u64;
    while written + chunk.len() as u64 <= LOG_MAX_BYTES {
        log.write(&chunk);
        written += chunk.len() as u64;
    }
    assert!(!f.dir.join("engine.log.old").exists(), "nothing rotated below the cap");

    log.write(b"the line that crosses it\n");
    let old = f.dir.join("engine.log.old");
    assert!(old.exists(), "the previous generation was kept");
    assert_eq!(fs::metadata(&old).expect("old").len(), written, "the whole of it was kept");
    let current = fs::read_to_string(&path).expect("current");
    assert_eq!(current, "the line that crosses it\n", "the new file starts with the line that rolled it");

    // A SECOND rotation replaces the one generation rather than accumulating them, so the space
    // this can take is bounded at two files however long the app runs.
    log.rotate().expect("the second rotation");
    assert!(!f.dir.join("engine.log.old.old").exists(), "generations do not accumulate");
    assert_eq!(
        fs::read_to_string(&old).expect("old"),
        "the line that crosses it\n",
        "the kept generation is the one that was current"
    );
    assert_eq!(fs::read_to_string(&path).expect("current"), "", "the new current file starts empty");
}

#[test]
fn reopening_a_log_appends_and_rotates_from_the_size_it_found() {
    let f = Fixture::new("reopen");
    let path = f.dir.join("engine.log");
    {
        let mut log = LogFile::open(path.clone()).expect("open");
        log.write(b"first run\n");
    }
    {
        let mut log = LogFile::open(path.clone()).expect("reopen");
        log.write(b"second run\n");
    }
    let text = fs::read_to_string(&path).expect("read");
    assert_eq!(text, "first run\nsecond run\n", "a relaunch adds to the account of the last one");
}

#[test]
fn the_shells_lines_and_the_engines_own_diagnostics_both_reach_the_file() {
    let _live = live_process();
    // The two halves of what a person needs and a packaged app throws away: this shell's account of
    // starting and stopping, and the engine's own JSON lines. And the one thing that must never be
    // in either — the per-launch session token, which the `ready` frame carries in-band.
    let f = Fixture::new("logfile");
    let path = f.dir.join("engine.log");
    install_log_file(path.clone()).expect("install the log file");

    let engine = Engine::spawn_with(f.launch("serve"), quick());
    serving(&engine);
    engine.stop(Leaving::Quit);

    // Uninstalled before the assertions so nothing else in this binary can add to the file while it
    // is being read.
    *LOG.lock().expect("log") = None;
    let text = fs::read_to_string(&path).expect("the log file exists");

    assert!(text.contains("serving mailbox mbx-1"), "this shell's own account is missing: {text}");
    assert!(text.contains("stopped"), "the stop was not recorded: {text}");
    assert!(text.contains("fake engine up"), "the engine's own stderr never reached the file: {text}");
    assert!(
        !text.contains("tok_"),
        "the session token reached the log file, which is the one thing it may never do: {text}"
    );
}

// ── The two doors ───────────────────────────────────────────────────────────────────────────

#[test]
fn the_cloud_door_asks_for_the_service_and_the_address_rather_than_a_mail_server() {
    // A hosted mirror has no mail server to name and no username to log in with, so the local
    // door's required list would report two variables that do not exist for it as missing — an
    // install that could never start, with a message about IMAP in front of somebody who chose
    // Cloud precisely to avoid it.
    let env: HashMap<String, String> = HashMap::new();
    let plan = plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        &REQUIRED_CLOUD_VARS,
        None,
        &fs_with(&packaged()),
    );
    match plan {
        Plan::Inert(EngineState::NotConfigured { missing, door }) => {
            assert_eq!(door, None, "the hosted door's variables name it themselves");
            assert_eq!(
                missing,
                vec![
                    "OHMAIL_CLOUD_URL".to_string(),
                    "OHMAIL_MAILBOX_ADDRESS".to_string(),
                    "OHMAIL_KEK".to_string(),
                ]
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn the_hosted_session_is_never_something_the_shell_refuses_to_start_without() {
    // The engine establishes it ITSELF, over the bridge, and seals it. If the shell demanded one it
    // would have to obtain one — which means holding a credential, which is the whole thing this
    // arrangement removes. A cloud door with a URL, an address and a key is a complete launch.
    assert!(
        !REQUIRED_CLOUD_VARS.iter().any(|v| v.contains("TOKEN")),
        "the shell refuses to start without a hosted token: {REQUIRED_CLOUD_VARS:?}"
    );
    let env = env_of(&[
        ("OHMAIL_CLOUD_URL", "https://api.ohmail.app"),
        ("OHMAIL_MAILBOX_ADDRESS", "someone@ohmail.app"),
        ("OHMAIL_KEK", &"0".repeat(64)),
    ]);
    assert!(matches!(
        plan_with(&|k| env.get(k).cloned(), Some(res()), Some(Path::new("/data")), &REQUIRED_CLOUD_VARS, None, &fs_with(&packaged())),
        Plan::Spawn(_)
    ));
}

// ── THE PAIRED-COMPUTER DOOR'S OWN LIST ─────────────────────────────────────────────────────
//
// The door that opens another computer could not be walked from a fresh install: the only shape
// `config::parse` admits for it — a pinned link with NO mailbox address, because which mailbox
// this install reads is the host's answer at the redeem — was refused by a required list that
// demanded the address of every cloud launch. These four hold the split: the door launches, the
// pin is still owed, the report says which door it is about, and one function picks the list.

/// The composition the Shell performs, so these read the PRODUCTION environment rather than a
/// hand-written map that could agree with the door by accident: `config::env_for` plus the key,
/// which the Shell pushes separately because the keystore is outside `env_for`'s arguments.
fn composed_for(door: &Config) -> HashMap<String, String> {
    let mut env: HashMap<String, String> = crate::config::env_for(door, Path::new("/data"))
        .into_iter()
        .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
        .collect();
    env.insert(KEK_VAR.to_string(), "0".repeat(64));
    env
}

/// A fixture fingerprint — 43 base64url characters, the shape `isPairPin` admits. Not a secret and
/// not anybody's key: a hash of a public key, and this one is of nothing at all.
const FIXTURE_PIN: &str = "A2Z_abcdefghijklmnopqrstuvwxyz0123456789-xyz";

fn paired_door(pin: Option<&str>) -> Config {
    paired_door_at(if pin.is_some() { "https://desk.tail1234.ts.net" } else { "https://192.168.1.24:6245" }, pin)
}

fn paired_door_at(url: &str, pin: Option<&str>) -> Config {
    Config::Cloud(crate::config::CloudDoor {
        cloud_url: url.to_string(),
        address: None,
        flavor: Some(crate::config::DESKTOP_HOST_FLAVOR.to_string()),
        host_pin: pin.map(str::to_string),
        certificate_only: pin.is_none(),
        identity_pending: false,
    })
}

/// The hosted door before its account is known — what the first-run browser approval boots.
fn pending_door() -> Config {
    crate::config::parse(&serde_json::json!({
        "mode": "cloud",
        "cloudUrl": "https://api.ohmail.app",
        "identityPending": true,
    }))
    .expect("the pending door parses")
}

#[test]
fn the_pending_door_launches_on_its_flag_and_never_on_an_address() {
    // THE DECIDING LINE is the pending arm of `required_vars_for`: without it this door falls to the
    // hosted list and is refused for an address nobody can know until the browser confirms.
    let door = pending_door();
    let env = composed_for(&door);
    assert_eq!(env.get("OHMAIL_IDENTITY_PENDING").map(String::as_str), Some("1"));
    assert!(!env.contains_key("OHMAIL_MAILBOX_ADDRESS"), "the pending door composed an address");
    let plan = plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    );
    assert!(matches!(plan, Plan::Spawn(_)), "{plan:?}");
}

#[test]
fn the_pending_door_is_refused_without_its_flag_and_says_which_door() {
    // The flag took the address's place, so a launch that lost it is refused — never started as a
    // hosted mirror belonging to nobody.
    let door = pending_door();
    let mut env = composed_for(&door);
    env.remove("OHMAIL_IDENTITY_PENDING");
    match plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    ) {
        Plan::Inert(EngineState::NotConfigured { missing, door }) => {
            assert_eq!(missing, vec!["OHMAIL_IDENTITY_PENDING".to_string()]);
            assert_eq!(door.as_deref(), Some(PENDING_DOOR_LABEL));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn configuring_the_pending_door_writes_no_door_and_is_only_for_an_install_with_none() {
    // The claim CREATES `config.json` once with the account it adopted; a door written here would
    // make that create refuse, and a pending door over a chosen one would be a switch nobody asked for.
    with_key_in_env();
    let root = candidate_root("pending-configure");
    let file = root.join(crate::config::CONFIG_FILE_NAME);
    fs::write(&file, b"{ torn").expect("an unreadable leftover");
    let shell = Shell::rooted_for_tests(&root);
    let pending = serde_json::json!({
        "mode": "cloud", "cloudUrl": "https://api.ohmail.app", "identityPending": true,
    });
    let status = shell.configure(&pending).expect("the pending door on an install with no door");
    assert!(!file.exists(), "the pending door left a door file for its claim to collide with");
    // The claim will write the file, so the status is what says the running engine is pending.
    assert_eq!(status["identityPending"], serde_json::Value::Bool(true), "{status}");
    let adopted = shell
        .configure(&serde_json::json!({
            "mode": "cloud", "cloudUrl": "https://api.ohmail.app", "address": "someone@ohmail.app",
        }))
        .expect("the relaunch behind the adopted door");
    assert!(adopted.get("identityPending").is_none(), "{adopted}");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);

    let root = signed_in_root("pending-over-a-door", "https://api.ohmail.app");
    let before = fs::read(root.join(crate::config::CONFIG_FILE_NAME)).expect("the door");
    let shell = Shell::rooted_for_tests(&root);
    let refused = shell.configure(&pending).expect_err("a pending door over a chosen one");
    assert!(refused.contains("already has a door"), "{refused}");
    assert_eq!(fs::read(root.join(crate::config::CONFIG_FILE_NAME)).expect("the door"), before);
    let _ = fs::remove_dir_all(&root);
}

// ── THE FIRST LOCAL DOOR IS WRITTEN ONLY AFTER ITS PASSWORD IS SAVED ─────────────────────────
//
// The first-run "On this computer" door configured first and sealed second, so a refused seal left
// `config.json` naming a mailbox with no password: the gate entered the mail client at its next
// poll and at every launch after. The door now configures PENDING (nothing written, `doorPending`
// on the status, which the chooser holds on) and its own next configure — the relaunch after the
// seal — is the commit that writes the file.

/// The first-run local door's first configure, as `enterLocalDoor` sends it on an install with none.
fn pending_local_door() -> serde_json::Value {
    serde_json::json!({
        "mode": "local",
        "imap": { "host": "mail.home.arpa", "user": "mila@home.arpa", "port": 143, "secure": false },
        "address": "mila@home.arpa",
        "pending": true,
    })
}

/// A root carrying a written local door — what a pending one must never be configured over.
fn local_door_root(name: &str) -> PathBuf {
    let root = candidate_root(name);
    let door = crate::config::Config::Local(crate::config::LocalDoor {
        imap_host: "imap.example.org".to_string(),
        imap_user: "someone@example.org".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    root
}

#[test]
fn the_pending_local_door_writes_no_door_and_its_next_configure_commits_it() {
    with_key_in_env();
    let root = candidate_root("pending-local");
    let file = root.join(crate::config::CONFIG_FILE_NAME);
    let shell = Shell::rooted_for_tests(&root);
    let status = shell.configure(&pending_local_door()).expect("a pending local door on an install with none");
    assert!(!file.exists(), "the pending local door wrote a door a refused seal would leave behind");
    assert_eq!(status["doorPending"], serde_json::Value::Bool(true), "{status}");
    // NOT the hosted door's cue: `identityPending` beside an address is "relaunch behind the claim".
    assert!(status.get("identityPending").is_none(), "{status}");
    assert_eq!(status["mode"], serde_json::Value::Null, "a pending door named a door on disk: {status}");

    let mut committed = pending_local_door();
    committed.as_object_mut().expect("an object").remove("pending");
    let after = shell.configure(&committed).expect("the commit: the same door, after the seal");
    assert!(file.exists(), "the commit wrote no door");
    assert!(after.get("doorPending").is_none(), "the commit left the door pending: {after}");
    assert_eq!(after["mode"], serde_json::Value::String("local".to_string()), "{after}");
    let written: serde_json::Value =
        serde_json::from_slice(&fs::read(&file).expect("the door")).expect("json");
    assert!(written.get("pending").is_none(), "the flag reached the disk: {written}");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_pending_local_door_is_refused_over_a_local_door_and_over_a_cloud_one() {
    with_key_in_env();
    for root in [local_door_root("pending-over-local"), signed_in_root("pending-over-cloud", "https://api.ohmail.app")] {
        let file = root.join(crate::config::CONFIG_FILE_NAME);
        let before = fs::read(&file).expect("the door");
        let shell = Shell::rooted_for_tests(&root);
        let refused = shell.configure(&pending_local_door()).expect_err("a pending door over a chosen one");
        assert!(refused.contains("already has a door"), "{refused}");
        assert_eq!(fs::read(&file).expect("the door"), before, "the refusal moved the door");
        assert!(shell.status().get("doorPending").is_none(), "a refused pending door was reported");
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn a_pending_local_door_that_gave_up_is_retried_onto_no_door() {
    // Nothing of it is on disk, so the re-plan the press takes is the chooser — never "nothing to start".
    let root = candidate_root("pending-retry");
    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: None, downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::Failed {
            reason: "four starts in a row failed".to_string(),
            last: None,
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(Some(Mode::Local)),
    };
    assert_eq!(shell.status()["doorPending"], serde_json::Value::Bool(true));
    let answered = shell.retry().expect("the press on a pending door that gave up is answered");
    /* THE PLAN THE DISK GIVES, whatever this harness's engine resolves to (`absent` here, where no
       binary is packaged; `not_configured` in the app): the same answer a shell with no door reads. */
    let no_door = {
        let fresh = Shell::rooted_for_tests(&root);
        fresh.replan(Leaving::Quit);
        fresh.status()
    };
    assert_eq!(answered["state"], no_door["state"], "{answered}");
    assert_ne!(answered["state"], serde_json::Value::String("failed".to_string()), "{answered}");
    assert_eq!(answered["mode"], serde_json::Value::Null, "{answered}");
    assert!(answered.get("doorPending").is_none(), "the flag outlived the press: {answered}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn only_the_save_of_its_own_pending_local_door_tells_the_engine_to_keep_the_attempt() {
    // The engine keeps an unsaved first door's attempt on this launch alone (`first-door.ts`); every
    // other start undoes it, a door switched from Settings onto the same address included.
    let _live = live_process();
    let f = Fixture::new("door-save");
    let start = |shell: &Shell, configure: &dyn Fn(&Shell)| {
        let mut launch = f.launch("serve");
        launch.env.push((OsString::from("FAKE_REPORT_ENV"), OsString::from("OHMAIL_DOOR_SAVE")));
        plan_double::next(move || Plan::Spawn(launch));
        configure(shell);
        serving(&shell.engine());
    };
    let mut saved = pending_local_door();
    saved.as_object_mut().expect("an object").remove("pending");
    let root = candidate_root("door-save");
    let shell = Shell::rooted_for_tests(&root);
    start(&shell, &|s| { s.configure(&pending_local_door()).expect("the first door, pending"); });
    start(&shell, &|s| { s.configure(&saved).expect("its save"); });
    start(&shell, &|s| { s.configure(&saved).expect("the written door again"); });
    start(&shell, &|s| s.replan(Leaving::Quit));
    shell.stop(Leaving::Quit);
    let cloud = signed_in_root("door-save-cloud", "https://api.ohmail.app");
    let switched = Shell::rooted_for_tests(&cloud);
    start(&switched, &|s| { s.configure(&saved).expect("a cloud door switched to this computer"); });
    switched.stop(Leaving::Quit);

    let said: Vec<String> = f.lines().iter()
        .filter_map(|l| l.strip_prefix("env OHMAIL_DOOR_SAVE=")?.split_once(' ').map(|(v, _)| v.to_string()))
        .collect();
    assert_eq!(said, ["<unset>", "1", "<unset>", "<unset>", "<unset>"], "{:?}", f.lines());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&cloud);
}

// ── THE CANDIDATE WALK: NOTHING OF THIS INSTALL'S IS TOUCHED ────────────────────────────────
//
// The paired door's first step asks an engine, and a fresh install has none — so where there is no
// door the shell starts one FOR THE CANDIDATE. The order is what changed; the pin ceremony did not
// move and nothing learned to dial twice. What has to hold is that a candidate cannot cost anybody
// anything: the four things `doors.ts` names — the settings file, the previous door, its mirror and
// its session — are byte-identical across a refused walk, and the candidate's own directory is
// removed. The first is measured on a data directory that HAS a door, which is also the state
// where the walk is refused outright.

/// THE KEY COMES FROM THE ENVIRONMENT IN THESE CASES, AND THAT IS NOT A CONVENIENCE.
///
/// `plan_now_in` reads `OHMAIL_KEK` first and only then asks the platform keystore. On a headless
/// guest the keystore is the Secret Service, SSH never PAM-unlocks the login keyring, and the first
/// request raises a MODAL `gcr-prompter`: the test binary then sits there for ever with no output
/// and no error — measured, at nineteen minutes, with the prompter alive beside it. So these cases
/// take the branch a shipped install takes when something has already given it a key, and what they
/// are about — which directory a candidate is pointed at, and what a refusal leaves behind — is
/// unchanged by where the key came from.
fn with_key_in_env() {
    std::env::set_var(KEK_VAR, "0".repeat(64));
}

/// A scratch app-data directory for one case, removed by the case that made it.
fn candidate_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("ohmail-candidate-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("scratch root");
    dir
}

/// Every file under a root, with its bytes — the reading a refused walk must not move.
fn bytes_under(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out: Vec<(PathBuf, Vec<u8>)> = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if let Ok(bytes) = fs::read(&path) {
                out.push((path, bytes));
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

#[test]
fn a_candidate_is_refused_outright_on_an_install_that_has_a_door() {
    // WHERE THERE IS AN ENGINE, THE ENGINE ANSWERS. Not a fallback and not a preference: starting a
    // second engine against an unproven address on an install that has a mirror is the hazard the
    // probe-before-configure order exists to prevent, and the running engine answers the same
    // question through the same route.
    with_key_in_env();
    let root = candidate_root("has-a-door");
    let door = Config::Cloud(crate::config::CloudDoor {
        cloud_url: "https://api.ohmail.app".to_string(),
        address: Some("someone@ohmail.app".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    // The mirror and the session, as files, so "byte-identical" is measured rather than argued.
    let mirror = root.join("engine-cloud");
    fs::create_dir_all(&mirror).expect("mirror dir");
    fs::write(mirror.join("mirror.db"), b"the previous door's copy of somebody's mail").unwrap();
    fs::write(mirror.join("cloud-tokens.seal"), b"the sealed session").unwrap();

    let before = bytes_under(&root);
    assert!(before.len() >= 3, "the fixture wrote nothing to compare: {before:?}");

    let shell = Shell::rooted_for_tests(&root);
    let out = shell.probe_candidate("https://192.168.1.24:8443", &"a".repeat(43), None, Duration::from_secs(30));

    assert_eq!(out.unwrap_err(), CANDIDATE_HAS_A_DOOR);
    assert_eq!(bytes_under(&root), before, "a refused candidate moved something");
    assert!(
        !crate::config::candidate_data_dir(&root).exists(),
        "a candidate directory was made on an install that has a door",
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_refused_candidate_takes_its_own_directory_with_it() {
    // THE TEARDOWN IS THE UNDO, and it runs on every path out of the walk rather than on the happy
    // one. This shell has no resources directory, so the walk refuses at the launch — which is the
    // state that matters: a candidate that fails before it ever serves still has to leave nothing.
    // The directory is pre-filled, because a removal proves nothing over a directory that was never
    // made — that would pass just as well for a teardown that does not run.
    with_key_in_env();
    let root = candidate_root("refused");
    let candidate = crate::config::candidate_data_dir(&root);
    fs::create_dir_all(&candidate).expect("candidate dir");
    fs::write(candidate.join("mirror.db"), b"whatever a candidate wrote before it was refused").unwrap();
    assert!(candidate.exists());

    let shell = Shell::rooted_for_tests(&root);
    let out = shell.probe_candidate("https://192.168.1.24:8443", &"a".repeat(43), None, Duration::from_secs(30));

    assert!(out.is_err(), "the fixture's shell has no engine, so the walk cannot admit");
    assert!(!candidate.exists(), "the candidate's directory outlived its refusal");
    // …and the walk left no settings file behind either: a candidate is not a door.
    assert!(!root.join(crate::config::CONFIG_FILE_NAME).exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_candidate_probe_carries_the_links_hash_and_never_a_token() {
    // The hash the window computed rides the body verbatim; a value not shaped like sha256 in
    // base64url is dropped, and absent is the old body exactly — the redeem then decides.
    let hash = "Ab-_".repeat(10) + "xyz";
    let body = candidate_probe_body("https://192.168.1.24:8443", "pin", Some(&hash));
    assert_eq!(body["tokenHash"], serde_json::Value::String(hash.clone()));
    assert_eq!(body["hostPin"], "pin");
    let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
    assert_eq!(keys.len(), 4, "{keys:?}");
    for bad in [Some("short"), Some(&*format!("{}!", &hash[..42])), None] {
        let plain = candidate_probe_body("https://192.168.1.24:8443", "pin", bad);
        assert!(plain.get("tokenHash").is_none(), "{bad:?}");
        assert_eq!(plain.as_object().unwrap().len(), 3);
    }
}

#[test]
fn a_walk_with_nothing_left_refuses_naming_the_segment() {
    // ONE BUDGET, and the refusal names the segment it ran out in — "it took too long" sends
    // somebody to check a network when what ran out was a database opening on their own machine.
    // The three segments are constants because the window renders the same three words.
    with_key_in_env();
    let root = candidate_root("out-of-time");
    let shell = Shell::rooted_for_tests(&root);
    let out = shell.probe_candidate("https://192.168.1.24:8443", &"a".repeat(43), None, Duration::ZERO);

    let err = out.unwrap_err();
    assert!(err.contains(SEGMENT_LAUNCH), "{err}");
    assert!(!err.contains(SEGMENT_REDEEM), "the refusal named a segment that did not run: {err}");
    assert_eq!(err, out_of_time(SEGMENT_LAUNCH));
    // THE THREE ARE DISTINCT. A single sentence for all of them would pass every assertion above
    // and tell everyone to look in the same wrong place.
    assert_ne!(out_of_time(SEGMENT_LAUNCH), out_of_time(SEGMENT_PROBE));
    assert_ne!(out_of_time(SEGMENT_PROBE), out_of_time(SEGMENT_REDEEM));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_candidate_environment_names_its_own_directory_and_no_address() {
    // WHAT THE CANDIDATE ENGINE IS ACTUALLY POINTED AT, composed the way the walk composes it.
    // `engine-candidate`, never `engine-cloud` — a candidate written into the real mirror's
    // directory would be the whole hazard back, with a teardown that removes somebody's mail.
    let root = Path::new("/data");
    let door = paired_door(Some(FIXTURE_PIN));
    let dir = crate::config::candidate_data_dir(root);
    let env = crate::config::env_for_in(&door, root, &dir).expect("composed");
    let map: HashMap<String, String> = env
        .iter()
        .map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))
        .collect();

    assert_eq!(map.get(DATA_DIR_VAR).map(String::as_str), dir.to_str());
    assert!(map[DATA_DIR_VAR].ends_with("engine-candidate"));
    assert_ne!(map[DATA_DIR_VAR], crate::config::data_dir(root, Mode::Cloud).to_string_lossy());
    assert_eq!(map.get("OHMAIL_MODE").map(String::as_str), Some("cloud"));
    assert!(!map.contains_key("OHMAIL_MAILBOX_ADDRESS"));
    assert!(map.contains_key("OHMAIL_HOST_PIN"));
}

#[test]
fn the_candidate_environment_refuses_a_composition_naming_no_data_directory() {
    // THE OVERRIDE IS BY NAME, not by position, and its absence is a REFUSAL rather than an append:
    // a candidate engine with no data directory of its own would open the real mirror, which is the
    // one outcome this whole arrangement exists to make impossible.
    let door = paired_door(Some(FIXTURE_PIN));
    let composed = crate::config::env_for(&door, Path::new("/data"));
    assert_eq!(
        composed.iter().filter(|(k, _)| k == DATA_DIR_VAR).count(),
        1,
        "the composition named the data directory a number of times the override does not expect",
    );
}

#[test]
fn the_paired_door_launches_without_a_mailbox_address() {
    // THE READING THAT MADE THE DOOR UNWALKABLE, FLIPPED. Before the split this exact door — the
    // only one `config::parse` admits for this flavor — answered `Inert(NotConfigured { missing:
    // ["OHMAIL_MAILBOX_ADDRESS"] })`, so the third step of the ceremony relaunched the engine
    // Inert and the door was refused at step one instead. A pairing link names a COMPUTER.
    let door = paired_door(Some(FIXTURE_PIN));
    let env = composed_for(&door);
    assert!(
        !env.contains_key("OHMAIL_MAILBOX_ADDRESS"),
        "the paired door composes no address — that is the fact the list had to stop demanding",
    );
    let plan = plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    );
    assert!(matches!(plan, Plan::Spawn(_)), "{plan:?}");
}

#[test]
fn the_paired_door_is_still_refused_without_its_pin() {
    // THE PIN TOOK THE ADDRESS'S PLACE RATHER THAN MERELY BEING REMOVED, so the list is the same
    // length and the same strength. A paired door that reached a launch unpinned would open
    // connections nothing authenticates — the one thing this door's whole ceremony exists to
    // prevent — so the absence is a refusal here as the address is on every other cloud door.
    let door = paired_door(None);
    let env = composed_for(&door);
    match plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    ) {
        Plan::Inert(EngineState::NotConfigured { missing, .. }) => {
            assert_eq!(missing, vec!["OHMAIL_HOST_PIN".to_string()]);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_tailnet_link_starts_the_check_although_it_carries_no_pin() {
    // THE REPORTED FAILURE. A tailnet link has no pin, the launch counted that as something
    // missing, nothing was ever dialled, and the window said the computer could not be reached.
    let door = paired_door_at("https://desk.tail1234.ts.net", None);
    let env = composed_for(&door);
    let plan = plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    );
    assert!(matches!(plan, Plan::Spawn(_)), "{plan:?}");
}

#[test]
fn a_candidate_from_a_link_without_a_pin_holds_no_pin_rather_than_an_empty_one() {
    let of = |pin: &str| match candidate_door("https://desk.tail1234.ts.net", pin) {
        Config::Cloud(door) => door.host_pin,
        Config::Local(_) => panic!("a candidate is a cloud door"),
    };
    assert_eq!(of(""), None);
    assert_eq!(of(FIXTURE_PIN).as_deref(), Some(FIXTURE_PIN));
}

#[test]
fn the_missing_report_names_the_paired_door_and_never_the_address() {
    // A list naming a PIN is a fact about exactly one door, and a person reading the log or the
    // window should not have to know that to read it. The address is the negative half: reporting
    // it would send somebody looking for a mailbox nobody can name yet.
    let door = paired_door(None);
    let env = composed_for(&door);
    match plan_with(
        &|k| env.get(k).cloned(),
        Some(res()),
        Some(Path::new("/data")),
        required_vars_for(&door),
        door_label_for(&door),
        &fs_with(&packaged()),
    ) {
        Plan::Inert(EngineState::NotConfigured { missing, door }) => {
            assert_eq!(door.as_deref(), Some(PAIRED_DOOR_LABEL));
            assert!(
                !missing.iter().any(|m| m == "OHMAIL_MAILBOX_ADDRESS"),
                "the paired door reported an address as missing: {missing:?}",
            );
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn one_function_picks_the_list_and_the_label_for_every_door() {
    // ONE PLACE. The `match` this replaced was on the MODE alone, which is why the paired door sat
    // on the hosted door's list: a reader extending the cloud arm had nothing to see. Both halves
    // are asked here, because a list chosen correctly and labelled as another door is a report
    // about the wrong ceremony.
    let hosted = Config::Cloud(crate::config::CloudDoor {
        cloud_url: "https://api.ohmail.app".to_string(),
        address: Some("someone@ohmail.app".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    let local = Config::Local(crate::config::LocalDoor {
        imap_host: "imap.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    let paired = paired_door(Some(FIXTURE_PIN));
    let pending = pending_door();

    assert_eq!(required_vars_for(&local), &REQUIRED_ENGINE_VARS[..]);
    assert_eq!(required_vars_for(&hosted), &REQUIRED_CLOUD_VARS[..]);
    assert_eq!(required_vars_for(&paired), &REQUIRED_PAIRED_CLOUD_VARS[..]);
    assert_eq!(required_vars_for(&pending), &REQUIRED_PENDING_CLOUD_VARS[..]);

    assert_eq!(door_label_for(&local), None);
    assert_eq!(door_label_for(&hosted), None);
    assert_eq!(door_label_for(&paired), Some(PAIRED_DOOR_LABEL));
    assert_eq!(door_label_for(&pending), Some(PENDING_DOOR_LABEL));

    // AND THE TWO CLOUD LISTS DIFFER BY EXACTLY THE TWO VALUES THE DOORS DIFFER BY. A split that
    // dropped the address without putting the pin in its place would pass every assertion above
    // and launch an unpinned paired door, which is the failure this whole file is about.
    assert!(!REQUIRED_PAIRED_CLOUD_VARS.contains(&"OHMAIL_MAILBOX_ADDRESS"));
    assert!(REQUIRED_PAIRED_CLOUD_VARS.contains(&"OHMAIL_HOST_PIN"));
    assert!(!REQUIRED_CLOUD_VARS.contains(&"OHMAIL_HOST_PIN"));
    assert_eq!(REQUIRED_PAIRED_CLOUD_VARS.len(), REQUIRED_CLOUD_VARS.len());
}

#[test]
fn the_status_names_the_paired_computer_from_the_door_and_never_the_bridge() {
    // THE DECIDING LINE is `door_fields`' `cloudUrl`: the engine's ready frame says `http://sidecar`
    // for every door, and a window that read the host from it named every paired computer that.
    let mut paired = serde_json::Map::new();
    paired.insert("baseUrl".into(), "http://sidecar".into());
    door_fields(&mut paired, &paired_door(Some(FIXTURE_PIN)));
    assert_eq!(paired.get("cloudUrl").and_then(|v| v.as_str()), Some("https://desk.tail1234.ts.net"));
    assert_eq!(paired.get("flavor").and_then(|v| v.as_str()), Some(crate::config::DESKTOP_HOST_FLAVOR));
    assert_eq!(paired.get("mode").and_then(|v| v.as_str()), Some("cloud"));
    assert_eq!(paired.get("baseUrl").and_then(|v| v.as_str()), Some("http://sidecar"), "the bridge base is not the door's to rewrite");
    // And the key it is known by, so a new link is compared with it before its code is spent.
    assert_eq!(paired.get("hostPin").and_then(|v| v.as_str()), Some(FIXTURE_PIN));
    let mut by_certificate = serde_json::Map::new();
    door_fields(&mut by_certificate, &paired_door_at("https://desk.tail1234.ts.net", None));
    assert!(!by_certificate.contains_key("hostPin"));
    // A local door points at no other computer, so it names none.
    let mut local = serde_json::Map::new();
    door_fields(&mut local, &Config::Local(crate::config::LocalDoor {
        imap_host: "imap.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    }));
    assert_eq!(local.get("mode").and_then(|v| v.as_str()), Some("local"));
    assert!(!local.contains_key("cloudUrl"));
}

#[test]
fn an_inherited_mail_server_setting_does_not_reach_a_cloud_child() {
    let _live = live_process();
    // ── WHY THIS SPAWNS A REAL PROCESS ──────────────────────────────────────────────────────
    //
    // `unset_for` returning the right list is a fact about a list. What matters is whether the
    // variable actually reaches the child, and inheritance is the mechanism under test — so this
    // plants one in THIS process's environment, spawns through the same `supervise` the app uses,
    // and reads what the child saw. A cloud engine that inherited an IMAP host refuses to start,
    // which turns a working install into a puzzling failure; and if it ever did NOT refuse, it
    // would be a second organizer on that mailbox.
    let f = Fixture::new("unset");
    std::env::set_var("OHMAIL_IMAP_HOST", "inherited.example.org");

    let mut launch = f.launch("serve");
    launch.env.push((OsString::from("FAKE_REPORT_ENV"), OsString::from("OHMAIL_IMAP_HOST")));
    launch.unset = crate::config::unset_for(&crate::config::Config::Cloud(crate::config::CloudDoor {
        cloud_url: "https://api.ohmail.app".to_string(),
        address: Some("someone@ohmail.app".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    }));

    let engine = Engine::spawn_with(launch, quick());
    serving(&engine);
    engine.stop(Leaving::Quit);
    std::env::remove_var("OHMAIL_IMAP_HOST");

    let reported: Vec<String> = f.lines().into_iter().filter(|l| l.starts_with("env ")).collect();
    assert!(!reported.is_empty(), "the child reported no environment at all: {:?}", f.lines());
    assert!(
        reported.iter().all(|l| l.contains("OHMAIL_IMAP_HOST=<unset>")),
        "a cloud child inherited a mail server: {reported:?}"
    );
}

#[test]
fn a_local_child_still_inherits_what_the_environment_says() {
    let _live = live_process();
    // The other direction, and it is not a symmetry worth breaking: inheritance is how a developer
    // configures the local door by hand, and `unset_for` is empty for it.
    let f = Fixture::new("inherit");
    std::env::set_var("OHMAIL_TEST_INHERITED", "yes");

    let mut launch = f.launch("serve");
    launch.env.push((OsString::from("FAKE_REPORT_ENV"), OsString::from("OHMAIL_TEST_INHERITED")));
    let engine = Engine::spawn_with(launch, quick());
    serving(&engine);
    engine.stop(Leaving::Quit);
    std::env::remove_var("OHMAIL_TEST_INHERITED");

    let reported: Vec<String> = f.lines().into_iter().filter(|l| l.starts_with("env ")).collect();
    assert!(
        reported.iter().any(|l| l.contains("OHMAIL_TEST_INHERITED=yes")),
        "the child inherited nothing: {reported:?}"
    );
}

/// THE ONLY WAY THIS WINDOW CAN NAME A PLACE ON THE WEB, and it cannot name one that is not here.
///
/// The command takes a KEY, not a URL, and this is the reason: a URL argument would mean anything
/// that ever got a string into the page could open an arbitrary address in the user's real
/// browser, signed in to everything they are signed in to. So the table is the boundary, and an
/// unknown key has to be a refusal rather than a fallback.
#[test]
fn the_browser_can_only_be_sent_where_this_table_says() {
    // The queries this table is allowed to carry, written out. It used to be "none at all", which
    // was the right rule right up until one destination needed to name a Settings pane — and the
    // property that rule was standing in for is not "no query", it is "no query anything outside
    // this file could have shaped". So the ban stays, with the admitted values named per key: a new
    // entry that invents a query still fails here, and so does an existing one that grows a parameter.
    const ALLOWED_QUERIES: [(&str, &str); 3] = [
        ("mailboxes", "settings=mailboxes"),
        ("devices", "settings=devices"),
        ("setup", "next=join&fresh=1"),
    ];
    for (key, url) in LINKS {
        assert_eq!(link_for(key), Some(url));
        // Every destination is ours, over TLS.
        assert!(url.starts_with("https://ohmail.app/"), "{key} points at {url}");
        // The fragment comes off first: `#/settings` is a route, not a parameter, and splitting on
        // '?' without it would read the fragment as part of the query and never match.
        let before_hash = url.split_once('#').map_or(url, |(head, _)| head);
        if let Some((_, query)) = before_hash.split_once('?') {
            assert!(
                ALLOWED_QUERIES.iter().any(|&(k, q)| k == key && q == query),
                "{key} carries the query {query}, which this table does not admit"
            );
        }
    }
    // What needs a factor this window cannot assert opens its own section, not the list of them.
    for key in ["account", "security", "billing", "storage"] {
        assert_eq!(link_for(key), Some(format!("https://ohmail.app/mailbox#/settings/{key}").as_str()));
    }
    assert_eq!(link_for("https://elsewhere.test"), None);
    assert_eq!(link_for(""), None);
    assert_eq!(link_for("Account"), None);
}

/// THE CLOUD DOOR'S TWO WAYS TO AN ACCOUNT: the sign-up page, and setup behind a sign-in. Both
/// fixed here; neither takes a value from the window.
#[test]
fn sign_up_and_setup_are_fixed_pages() {
    assert_eq!(link_for("join"), Some("https://ohmail.app/join"));
    assert_eq!(link_for("setup"), Some("https://ohmail.app/login?next=join&fresh=1"));
    const GOOD: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEF_";
    const ID: &str = "4f9a3c1e-2b7d-4e8f-9a01-23456789abcd";
    for key in ["join", "setup", "forgot-password"] {
        assert_eq!(open_target(key, None, None).unwrap(), link_for(key).unwrap());
        assert!(open_target(key, Some(GOOD), None).is_err(), "{key} took a sign-in commitment");
        assert!(open_target(key, None, Some(ID)).is_err(), "{key} took a request id");
    }
}

#[test]
fn password_recovery_opens_on_the_server_that_owns_the_sign_in() {
    let base = "https://mail.example.invalid:8443/api";
    let door = Config::Cloud(crate::config::CloudDoor {
        cloud_url: base.to_string(),
        address: None,
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    assert_eq!(open_target("forgot-password", None, None).unwrap(), "https://ohmail.app/forgot-password");
    assert_eq!(server_password_reset_target(Some(&door), Some(base)).unwrap(), "https://mail.example.invalid:8443/forgot-password");
    assert!(server_password_reset_target(Some(&door), Some("https://elsewhere.example.invalid/api")).is_err());
    assert!(server_password_reset_target(Some(&door), None).is_err());
    assert!(server_password_reset_target(None, Some(base)).is_err());
}

/// The configured server supplies the reference. Its answer must name the account shown by the window.
#[test]
fn the_server_mailboxes_key_opens_the_configured_server_and_nothing_else() {
    let self_hosted = |url: &str| Config::Cloud(crate::config::CloudDoor {
        cloud_url: url.to_string(),
        address: None,
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    let server = "https://server.example.invalid/api";
    let door = self_hosted(server);
    let origin = server_settings_origin(Some(&door), server, "mailboxes").unwrap();
    assert_eq!(origin, "https://server.example.invalid");
    assert!(server_settings_origin(Some(&door), "https://other.example.invalid/api", "mailboxes").is_none());
    assert!(server_settings_origin(Some(&paired_door(Some(FIXTURE_PIN))), server, "mailboxes").is_none());
    assert!(server_settings_origin(None, server, "mailboxes").is_none());

    let loopback = "http://localhost:28611/api";
    assert_eq!(server_settings_origin(Some(&self_hosted(loopback)), loopback, "mailboxes").as_deref(), Some("http://localhost:28611"));
    let managed = "https://api.ohmail.app";
    assert!(server_settings_origin(Some(&self_hosted(managed)), managed, "mailboxes").is_none());
    let local = Config::Local(crate::config::LocalDoor {
        imap_host: "imap.example.invalid".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    assert!(server_settings_origin(Some(&local), server, "mailboxes").is_none());
    assert!(link_for("server-mailboxes").is_none());
    const GOOD: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEF_";
    assert!(server_settings_request("mailboxes", Some(GOOD), None).is_err());
    assert!(server_settings_request("mailboxes", None, Some("request")).is_err());
    let request = server_settings_request("mailboxes", Some("  "), Some("")).unwrap();
    assert_eq!(request.method, "GET");
    assert_eq!(request.url, "/auth/session?settingsPane=mailboxes");

    for name in ["account", "security", "devices", "storage", "mailboxes"] {
        assert_eq!(server_settings_pane(&format!("server-{name}")), Some(name));
    }
    assert_eq!(server_settings_pane("server-other"), None);

    for pane in ["calendar-google", "calendar-microsoft"] {
        assert!(link_for(pane).is_none());
        assert_eq!(server_settings_pane(&format!("server-{pane}")), Some(pane));
        assert_eq!(
            server_settings_origin(Some(&self_hosted(managed)), managed, pane).as_deref(),
            Some("https://ohmail.app"),
        );
        assert!(server_settings_origin(Some(&door), managed, pane).is_none());
        assert!(server_settings_origin(Some(&door), server, pane).is_none());
        assert_eq!(
            server_settings_request(pane, None, None).unwrap().url,
            format!("/auth/session?settingsPane={pane}"),
        );
    }

    let reference = "a".repeat(96);
    let answer = |account: &str, reference: &str| EngineResponse {
        status: 200,
        status_text: String::new(),
        headers: Vec::new(),
        body: serde_json::json!({ "account": account, "reference": reference }).to_string().into_bytes(),
    };
    assert_eq!(
        server_settings_target(&origin, "first", answer("first", &reference)).unwrap(),
        format!("{origin}/login?settingsHandoff={reference}"),
    );
    assert!(server_settings_target(&origin, "first", answer("second", &reference)).is_err());
    assert!(server_settings_target(&origin, "first", answer("first", "/other")).is_err());
    let unavailable = EngineResponse { status: 404, ..answer("first", &reference) };
    assert!(server_settings_target(&origin, "first", unavailable).is_err());
}

/// THE ONE PLACE A VALUE FROM THE WINDOW REACHES AN ADDRESS, AND THE GATE ON IT.
///
/// `link_url_for` is where the sign-in commitment is appended. The window contributes 43 characters
/// of base64url and nothing else — not the parameter name, not the `?`, not the page. Every case
/// below is a way that could stop being true.
#[test]
fn a_commitment_may_be_appended_to_one_page_and_must_be_one() {
    const GOOD: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEF_";
    assert_eq!(GOOD.len(), 43, "the fixture is not a challenge-shaped string");

    // Absent and blank are the page as it has always been — the retype flow, unchanged.
    assert_eq!(link_url_for("link-desktop", None).unwrap(), "https://ohmail.app/link-desktop");
    assert_eq!(link_url_for("link-desktop", Some("")).unwrap(), "https://ohmail.app/link-desktop");
    assert_eq!(link_url_for("link-desktop", Some("   ")).unwrap(), "https://ohmail.app/link-desktop");

    // Present and well formed: exactly one parameter, spelled here.
    assert_eq!(
        link_url_for("link-desktop", Some(GOOD)).unwrap(),
        format!("https://ohmail.app/link-desktop?challenge={GOOD}"),
    );
    // …and a stray newline from a copy is trimmed rather than reported as a fault nobody can see.
    assert_eq!(
        link_url_for("link-desktop", Some(&format!("  {GOOD}\n"))).unwrap(),
        format!("https://ohmail.app/link-desktop?challenge={GOOD}"),
    );

    /* A MALFORMED COMMITMENT IS A REFUSAL AND NEVER A PLAIN PAGE. Opening the page without it
       would mint an UNBOUND code while this app went on holding a verifier — every party believing
       the binding was on, and the code spendable by whatever claimed the scheme. */
    for bad in [
        GOOD[..42].to_string(),                       // one short
        format!("{GOOD}a"),                           // one long
        format!("{}=", &GOOD[..42]),                  // base64 padding is not base64url
        format!("{}+", &GOOD[..42]),                  // nor is the standard alphabet
        format!("{}&next=x", &GOOD[..36]),            // a second parameter smuggled in, at length
        format!("{}#frag", &GOOD[..38]),              // a fragment, at length
        format!("{}%2F", &GOOD[..40]),                // percent-encoding, at length
        "https://elsewhere.test/steal".to_string(),
    ] {
        assert!(
            link_url_for("link-desktop", Some(&bad)).is_err(),
            "link_url_for admitted {bad:?} as a commitment",
        );
    }

    // And it is ONE page. Every other row administers an account and takes no parameter; a
    // commitment aimed at one of them is a caller doing something this app does not do.
    for (key, _) in LINKS {
        // `approve` opens only by its request id — its own case below.
        if key == "link-desktop" || key == "approve" {
            continue;
        }
        assert!(
            link_url_for(key, Some(GOOD)).is_err(),
            "{key} accepted a sign-in commitment",
        );
        // …while the plain call is untouched.
        assert_eq!(link_url_for(key, None).unwrap(), link_for(key).unwrap());
    }

    // An unknown key is still a refusal, with or without a commitment.
    assert!(link_url_for("nowhere", None).is_err());
    assert!(link_url_for("nowhere", Some(GOOD)).is_err());

    /* THE APPEND ASSUMES NO FRAGMENT ON THIS ROW, so the assumption is asserted rather than
       remembered. `?` after a `#` is part of the fragment and never reaches the server — the page
       would load unbound and the button would never appear, which looks like a server fault. */
    assert!(
        !link_for("link-desktop").unwrap().contains('#'),
        "the link-desktop row grew a fragment; the query would land inside it",
    );
}

/// THE APPROVAL PAGE OPENS ONLY WITH ITS REQUEST, and the request reaches no other page.
///
/// Mutations these cases were written against: `is_request_id` accepting a 35- or 37-character
/// value, or any non-hex character → the malformed block goes red; `open_target` passing a request
/// to `link_url_for` or a challenge to the approval page → the cross-key block goes red.
#[test]
fn the_approval_page_takes_one_request_id_and_nothing_else() {
    const ID: &str = "4f9a3c1e-2b7d-4e8f-9a01-23456789abcd";
    assert_eq!(approval_url_for(Some(ID)).unwrap(), format!("https://ohmail.app/approve?request={ID}"));
    assert_eq!(approval_url_for(Some(&format!(" {ID}\n"))).unwrap(), format!("https://ohmail.app/approve?request={ID}"));
    assert_eq!(open_target("approve", None, Some(ID)).unwrap(), format!("https://ohmail.app/approve?request={ID}"));
    assert!(approval_url_for(None).is_err(), "a bare approval page opened");
    assert!(approval_url_for(Some("  ")).is_err(), "a blank request opened the page");
    assert!(link_url_for("approve", None).is_err(), "the approval page opened through the plain door");
    for bad in [
        ID[..35].to_string(),
        format!("{ID}a"),
        ID.replace('-', "_"),
        ID.replacen('4', "g", 1),
        format!("{}&next=x", &ID[..29]),
        format!("{}#frag", &ID[..31]),
        format!("{}%2F", &ID[..33]),
    ] {
        assert!(approval_url_for(Some(&bad)).is_err(), "approval_url_for admitted {bad:?}");
    }
    // Neither value reaches the other's page.
    const GOOD: &str = "0123456789abcdefghijklmnopqrstuvwxyzABCDEF_";
    assert!(open_target("approve", Some(GOOD), Some(ID)).is_err(), "the approval page took a commitment");
    assert!(open_target("link-desktop", None, Some(ID)).is_err(), "link-desktop took a request id");
    assert!(open_target("privacy", None, Some(ID)).is_err(), "privacy took a request id");
    assert_eq!(open_target("link-desktop", Some(GOOD), None).unwrap(), format!("https://ohmail.app/link-desktop?challenge={GOOD}"));
    assert_eq!(open_target("privacy", None, None).unwrap(), "https://ohmail.app/privacy");
    assert!(!link_for("approve").unwrap().contains('#'), "the approve row grew a fragment");
}

/// THE GATE ON THE ONE DOOR THAT TAKES AN ADDRESS FROM A MESSAGE.
///
/// `open_link` takes a key because a URL argument would let anything that got a string into the
/// page open an arbitrary address. The new-window door takes the URL — that is what a link in a
/// mail body IS — so the whole of the argument moves here, and it has to be a gate rather than a
/// sanitiser: nothing below repairs a value, every case is a yes or a no.
///
/// ── THE MUTATIONS THESE CASES WERE WATCHED AGAINST ──────────────────────────────────────────
///
///  · match the scheme with `starts_with("http")` instead of the two spellings with their
///    slashes → the `http:evil` and `httpsx://` rows go red;
///  · use `to_lowercase().starts_with(…)` and drop the authority check → the `http:///etc` row
///    goes red;
///  · drop the character refusal → every row in the injection block goes red, and those are the
///    ones that reach a second parser as structure rather than as text;
///  · admit `mailto:` "because the sanitizer already allows it" → the scheme block goes red.
#[test]
fn only_an_http_address_with_a_host_is_ever_opened() {
    // The ordinary shapes, returned verbatim — no normalisation, no re-encoding.
    for good in [
        "https://example.test/",
        "http://example.test/a/b?c=1&d=2#frag",
        "https://example.test:8443/path",
        "https://user:pw@example.test/",
        // Percent-encoding is how every character this gate refuses is legitimately carried, and
        // `URL.href` is what produces it. A link is not rejected for having a query.
        "https://example.test/search?q=a%20b%22c",
        // Case is the sender's, and the same address either way.
        "HTTPS://EXAMPLE.TEST/",
        "HtTp://example.test/",
        // NON-ASCII IS NOT THE SAME QUESTION AS NON-PRINTING, and admitting it is deliberate: the
        // refusals below name control characters, whitespace and bidi, not "anything above 127".
        // A fragment is where `URL.href` legitimately leaves a character as itself, and refusing
        // that would be refusing links that work everywhere else.
        "https://example.test/#überschrift",
    ] {
        assert_eq!(external_url(good), Ok(good), "external_url refused {good:?}");
    }

    // ── NOTHING IS TRIMMED, AND THE MUTATION IS WHY ─────────────────────────────────────────
    //
    // This gate used to judge `raw.trim()` and return the trimmed value, which is safe only while
    // every caller spawns the RETURNED value. Rewriting the opener's caller to validate its argument
    // and then spawn that argument left every case in this file green while putting a trailing
    // newline back on a string bound for a command line. A convention no case can see is not an
    // invariant, so the divergence was removed instead of guarded: the approved value and the
    // argument are now the same bytes, and that rewrite no longer expresses a bug.
    //
    // The cost is that a caller must send an address with nothing around it. `URL.href` is what
    // composes every value that reaches here and never has any, so the rows below are refusals
    // rather than a capability anybody loses.
    for spaced in [
        "  https://example.test/  ",
        "https://example.test/\r\n",
        " https://example.test/",
        "https://example.test/\n",
    ] {
        assert!(external_url(spaced).is_err(), "external_url admitted {spaced:?}");
    }

    // ── THE SCHEME. Two spellings, with their slashes, and nothing else. ─────────────────────
    for bad in [
        // `cid:` names a part of the message being read and must never leave this machine.
        "cid:part1@example.test",
        // Refused HERE as well as upstream: this is the gate, not the second opinion.
        "mailto:someone@example.test",
        "tel:+41000000000",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "data:text/html,<script>alert(1)</script>",
        "ohmail://link?code=stolen",
        "vbscript:msgbox",
        // The scheme is right and the slashes are not: a `starts_with("http")` check admits these.
        "http:evil",
        "https:/example.test",
        "httpsx://example.test/",
        "http//example.test/",
        // A scheme this one is a prefix of.
        "https-x://example.test/",
    ] {
        assert!(external_url(bad).is_err(), "external_url admitted {bad:?}");
    }

    // ── THE AUTHORITY. `http:///path` parses and names no host. ─────────────────────────────
    for hostless in ["http:///etc/passwd", "https:///", "https://?q=1", "https://#f"] {
        assert!(external_url(hostless).is_err(), "external_url admitted {hostless:?}");
    }

    // ── THE CHARACTERS. Each of these is structure to a shell, a URL parser or both. ────────
    // `&` is NOT among them, and that is the point of the Windows change rather than an oversight:
    // a query with two parameters is an ordinary link, so the defence against `cmd.exe` reading it
    // as a command separator had to be "do not hand it to cmd.exe" and could not be "refuse it".
    assert_eq!(
        external_url("https://example.test/?x=1&y=2"),
        Ok("https://example.test/?x=1&y=2"),
        "an ordinary two-parameter query was refused",
    );
    // `^` and `|` are the same argument one step further, and they were on the refusal list until
    // it was checked against the serialiser: `URL.href` leaves both exactly as written, so
    // refusing them would turn an ordinary link back into one that does nothing — this slice's
    // own defect, relocated. They are dangerous to a shell and there is no longer a shell.
    for shell_ish in [
        "https://example.test/?ids=1|2|3",
        "https://example.test/a^b",
    ] {
        assert_eq!(external_url(shell_ish), Ok(shell_ish), "external_url refused {shell_ish:?}");
    }

    for hostile in [
        "https://example.test/\"x",
        "https://example.test/`id`",
        "https://example.test/<script>",
        "https://example.test\\@evil.test/",
        // A newline splits a command line as surely as a `&` does.
        "https://example.test/\nhttps://evil.test/",
        "https://example.test/\ta",
        "https://example.test/ b",
        // NUL, and the bidi controls. The override is the one that found a real hole: it is Cf,
        // not Cc, so `char::is_control()` answers false for it and the gate admitted it while the
        // comment beside the gate said it did not.
        "https://example.test/\u{0}",
        "https://example.test/\u{202e}",
        "https://example.test/\u{2067}",
        "https://example.test/\u{200f}",
        // Unicode whitespace is whitespace.
        "https://example.test/\u{00a0}x",
    ] {
        assert!(external_url(hostile).is_err(), "external_url admitted {hostile:?}");
    }

    // ── THE BOUND. ──────────────────────────────────────────────────────────────────────────
    let long = format!("https://example.test/{}", "a".repeat(EXTERNAL_URL_MAX));
    assert!(external_url(&long).is_err(), "external_url admitted a {}-byte URL", long.len());
    assert!(external_url("").is_err());
    assert!(external_url("   ").is_err());
}

/// THE WINDOW'S GRANT NAMES THE COMMAND, or the command is registered and unreachable.
///
/// A command missing from [`LOCAL_ENGINE_CAPABILITY`] is refused at the ACL with no window, no
/// dialog and no log — which looks exactly like a feature that was never wired up, and is the
/// failure shape this whole family of commands is prone to. So the grant is asserted from the
/// constant rather than read once by a person.
///
/// Drop `allow-open-link` from the permission list and this goes red.
#[test]
fn every_command_the_window_calls_is_granted_to_it() {
    let cap: serde_json::Value =
        serde_json::from_str(LOCAL_ENGINE_CAPABILITY).expect("the capability is not valid JSON");
    let granted: Vec<&str> = cap["permissions"]
        .as_array()
        .expect("the capability has no permission array")
        .iter()
        .map(|p| p.as_str().expect("a permission is not a string"))
        .collect();

    for command in [
        "engine-status", "engine-request", "engine-configure", "engine-logout",
        "notify", "set-badge", "open-link", "rendered-links-batch", "save-attachment",
        "stage-attachment-preview", "read-attachment-preview", "release-attachment-preview", "mailto-claim", "default-mail-status", "default-mail-request", "window-ready",
    ] {
        let permission = format!("allow-{command}");
        assert!(
            granted.contains(&permission.as_str()),
            "the window may not call {command}: {permission} is not in the grant",
        );
    }
    // The window may HEAR the shell and never make the shell hear it. Asserted with the rest so a
    // widening of the grant lands in the same failure as a narrowing.
    assert!(granted.contains(&"core:event:allow-listen"));
    assert!(!granted.contains(&"core:event:allow-emit"), "the window was granted emit");
    assert_eq!(cap["windows"], serde_json::json!(["main"]));
}

/// THE WINDOW CANNOT HAND THE SHELL AN ADDRESS ANY MORE: `open_external` is in no handler list, no
/// declaration and no grant. A script in the window could report a link and open it with no click;
/// a link now leaves only as the webview's own new-window request on the person's click
/// (`link_gate.rs`). Read from the handler's source, the list `build.rs` baked in and the grant, so
/// where the command still exists this fails on an assertion. `open_link`, which takes a key and
/// stays, is the positive control.
#[test]
fn open_external_is_no_command_the_window_can_call() {
    let engine = include_str!("engine.rs");
    let at = engine.find("tauri::generate_handler![").expect("the handler list");
    let handler: String = engine[at..at + engine[at..].find("])").expect("the handler list closes")]
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect();
    assert!(!handler.contains("open_external"), "open_external is still registered");
    assert!(handler.contains("open_link"), "the handler list was not read");

    let declared: Vec<&str> = DECLARED_WINDOW_COMMANDS.split(',').collect();
    assert!(!declared.contains(&"open_external"), "build.rs still declares open_external");
    assert!(declared.contains(&"open_link"), "the declared list was not read");
    let build = include_str!("../build.rs");
    let at = build.find("const WINDOW_COMMANDS").expect("the declared list");
    assert!(!build[at..at + build[at..].find("];").expect("the list closes")].contains("\"open_external\""));

    let cap: serde_json::Value = serde_json::from_str(LOCAL_ENGINE_CAPABILITY).expect("the capability");
    let granted: Vec<&str> = cap["permissions"].as_array().expect("permissions").iter().filter_map(|p| p.as_str()).collect();
    assert!(!granted.contains(&"allow-open-external"), "the window is still granted open_external");
    assert!(granted.contains(&"allow-open-link"));
}

/// THE GRANT NAMES NOTHING THE BINARY NEVER DECLARED — the other direction of the test above,
/// and the one 0.9.7 shipped without.
///
/// tauri resolves this grant against the manifest `build.rs` compiled, and a permission the
/// manifest lacks is not a refused command — it is an internal `unwrap()` inside tauri's
/// `add_capability`, an abort under `panic = "abort"`, at launch, on every install, before the
/// launch update check ever runs. 0.9.7 granted `allow-open-external` and
/// `allow-open-attachment` while `build.rs` declared neither command, and every install died
/// seconds in. The runtime path now degrades (see [`resolvable_grant`]); this test is the other
/// defence, holding the grant and `build.rs`'s `WINDOW_COMMANDS` together where a mismatch is a
/// red suite instead of a dead fleet.
///
/// Remove `open_link` from `WINDOW_COMMANDS` in `build.rs` and this goes red.
#[test]
fn every_granted_permission_is_declared_by_the_build() {
    let (grant, missing) = resolvable_grant(LOCAL_ENGINE_CAPABILITY, DECLARED_WINDOW_COMMANDS)
        .expect("the window's grant did not parse");
    assert!(
        missing.is_empty(),
        "granted but never declared in build.rs's WINDOW_COMMANDS: {missing:?} — handed to \
         tauri unchecked, this aborts the app at launch",
    );
    // Nothing missing must also mean nothing rewritten: the string tauri receives is the string
    // `engine.rs` wrote.
    assert_eq!(grant, LOCAL_ENGINE_CAPABILITY);
    for capability in [SECONDARY_PRODUCT_CAPABILITY, READING_WRITING_CAPABILITY] {
        let (secondary_grant, missing) = resolvable_grant(capability, DECLARED_WINDOW_COMMANDS)
            .expect("the secondary grant is valid JSON");
        assert!(missing.is_empty(), "uncompiled secondary commands: {missing:?}");
        assert_eq!(secondary_grant, capability);
        assert!(secondary_grant.contains("\"allow-window-outbox-lock\""));
        for permission in [
            "allow-window-ready", "allow-update-poll", "allow-mailto-claim",
            "allow-engine-configure", "allow-engine-logout", "allow-engine-switch-commit",
            "allow-engine-switch-restore", "allow-update-set-auto", "allow-update-hold",
            "allow-update-press", "allow-autostart-set", "allow-default-mail-request",
            "allow-diagnostic-save", "allow-set-text-size", "allow-notify", "allow-alerts-set", "allow-set-badge",
        ] {
            assert!(!secondary_grant.contains(&format!("\"{permission}\"")), "{permission} belongs to main");
        }
    }
    // Settings' install switch and the window's "a send waits" are granted and declared.
    for permission in ["allow-update-set-auto", "allow-update-hold", "allow-leave-saved", "allow-window-outbox-lock"] {
        assert!(grant.contains(&format!("\"{permission}\"")), "{permission} is not granted");
    }
    for command in ["update_set_auto", "update_hold", "leave_saved"] {
        assert!(DECLARED_WINDOW_COMMANDS.split(',').any(|c| c == command), "{command} is not declared");
    }
}

/// THE CALENDAR'S ALERTS ARE GRANTED AS ONE COMMAND OF THE SHELL'S OWN, AND NOTHING COMES WITH IT.
///
/// Read against the app's other grants. The window's runtime grant names the alerts once, as
/// `allow-alerts-set`: the one command sets a set, clears with an empty one and answers the ids
/// held. No plugin's own permission stands beside it (the notification plugin's least of all: the
/// window may hand over one closed set, it may not drive the notification API), and no file,
/// shell, process or network permission. The two capability files compiled into every build
/// grant the main window nothing and the update window one listen. Grant the plugin's
/// `notification:default`, or a second alerts command, and this goes red.
#[test]
fn the_alerts_grant_is_one_command_and_brings_no_plugin_file_shell_or_network_permission() {
    let grant: serde_json::Value = serde_json::from_str(LOCAL_ENGINE_CAPABILITY).expect("the window's grant is JSON");
    let permissions: Vec<&str> =
        grant["permissions"].as_array().expect("permissions").iter().map(|p| p.as_str().expect("a name")).collect();
    let alerts: Vec<&str> = permissions.iter().copied().filter(|p| p.contains("alert")).collect();
    assert_eq!(alerts, ["allow-alerts-set"]);
    assert!(DECLARED_WINDOW_COMMANDS.split(',').any(|c| c == "alerts_set"), "alerts_set is not declared");
    assert_eq!(DECLARED_WINDOW_COMMANDS.split(',').filter(|c| c.contains("alert")).count(), 1);
    // Every permission but the one listen is this shell's own command: none is a plugin's or the core's.
    let namespaced: Vec<&str> = permissions.iter().copied().filter(|p| p.contains(':')).collect();
    assert_eq!(namespaced, ["core:event:allow-listen"]);
    for permission in &permissions {
        for family in ["notification", "fs", "shell", "http", "process", "dialog", "path", "opener"] {
            assert!(!permission.starts_with(&format!("{family}:")), "{permission} is {family}'s own permission");
        }
    }
    assert_eq!(grant["windows"], serde_json::json!(["main"]));
    // The grants every build carries: the main window's is empty, the update window's is one listen.
    let file = |name: &str| -> serde_json::Value {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities").join(name);
        serde_json::from_str(&fs::read_to_string(&path).unwrap_or_else(|e| panic!("could not read {}: {e}", path.display())))
            .expect("a capability file is JSON")
    };
    assert_eq!(file("main.json")["permissions"], serde_json::json!([]));
    assert_eq!(file("updater.json")["permissions"], serde_json::json!(["core:event:allow-listen"]));
    assert_eq!(file("updater.json")["windows"], serde_json::json!(["updater"]));
}

#[test]
fn mail_notices_require_current_document_and_sign_in_before_os_submission() {
    let root = signed_in_root("mail-notice-session", "https://cloud.test");
    let shell = Shell::rooted_for_tests(&root);
    let engine = shell.engine();
    let frame = |bytes: &[u8]| { accept_header(bytes, &engine.inner).expect("engine frame"); };
    frame(br#"{"v":1,"t":"ready","baseUrl":"http://sidecar","accountId":"account","userId":"user","mailboxId":"mb-1","sessionToken":"test"}"#);
    frame(br#"{"v":1,"t":"hosted-session","signedIn":true}"#);
    let crate::alerts::Live::Mailbox(_, retired) = shell.live_mailbox() else { panic!("expected a sign-in"); };
    let alerts = crate::alerts::Alerts::default();
    let retired_document = alerts.document();
    alerts.start_document();
    frame(br#"{"v":1,"t":"hosted-session","signedIn":false}"#);
    frame(br#"{"v":1,"t":"hosted-session","signedIn":true}"#);
    let crate::alerts::Live::Mailbox(_, session) = shell.live_mailbox() else { panic!("expected a replacement sign-in"); };
    let document = alerts.document();

    let mut submissions = 0;
    for refused in [
        None,
        Some(serde_json::json!({"document": document})),
        Some(serde_json::json!({"session": session})),
        Some(serde_json::json!({"document": retired_document, "session": session})),
        Some(serde_json::json!({"document": document, "session": retired})),
    ] {
        let result = submit_mail_notice(&shell, &alerts, refused.as_ref(), |_, _| submissions += 1);
        assert!(matches!(result, Err(crate::alerts::Refused::Superseded)));
    }
    assert_eq!(submissions, 0);
    let current = serde_json::json!({"document": document, "session": session});
    submit_mail_notice(&shell, &alerts, Some(&current), |_, current_document| {
        assert_eq!(current_document, document);
        assert!(shell.engine.try_lock().is_err());
        assert!(engine.inner.shared.try_lock().is_err());
        submissions += 1;
    }).expect("current submission");
    assert_eq!(submissions, 1);
}

#[test]
fn calendar_alerts_follow_the_serving_engines_hosted_sign_in() {
    use crate::alerts::Live;
    let root = signed_in_root("calendar-session", "https://cloud.test");
    let shell = Shell::rooted_for_tests(&root);
    let engine = shell.engine();
    let frame = |bytes: &[u8]| { accept_header(bytes, &engine.inner).expect("engine frame"); };
    frame(br#"{"v":1,"t":"ready","baseUrl":"http://sidecar","accountId":"account","userId":"user","mailboxId":"mb-1","sessionToken":"test"}"#);
    assert_eq!(shell.live_mailbox(), Live::Unknown);
    frame(br#"{"v":1,"t":"hosted-session","signedIn":true}"#);
    let first = shell.live_mailbox();
    let Live::Mailbox(_, first_session) = first else { panic!("expected the first sign-in"); };
    assert!(shell.calendar_engine(first_session).is_some_and(|serving| Arc::ptr_eq(&serving, &engine)));
    let reader = format!("secondary-reader-{first_session}-1");
    assert_eq!(shell.with_attachment_window(&reader, |current, generation| {
        assert!(Arc::ptr_eq(current, &engine));
        generation
    }), Some(first_session));
    shell.with_live_mailbox(|current| {
        assert_eq!(current, first);
        assert!(shell.engine.try_lock().is_err(), "the serving engine could be replaced during handoff");
        assert!(engine.inner.shared.try_lock().is_err(), "the hosted session could be revoked during handoff");
    });
    let alerts = crate::alerts::Alerts::default();
    let set = serde_json::json!({"scope":"mb-1","alerts":[{"id":"sample.600000.0","eventId":"sample",
        "startMs":600000,"atMs":600000,"leadMin":0,"allDay":false,"label":{"as":"title","text":"Earlier event"},"acts":[]}]});
    alerts.receive(&set, || shell.live_mailbox(), 600000).expect("first session");

    assert_ne!(first, Live::Unknown);
    assert_ne!(first, Live::Nobody);
    frame(br#"{"v":1,"t":"hosted-session","signedIn":false}"#);
    assert_eq!(shell.live_mailbox(), Live::Nobody);
    frame(br#"{"v":1,"t":"hosted-session","signedIn":true}"#);
    assert_ne!(shell.live_mailbox(), first, "the new sign-in must not inherit an earlier schedule");
    assert!(shell.calendar_engine(first_session).is_none(), "a retired calendar request must never reach the new session");
    assert!(shell.with_attachment_window(&reader, |_, _| ()).is_none());
    let mut shown = 0;
    alerts.dispatch(|| shell.live_mailbox(), || 600000, || true, |_, _, _| shown += 1);
    assert_eq!(shown, 0);
    alerts.receive(&set, || shell.live_mailbox(), 600000).expect("current session");
    alerts.dispatch(|| shell.live_mailbox(), || 600000, || true, |_, _, _| shown += 1);
    assert_eq!(shown, 1);
    engine.inner.set_state(EngineState::Stopped);
    assert_eq!(shell.live_mailbox(), Live::Unknown);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn calendar_alerts_stop_when_the_serving_run_is_asked_to_leave() {
    let root = local_door_root("calendar-quit");
    let shell = Shell::rooted_for_tests(&root);
    let engine = shell.engine();
    engine.inner.set_state(EngineState::Serving { mailbox_id: "mb-1".into() });
    assert_ne!(shell.live_mailbox(), crate::alerts::Live::Unknown);
    engine.stop(Leaving::Quit);
    assert_eq!(shell.live_mailbox(), crate::alerts::Live::Unknown);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn calendar_alerts_submit_to_the_platform_before_releasing_the_schedule() {
    let source = include_str!("engine.rs");
    let function = source.split("fn show_alert<").nth(1).unwrap().split("fn ring_alerts<").next().unwrap();
    assert!(function.contains("notify_rust::Notification"), "the plugin detaches another task before submitting to the OS");
    assert!(function.contains("platform::current_exe()"), "Windows must use the installed executable identity");
    assert!(!function.contains("{err}"), "a platform's error can repeat the event title");
    assert!(!function.contains("spawn("));
}

/// A GRANT THE MANIFEST CANNOT RESOLVE LOSES THAT PERMISSION AND NOTHING ELSE — named to the
/// caller, never handed to tauri, never a panic.
///
/// This is the contract `manage` relies on to stay alive: hand tauri an unresolvable permission
/// and tauri aborts the process before any `Err` arm runs, so this filter is the whole
/// difference between "one feature is dead and the log says why" and the app dying before the
/// window exists — with the updater never reached, which is what turns one bad build into a
/// fleet that cannot be fixed by shipping again. Make [`resolvable_grant`] pass unknown
/// permissions through — the 0.9.7 behaviour — and this goes red.
#[test]
fn an_undeclared_permission_is_dropped_and_named_not_fatal() {
    let capability = r#"{
      "identifier": "local-engine",
      "windows": ["main"],
      "permissions": ["allow-engine-status", "allow-no-such-command", "deny-also-missing", "core:event:allow-listen"]
    }"#;
    let (grant, missing) =
        resolvable_grant(capability, "engine_status,engine_request").expect("did not parse");
    assert_eq!(missing, ["allow-no-such-command", "deny-also-missing"]);
    let grant: serde_json::Value =
        serde_json::from_str(&grant).expect("the filtered grant is not JSON");
    assert_eq!(
        grant["permissions"],
        serde_json::json!(["allow-engine-status", "core:event:allow-listen"]),
        "the declared and the namespaced permissions survive; only the unresolvable go",
    );
    // The rest of the capability is untouched — same identifier, same window.
    assert_eq!(grant["identifier"], "local-engine");
    assert_eq!(grant["windows"], serde_json::json!(["main"]));

    // The hyphen/underscore seam works the way tauri-build made it: command `save_attachment`
    // generates permission `allow-save-attachment`, so that permission must resolve.
    let (_, missing) = resolvable_grant(
        r#"{"identifier":"x","windows":["main"],"permissions":["allow-save-attachment"]}"#,
        "save_attachment",
    )
    .expect("did not parse");
    assert!(missing.is_empty(), "allow-save-attachment must resolve to command save_attachment");
}

/// EVERY `ohmail://` LINK ON THE MACHINE ARRIVES HERE, so this is a grammar and not an extraction.
///
/// Registering a scheme means a mail body, a chat message or a web page can all send this process a
/// link. The parser answers exactly one shape and refuses everything else — in particular it does
/// not go looking for a `code=` inside a link whose action it does not recognise, and it does not
/// choose between two of them.
#[test]
fn only_one_shape_of_link_carries_a_handoff_code() {
    // The shape the page composes, and the trailing-slash variant the platform may hand over.
    assert_eq!(code_from_link("ohmail://link?code=abc123").as_deref(), Some("abc123"));
    assert_eq!(code_from_link("ohmail://link/?code=abc123").as_deref(), Some("abc123"));
    // Percent-encoding is decoded, because `encodeURIComponent` composed it.
    assert_eq!(code_from_link("ohmail://link?code=a%2Fb").as_deref(), Some("a/b"));
    // `+` is NOT a space here: that is HTML form encoding, and reading it as one would corrupt a
    // code that legitimately contained it.
    assert_eq!(code_from_link("ohmail://link?code=a+b").as_deref(), Some("a+b"));

    for refused in [
        "",
        "ohmail://link",                       // no query at all
        "ohmail://link?",                      // …nor an empty one
        "ohmail://link?code=",                 // an empty code is not a code
        "ohmail://open?code=abc",              // a different action
        "ohmail://link/deeper?code=abc",       // …and a deeper path is a different action too
        "ohmail://?code=abc",                  // no action
        "ohmail://link?token=abc",             // the wrong key
        "ohmail://link?code=abc&next=x",       // an extra key beside it
        "ohmail://link?next=x&code=abc",       // …in either order
        "ohmail://link?code=a&code=b",         // two answers is no answer
        "ohmail://link?code=abc#frag",         // a fragment
        "ohmail://link?codee=abc",             // a key that merely starts the same
        "https://ohmail.app/link?code=abc",    // not this scheme
        "OHMAIL://link?code=abc",              // the scheme is matched exactly, not case-folded
        "ohmail://link?code=%zz",              // broken percent-encoding
        "ohmail://link?code=a%00b",            // a control character in the value
        "ohmail://link?code=a b",              // …or whitespace
        "ohmail://link?codeabc",               // a query with no `=` at all
    ] {
        assert!(code_from_link(refused).is_none(), "code_from_link accepted {refused:?}");
    }

    // Bounded for the reason the hosted claim bounds it: a real code is nowhere near this, and an
    // unbounded value from a scheme handler is free work for whoever wants to send a megabyte.
    let long = "x".repeat(513);
    assert!(code_from_link(&format!("ohmail://link?code={long}")).is_none());
    let at_bound = "x".repeat(512);
    assert_eq!(
        code_from_link(&format!("ohmail://link?code={at_bound}")).as_deref(),
        Some(at_bound.as_str()),
    );
}

/// A MAILTO IS HELD, NOT PARSED — the shell's gate is scheme, bound and control characters only.
///
/// The grammar of a mailto (headers, recipients, encodings) lives in the window's parser,
/// `src/mailto.ts`, where it is tested field by field. What this process decides is only whether
/// the string is worth HOLDING at all — and the cases below are that boundary, both directions.
#[test]
fn a_mailto_is_held_by_scheme_and_bound_never_interpreted() {
    // The shapes real launchers hand over, scheme case included — launchers do not normalise.
    for accepted in [
        "mailto:someone@example.test",
        "MAILTO:someone@example.test",
        "mailto:a@x.example?subject=hi&body=one%0D%0Atwo",
        "mailto:", // a bare click still means "compose"
    ] {
        assert_eq!(mailto_link(accepted).as_deref(), Some(accepted), "refused {accepted:?}");
    }
    for refused in [
        "",
        "ohmail://link?code=abc",         // the other scheme this process answers
        "https://example.test/mailto:x",  // a scheme hidden mid-string
        "mailt:someone@example.test",     // not the scheme
        "mailto\u{0}:x@example.test",     // a control character anywhere refuses the whole link
        "mailto:a@x.example?body=a\rb",   // a raw CR is nobody's mail link (encoded %0D is fine)
    ] {
        assert!(mailto_link(refused).is_none(), "held {refused:?}");
    }
    // Bounded: what may cross the bridge at all. The window's parser has its own per-field caps.
    let long = format!("mailto:a@x.example?body={}", "x".repeat(MAILTO_MAX));
    assert!(mailto_link(&long).is_none());
}

/// THE SLOT DELIVERS A LINK EXACTLY ONCE, AND THE NEWEST LINK WINS.
///
/// Take-semantics is what makes the cold start safe (the window claims after mount, whenever
/// that is) without making a warm double-delivery possible: a second claim answers nothing.
/// One slot rather than a queue, because two mailto clicks are two compose forms this window
/// cannot show at once — the person's intent is the link they clicked last.
#[test]
fn the_mailto_slot_is_take_once_and_newest_wins() {
    let pending = MailtoPending(std::sync::Mutex::new(None));
    assert_eq!(pending.0.lock().unwrap().take(), None, "an empty slot answers nothing");
    *pending.0.lock().unwrap() = Some("mailto:first@example.test".into());
    *pending.0.lock().unwrap() = Some("mailto:second@example.test".into());
    assert_eq!(
        pending.0.lock().unwrap().take().as_deref(),
        Some("mailto:second@example.test"),
        "the newest link is the one delivered",
    );
    assert_eq!(pending.0.lock().unwrap().take(), None, "a claimed link is never answered twice");
}

// ═══ AN ATTACHMENT BECOMES A FILE THIS COMPUTER CAN OPEN ═════════════════════════════════════
//
// The window sends an id and a DISPLAY NAME out of a message somebody else wrote. Everything about
// where the bytes land is decided in `engine.rs`, and these are the cases that hold that down.

/// A DISPLAY NAME FROM A STRANGER CANNOT NAME A FILE OUTSIDE THE DIRECTORY WE CHOSE.
///
/// This is the whole security argument for the command, so the traversals are asserted as a
/// PROPERTY of the result rather than as a table of rewrites: whatever comes out carries no
/// separator and is not a directory, and is therefore a name that can only be joined to the
/// directory the shell composed. The rows after it are the second half of the job —
/// that an ordinary name survives unchanged, since the name is what the viewer shows and what the
/// reader recognises, and a sanitiser that mangled ordinary names would trade one defect for a
/// quieter one.
///
/// Mutations watched red:
///  · take the whole string instead of the last path segment  → the traversal rows go red;
///  · drop `\` from the separator split                       → the Windows-path rows go red;
///  · stop mapping `:`                                        → the NTFS-stream row goes red;
///  · stop trimming trailing dots                             → the `report.pdf .` row goes red;
///  · drop the reserved-name prefix                           → the `NUL.pdf` rows go red;
///  · truncate without keeping the extension                  → the long-name rows go red.
#[test]
fn a_display_name_from_a_message_can_only_name_a_file_in_our_own_directory() {
    for hostile in [
        "../../.ssh/authorized_keys",
        "../../../etc/passwd",
        "/etc/passwd",
        "/",
        "..",
        ".",
        "....//....//etc/passwd",
        r"..\..\Windows\System32\drivers\etc\hosts",
        r"C:\Windows\System32\calc.exe",
        r"\\server\share\payload.dll",
        // A separator that survived at all would be the whole bug, on whichever platform reads it.
        "a/b",
        r"a\b",
    ] {
        let out = attachment_file_name(hostile);
        assert!(
            !out.contains('/') && !out.contains('\\'),
            "attachment_file_name({hostile:?}) kept a separator: {out:?}",
        );
        assert!(out != "." && out != "..", "attachment_file_name({hostile:?}) named a directory");
        assert!(!out.is_empty(), "attachment_file_name({hostile:?}) named nothing");
    }

    // The answers are the ones a person would expect, not merely safe ones.
    assert_eq!(attachment_file_name("../../.ssh/authorized_keys"), "authorized_keys");
    assert_eq!(attachment_file_name(r"C:\Windows\System32\calc.exe"), "calc.exe");
    assert_eq!(attachment_file_name("/etc/passwd"), "passwd");
    // Nothing usable left: a NAME rather than a refusal, because refusing would hand a sender a
    // way to make somebody's attachment permanently unopenable.
    assert_eq!(attachment_file_name(".."), ATTACHMENT_FALLBACK_NAME);
    assert_eq!(attachment_file_name(""), ATTACHMENT_FALLBACK_NAME);
    assert_eq!(attachment_file_name("   "), ATTACHMENT_FALLBACK_NAME);
    assert_eq!(attachment_file_name("/"), ATTACHMENT_FALLBACK_NAME);

    // ── an ordinary name is carried through EXACTLY ─────────────────────────────────────────
    for ordinary in [
        "Quarterly report.pdf",
        "Rechnung Nr. 2026-08.pdf",
        "photo (1).jpeg",
        "notes_v2-final.txt",
        "Präsentation.pptx",
        "議事録.pdf",
        "a.b.c.tar.gz",
    ] {
        assert_eq!(attachment_file_name(ordinary), ordinary, "an ordinary name was rewritten");
    }

    // ── the characters that mean something structural to a filesystem ────────────────────────
    // `:` is an alternate-data-stream separator on NTFS: `report.pdf:evil.exe` writes a stream
    // nothing lists and the opener would never find.
    assert_eq!(attachment_file_name("report.pdf:evil.exe"), "report.pdf_evil.exe");
    assert_eq!(attachment_file_name("a<b>c|d?e*f\"g.txt"), "a_b_c_d_e_f_g.txt");
    // A newline in a name is a name that misreports itself everywhere it is printed.
    assert_eq!(attachment_file_name("report\n.pdf"), "report_.pdf");
    assert_eq!(attachment_file_name("report\u{0}.pdf"), "report_.pdf");

    // ── Windows strips these on create, so a name keeping them is one we could not find again ─
    assert_eq!(attachment_file_name("report.pdf ."), "report.pdf");
    assert_eq!(attachment_file_name("report.pdf..."), "report.pdf");
    assert_eq!(attachment_file_name("  report.pdf  "), "report.pdf");

    // ── the device names, reserved with ANY extension and in any case ────────────────────────
    for reserved in ["NUL.pdf", "con", "CoN.txt", "aux.jpeg", "COM1.dat", "lpt9"] {
        let out = attachment_file_name(reserved);
        assert!(
            out.starts_with('_'),
            "attachment_file_name({reserved:?}) left a reserved device name: {out:?}",
        );
        // Prefixed rather than replaced — the reader still recognises the file they were sent.
        assert!(out.to_lowercase().contains(&reserved.to_lowercase()));
    }

    // ── the length cap KEEPS THE EXTENSION, which is the whole of how a program is chosen ────
    let long = format!("{}.pdf", "n".repeat(400));
    let capped = attachment_file_name(&long);
    assert!(capped.len() <= ATTACHMENT_NAME_MAX, "a {}-byte name survived", capped.len());
    assert!(capped.ends_with(".pdf"), "the truncation took the extension: {capped:?}");

    // A multi-byte name must not be sliced through the middle of a character — that is a PANIC
    // rather than a wrong name, and it would take the whole command down with it.
    let wide = format!("{}.pdf", "é".repeat(200));
    let capped_wide = attachment_file_name(&wide);
    assert!(capped_wide.len() <= ATTACHMENT_NAME_MAX);
    assert!(capped_wide.ends_with(".pdf"));

    // A long run with no extension worth protecting keeps its stem instead.
    let no_ext = "z".repeat(400);
    let capped_plain = attachment_file_name(&no_ext);
    assert!(capped_plain.len() <= ATTACHMENT_NAME_MAX);
    assert!(capped_plain.starts_with('z'));
}

/// THE STAGING FOLDER IS THE APP'S OWN AND PRIVATE: `<app_data>/opened`, mode 0700.
///
/// Mutation watched red: drop `tighten` on the root → the directory row goes red.
#[test]
fn the_staging_folder_is_the_apps_own_and_private() {
    let fixture = Fixture::new("staging-root");
    let root = attachment_root(Some(&fixture.dir)).expect("root");
    assert_eq!(root, fixture.dir.join("opened"), "the directory escaped the app's own");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = fs::metadata(root.as_path()).expect("stat").permissions().mode();
        assert_eq!(dir_mode & 0o777, 0o700, "the directory is not private: {dir_mode:o}");
    }
}

/// THE OPEN IS GONE: no command writes bytes the window chose and hands them to the opener.
///
/// `open_attachment` took bytes and a name from the window and launched the file (rundll32 on
/// Windows runs an `.exe`), with no caller left. It must be neither declared,
/// registered nor granted.
#[test]
fn no_command_writes_window_bytes_and_launches_them() {
    assert!(!DECLARED_WINDOW_COMMANDS.split(',').any(|c| c == "open_attachment"), "open_attachment is declared");
    assert!(!LOCAL_ENGINE_CAPABILITY.contains("allow-open-attachment"), "open_attachment is granted");
    let src = include_str!("engine.rs");
    assert!(!src.contains("fn open_attachment("), "open_attachment is defined again");
    assert!(!src.contains("fn spawn_file_opener("), "a file opener is back");
}

/// A DOWNLOAD LANDS IN THE PERSON'S DOWNLOADS FOLDER — AND NOWHERE ELSE ON THE DISK.
///
/// `save_attachment` writes into a
/// directory the PERSON owns and shares with everything else they have downloaded, so the same
/// question is asked one ring further out: the path actually about to be written must sit DIRECTLY
/// in that folder. The names below are the ones `attachment_file_name` would already have
/// flattened — they are driven at `save_into_downloads` unsanitised ON PURPOSE, because the point
/// of the second ring is that it holds when the first one is changed.
///
/// Mutations watched red:
///  · drop the `path.parent() != Some(root)` half  → the `a/b` and `../` rows go red;
///  · drop the `file_name()` half                  → the `..` and `.` rows go red;
///  · take `create_new(false)`                     → the numbering test below goes red.
#[test]
fn a_saved_attachment_lands_in_downloads_and_never_outside_it() {
    let fixture = Fixture::new("save-attachment");
    let downloads = fixture.dir.join("Downloads");
    let root = downloads_root(Some(&downloads)).expect("root");
    assert!(root.exists(), "the Downloads folder was not made");

    let saved = save_into_downloads(&root, "Quarterly report.pdf", b"bytes").expect("save");
    assert_eq!(saved.parent(), Some(root.as_path()), "the file landed outside Downloads");
    assert_eq!(saved.file_name().and_then(|n| n.to_str()), Some("Quarterly report.pdf"));
    assert_eq!(fs::read(&saved).expect("read"), b"bytes");

    // No backslash row: `\` is an ORDINARY character in a unix file name, so `..\x.pdf` is a
    // legal single name here and refusing it would be asserting Windows' rules on Linux. The
    // backslash is `attachment_file_name`'s job — it maps every one of them to `_` before this
    // function is ever reached, on every platform, and `engine_tests.rs` asserts that above.
    for escape in ["../escaped.pdf", "a/b.pdf", "..", ".", "sub/dir/x.pdf"] {
        let out = save_into_downloads(&root, escape, b"x");
        assert!(out.is_err(), "save_into_downloads({escape:?}) wrote {out:?}");
    }
    // Nothing escaped: the folder holds exactly the one file the ordinary row wrote.
    let listed: Vec<_> = fs::read_dir(&root).expect("list").flatten().collect();
    assert_eq!(listed.len(), 1, "a refused name still put something in Downloads");

    // A platform that names no Downloads folder is a refusal by name, never a path invented here.
    assert!(downloads_root(None).is_err(), "a missing Downloads folder was invented");
}

/// A PROFILE THAT NAMES NO DOWNLOADS FOLDER SAVES INTO `~/Downloads`, made if absent; the
/// platform's own folder still wins, and a sandbox or a missing home still refuses by name.
#[test]
fn a_profile_naming_no_downloads_folder_saves_into_home_downloads() {
    let fixture = Fixture::new("downloads-fallback");
    let home = fixture.dir.join("home");
    fs::create_dir_all(&home).expect("home");
    let xdg = fixture.dir.join("Named");

    assert_eq!(downloads_dir(None, Some(home.clone()), false), Some(home.join("Downloads")));
    assert_eq!(downloads_dir(Some(xdg.clone()), Some(home.clone()), false), Some(xdg.clone()));
    assert_eq!(downloads_dir(Some(xdg.clone()), Some(home.clone()), true), Some(xdg));
    assert_eq!(downloads_dir(None, Some(home.clone()), true), None, "a sandbox's throwaway home was used");
    assert_eq!(downloads_dir(None, None, false), None);
    assert_eq!(
        downloads_root(downloads_dir(None, None, true).as_deref()),
        Err("ohmail: this computer named no Downloads folder".to_string())
    );

    // The save itself: no platform answer, `~/Downloads` does not exist yet.
    let home_for_save = home.clone();
    let paths = ShellPaths {
        app_data: None,
        resources: None,
        downloads: Some(Arc::new(move || downloads_dir(None, Some(home_for_save.clone()), false))),
    };
    let dir = downloads_now(&paths).expect("fallback folder");
    assert_eq!(dir, home.join("Downloads"));
    let saved = save_into_downloads(&dir, "Invoice.pdf", b"pdf").expect("save");
    assert_eq!(fs::read(home.join("Downloads").join("Invoice.pdf")).expect("landed"), b"pdf");
    assert_eq!(saved.parent(), Some(home.join("Downloads").as_path()));

    // No resolver at all is the refusal by name.
    let none = ShellPaths { app_data: None, resources: None, downloads: None };
    assert_eq!(downloads_now(&none), Err("ohmail: this computer named no Downloads folder".to_string()));
}

/// THE FOLDER IS ASKED AT EACH SAVE: a person who sets their Downloads folder while ohmail is open
/// gets the next file there, without a restart.
#[test]
fn the_downloads_folder_is_asked_at_each_save() {
    let fixture = Fixture::new("downloads-per-save");
    let first = fixture.dir.join("first");
    let second = fixture.dir.join("second");
    let asked = Arc::new(AtomicU32::new(0));
    let (a, b, n) = (first.clone(), second.clone(), asked.clone());
    let paths = ShellPaths {
        app_data: None,
        resources: None,
        downloads: Some(Arc::new(move || Some(if n.fetch_add(1, Ordering::SeqCst) == 0 { a.clone() } else { b.clone() }))),
    };
    let one = save_into_downloads(&downloads_now(&paths).expect("first"), "a.txt", b"1").expect("save 1");
    let two = save_into_downloads(&downloads_now(&paths).expect("second"), "a.txt", b"2").expect("save 2");
    assert_eq!(one, first.join("a.txt"));
    assert_eq!(two, second.join("a.txt"));
    assert_eq!(asked.load(Ordering::SeqCst), 2);
}

/// TWO ATTACHMENTS WITH ONE NAME BECOME TWO FILES, NUMBERED THE WAY A BROWSER NUMBERS THEM.
///
/// A unique DIRECTORY per file is unavailable here, because this
/// directory belongs to the person and is shared with everything else they have saved. So the name
/// is numbered, on the stem and never on the tail: the extension is the whole of how the platform
/// picks the program, and `Invoice.pdf (2)` opens in nothing.
///
/// Overwriting is not on the table at any count. The file already there may be the reader's own
/// work, and this command is a press in a mail client.
#[test]
fn two_downloads_with_one_name_are_numbered_and_never_overwritten() {
    let fixture = Fixture::new("save-collision");
    let root = downloads_root(Some(&fixture.dir.join("Downloads"))).expect("root");

    let first = save_into_downloads(&root, "Invoice.pdf", b"first").expect("first");
    let second = save_into_downloads(&root, "Invoice.pdf", b"second").expect("second");
    let third = save_into_downloads(&root, "Invoice.pdf", b"third").expect("third");

    assert_eq!(first.file_name().and_then(|n| n.to_str()), Some("Invoice.pdf"));
    assert_eq!(second.file_name().and_then(|n| n.to_str()), Some("Invoice (2).pdf"));
    assert_eq!(third.file_name().and_then(|n| n.to_str()), Some("Invoice (3).pdf"));

    // The bytes of the first press are still the bytes of the first press.
    assert_eq!(fs::read(&first).expect("read first"), b"first");
    assert_eq!(fs::read(&second).expect("read second"), b"second");
    assert_eq!(fs::read(&third).expect("read third"), b"third");

    // ── the numbering keeps what opens the file ──────────────────────────────────────────────
    assert_eq!(numbered_attachment_name("Invoice.pdf", 2), "Invoice (2).pdf");
    assert_eq!(numbered_attachment_name("a.b.c.tar.gz", 2), "a.b.c.tar (2).gz");
    // No extension worth protecting: the number still goes on the end, and nothing is invented.
    assert_eq!(numbered_attachment_name("notes", 7), "notes (7)");
    // A leading dot is a STEM, not an extension — `.gitignore (2)` and never ` (2).gitignore`.
    assert_eq!(numbered_attachment_name(".gitignore", 2), ".gitignore (2)");
    // A name already at the cap keeps its extension and comes back under the cap WITH the suffix.
    let long = attachment_file_name(&format!("{}.pdf", "n".repeat(400)));
    let numbered = numbered_attachment_name(&long, 12);
    assert!(numbered.len() <= ATTACHMENT_NAME_MAX, "a {}-byte name survived", numbered.len());
    assert!(numbered.ends_with(" (12).pdf"), "the numbering lost the extension: {numbered:?}");
    // A multi-byte stem must not be sliced through the middle of a character.
    let wide = attachment_file_name(&format!("{}.pdf", "é".repeat(200)));
    let numbered_wide = numbered_attachment_name(&wide, 3);
    assert!(numbered_wide.len() <= ATTACHMENT_NAME_MAX);
    assert!(numbered_wide.ends_with(" (3).pdf"));
}

/// THE SWEEP READS ITS WINDOW, IN BOTH DIRECTIONS.
///
/// The direction that matters is the second one: deleting a file out from under a viewer somebody
/// is reading is worse than leaving one behind, which is why the sweep runs on the way IN and why
/// the window is a day rather than a session.
///
/// Mutation watched red: invert the comparison (`age > keep` → `age < keep`) and both rows go red,
/// which is the point of asserting the pair rather than either alone.
#[test]
fn the_sweep_reads_its_window_in_both_directions() {
    let fixture = Fixture::new("sweep-attachment");
    let root = attachment_root(Some(&fixture.dir)).expect("root");
    let written = root.join("0123456789abcdef0123456789abcdef.part");
    fs::write(&written, b"today").expect("write");

    // The real window: a file written a moment ago is being read right now.
    sweep_attachments(&root, ATTACHMENT_KEEP);
    assert!(written.exists(), "the sweep deleted a file somebody may still be reading");

    // A window of nothing: everything is old, so everything goes. This is the arm that proves the
    // sweep removes anything at all rather than being a no-op the row above cannot tell apart.
    sweep_attachments(&root, Duration::ZERO);
    assert!(!written.exists(), "the sweep left a file older than its whole window");
    assert!(root.exists(), "the sweep took the directory it sweeps");
}

/// THE CEILING IS THE SHELL'S OWN, and not a number it inherits by agreement with the window.
///
/// 40 MiB is `ATTACHMENT_MAX_FETCH_BYTES` in `packages/services` — the point at which the mail
/// service refuses to fetch a single part at all, and the largest file this app sends. Written down
/// twice on purpose: the process that does the WRITING carries its own bound rather than trusting
/// the caller to have one. `attachment-open-ceiling.test.ts` reads this file to hold the two equal.
#[test]
fn the_write_ceiling_is_the_services_single_fetch_ceiling() {
    assert_eq!(ATTACHMENT_MAX_BYTES, 40 * 1024 * 1024);
}

/// A STREAMED SAVE IS COPIED IN, NUMBERED LIKE ANY OTHER, AND A FAILED COPY IS A REFUSAL.
#[test]
fn a_streamed_save_copies_the_staged_file_and_a_failed_fill_is_refused() {
    let fixture = Fixture::new("save-streamed");
    let staged = fixture.dir.join("staged.part");
    let bytes: Vec<u8> = (0..300_000u32).map(|i| (i * 31) as u8).collect();
    fs::write(&staged, &bytes).expect("stage");
    let root = downloads_root(Some(&fixture.dir.join("Downloads"))).expect("root");
    let mut copy = |file: &mut std::fs::File| std::io::copy(&mut std::fs::File::open(&staged)?, file).map(|_| ());
    let first = save_into_downloads_with(&root, "clip.mp4", &mut copy).expect("first");
    let second = save_into_downloads_with(&root, "clip.mp4", &mut copy).expect("second");
    assert_eq!(fs::read(&first).expect("read"), bytes);
    assert_eq!(second.file_name().and_then(|n| n.to_str()), Some("clip (2).mp4"));
    let failed = save_into_downloads_with(&root, "broken.bin", &mut |_file: &mut std::fs::File| {
        Err(std::io::Error::other("the disk is full"))
    });
    assert!(failed.is_err(), "a fill that failed was reported as saved");
    assert!(!root.join("broken.bin").exists(), "a failed fill left a partial file in Downloads");
}

/// A STAGING NAME IS THE ONE SHAPE THE ENGINE WILL CREATE: `<32 hex>.part`, directly under the root.
#[test]
fn a_staging_path_is_fresh_and_of_the_engines_shape() {
    let root = Path::new("/data/opened");
    let a = staging_path(root).expect("a");
    let b = staging_path(root).expect("b");
    assert_ne!(a, b);
    assert_eq!(a.parent(), Some(root));
    let name = a.file_name().and_then(|n| n.to_str()).expect("name");
    assert!(name.len() == 37 && name.ends_with(".part") && name[..32].chars().all(|c| c.is_ascii_hexdigit()), "{name}");
}

/// THE ID IS A UUID OR NOTHING: it is composed into the engine's URL, so no path text may ride it.
#[test]
fn only_a_uuid_names_an_attachment_to_save() {
    assert!(is_attachment_id("0b5e8d3c-1f2a-4c3b-9d8e-7f6a5b4c3d2e"));
    for bad in ["", "../../etc/passwd", "0b5e8d3c-1f2a-4c3b-9d8e-7f6a5b4c3d2", "0b5e8d3c/1f2a-4c3b-9d8e-7f6a5b4c3d2e", "0b5e8d3c-1f2a-4c3b-9d8e-7f6a5b4c3d2e?x"] {
        assert!(!is_attachment_id(bad), "{bad:?} was taken for an attachment id");
    }
}

/// THE WINDOW CANNOT NAME A FILE FOR THE ENGINE TO WRITE: the save's target header is dropped from
/// every window request, in any case, and nothing else is.
#[test]
fn a_window_request_cannot_carry_the_save_target() {
    let kept = window_headers(vec![
        ("X-Ohmail-File-Target".to_string(), "/home/someone/.bashrc".to_string()),
        (ATTACHMENT_FILE_TARGET_HEADER.to_string(), "/tmp/opened/x.part".to_string()),
        ("content-type".to_string(), "application/json".to_string()),
    ]);
    assert_eq!(kept, vec![("content-type".to_string(), "application/json".to_string())]);
}

/// THE TARGET CROSSES THE HEADER IN ANY SCRIPT: a header value is Latin-1 on the engine's side, so
/// a profile folder named in Cyrillic would fail the save; base64 of the UTF-8 carries it whole.
#[test]
fn the_staging_path_crosses_the_header_as_ascii_and_comes_back_whole() {
    use base64::Engine as _;
    let path = "C:\\Users\\Дмитрий\\AppData\\Roaming\\io.ohmail.desktop\\opened\\0123456789abcdef0123456789abcdef.part";
    let value = file_target_value(path);
    assert!(value.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b)), "{value}");
    let back = base64::engine::general_purpose::STANDARD.decode(value).expect("base64");
    assert_eq!(String::from_utf8(back).expect("utf-8"), path);
}

/// THE COPY IS THE SIZE THE ENGINE SAID, OR IT IS NOT SAVED — and a refused copy leaves no file.
#[test]
fn a_staged_file_of_another_size_is_refused_and_leaves_nothing_in_downloads() {
    let fixture = Fixture::new("staged-size");
    let staged = fixture.dir.join("staged.part");
    fs::write(&staged, vec![7u8; 4096]).expect("stage");
    let root = downloads_root(Some(&fixture.dir.join("Downloads"))).expect("root");
    let ok = save_into_downloads_with(&root, "a.bin", &mut |file| copy_staged(&fs::File::open(&staged)?, 4096, file)).expect("same size");
    assert_eq!(fs::read(&ok).expect("read").len(), 4096);
    let short = save_into_downloads_with(&root, "b.bin", &mut |file| copy_staged(&fs::File::open(&staged)?, 4097, file));
    assert!(short.is_err(), "a file of another size was saved");
    assert!(!root.join("b.bin").exists(), "a refused copy left its file in Downloads");
}

/// THE ENGINE'S REFUSAL REACHES THE WINDOW AS ITS FACTS, so a too-large part becomes the tile's state.
#[test]
fn an_engine_refusal_keeps_its_status_code_and_retry() {
    let body = br#"{"error":{"code":"payload_too_large","message":"this attachment is 90 MiB","retryable":false}}"#;
    let v = engine_refusal(413, &[], body);
    assert_eq!(v["status"], 413);
    assert_eq!(v["code"], "payload_too_large");
    assert_eq!(v["retryable"], false);
    assert_eq!(engine_refusal(502, &[], b"not json")["code"], serde_json::Value::Null);
    let wait = [("Retry-After".to_string(), "90".to_string())];
    assert_eq!(engine_refusal(429, &wait, b"{}")["retryAfter"], "90", "the wait the server named was lost on the way");
}

/* ═══ THE OPENER: WHAT IT RUNS, IN WHOSE ENVIRONMENT, AND WHAT IT DOES WHEN IT CANNOT ═══════ */

/// THE PLATFORM'S OWN OPENER, ASSERTED ON THE PLATFORM THAT COMPILED IT.
///
/// The three arms are `#[cfg]`-gated, so only one exists per build and only one can be read here;
/// `desktop-open-external.test.ts` reads all three out of the source on every platform. This is
/// the half that no source scan can answer: that the arm which COMPILED resolves to the program
/// this machine actually has.
#[test]
fn the_opener_runs_this_platform_s_own_program() {
    let command = opener_command(std::ffi::OsStr::new("https://example.com/"))
        .expect("this machine has no opener at all");
    let program = PathBuf::from(command.get_program());
    #[cfg(target_os = "macos")]
    assert_eq!(program, PathBuf::from("/usr/bin/open"));
    #[cfg(target_os = "windows")]
    assert_eq!(program, PathBuf::from("rundll32.exe"));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        assert_eq!(
            program.file_name().and_then(|n| n.to_str()),
            Some("xdg-open"),
            "the Linux arm no longer runs xdg-open",
        );
        // ABSOLUTE, which is the whole of the repair: a bare name is resolved by whatever `PATH`
        // the child is handed, and the AppImage puts its own bin first on that.
        assert!(program.is_absolute(), "the Linux arm is a bare name again: {program:?}");
    }
}

/// A MACHINE WITH NO `xdg-open` IS NAMED, NOT AN ENOENT WEARING "would not open a browser".
///
/// Both arms, because a search that finds nothing everywhere would pass the absent case while
/// being useless: the first drives a directory holding the tool, the second the same directory
/// empty. Delete the `locations` arm of [`find_opener`] and the first goes red; make it answer
/// `Some` unconditionally and the second does.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[test]
fn a_missing_xdg_open_is_a_sentence_and_a_present_one_is_found() {
    let dir = std::env::temp_dir()
        .join(format!("ohmail-opener-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&dir).expect("temp dir");
    let tool = dir.join("xdg-open");
    fs::write(&tool, "#!/bin/sh\nexit 0\n").expect("could not write the stand-in tool");

    let on_path = std::ffi::OsString::from(dir.as_os_str());
    assert_eq!(
        find_opener(&[], Some(&on_path), None),
        Some(tool.clone()),
        "a tool on PATH was not found",
    );
    assert_eq!(
        find_opener(&[tool.to_str().unwrap()], None, None),
        Some(tool.clone()),
        "a tool at a known location was not found, and no PATH was needed to find it",
    );

    // The AppDir's own bin is skipped: the copy a bundle ships is not the machine's answer.
    assert_eq!(
        find_opener(&[], Some(&on_path), Some(dir.as_path())),
        None,
        "a tool inside the AppDir was taken for the machine's own",
    );

    fs::remove_file(&tool).expect("could not take the stand-in tool away");
    assert_eq!(find_opener(&[], Some(&on_path), None), None, "a tool that is gone was found");
    assert!(NO_OPENER.contains("xdg-utils"), "the sentence does not name the remedy");
}

/// THE BROWSER DOES NOT INHERIT THIS BUNDLE'S LIBRARY PATH OR ITS `PATH`.
///
/// Measured on a released AppImage: the launcher exports nine variables and puts the AppDir first
/// on `PATH`, so `xdg-open` would ask the `xdg-mime` we ship which handler to use and the browser
/// would load our glib. Delete a key from `BUNDLE_ENV` and the first assertion names it.
#[test]
fn the_opener_does_not_hand_the_browser_this_bundle() {
    let command = opener_command(std::ffi::OsStr::new("https://example.com/"))
        .expect("this machine has no opener at all");
    let removed: Vec<String> = command
        .get_envs()
        .filter(|(_, value)| value.is_none())
        .map(|(key, _)| key.to_string_lossy().into_owned())
        .collect();
    for key in BUNDLE_ENV {
        assert!(removed.iter().any(|r| r == key), "the opener passes {key} to the browser");
    }
    assert!(
        BUNDLE_ENV.contains(&"LD_LIBRARY_PATH") && BUNDLE_ENV.contains(&"GIO_EXTRA_MODULES"),
        "the two the AppImage launcher sets by name are no longer in the list",
    );
}

/// THE HOST HALF OF A LIST SURVIVES; THE BUNDLE'S HALF GOES; NOTHING LEFT MEANS NO VARIABLE.
///
/// An empty `PATH` is not the platform default — it is no directories at all, which is how an
/// escape silently fails to escape, so [`host_half`] answers `None` and the caller removes the
/// variable instead of setting it empty.
#[test]
fn a_list_variable_keeps_only_the_machine_s_own_entries() {
    let appdir = PathBuf::from("/tmp/ohmail-appdir");
    let mixed = std::env::join_paths([
        appdir.join("usr/bin"),
        PathBuf::from("/usr/bin"),
        appdir.join("bin"),
        PathBuf::from("/bin"),
    ])
    .expect("could not build the list");
    let kept = host_half(&mixed, &appdir).expect("the host half was thrown away");
    let kept: Vec<PathBuf> = std::env::split_paths(&kept).collect();
    assert_eq!(kept, [PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);

    let only_bundle =
        std::env::join_paths([appdir.join("usr/bin"), appdir.join("bin")]).expect("could not build");
    assert_eq!(
        host_half(&only_bundle, &appdir),
        None,
        "a list with nothing but the bundle in it became an empty list rather than no list",
    );
    assert_eq!(BUNDLE_PATH_LISTS, &["PATH", "XDG_DATA_DIRS"]);
}

/// AN OPENER THAT STARTS AND THEN REFUSES IS A REFUSAL, NOT A SUCCESS.
///
/// The defect this repairs, in one sentence: a successful `spawn` means a process started,
/// never that anything opened. Measured on a machine with `xdg-open` and no handler — the child
/// exits 3 with "no method available for opening" while the `Ok` is already back at the window,
/// so the link does nothing and nothing anywhere says so. Three arms, because two of them are
/// each other's control: a refusal must be seen, a success must not be invented, and an opener
/// that keeps running (it execs the browser itself) must not be read as either.
#[test]
fn an_opener_that_exits_non_zero_is_a_refusal_and_one_still_running_is_not() {
    let _live = live_process();
    let refused = "ohmail: this computer would not open a browser";

    let mut command = Command::new(node());
    command.args(["-e", "process.exit(3)"]);
    let err = run_opener(command, refused).expect_err("an opener that exited 3 was read as success");
    assert!(err.starts_with(refused), "the refusal does not say what failed: {err}");
    assert!(err.contains('3'), "the refusal does not carry the opener's own verdict: {err}");

    let mut command = Command::new(node());
    command.args(["-e", "process.exit(0)"]);
    run_opener(command, refused).expect("an opener that succeeded was read as a refusal");

    // Still running at the deadline: an opener that execs the browser and waits for it. Not a
    // refusal — and the wait is bounded, so the window is answered either way.
    let mut command = Command::new(node());
    command.args(["-e", "setTimeout(() => {}, 60_000)"]);
    let started = Instant::now();
    let child = run_opener(command, refused);
    assert!(child.is_ok(), "an opener still running was read as a refusal");
    assert!(
        started.elapsed() < OPENER_VERDICT * 3,
        "the window waited far past the deadline for an opener that never exits",
    );
}

/// THE OPENER IS REACHED WITH THE EXACT ADDRESS, AND WITHOUT THIS BUNDLE'S WIRING.
///
/// A stand-in opener that writes down what it was handed. This is the assertion a driven click in
/// CI would make — "the opener was invoked with this address" — taken where it can actually be
/// driven: the packaged app's first screen carries no link, so nothing at the launch check can
/// reach the opener at all (measured). Here the whole path runs: the `Command` the table builds,
/// the scrub, the spawn, and the verdict read off the child.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[test]
fn the_opener_is_handed_the_address_and_not_the_bundle() {
    let _live = live_process();
    let dir = std::env::temp_dir()
        .join(format!("ohmail-stub-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&dir).expect("temp dir");
    let seen = dir.join("seen.txt");
    let stub = dir.join("xdg-open");
    fs::write(
        &stub,
        format!(
            "#!/bin/sh\n{{ echo \"argv=$1\"; echo \"LD_LIBRARY_PATH=${{LD_LIBRARY_PATH-unset}}\"; \
             echo \"GIO_EXTRA_MODULES=${{GIO_EXTRA_MODULES-unset}}\"; \
             echo \"PATH=$PATH\"; }} > '{}'\n",
            seen.display()
        ),
    )
    .expect("write the stand-in opener");
    let mode = std::os::unix::fs::PermissionsExt::from_mode(0o755);
    fs::set_permissions(&stub, mode).expect("make the stand-in opener runnable");

    let address = "https://example.test/story?id=7&x=1";
    let mut command = Command::new(&stub);
    command.arg(address);
    // The AppImage's wiring, put on deliberately: without it the scrub would have nothing to take
    // off and this would pass for a Command that never scrubbed anything.
    command.env("LD_LIBRARY_PATH", "/appdir/usr/lib");
    command.env("GIO_EXTRA_MODULES", "/appdir/usr/lib/gio/modules");
    command.env("PATH", format!("/appdir/usr/bin:{}", dir.display()));
    let appimage = |key: &str| -> Option<OsString> {
        match key {
            "APPDIR" => Some(OsString::from("/appdir")),
            "PATH" => Some(OsString::from(format!("/appdir/usr/bin:{}", dir.display()))),
            "XDG_DATA_DIRS" => Some(OsString::from("/appdir/usr/share:/usr/share")),
            _ => None,
        }
    };
    scrub_from(&mut command, appimage);

    run_opener(command, "ohmail: this computer would not open a browser")
        .expect("the stand-in opener was read as a refusal");

    let seen = fs::read_to_string(&seen).expect("the opener was never reached");
    assert!(seen.contains(&format!("argv={address}")), "the opener got a different address: {seen}");
    assert!(seen.contains("LD_LIBRARY_PATH=unset"), "the browser was handed our library path");
    assert!(seen.contains("GIO_EXTRA_MODULES=unset"), "the browser was handed our gio modules");
    assert!(!seen.contains("/appdir/usr/bin"), "the AppDir is still first on the child's PATH");
    assert!(seen.contains(&dir.display().to_string()), "the machine's own PATH entries went too");
}

// ── THE FAILURE CARD'S "UNLOCK AND RETRY" ────────────────────────────────────────────────────
//
// The engine reclaims provably-stale data-directory locks on its own; what reaches this press is
// the residue it may not decide — a record it cannot read, or a live pid it cannot tell apart
// from a second engine. The person is the authority for that call, so the press exists; and over
// a running engine it would unlink a LIVE lock and put two stores on one directory, so the first
// case below is the one that keeps that unrepresentable.

#[test]
fn the_status_names_the_path_the_operator_ca_is_read_from() {
    // The door's address step tells an operator where their certificate authority goes, and the
    // shell is the one process that knows the folder; the status carries the path it resolves.
    let root = candidate_root("operator-ca-status");
    let mut shell = Shell::around(Engine::inert(EngineState::NotConfigured {
        missing: vec![crate::config::CONFIG_FILE_NAME.to_string()],
        door: None,
    }));
    shell.paths.app_data = Some(root.clone());
    let status = shell.status();
    let expected = root.join(crate::config::OPERATOR_CA_FILE).to_string_lossy().into_owned();
    assert_eq!(
        status.get("operatorCaFile").and_then(|v| v.as_str()),
        Some(expected.as_str()),
        "the status names no path for the operator's certificate authority: {status}"
    );
    // No data folder, no path: a guess would be a sentence naming a file nothing reads.
    let bare = Shell::around(Engine::inert(EngineState::Stopped));
    assert!(bare.status().get("operatorCaFile").is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_unlock_press_refuses_while_the_engine_has_not_given_up() {
    let calm = Shell::around(Engine::inert(EngineState::Stopped));
    let said = calm
        .unlock_retry()
        .expect_err("an engine the shell has not given up on must refuse the press");
    assert!(said.contains("has not given up"), "the refusal names the wrong thing: {said}");
}

/// A shell that has given up on its engine, with a lock holding `record` where the PLAN says the
/// engine's data directory is — read the way the press reads it, so the fixture cannot drift from
/// the resolution it exercises. Returns the shell, the root to remove, and the lock's path.
#[cfg(unix)]
fn given_up_with_lock(name: &str, record: &str) -> (Shell, PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    with_key_in_env();
    let root = candidate_root(name);
    // A stored local door, so the plan is composed entirely from the configuration…
    let door = Config::Local(crate::config::LocalDoor {
        imap_host: "mail.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    // …and REAL resources, so `planned` resolves a spawnable engine without touching the process
    // environment other tests read: an engine bundle (a readable file is enough) and a "runtime"
    // that exits at once — the press is about the lock and the restart, not the child.
    let res = root.join("resources");
    fs::create_dir_all(res.join("engine").join("bin")).expect("engine dir");
    fs::write(engine_path_in(&res), "").expect("engine bundle");
    fs::create_dir_all(res.join(RUNTIME_RESOURCE_DIR)).expect("runtime dir");
    let node = vendored_node_in(&res);
    fs::write(&node, "#!/bin/sh\nexit 0\n").expect("fake runtime");
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).expect("exec bit");

    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: Some(res), downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::Failed {
            reason: "four starts in a row died on the lock".to_string(),
            last: None,
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(None),
    };
    let planned = shell.planned(None);
    let Plan::Spawn(launch) = &planned else {
        panic!("the fixture composes an inert plan: {planned:?}");
    };
    let dir = plan_data_dir(launch).expect("the plan names no data directory");
    fs::create_dir_all(&dir).expect("data dir");
    let lock = dir.join("sidecar.lock");
    fs::write(&lock, record).expect("lock");
    (shell, root, lock)
}

/// THE SPAWN NAMES THE ENGINE'S ONE PLACE TO WRITE A SAVE: `<app_data>/opened`, the folder the
/// shell stages into, so the engine can refuse every other folder by real path.
#[cfg(unix)]
#[test]
fn the_spawn_hands_the_engine_the_shells_staging_folder() {
    let (shell, root, _lock) = given_up_with_lock("staging-dir", "");
    let Plan::Spawn(launch) = shell.planned(None) else { panic!("the fixture composes an inert plan") };
    let named: Vec<_> = launch.env.iter().filter(|(k, _)| k == ATTACHMENT_STAGING_DIR_VAR).collect();
    assert_eq!(named.len(), 1, "the spawn named the staging folder {} times", named.len());
    assert_eq!(PathBuf::from(&named[0].1), root.join(ATTACHMENT_DIR));
    let _ = fs::remove_dir_all(&root);
}

/// A pid that named a process this test started and reaped: gone by construction. Asserted gone
/// through the press's own probe, so a recycled number fails here rather than passing by luck.
#[cfg(unix)]
fn reaped_pid() -> u32 {
    let mut child = Command::new("sh").arg("-c").arg("exit 0").spawn().expect("a short-lived child");
    let pid = child.id();
    child.wait().expect("reap the child");
    assert!(!process_is_running(pid), "pid {pid} was recycled before the press could ask about it");
    pid
}

#[cfg(unix)]
#[test]
fn the_unlock_press_removes_the_stale_lock_and_starts_the_engine_again() {
    let _live = live_process();
    // STALE means the holder is gone. This fixture named pid 1 until the press judged the holder:
    // pid 1 is init, running on every Unix, so its lock is now kept — the case below.
    let dead = reaped_pid();
    let (shell, root, lock) = given_up_with_lock("unlock-retry", &format!("{{\"pid\":{dead}}}\n"));

    let answered = shell.unlock_retry().expect("the press must act once the shell has given up");
    assert!(!lock.exists(), "the stale lock is still there after the press");
    assert_ne!(
        answered.get("state").and_then(|s| s.as_str()),
        Some("failed"),
        "the press removed the lock but never re-entered start"
    );
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

/// THE PRESS'S RED CONTROL. After a restart the lock's holder is the previous copy's engine, still
/// running with no window, and the shell's own engine having given up says nothing about it: the
/// press used to unlink that live lock and start a second engine on one store and one session.
/// The lock must survive byte for byte, nothing may start, and once the holder is gone the same
/// press acts.
#[cfg(unix)]
#[test]
fn the_unlock_press_keeps_a_lock_whose_holder_is_still_running() {
    let _live = live_process();
    let mut holder = Command::new("sleep").arg("60").spawn().expect("a running holder");
    let record = format!("{{\"pid\":{},\"nonce\":\"held\"}}\n", holder.id());
    let (shell, root, lock) = given_up_with_lock("unlock-live", &record);

    let refused = shell.unlock_retry().expect_err("a running holder's lock was removed");
    assert!(refused.contains("still running"), "the refusal names the wrong thing: {refused}");
    assert_eq!(fs::read_to_string(&lock).ok().as_deref(), Some(record.as_str()), "the lock was touched");
    assert!(
        matches!(shell.engine().state(), EngineState::Failed { .. }),
        "a second engine was started beside the holder: {:?}",
        shell.engine().state()
    );

    holder.kill().expect("end the holder");
    holder.wait().expect("reap the holder");
    shell.unlock_retry().expect("the holder has gone, so the press acts");
    assert!(!lock.exists(), "the lock outlived its holder");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_lock_record_names_its_pid_in_either_spelling_and_a_torn_one_names_none() {
    assert_eq!(lock_pid(br#"{"pid":4242,"startTicks":7,"nonce":"n"}"#), Some(4242));
    // The bare pid older builds wrote.
    assert_eq!(lock_pid(b"4242\n"), Some(4242));
    // Torn mid-write, empty, not a pid at all, or not text: no pid, so nobody's.
    assert_eq!(lock_pid(br#"{"pid":4242,"startTi"#), None);
    assert_eq!(lock_pid(b""), None);
    assert_eq!(lock_pid(br#"{"pid":0}"#), None);
    assert_eq!(lock_pid(br#"{"pid":-3}"#), None);
    assert_eq!(lock_pid(b"\xff\xfe"), None);
}

#[test]
fn the_judge_removes_a_torn_or_dead_lock_and_keeps_a_running_one() {
    let dir = candidate_root("unlock-judge");
    fs::create_dir_all(&dir).expect("dir");
    let lock = dir.join("sidecar.lock");

    fs::write(&lock, br#"{"pid":4242,"start"#).expect("torn");
    assert_eq!(remove_unheld_lock(&lock, |_| panic!("a torn record names nobody to ask about"), &witness::Reading::Unread), Ok(()));
    assert!(!lock.exists(), "a torn record survived");

    fs::write(&lock, br#"{"pid":4242}"#).expect("dead");
    assert_eq!(remove_unheld_lock(&lock, |pid| pid != 4242, &witness::Reading::Unread), Ok(()));
    assert!(!lock.exists(), "a dead pid's lock survived");

    fs::write(&lock, br#"{"pid":4242}"#).expect("running");
    assert!(remove_unheld_lock(&lock, |pid| pid == 4242, &witness::Reading::Unread).is_err(), "a running pid's lock was removed");
    assert!(lock.exists(), "a running pid's lock was removed");

    fs::remove_file(&lock).expect("gone");
    assert_eq!(remove_unheld_lock(&lock, |_| false, &witness::Reading::Unread), Ok(()), "an absent lock is nothing to refuse");
    let _ = fs::remove_dir_all(&dir);
}

/// COMPARE, THEN DELETE. The holder was judged gone, and a starting engine put its own record in
/// that place before the removal: that record is a live engine's and must survive.
#[test]
fn a_lock_replaced_while_it_was_judged_is_kept() {
    let dir = candidate_root("unlock-replaced");
    fs::create_dir_all(&dir).expect("dir");
    let lock = dir.join("sidecar.lock");
    fs::write(&lock, br#"{"pid":4242}"#).expect("judged");
    let replacement = br#"{"pid":5151,"nonce":"a later claim"}"#;

    let refused = remove_unheld_lock(&lock, |_| {
        fs::write(&lock, replacement).expect("a starting engine takes the lock");
        false
    }, &witness::Reading::Unread);
    assert!(refused.is_err(), "the replacement was removed");
    assert_eq!(fs::read(&lock).expect("still there"), replacement.to_vec());
    let _ = fs::remove_dir_all(&dir);
}

// ── The witness: what the unlock press asks before it trusts a pid ──────────────────────────

/// An engine planned into a data directory of the fixture's own, serving.
#[cfg(unix)]
fn witnessed(fixture: &Fixture, mode: &str) -> (PathBuf, Engine) {
    let data = fixture.dir.join("data");
    fs::create_dir_all(&data).expect("data dir");
    let engine = Engine::spawn_with(fixture.launch_in(&data, mode), quick());
    wait_for(
        || matches!(engine.state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    (data, engine)
}

/// THE WITNESS IS HELD FOR EXACTLY THE LIFE OF THE ENGINE IT WAS HANDED TO, and remembers the record
/// that engine wrote. Held while the engine serves, which this process keeps no copy of; free once
/// the engine has gone, naming the record.
#[cfg(unix)]
#[test]
fn the_witness_is_held_for_exactly_the_life_of_the_engine_it_was_handed_to() {
    let _live = live_process();
    let fixture = Fixture::new("witness-life");
    let (data, engine) = witnessed(&fixture, "serve-locked");
    let record = fs::read(data.join("sidecar.lock")).expect("the engine wrote its record");
    assert!(matches!(witness::read(&data), witness::Reading::Held), "the witness was free while its engine served");
    engine.stop(Leaving::Quit);
    assert_eq!(engine.state(), EngineState::Stopped);
    match witness::read(&data) {
        witness::Reading::Free { served, .. } => {
            let hashes: Vec<&str> = served.iter().map(|entry| entry.hash.as_str()).collect();
            assert_eq!(hashes, vec![witness::record_hash(&record)], "the served record was not remembered");
            #[cfg(target_os = "linux")]
            assert!(served[0].spawn_ticks.is_some(), "the start time read at the spawn was not kept");
        }
        witness::Reading::Held => panic!("the witness outlived the engine it was handed to"),
        witness::Reading::Unread => panic!("the witness could not be read"),
    }
}

/// A RECORD WHOSE WRITER SERVED UNDER A FREE WITNESS IS REMOVED, WHATEVER ITS PID NAMES NOW. The
/// press kept it for any running process under that number, and the card then said another copy
/// held the mail; here every pid reads as running, as a recycled one does.
#[cfg(unix)]
#[test]
fn a_record_whose_writer_served_under_a_free_witness_is_removed_whatever_its_pid_names_now() {
    let _live = live_process();
    let fixture = Fixture::new("witness-free");
    let (data, engine) = witnessed(&fixture, "serve-locked");
    engine.stop(Leaving::Quit);
    let lock = data.join("sidecar.lock");
    assert!(lock.exists(), "the gone engine's record is the case under test");
    let reading = witness::read(&data);
    assert_eq!(
        remove_unheld_lock(&lock, |_| true, &reading),
        Ok(()),
        "a gone engine's record was kept for whatever runs under its pid"
    );
    assert!(!lock.exists());
}

/// A RECORD WHOSE WITNESS IS STILL HELD IS KEPT, even when its pid reads as gone: an engine handed
/// the witness still runs.
#[cfg(unix)]
#[test]
fn a_record_whose_witness_is_still_held_is_kept() {
    let _live = live_process();
    let fixture = Fixture::new("witness-held");
    let (data, engine) = witnessed(&fixture, "serve-locked");
    let lock = data.join("sidecar.lock");
    let before = fs::read(&lock).expect("the record");
    let reading = witness::read(&data);
    let refused = remove_unheld_lock(&lock, |_| false, &reading);
    assert!(
        refused.as_ref().is_err_and(|why| why.starts_with(UNLOCK_HELD)),
        "a live engine's lock was not refused as held: {refused:?}"
    );
    assert_eq!(fs::read(&lock).expect("still there"), before);
    drop(reading);
    engine.stop(Leaving::Quit);
}

/// A RECORD THE WITNESS NEVER VOUCHED FOR KEEPS THE PID'S RULE: an older build's engine, or one
/// started before its directory existed. Kept while its pid runs, removed once it does not; and the
/// same with no witness at all, which is every platform but Unix.
#[cfg(unix)]
#[test]
fn a_record_the_witness_never_vouched_for_keeps_the_pids_rule() {
    let dir = candidate_root("witness-unvouched");
    fs::create_dir_all(&dir).expect("dir");
    let lock = dir.join("sidecar.lock");
    fs::write(dir.join(witness::FILE), format!("{}\n", witness::record_hash(b"another record"))).expect("witness");
    fs::write(&lock, br#"{"pid":4242}"#).expect("record");
    {
        let reading = witness::read(&dir);
        assert!(matches!(reading, witness::Reading::Free { .. }), "a witness nobody holds did not read free");
        assert!(remove_unheld_lock(&lock, |pid| pid == 4242, &reading).is_err(), "a running pid's record was removed");
    }
    assert!(lock.exists());
    {
        let reading = witness::read(&dir);
        assert_eq!(remove_unheld_lock(&lock, |_| false, &reading), Ok(()), "a dead pid's record survived");
    }
    assert!(!lock.exists());
    fs::remove_file(dir.join(witness::FILE)).expect("no witness");
    fs::write(&lock, br#"{"pid":4242}"#).expect("record");
    let unread = witness::read(&dir);
    assert!(matches!(unread, witness::Reading::Unread), "an absent witness did not read as unread");
    assert!(remove_unheld_lock(&lock, |pid| pid == 4242, &unread).is_err(), "with no witness a running pid's record was removed");
    let _ = fs::remove_dir_all(&dir);
}

/// AN ENGINE THAT LET ITS WITNESS GO IS NEVER VOUCHED FOR BY IT: its record is not remembered, so
/// the press keeps the pid's rule, and a running pid keeps its lock.
#[cfg(target_os = "linux")]
#[test]
fn an_engine_that_let_its_witness_go_is_never_vouched_for() {
    let _live = live_process();
    let fixture = Fixture::new("witness-dropped");
    let (data, engine) = witnessed(&fixture, "serve-locked-drops-witness");
    let lock = data.join("sidecar.lock");
    let reading = witness::read(&data);
    match &reading {
        witness::Reading::Free { served, .. } => {
            assert!(served.is_empty(), "a witness its engine let go vouched for it: {served:?}")
        }
        _ => panic!("the engine closed its witness and it still reads held"),
    }
    assert!(remove_unheld_lock(&lock, |_| true, &reading).is_err(), "a live engine's lock went on a witness it let go");
    assert!(lock.exists());
    drop(reading);
    engine.stop(Leaving::Quit);
}

/// The close-on-exec flag in a `/proc/<pid>/fdinfo/<fd>` reading: O_CLOEXEC in its octal flags.
#[cfg(target_os = "linux")]
fn cloexec(fdinfo: &str) -> Option<bool> {
    let flags = fdinfo.lines().find_map(|line| line.strip_prefix("flags:"))?.trim();
    Some(i64::from_str_radix(flags, 8).ok()? & 0o2_000_000 != 0)
}

/// THE WITNESS CROSSES ONE EXEC, THE ENGINE'S. Close-on-exec is cleared in that child alone, between
/// its fork and its exec, and the shell's own copy keeps it, so nothing else the shell starts in that
/// moment holds the witness for its own life (the card would then say the engine still runs).
#[cfg(target_os = "linux")]
#[test]
fn the_witness_crosses_the_engines_exec_alone_and_the_shells_copy_keeps_close_on_exec() {
    use std::os::unix::io::AsRawFd;
    let _live = live_process();
    let dir = candidate_root("witness-cloexec");
    let held = witness::take(&dir).expect("a free witness was not taken");
    let fdinfo = format!("/proc/self/fdinfo/{}", held.as_raw_fd());
    let mut engine = Command::new("cat");
    engine.arg(&fdinfo).stderr(Stdio::null());
    witness::hand_to(&mut engine, &held);
    let engine_view = engine.output().expect("the engine's spawn ran");
    let shells_copy = fs::read_to_string(&fdinfo).expect("the shell's own copy");
    let other_view = Command::new("cat").arg(&fdinfo).stderr(Stdio::null()).output().expect("another spawn ran");
    drop(held);
    assert_eq!(
        cloexec(&String::from_utf8_lossy(&engine_view.stdout)),
        Some(false),
        "the engine's spawn did not inherit the witness"
    );
    assert_eq!(cloexec(&shells_copy), Some(true), "close-on-exec was cleared in the shell's own copy");
    assert!(other_view.stdout.is_empty(), "a spawn the witness was not handed to inherited it");
    let _ = fs::remove_dir_all(&dir);
}

/// THE BELT: A FREE WITNESS IS NOT THE ONLY PROOF while the record's pid still names its engine. The
/// fixture closes its witness half a second after serving, so the witness reads free over an engine
/// that still runs; the start time the shell read at its spawn still names it, and the lock is kept.
#[cfg(target_os = "linux")]
#[test]
fn a_record_whose_engine_closed_its_witness_and_still_runs_is_kept() {
    let _live = live_process();
    let fixture = Fixture::new("witness-belt");
    let (data, engine) = witnessed(&fixture, "serve-locked-drops-witness-late");
    let lock = data.join("sidecar.lock");
    wait_for(
        || matches!(witness::read(&data), witness::Reading::Free { .. }),
        Duration::from_secs(10),
        "the engine to close its witness after serving",
    );
    let before = fs::read(&lock).expect("the record");
    let reading = witness::read(&data);
    match &reading {
        witness::Reading::Free { served, .. } => {
            assert_eq!(served.len(), 1, "the record was not remembered while the witness was held")
        }
        _ => panic!("the witness did not stay free"),
    }
    let refused = remove_unheld_lock(&lock, process_is_running, &reading);
    assert!(
        refused.as_ref().is_err_and(|why| why.starts_with(UNLOCK_HELD)),
        "a live engine's lock went on a free witness: {refused:?}"
    );
    assert_eq!(fs::read(&lock).expect("still there"), before);
    drop(reading);
    engine.stop(Leaving::Quit);
}

/// THE BELT READS THE RECORD'S OWN START TIME TOO, and only a match keeps: a record naming a live
/// process with that process's start time is kept, and the same record with another start time, a
/// pid issued again, is removed whatever the pid rule says, which is the case the witness exists for.
#[cfg(target_os = "linux")]
#[test]
fn the_belt_keeps_a_record_whose_start_time_names_its_live_process_and_removes_a_reused_pid() {
    let _live = live_process();
    let dir = candidate_root("witness-belt-record");
    let lock = dir.join("sidecar.lock");
    let mut live = Command::new("sleep").arg("30").spawn().expect("a live process");
    let ticks = witness::start_ticks_of(live.id()).expect("its start time");
    for (record, kept) in [
        (format!(r#"{{"pid":{},"startTicks":{ticks}}}"#, live.id()), true),
        (format!(r#"{{"pid":{},"startTicks":{}}}"#, live.id(), ticks + 1), false),
    ] {
        fs::write(&lock, &record).expect("record");
        fs::write(dir.join(witness::FILE), format!("{}\n", witness::record_hash(record.as_bytes()))).expect("witness");
        let reading = witness::read(&dir);
        let verdict = remove_unheld_lock(&lock, |_| true, &reading);
        drop(reading);
        assert_eq!(verdict.is_err(), kept, "{record}: {verdict:?}");
        assert_eq!(lock.exists(), kept, "{record}");
    }
    let _ = live.kill();
    let _ = live.wait();
    let _ = fs::remove_dir_all(&dir);
}

/// A WITNESS THE PRESS READ IS LET GO THE MOMENT THE READING IS DROPPED, even while a fork elsewhere
/// in this process still holds a copy of its descriptor, so the next engine's spawn finds it free.
/// The fork is played by a child handed that descriptor, which keeps it for as long as it runs.
#[cfg(unix)]
#[test]
fn a_witness_reading_is_let_go_when_it_is_dropped_whatever_forks_hold_a_copy() {
    let _live = live_process();
    let dir = candidate_root("witness-let-go");
    fs::write(dir.join(witness::FILE), "").expect("witness");
    let reading = witness::read(&dir);
    let witness::Reading::Free { _hold, .. } = &reading else { panic!("a witness nobody holds did not read free") };
    let mut fork = Command::new("sleep");
    fork.arg("30");
    witness::hand_to(&mut fork, &_hold.0);
    let mut copy = fork.spawn().expect("a child holding a copy");
    drop(reading);
    let after = witness::read(&dir);
    let free = matches!(after, witness::Reading::Free { .. });
    drop(after);
    let _ = copy.kill();
    let _ = copy.wait();
    assert!(free, "a dropped reading still held the witness through a fork's copy of its descriptor");
    let _ = fs::remove_dir_all(&dir);
}

// ── THE FAILURE CARD'S "START OVER ON THIS COMPUTER" ─────────────────────────────────────────
//
// For a store the engine could not open. The store moves aside, kept, and the next start makes a
// new one; over a running engine that would pull a live database out from under it, so the first
// case keeps the press refused until the shell has given up.

#[test]
fn the_start_over_press_refuses_while_the_engine_has_not_given_up() {
    let calm = Shell::around(Engine::inert(EngineState::Stopped));
    let said = calm
        .start_over()
        .expect_err("an engine the shell has not given up on must refuse the press");
    assert!(said.contains("has not given up"), "the refusal names the wrong thing: {said}");
}

#[test]
fn the_store_moves_aside_with_its_cursor_and_nothing_is_overwritten() {
    let dir = candidate_root("store-aside");
    fs::create_dir_all(dir.join(STORE_DIR_NAME)).expect("store");
    fs::write(dir.join(STORE_DIR_NAME).join("PG_VERSION"), "17\n").expect("store file");
    fs::write(dir.join("cloud-cursor.json"), "{}").expect("cursor");
    fs::write(dir.join("store-generation.json"), "{\"generation\":3,\"open\":true}").expect("generation");

    let first = set_store_aside(&dir, "20260926T101740Z").expect("move").expect("a store was there");
    assert_eq!(first, dir.join("set-aside-20260926T101740Z"));
    assert!(first.join(STORE_DIR_NAME).join("PG_VERSION").exists(), "the store was not kept");
    assert!(first.join("cloud-cursor.json").exists(), "the cursor stayed beside the next store");
    assert!(!dir.join(STORE_DIR_NAME).exists() && !dir.join("cloud-cursor.json").exists());
    // The generation stays, so the next start mints a new one and an old cursor is refused.
    assert!(dir.join("store-generation.json").exists(), "the store generation left with the store");

    // A second press in the same second takes a name of its own rather than merging into the first.
    fs::create_dir_all(dir.join(STORE_DIR_NAME)).expect("second store");
    let second = set_store_aside(&dir, "20260926T101740Z").expect("move").expect("a store was there");
    assert_eq!(second, dir.join("set-aside-20260926T101740Z-2"));
    assert!(first.join(STORE_DIR_NAME).join("PG_VERSION").exists(), "the first set-aside was touched");

    // Nothing there is nothing to move, and not an error.
    assert_eq!(set_store_aside(&dir, "20260926T101741Z").expect("no store"), None);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn the_set_aside_stamp_spells_the_instant_in_utc() {
    let at = |secs: u64| std::time::UNIX_EPOCH + Duration::from_secs(secs);
    assert_eq!(utc_stamp(at(0)), "19700101T000000Z");
    assert_eq!(utc_stamp(at(951_782_400)), "20000229T000000Z");
    assert_eq!(utc_stamp(at(1_709_251_199)), "20240229T235959Z");
    assert_eq!(utc_stamp(at(1_790_412_159)), "20260926T084239Z");
    assert_eq!(utc_stamp(at(4_102_444_800)), "21000101T000000Z");
}

#[cfg(unix)]
#[test]
fn the_start_over_press_sets_the_store_aside_and_starts_the_engine_again() {
    let _live = live_process();
    use std::os::unix::fs::PermissionsExt;
    with_key_in_env();
    let root = candidate_root("start-over");
    let door = Config::Local(crate::config::LocalDoor {
        imap_host: "mail.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    let res = root.join("resources");
    fs::create_dir_all(res.join("engine").join("bin")).expect("engine dir");
    fs::write(engine_path_in(&res), "").expect("engine bundle");
    fs::create_dir_all(res.join(RUNTIME_RESOURCE_DIR)).expect("runtime dir");
    let node = vendored_node_in(&res);
    fs::write(&node, "#!/bin/sh\nexit 0\n").expect("fake runtime");
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).expect("exec bit");

    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: Some(res), downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::Failed {
            reason: "four starts in a row could not open the store".to_string(),
            last: None,
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(None),
    };
    // The store sits where the PLAN says the data directory is, read the way the press reads it.
    let planned = shell.planned(None);
    let Plan::Spawn(launch) = &planned else {
        panic!("the fixture composes an inert plan: {planned:?}");
    };
    let dir = plan_data_dir(launch).expect("the plan names no data directory");
    fs::create_dir_all(dir.join(STORE_DIR_NAME)).expect("store");
    fs::write(dir.join(STORE_DIR_NAME).join("PG_VERSION"), "17\n").expect("store file");

    let answered = shell.start_over().expect("the press must act once the shell has given up");
    assert!(!dir.join(STORE_DIR_NAME).exists(), "the store is still in place after the press");
    let kept: Vec<_> = fs::read_dir(&dir)
        .expect("data dir")
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().starts_with(SET_ASIDE_PREFIX))
        .collect();
    assert_eq!(kept.len(), 1, "the store was not kept under one set-aside directory");
    assert!(kept[0].path().join(STORE_DIR_NAME).join("PG_VERSION").exists());
    assert_ne!(
        answered.get("state").and_then(|s| s.as_str()),
        Some("failed"),
        "the press moved the store but never re-entered start"
    );
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

// ── THE FAILURE CARD'S "TRY AGAIN" ───────────────────────────────────────────────────────────
//
// Every class without a card of its own. It re-read the status of an engine the shell had given
// up on, so only quitting helped; the press now starts it again and removes nothing.

#[test]
fn the_retry_press_refuses_while_the_engine_has_not_given_up() {
    let calm = Shell::around(Engine::inert(EngineState::Stopped));
    let said = calm
        .retry()
        .expect_err("an engine the shell has not given up on must refuse the press");
    assert!(said.contains("has not given up"), "the refusal names the wrong thing: {said}");
}

#[cfg(unix)]
#[test]
fn the_retry_press_starts_the_engine_again_and_removes_nothing() {
    use std::os::unix::fs::PermissionsExt;
    with_key_in_env();
    let root = candidate_root("retry");
    let door = Config::Local(crate::config::LocalDoor {
        imap_host: "mail.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    let res = root.join("resources");
    fs::create_dir_all(res.join("engine").join("bin")).expect("engine dir");
    fs::write(engine_path_in(&res), "").expect("engine bundle");
    fs::create_dir_all(res.join(RUNTIME_RESOURCE_DIR)).expect("runtime dir");
    let node = vendored_node_in(&res);
    fs::write(&node, "#!/bin/sh\nexit 0\n").expect("fake runtime");
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).expect("exec bit");

    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: Some(res), downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::Failed {
            reason: "four starts in a row failed with a class the card has no sentence for".to_string(),
            last: None,
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(None),
    };
    let planned = shell.planned(None);
    let Plan::Spawn(launch) = &planned else {
        panic!("the fixture composes an inert plan: {planned:?}");
    };
    let dir = plan_data_dir(launch).expect("the plan names no data directory");
    fs::create_dir_all(dir.join(STORE_DIR_NAME)).expect("store");
    fs::write(dir.join(STORE_DIR_NAME).join("PG_VERSION"), "17\n").expect("store file");
    let lock = dir.join("sidecar.lock");
    fs::write(&lock, "{\"pid\":1}\n").expect("lock");

    let answered = shell.retry().expect("the press must act once the shell has given up");
    assert_ne!(
        answered.get("state").and_then(|s| s.as_str()),
        Some("failed"),
        "the press never re-entered start"
    );
    assert!(lock.exists(), "the press removed the lock, which is the lock card's judgement");
    assert!(dir.join(STORE_DIR_NAME).join("PG_VERSION").exists(), "the press moved the store");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_retry_press_refuses_an_install_with_no_engine_to_start() {
    // Given up, and nothing to spawn: no configuration, so the plan is inert.
    let root = candidate_root("retry-inert");
    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: None, downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::Failed {
            reason: "the runtime is missing".to_string(),
            last: None,
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(None),
    };
    let said = shell.retry().expect_err("an inert plan must refuse the press");
    assert!(said.contains("no engine to start"), "the refusal names the wrong thing: {said}");
    let _ = fs::remove_dir_all(&root);
}

// ── THE KEY STORE'S CARD HAS A "TRY AGAIN" (KEYRING-CARD-HAS-NO-RETRY) ─────────────────────────
//
// The shell resolved the key once, at launch, so a keyring unlocked afterwards was read only by a
// relaunch. `retry` now admits `NoKey` and re-plans, which reads the keystore again: a store that
// still refuses is `NoKey` again, the answer the card says, and one that answers now spawns.

#[cfg(unix)]
#[test]
fn the_retry_press_re_plans_a_no_key_engine_through_the_keystore() {
    use std::os::unix::fs::PermissionsExt;
    let root = candidate_root("retry-no-key");
    let door = Config::Local(crate::config::LocalDoor {
        imap_host: "mail.example.org".to_string(),
        imap_user: "someone".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: None,
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    let res = root.join("resources");
    fs::create_dir_all(res.join("engine").join("bin")).expect("engine dir");
    fs::write(engine_path_in(&res), "").expect("engine bundle");
    fs::create_dir_all(res.join(RUNTIME_RESOURCE_DIR)).expect("runtime dir");
    let node = vendored_node_in(&res);
    fs::write(&node, "#!/bin/sh\nexit 0\n").expect("fake runtime");
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).expect("exec bit");
    let shell = Shell {
        paths: ShellPaths { app_data: Some(root.clone()), resources: Some(res), downloads: None },
        engine: Mutex::new(Arc::new(Engine::inert(EngineState::NoKey {
            reason: "this computer's keystore would not answer".to_string(),
        }))),
        host_plan: Mutex::new(None),
        door: Mutex::new(()),
        observed_local: Mutex::new(ObservedLocalDoor::default()),
        leaving: Shutdown::new(),
        pending_door: Mutex::new(None),
    };
    crate::engine::keystore_double::queue(vec![
        Err("the keystore is still locked".to_string()),
        Ok("0".repeat(64)),
    ]);

    let still = shell.retry().expect("a press on the key card is answered, never refused");
    assert_eq!(still.get("state").and_then(|s| s.as_str()), Some("no_key"), "a locked keystore read as anything else");

    let opened = shell.retry().expect("a press once the keystore answers is answered");
    let state = opened.get("state").and_then(|s| s.as_str());
    assert_ne!(state, Some("no_key"), "the press never read the keystore again");
    assert_ne!(state, Some("failed"), "the press never re-entered start");
    crate::engine::keystore_double::queue(Vec::new());
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn the_key_card_press_still_refuses_an_engine_that_has_not_given_up() {
    // CONTROL: admitting `NoKey` widened nothing else — a running or stopped engine keeps its refusal.
    let calm = Shell::around(Engine::inert(EngineState::Stopped));
    assert!(calm.retry().is_err());
}

// ── Signing out acts on the door the press was made on ─────────────────────────────────────────
//
// `logout` read the door ONCE and acted on that snapshot for its whole length — the clear, the
// sealed session's removal and the settings file. `engine_configure` and `engine_logout` are both
// `#[tauri::command(async)]`, so a door switch in the same second decided which door's credential
// a sign-out touched. Both acts take one lock now, and a door that moved between the press and the
// act is a refusal that cleared nothing.

/// A root carrying a cloud door and its sealed session — what a sign-out is meant to remove.
fn signed_in_root(name: &str, cloud_url: &str) -> PathBuf {
    let root = candidate_root(name);
    let door = crate::config::Config::Cloud(crate::config::CloudDoor {
        cloud_url: cloud_url.to_string(),
        address: Some("someone@example.com".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    let mirror = root.join("engine-cloud");
    fs::create_dir_all(&mirror).expect("mirror dir");
    fs::write(mirror.join(crate::config::CLOUD_SESSION_SEAL), b"the sealed session").unwrap();
    root
}

/// The door a root was made with, as `logout_of` takes it.
fn door_of(root: &Path) -> Option<crate::config::Config> {
    crate::config::read(&root.join(crate::config::CONFIG_FILE_NAME))
}

#[test]
fn stale_mailbox_removal_cannot_sign_out_a_replaced_engine_with_the_same_config() {
    let root = local_door_root("remove-same-config");
    let shell = Shell::rooted_for_tests(&root);
    let first = shell.status()["localDoorVersion"].as_u64().unwrap() as u32;
    assert_eq!(shell.status()["localDoorVersion"], first);

    *shell.engine.lock().unwrap() = Arc::new(Engine::inert(EngineState::Stopped));
    let current = door_of(&root);
    let refusal = shell
        .logout_matching(current.clone(), Some(first))
        .expect_err("the window saw the previous engine");
    assert!(refusal.contains(LOGOUT_UNCHANGED) && refusal.contains("changed"));
    assert_eq!(door_of(&root), current);
    assert_ne!(shell.status()["localDoorVersion"], first);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn stale_mailbox_removal_cannot_sign_out_a_door_changed_before_the_window_polls() {
    let root = local_door_root("remove-changed-door");
    let shell = Shell::rooted_for_tests(&root);
    let first = shell.status()["localDoorVersion"].as_u64().unwrap() as u32;
    let mut changed = door_of(&root).unwrap();
    let Config::Local(ref mut local) = changed else {
        panic!("standalone fixture")
    };
    local.imap_port += 1;
    config::write(&root.join(config::CONFIG_FILE_NAME), &changed).unwrap();

    let refusal = shell
        .logout_matching(Some(changed.clone()), Some(first))
        .expect_err("the window saw the previous config");
    assert!(refusal.contains(LOGOUT_UNCHANGED) && refusal.contains("changed"));
    assert_eq!(door_of(&root), Some(changed));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_sign_out_whose_door_moved_refuses_and_clears_nothing() {
    with_key_in_env();
    let root = signed_in_root("logout-moved", "https://ohmail.example.com/api");
    let seal = root.join("engine-cloud").join(crate::config::CLOUD_SESSION_SEAL);
    let shell = Shell::rooted_for_tests(&root);

    // The press was made on ANOTHER door — what a switch landing between the press and the act
    // leaves behind. The act re-reads the door under the lock and the two disagree.
    let pressed = crate::config::Config::Cloud(crate::config::CloudDoor {
        cloud_url: "https://mail.other.example/api".to_string(),
        address: Some("someone@other.example".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    let refused = shell.logout_of(Some(pressed)).expect_err("a moved door must refuse");
    assert!(
        refused.starts_with(LOGOUT_UNCHANGED),
        "the refusal did not mark itself as having changed nothing: {refused}",
    );
    // NOTHING WAS CLEARED — which is the whole of the finding: the credential of the door that was
    // NOT pressed stayed sealed, and the door itself is still configured.
    assert!(seal.is_file(), "a refused sign-out removed the other door's sealed session");
    assert!(
        root.join(crate::config::CONFIG_FILE_NAME).is_file(),
        "a refused sign-out forgot the door",
    );

    // POSITIVE CONTROL: the same press, on the door it was made on, clears as it always has.
    let out = shell.logout_of(door_of(&root)).expect("an unraced sign-out must act");
    assert_eq!(out.get("state").and_then(|s| s.as_str()), Some("not_configured"));
    assert!(!seal.exists(), "the sealed session outlived a sign-out");
    assert!(!root.join(crate::config::CONFIG_FILE_NAME).exists(), "the door outlived a sign-out");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_sign_out_and_a_door_switch_do_not_overlap() {
    // THE LOCK ITSELF. The re-read above is only worth anything while a switch cannot land between
    // it and the act, so this holds the door lock the way `configure` holds it and asks whether a
    // sign-out waits. Drop the `door.lock()` from either act and the sign-out finishes here.
    with_key_in_env();
    let root = signed_in_root("logout-lock", "https://ohmail.example.com/api");
    let shell = std::sync::Arc::new(Shell::rooted_for_tests(&root));
    let held = shell.door.lock().expect("door");

    let (tx, rx) = mpsc::channel();
    let signing_out = std::sync::Arc::clone(&shell);
    let door = door_of(&root);
    let thread = thread::spawn(move || {
        let _ = tx.send(signing_out.logout_of(door).is_ok());
    });
    assert!(
        rx.recv_timeout(Duration::from_millis(750)).is_err(),
        "the sign-out ran while the door lock was held — a switch could land inside it",
    );
    drop(held);
    assert!(
        rx.recv_timeout(Duration::from_secs(10)).expect("the sign-out never finished"),
        "the sign-out refused once the lock was free",
    );
    thread.join().expect("the sign-out thread panicked");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_door_switch_waits_for_a_sign_out_rather_than_landing_inside_it() {
    // The other side of the same lock: `configure` is the act that MOVES the door, so it waits too.
    with_key_in_env();
    let root = signed_in_root("configure-lock", "https://ohmail.example.com/api");
    let shell = std::sync::Arc::new(Shell::rooted_for_tests(&root));
    let held = shell.door.lock().expect("door");

    let (tx, rx) = mpsc::channel();
    let switching = std::sync::Arc::clone(&shell);
    let thread = thread::spawn(move || {
        let _ = tx.send(switching.configure(&serde_json::json!({
            "mode": "cloud",
            "cloudUrl": "https://mail.other.example/api",
            "address": "someone@other.example",
        })));
    });
    assert!(
        rx.recv_timeout(Duration::from_millis(750)).is_err(),
        "a door switch ran while the door lock was held",
    );
    drop(held);
    rx.recv_timeout(Duration::from_secs(10))
        .expect("the door switch never finished")
        .expect("the door switch refused once the lock was free");
    thread.join().expect("the door-switch thread panicked");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

// ── A PAIRING STARTED FROM A DOOR IS PROVISIONAL UNTIL THE OTHER COMPUTER ACCEPTS ─────────────
//
// The door it replaces is kept whole — its file, and the directory the new door opens set aside —
// and every end short of an acceptance puts it back byte for byte: a refusal, the walk out of time
// and an abandoned window reach `restore_switch`; a killed app reaches `recover_door_switch` at the
// next launch. Only `commit_switch` retires what was set aside.

const PAIRED_ORIGIN: &str = "https://192.168.1.24:8443";

fn pairing_door(origin: &str) -> serde_json::Value {
    serde_json::json!({
        "mode": "cloud", "flavor": "desktop-host", "cloudUrl": origin, "hostPin": "a".repeat(43),
    })
}

/// A local door and its store, beside a frozen hosted mirror from before — the row's install.
fn local_root(name: &str, frozen_cloud: bool) -> PathBuf {
    let root = candidate_root(name);
    let door = crate::config::Config::Local(crate::config::LocalDoor {
        imap_host: "imap.example.test".to_string(),
        imap_user: "reader".to_string(),
        imap_port: 993,
        imap_secure: true,
        smtp: None,
        address: Some("reader@example.test".to_string()),
        pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    fs::create_dir_all(root.join("engine-local/pgdata")).expect("local store");
    fs::write(root.join("engine-local/pgdata/PG_VERSION"), b"17 the local store").unwrap();
    if frozen_cloud {
        fs::create_dir_all(root.join("engine-cloud")).expect("frozen mirror");
        fs::write(root.join("engine-cloud").join(crate::config::CLOUD_SESSION_SEAL), b"a frozen session").unwrap();
    }
    root
}

/// What the pairing's engine writes into the directory it opened before the other computer answers.
fn pairing_wrote(root: &Path) {
    fs::create_dir_all(root.join("engine-cloud/pgdata")).expect("the pairing's store");
    fs::write(root.join("engine-cloud/mirror-owner"), b"the pairing's record").unwrap();
}

fn paths_of(root: &Path) -> ShellPaths {
    ShellPaths { app_data: Some(root.to_path_buf()), resources: None, downloads: None }
}

fn under(root: &Path, dir: &str) -> Vec<(PathBuf, Vec<u8>)> {
    bytes_under(&root.join(dir))
}

/// A local door that is HOSTING: `host.json` armed, and the snapshot a switch takes of it, with
/// the file then written the way the stand-down writes it — off, the published port held.
fn hosting_root(name: &str) -> (PathBuf, crate::config::HostSnapshot) {
    let root = local_root(name, true);
    let path = root.join(crate::config::HOST_FILE_NAME);
    let armed = crate::config::HostSettings { enabled: true, port: 3311, lan: None, published: None, tailnet_port: None, tailnet_entry: crate::config::TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    crate::config::write_host(&path, &armed).expect("host.json");
    let snapshot = crate::config::HostSnapshot {
        file: fs::read_to_string(&path).expect("host.json"),
        autostart: Some(true),
    };
    (root, snapshot)
}

fn stand_down_on_disk(root: &Path) {
    let off = crate::config::HostSettings { enabled: false, port: 3311, lan: None, published: Some(3311), tailnet_port: None, tailnet_entry: crate::config::TailnetEntry::Gone, tailnet: true, tailnet_name: None, tailnet_left: Vec::new() };
    crate::config::write_host(&root.join(crate::config::HOST_FILE_NAME), &off).expect("stood down");
}

#[test]
fn a_refused_pairing_from_a_hosting_door_puts_host_mode_back_from_the_same_record() {
    // ONE SNAPSHOT, ONE RESTORE: the record that keeps the door keeps host mode beside it, and the
    // restore writes `host.json` back byte for byte before the record goes.
    with_key_in_env();
    let (root, snapshot) = hosting_root("switch-refused-hosting");
    let before = bytes_under(&root);
    stand_down_on_disk(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door_with(&pairing_door(PAIRED_ORIGIN), true, Some(snapshot.clone())).expect("a provisional switch");
    let record = crate::config::read_switch(&root).expect("readable").expect("a record");
    assert_eq!(record.host.as_ref(), Some(&snapshot));
    pairing_wrote(&root);

    let (_status, kept) = shell.restore_switch_and_host().expect("the restore");
    assert_eq!(kept, Some(snapshot), "the restore did not hand back what it kept");
    assert_eq!(bytes_under(&root), before, "host mode's setting did not come back with the door");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_killed_pairing_from_a_hosting_door_is_undone_at_launch_host_mode_included() {
    with_key_in_env();
    let (root, snapshot) = hosting_root("switch-killed-hosting");
    let before = bytes_under(&root);
    stand_down_on_disk(&root);
    {
        let shell = Shell::rooted_for_tests(&root);
        shell.switch_door_with(&pairing_door(PAIRED_ORIGIN), true, Some(snapshot)).expect("a provisional switch");
        pairing_wrote(&root);
    }
    // Before host mode's launch decision reads `host.json` — `main.rs` runs this first.
    recover_door_switch(&paths_of(&root));
    assert_eq!(bytes_under(&root), before, "the next launch did not bring host mode's setting back");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_switch_over_a_pending_one_carries_host_mode_and_does_not_re_enable_it_early() {
    // The second pairing's configure finds host mode already stood down, so it keeps nothing of
    // its own; the first record's snapshot moves to the new record, and `host.json` stays off
    // under a door with no host listener until a restore puts it back.
    with_key_in_env();
    let (root, snapshot) = hosting_root("switch-over-hosting");
    let before = bytes_under(&root);
    stand_down_on_disk(&root);
    let off = fs::read(root.join(crate::config::HOST_FILE_NAME)).unwrap();
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door_with(&pairing_door(PAIRED_ORIGIN), true, Some(snapshot.clone())).expect("the first pairing");
    shell.switch_door_with(&pairing_door("https://192.168.1.25:8443"), true, None).expect("a second pairing");
    assert_eq!(fs::read(root.join(crate::config::HOST_FILE_NAME)).unwrap(), off, "host.json was re-enabled early");
    let record = crate::config::read_switch(&root).expect("readable").expect("a record");
    assert_eq!(record.host, Some(snapshot));
    shell.restore_switch().expect("the restore");
    assert_eq!(bytes_under(&root), before);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_switch_record_reads_its_host_half_strictly_and_one_from_before_it_as_none() {
    let root = candidate_root("switch-record-host");
    let write = |v: serde_json::Value| fs::write(crate::config::switch_path(&root), v.to_string()).unwrap();
    write(serde_json::json!({ "replaced": "{}", "dir": "cloud", "moved": false }));
    assert_eq!(crate::config::read_switch(&root).unwrap().unwrap().host, None);
    write(serde_json::json!({ "replaced": "{}", "dir": "cloud", "moved": false, "host": { "file": "x", "autostart": null } }));
    assert_eq!(
        crate::config::read_switch(&root).unwrap().unwrap().host,
        Some(crate::config::HostSnapshot { file: "x".into(), autostart: None }),
    );
    for bad in [serde_json::json!({ "autostart": true }), serde_json::json!({ "file": "x", "autostart": "yes" })] {
        write(serde_json::json!({ "replaced": "{}", "dir": "cloud", "moved": false, "host": bad }));
        assert!(crate::config::read_switch(&root).is_err(), "a host half this build cannot read moved something");
    }
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_refused_pairing_from_the_hosted_door_puts_that_door_back_byte_for_byte() {
    with_key_in_env();
    let root = signed_in_root("switch-refused-cloud", "https://api.ohmail.app");
    fs::create_dir_all(root.join("engine-cloud/pgdata")).expect("the hosted mirror");
    fs::write(root.join("engine-cloud/pgdata/PG_VERSION"), b"17 the hosted mirror").unwrap();
    let before = bytes_under(&root);
    let shell = Shell::rooted_for_tests(&root);

    let status = shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
    assert_eq!(status["switchPending"], serde_json::Value::Bool(true), "{status}");
    assert!(door_of(&root).expect("a door").is_desktop_host(), "the pairing's door is not on disk");
    // THE REPLACED STORE IS NEVER OPENED BY THE PAIRING: set aside whole, the pairing's directory fresh.
    assert_eq!(under(&root, "engine-cloud.replaced").len(), 2, "the hosted mirror was not set aside whole");
    assert!(
        !root.join("engine-cloud").join(crate::config::CLOUD_SESSION_SEAL).exists(),
        "the pairing's engine would open the replaced door's session",
    );
    pairing_wrote(&root);

    let status = shell.restore_switch().expect("the restore");
    assert!(status.get("switchPending").is_none(), "{status}");
    assert_eq!(bytes_under(&root), before, "the replaced door did not come back exactly");
    assert!(!root.join("engine-cloud.replaced").exists(), "the set-aside copy outlived the restore");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_refused_pairing_from_the_local_door_puts_it_back_and_its_store_is_never_moved() {
    with_key_in_env();
    for frozen in [true, false] {
        let root = local_root(&format!("switch-refused-local-{frozen}"), frozen);
        let before = bytes_under(&root);
        let store = under(&root, "engine-local");
        let shell = Shell::rooted_for_tests(&root);
        shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
        assert_eq!(under(&root, "engine-local"), store, "the local store moved under the pairing");
        assert_eq!(root.join("engine-cloud.replaced").exists(), frozen, "the frozen mirror was not set aside");
        pairing_wrote(&root);
        shell.restore_switch().expect("the restore");
        // THE PAIRING'S DIRECTORY GOES WITH IT, including one it created where none was.
        assert_eq!(bytes_under(&root), before, "frozen={frozen}: the local door did not come back exactly");
        assert_eq!(root.join("engine-cloud").exists(), frozen, "frozen={frozen}: the pairing's directory stayed");
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn an_accepted_pairing_keeps_its_door_and_retires_only_what_was_set_aside() {
    with_key_in_env();
    let root = local_root("switch-accepted", true);
    let store = under(&root, "engine-local");
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
    pairing_wrote(&root);
    let paired = bytes_under(&root.join("engine-cloud"));

    let status = shell.commit_switch().expect("the commit");
    assert!(status.get("switchPending").is_none(), "{status}");
    assert!(door_of(&root).expect("a door").is_desktop_host(), "the accepted pairing lost its door");
    assert!(!root.join(crate::config::SWITCH_FILE_NAME).exists(), "the record outlived the commit");
    assert!(!root.join("engine-cloud.replaced").exists(), "the set-aside copy outlived the commit");
    assert_eq!(bytes_under(&root.join("engine-cloud")), paired, "the commit touched the pairing's store");
    // THE LEFT DOOR IS FROZEN, AS EVERY SWITCH LEAVES IT.
    assert_eq!(under(&root, "engine-local"), store, "the commit touched the local store");

    // Settled means settled: a second commit and a late restore change nothing.
    let settled = bytes_under(&root);
    shell.commit_switch().expect("a second commit");
    shell.restore_switch().expect("a late restore");
    assert_eq!(bytes_under(&root), settled, "a settle after the commit moved something");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_plain_switch_keeps_nothing_and_writes_no_record() {
    // UNCHANGED for every switch but a pairing's: the directory it leaves stays where it was.
    with_key_in_env();
    let root = local_root("switch-plain", true);
    let cloud = under(&root, "engine-cloud");
    let shell = Shell::rooted_for_tests(&root);
    let status = shell
        .switch_door(&serde_json::json!({
            "mode": "cloud", "cloudUrl": "https://api.ohmail.app", "address": "reader@example.test",
        }), false)
        .expect("a plain switch");
    assert!(status.get("switchPending").is_none(), "{status}");
    assert!(!root.join(crate::config::SWITCH_FILE_NAME).exists(), "a plain switch wrote a record");
    assert!(!root.join("engine-cloud.replaced").exists(), "a plain switch set a directory aside");
    assert_eq!(under(&root, "engine-cloud"), cloud, "a plain switch moved the directory it opens");
    // …and a provisional one over a door that has none is the same plain switch: nothing to keep.
    let fresh = candidate_root("switch-no-door");
    let bare = Shell::rooted_for_tests(&fresh);
    bare.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a pairing on an install with no door");
    assert!(!fresh.join(crate::config::SWITCH_FILE_NAME).exists(), "a door-less install kept a record");
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&fresh);
}

#[test]
fn a_kill_mid_pairing_leaves_the_replaced_door_for_the_next_launch() {
    // EACH STOP A KILL CAN LEAVE ON DISK, in the switch's own order, undone by the launch's step.
    with_key_in_env();
    for stop in 1..=4 {
        let root = local_root(&format!("switch-killed-{stop}"), true);
        let before = bytes_under(&root);
        let path = root.join(crate::config::CONFIG_FILE_NAME);
        let file = crate::config::read_door_file(&path).expect("the door file");
        let switch = crate::config::record_switch(&root, &file, Mode::Cloud, None, &|| clear_candidate_slot(&root)).expect("recorded");
        if stop >= 2 {
            crate::config::set_aside(&root, &switch).expect("set aside");
        }
        if stop >= 3 {
            let next = crate::config::parse(&pairing_door(PAIRED_ORIGIN)).expect("the pairing's door");
            crate::config::write(&path, &next).expect("written");
        }
        if stop >= 4 {
            pairing_wrote(&root);
        }
        recover_door_switch(&paths_of(&root));
        assert_eq!(bytes_under(&root), before, "stop {stop}: the next launch did not bring the door back");
        assert!(!root.join(crate::config::SWITCH_FILE_NAME).exists(), "stop {stop}: the record stayed");
        let _ = fs::remove_dir_all(&root);
    }

    // The whole shell, killed with the switch unsettled: nothing in memory is what brings it back.
    let root = local_root("switch-killed-shell", true);
    let before = bytes_under(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
    pairing_wrote(&root);
    drop(shell);
    recover_door_switch(&paths_of(&root));
    assert_eq!(bytes_under(&root), before, "a killed pairing's door was not back at the next launch");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_restore_or_a_commit_cut_short_is_finished_by_the_next_launch() {
    with_key_in_env();
    // A RESTORE KILLED after the store went back and before the record went: finished, not repeated.
    let root = local_root("switch-restore-cut", true);
    let before = bytes_under(&root);
    let path = root.join(crate::config::CONFIG_FILE_NAME);
    let file = crate::config::read_door_file(&path).expect("the door file");
    let switch = crate::config::record_switch(&root, &file, Mode::Cloud, None, &|| clear_candidate_slot(&root)).expect("recorded");
    crate::config::set_aside(&root, &switch).expect("set aside");
    pairing_wrote(&root);
    fs::remove_dir_all(root.join("engine-cloud")).expect("the pairing's directory, removed");
    fs::rename(root.join("engine-cloud.replaced"), root.join("engine-cloud")).expect("put back");
    recover_door_switch(&paths_of(&root));
    assert_eq!(bytes_under(&root), before, "a restore cut short was not finished at the next launch");
    let _ = fs::remove_dir_all(&root);

    // A COMMIT KILLED after its record went and before the set-aside copy did: retired at launch.
    let root = local_root("switch-commit-cut", true);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
    pairing_wrote(&root);
    fs::remove_file(root.join(crate::config::SWITCH_FILE_NAME)).expect("the commit's one step");
    drop(shell);
    let kept = bytes_under(&root.join("engine-cloud"));
    recover_door_switch(&paths_of(&root));
    assert!(!root.join("engine-cloud.replaced").exists(), "the accepted switch's copy was not retired");
    assert!(door_of(&root).expect("a door").is_desktop_host(), "the next launch undid an accepted pairing");
    assert_eq!(bytes_under(&root.join("engine-cloud")), kept, "the retire touched the pairing's store");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_switch_while_one_is_provisional_keeps_the_person_s_own_door() {
    with_key_in_env();
    let root = local_root("switch-twice", true);
    let before = bytes_under(&root);
    let original = fs::read_to_string(root.join(crate::config::CONFIG_FILE_NAME)).expect("the door file");
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("the first pairing");
    pairing_wrote(&root);
    shell.switch_door(&pairing_door("https://192.168.1.25:8443"), true).expect("a second pairing");
    let kept = crate::config::read_switch(&root).expect("readable").expect("a record");
    assert_eq!(kept.replaced_file, original, "the second pairing kept the first pairing's door");
    shell.restore_switch().expect("the restore");
    assert_eq!(bytes_under(&root), before, "two pairings in a row did not come back to the person's door");

    // A plain switch over a provisional one settles it first: it leaves the person's door, not the pairing's.
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a pairing again");
    pairing_wrote(&root);
    shell
        .switch_door(&serde_json::json!({
            "mode": "cloud", "cloudUrl": "https://api.ohmail.app", "address": "reader@example.test",
        }), false)
        .expect("a plain switch over it");
    assert!(!root.join(crate::config::SWITCH_FILE_NAME).exists(), "the plain switch kept the record");
    assert!(!root.join("engine-cloud.replaced").exists(), "the plain switch left a set-aside copy");
    assert_eq!(
        under(&root, "engine-cloud"),
        before.iter().filter(|(p, _)| p.starts_with(root.join("engine-cloud"))).cloned().collect::<Vec<_>>(),
        "the plain switch opened the pairing's directory rather than the one the person's door left",
    );
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_sign_out_while_a_pairing_is_unanswered_clears_nothing() {
    with_key_in_env();
    let root = local_root("switch-logout", true);
    let before = bytes_under(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional switch");
    let during = bytes_under(&root);
    let refused = shell.logout().expect_err("a sign-out over an unanswered pairing");
    assert!(refused.starts_with(LOGOUT_UNCHANGED), "{refused}");
    assert_eq!(bytes_under(&root), during, "a refused sign-out changed the install");
    shell.restore_switch().expect("the restore");
    assert_eq!(bytes_under(&root), before);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_record_that_cannot_be_read_moves_nothing() {
    with_key_in_env();
    let root = local_root("switch-torn", true);
    fs::write(root.join(crate::config::SWITCH_FILE_NAME), b"{ torn").unwrap();
    fs::rename(root.join("engine-cloud"), root.join("engine-cloud.replaced")).expect("a set-aside copy");
    let before = bytes_under(&root);
    recover_door_switch(&paths_of(&root));
    assert_eq!(bytes_under(&root), before, "an unreadable record's set-aside copy was touched");
    let shell = Shell::rooted_for_tests(&root);
    let refused = shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect_err("a switch over it");
    assert!(refused.contains("door switch"), "{refused}");
    assert_eq!(bytes_under(&root), before, "a refused switch moved something");
    let _ = fs::remove_dir_all(&root);
}

// ── LEAVING A DELETED HOSTED ACCOUNT'S DOOR TAKES ITS COPY WITH IT ─────────────────────────────
//
// The hosted engine removes a deleted account's mail at once and stages its database's removal
// for its own next launch; a switch to this computer's own door means that launch never comes.
// The record it wrote says so, and leaving that door discards the directory. A door merely signed
// out keeps its frozen copy, and nothing outside the directory moves.

/// What the hosted engine writes when its account was deleted — `encodeMirrorRecord(address, base,
/// null, true, true)`, byte for byte; the sidecar's suite reads these three lines out of this file.
const ERASED_MIRROR_RECORD: &str = r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null,"discardPending":true,"erased":true}"#;
/// …and after the launch that removed the database: the fact stays, the staged discard is spent.
const ERASED_MIRROR_RECORD_AFTER_ITS_LAUNCH: &str = r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null,"erased":true}"#;
/// A signed-out door's record, which carries neither flag.
const SIGNED_OUT_MIRROR_RECORD: &str = r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null}"#;

/// A hosted door whose directory holds `record` and a store, beside what no discard may touch: a
/// local-mode directory from before, the install's key file and the operator's authority.
fn hosted_root_with(name: &str, record: &str) -> PathBuf {
    let root = candidate_root(name);
    let door = crate::config::Config::Cloud(crate::config::CloudDoor {
        cloud_url: "https://cloud.test".to_string(),
        address: Some("me@ohmail.test".to_string()),
        flavor: None,
        host_pin: None,
        certificate_only: false,
        identity_pending: false,
    });
    crate::config::write(&root.join(crate::config::CONFIG_FILE_NAME), &door).expect("write door");
    fs::create_dir_all(root.join("engine-cloud/pgdata")).expect("the hosted store");
    fs::write(root.join("engine-cloud/pgdata/PG_VERSION"), b"17 the hosted store").unwrap();
    fs::write(root.join("engine-cloud").join(crate::config::MIRROR_OWNER_FILE), record).unwrap();
    fs::create_dir_all(root.join("engine-local/pgdata")).expect("a local store from before");
    fs::write(root.join("engine-local/pgdata/PG_VERSION"), b"17 the local store").unwrap();
    fs::write(root.join(KEYSTORE_FILE), "0".repeat(64)).unwrap();
    fs::write(root.join(crate::config::OPERATOR_CA_FILE), b"-----BEGIN CERTIFICATE-----\nroot\n").unwrap();
    fs::write(root.join(crate::config::OPERATOR_CA_RECORD_FILE), br#"{"origin":"https://cloud.test","sha256":"00"}"#).unwrap();
    root
}

/// This computer's own door, as the window sends it.
fn own_door() -> serde_json::Value {
    serde_json::json!({
        "mode": "local", "address": "reader@example.test",
        "imap": { "host": "imap.example.test", "user": "reader", "port": 993, "secure": true },
    })
}

/// Every file outside the hosted door's directory and `config.json`, sorted — what a discard keeps.
fn outside_the_hosted_dir(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out: Vec<_> = bytes_under(root)
        .into_iter()
        .filter(|(p, _)| !p.starts_with(root.join("engine-cloud")) && *p != root.join(crate::config::CONFIG_FILE_NAME))
        .collect();
    out.sort();
    out
}

fn is_own_door(root: &Path) -> bool {
    matches!(door_of(root), Some(crate::config::Config::Local(_)))
}

#[test]
fn leaving_a_deleted_account_s_door_for_this_computer_s_own_removes_its_copy() {
    with_key_in_env();
    for (at, record) in [("staged", ERASED_MIRROR_RECORD), ("relaunched", ERASED_MIRROR_RECORD_AFTER_ITS_LAUNCH)] {
        let root = hosted_root_with(&format!("erased-switch-{at}"), record);
        let kept = outside_the_hosted_dir(&root);
        let shell = Shell::rooted_for_tests(&root);
        shell.switch_door(&own_door(), false).expect("the switch to this computer's own door");
        assert!(is_own_door(&root), "{at}: the switch did not write this computer's own door");
        assert!(
            !root.join("engine-cloud").exists(),
            "{at}: the deleted account's copy stayed on this computer: {:?}",
            under(&root, "engine-cloud").into_iter().map(|(p, _)| p).collect::<Vec<_>>(),
        );
        assert_eq!(outside_the_hosted_dir(&root), kept, "{at}: the discard touched something beside the copy");
        assert!(!crate::config::candidate_data_dir(&root).exists(), "{at}: the slot kept the copy");
        shell.stop(Leaving::Quit);
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn control_a_signed_out_door_left_for_this_computer_s_own_stays_frozen() {
    with_key_in_env();
    let root = hosted_root_with("erased-switch-control", SIGNED_OUT_MIRROR_RECORD);
    let frozen = under(&root, "engine-cloud");
    let kept = outside_the_hosted_dir(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&own_door(), false).expect("the switch to this computer's own door");
    assert!(is_own_door(&root));
    assert_eq!(under(&root, "engine-cloud"), frozen, "a signed-out door's frozen copy moved");
    assert_eq!(outside_the_hosted_dir(&root), kept);
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn signing_out_of_a_deleted_account_s_door_removes_its_copy_and_a_live_one_s_stays() {
    with_key_in_env();
    for (record, erased) in [(ERASED_MIRROR_RECORD_AFTER_ITS_LAUNCH, true), (SIGNED_OUT_MIRROR_RECORD, false)] {
        let root = hosted_root_with(&format!("erased-logout-{erased}"), record);
        let frozen = under(&root, "engine-cloud");
        let kept = outside_the_hosted_dir(&root);
        let shell = Shell::rooted_for_tests(&root);
        shell.logout_of(door_of(&root)).expect("the sign-out");
        assert!(door_of(&root).is_none(), "erased={erased}: the door outlived the sign-out");
        if erased {
            assert!(!root.join("engine-cloud").exists(), "the deleted account's copy outlived the sign-out");
        } else {
            assert_eq!(under(&root, "engine-cloud"), frozen, "a sign-out moved a live account's copy");
        }
        assert_eq!(outside_the_hosted_dir(&root), kept, "erased={erased}: the sign-out touched something beside the copy");
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn a_launch_finishes_a_discard_cut_short_and_keeps_the_copy_its_door_still_opens() {
    with_key_in_env();
    // This computer's own door, the deleted account's directory still there: a kill after the stop.
    let root = hosted_root_with("erased-launch-own", ERASED_MIRROR_RECORD);
    crate::config::write(
        &root.join(crate::config::CONFIG_FILE_NAME),
        &crate::config::parse(&own_door()).expect("the own door"),
    )
    .expect("write door");
    let kept = outside_the_hosted_dir(&root);
    recover_door_switch(&paths_of(&root));
    assert!(!root.join("engine-cloud").exists(), "the next launch left the deleted account's copy");
    assert_eq!(outside_the_hosted_dir(&root), kept);
    let _ = fs::remove_dir_all(&root);

    // The hosted door itself: its engine removes the store and says the account was deleted.
    let root = hosted_root_with("erased-launch-hosted", ERASED_MIRROR_RECORD);
    let before = bytes_under(&root);
    recover_door_switch(&paths_of(&root));
    assert_eq!(bytes_under(&root), before, "the launch took the directory the hosted door still opens");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn an_operator_authority_an_older_build_read_from_the_copy_stays_where_it_is() {
    with_key_in_env();
    let root = hosted_root_with("erased-switch-old-ca", ERASED_MIRROR_RECORD);
    let old = root.join("engine-cloud").join(crate::config::OPERATOR_CA_FILE);
    fs::write(&old, b"-----BEGIN CERTIFICATE-----\nthe old folder\n").unwrap();
    let kept = outside_the_hosted_dir(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&own_door(), false).expect("the switch to this computer's own door");
    assert_eq!(
        under(&root, "engine-cloud"),
        vec![(old.clone(), b"-----BEGIN CERTIFICATE-----\nthe old folder\n".to_vec())],
        "the directory kept more than the operator's authority, or lost it",
    );
    assert_eq!(outside_the_hosted_dir(&root), kept);
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn only_the_exact_erased_flag_takes_a_copy_with_its_door() {
    // A deletion follows from the flag, so every near-miss is the ordinary, frozen state.
    with_key_in_env();
    let records = [
        r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null,"erased":"true"}"#,
        r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null,"erased":1}"#,
        r#"{"address":"me@ohmail.test","base":"https://cloud.test","account":null,"discardPending":true}"#,
        r#"{"address":"me@ohmail.test","base":"https://cloud.test","erased":true"#,
        "me@ohmail.test",
        "",
    ];
    for (i, record) in records.iter().enumerate() {
        let root = hosted_root_with(&format!("erased-near-miss-{i}"), record);
        let frozen = under(&root, "engine-cloud");
        let shell = Shell::rooted_for_tests(&root);
        shell.switch_door(&own_door(), false).expect("the switch to this computer's own door");
        assert_eq!(under(&root, "engine-cloud"), frozen, "{record:?} took the copy with its door");
        shell.stop(Leaving::Quit);
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn a_pairing_left_unanswered_from_the_deleted_account_s_door_then_this_computer_s_own_removes_the_copy() {
    // The switch settles the pairing first, which puts the deleted account's directory back.
    with_key_in_env();
    let root = hosted_root_with("erased-switch-pending", ERASED_MIRROR_RECORD);
    let kept = outside_the_hosted_dir(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell.switch_door(&pairing_door(PAIRED_ORIGIN), true).expect("a provisional pairing");
    assert!(root.join("engine-cloud.replaced").exists(), "the deleted account's directory was not set aside");
    pairing_wrote(&root);
    shell.switch_door(&own_door(), false).expect("the switch to this computer's own door");
    assert!(is_own_door(&root));
    assert!(!root.join(crate::config::SWITCH_FILE_NAME).exists(), "the pairing's record stayed");
    assert!(!root.join("engine-cloud").exists(), "the deleted account's copy came back and stayed");
    assert!(!root.join("engine-cloud.replaced").exists(), "the set-aside copy stayed");
    assert_eq!(outside_the_hosted_dir(&root), kept);
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn control_a_switch_to_a_hosted_door_leaves_the_deleted_account_s_directory_to_its_engine() {
    // That engine removes the database itself and says the account was deleted until a session.
    with_key_in_env();
    let root = hosted_root_with("erased-switch-hosted", ERASED_MIRROR_RECORD);
    let before = bytes_under(&root);
    let shell = Shell::rooted_for_tests(&root);
    shell
        .switch_door(&serde_json::json!({
            "mode": "cloud", "cloudUrl": "https://cloud.test", "address": "me@ohmail.test",
        }), false)
        .expect("the same hosted door, configured again");
    let mut after = bytes_under(&root);
    let mut before = before;
    after.sort();
    before.sort();
    assert_eq!(after, before, "a switch to a hosted door took the deleted account's directory from its engine");
    shell.stop(Leaving::Quit);
    let _ = fs::remove_dir_all(&root);
}

// ── The diagnostic file's two shell halves ───────────────────────────────────────────────────

fn diagnostic_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("ohmail-diagnostic-{}-{name}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    fs::create_dir_all(&dir).expect("temp dir");
    dir
}

/// The tail is the newest lines, oldest first, reaching into `.old` when the current file is short,
/// and a read that starts inside a line drops the piece. Make [`diagnostic_tail`] skip `.old` and
/// the first assertion goes red; keep the cut piece and the second does.
#[test]
fn the_diagnostic_tail_is_the_newest_lines_across_a_rotation() {
    let dir = diagnostic_dir("tail");
    let log = dir.join(LOG_FILE_NAME);
    fs::write(dir.join(format!("{LOG_FILE_NAME}.old")), "old-1\nold-2\nold-3\n").expect("write old");
    fs::write(&log, "new-1\nnew-2\n").expect("write log");
    assert_eq!(diagnostic_tail(&log, 4, 1024), ["old-2", "old-3", "new-1", "new-2"]);
    assert_eq!(diagnostic_tail(&log, 2, 1024), ["new-1", "new-2"], "a full current file needs no .old");

    fs::write(&log, "aaaaaaaaaa\nbbbb\ncccc\n").expect("rewrite log");
    fs::remove_file(dir.join(format!("{LOG_FILE_NAME}.old"))).expect("drop old");
    assert_eq!(tail_lines(&log, 10), ["bbbb", "cccc"], "a window that starts on a line keeps it");
    assert_eq!(tail_lines(&log, 8), ["cccc"], "the cut piece of a line is not a line");
    assert_eq!(tail_lines(&log, 1024), ["aaaaaaaaaa", "bbbb", "cccc"], "a short file is read whole");
    assert!(diagnostic_tail(&dir.join("absent.log"), 5, 1024).is_empty(), "a missing log is no lines");
}

/// The save writes only the builder's own JSON, under the one name, replacing the last file.
/// Drop the `kind` check and the first refusal goes red; the positive control is the write.
#[test]
fn the_diagnostic_save_writes_the_builders_file_and_nothing_else() {
    let dir = diagnostic_dir("save");
    let good = r#"{"kind":"ohmail-diagnostics","v":1,"writtenAt":"2026-09-27T00:00:00.000Z","sections":[]}"#;
    let path = write_diagnostic_file(&dir, good).expect("the builder's file was refused");
    assert_eq!(path, dir.join(DIAGNOSTIC_FILE_NAME));
    assert_eq!(fs::read_to_string(&path).expect("read back"), good);
    assert!(!dir.join(format!("{DIAGNOSTIC_FILE_NAME}.partial")).exists(), "the partial file was left behind");

    let second = good.replace("\"v\":1", "\"v\":1,\"sections2\":[]");
    write_diagnostic_file(&dir, &second).expect("a second press was refused");
    assert_eq!(fs::read_to_string(&path).expect("read back"), second, "the second press did not replace the first");

    for refused in [r#"{"kind":"something-else"}"#, "not json", "[1,2]", r#"{"v":1}"#] {
        assert!(write_diagnostic_file(&dir, refused).is_err(), "{refused} was written");
    }
    let huge = format!(r#"{{"kind":"ohmail-diagnostics","pad":"{}"}}"#, "x".repeat(DIAGNOSTIC_FILE_MAX_BYTES));
    assert!(write_diagnostic_file(&dir, &huge).is_err(), "a file over the cap was written");
    assert_eq!(fs::read_to_string(&path).expect("read back"), second, "a refusal touched the last good file");
}

/// THE ROUTE TABLE for a new-window request, the one door a link has. Each row is the address,
/// whether a renderer reported it, and its route on the person's own click; [`by_script`] is the
/// same row asked for by a script. Mutations: route `mailto:` to the browser → the Compose rows go
/// red; drop the own-host arm → the `tauri.localhost` rows go red (they are reported, so the set
/// alone would open them); skip the set → the unreported rows go red; drop the activation check →
/// every reported row goes red under a script; check the activation before the set or the shape →
/// the unreported and shape rows go red under a script. The first rows are the positive control.
fn popup_rows() -> Vec<(String, bool, PopupRoute)> {
    use crate::rendered_links::Why;
    let browser = |u: &str| (u.to_string(), true, PopupRoute::Browser(u.to_string()));
    let unreported = |u: &str| (u.to_string(), false, PopupRoute::Refused { url: u.to_string(), why: Why::Unrendered });
    let ignored = |u: &str| (u.to_string(), false, PopupRoute::Ignored);
    let own = |u: &str| (u.to_string(), true, PopupRoute::Ignored);
    let shape = |u: &str| (u.to_string(), false, PopupRoute::Refused { url: u.to_string(), why: Why::Shape });
    let long = format!("https://example.test/{}", "a".repeat(EXTERNAL_URL_MAX));
    let bidi = "https://example.test/\u{202e}txt.exe".to_string();
    vec![
        browser("https://example.test/deactivate"),
        browser("http://example.test/"),
        browser("HTTPS://EXAMPLE.TEST/"),
        browser("https://elsewhere.test/path?q=1"),
        // A host that only CONTAINS an own-origin name is somebody else's.
        browser("https://tauri.localhost.example.test/"),
        browser("https://nottauri.localhost/"),
        // A shape the gate admits and no renderer drew: the row's probe, and a reported link's
        // neighbours.
        unreported("https://example.invalid/?data=walk-1"),
        unreported("https://example.test/deactivate?then=more"),
        unreported("https://elsewhere.test/path"),
        ("mailto:x@y.test?subject=A%26B".into(), false, PopupRoute::Compose("mailto:x@y.test?subject=A%26B".into())),
        ("MAILTO:x@y.test".into(), false, PopupRoute::Compose("MAILTO:x@y.test".into())),
        ignored("mailto:x@y.test?subject=a\u{0}b"),
        ignored("tel:+41000000000"),
        ignored("cid:part1@fixture.test"),
        ignored("file:///etc/passwd"),
        ignored("data:text/html,hi"),
        ignored("javascript:alert(1)"),
        ignored("blob:http://tauri.localhost/0000"),
        ignored("about:blank"),
        ignored("ohmail://link?code=abc"),
        ignored("tauri://localhost/x"),
        ignored("ipc://localhost/x"),
        ignored("asset://localhost/x"),
        // The app's own origin stays ignored even when a renderer reported it.
        own("http://tauri.localhost/x"),
        own("https://TAURI.localhost/#/settings"),
        own("http://ipc.localhost/"),
        own("http://asset.localhost/x"),
        own("http://someone@tauri.localhost:80/x"),
        ignored("no-scheme-at-all"),
        shape(&long),
        shape(&bidi),
        shape("https:///no-host"),
    ]
}

/// The links a table's reported rows put on screen.
fn reported_rows(rows: &[(String, bool, PopupRoute)]) -> crate::rendered_links::Rendered {
    let mut set = crate::rendered_links::Rendered::default();
    let urls: Vec<String> = rows.iter().filter(|(_, reported, _)| *reported).map(|(url, _, _)| url.clone()).collect();
    set.report("rows", &urls).expect("the table's links were refused");
    set
}

/// A row's route when a script asked: a link that would open is refused for its gesture, and
/// every other route stays as it is (a refusal names the first rule broken; compose and ignore
/// never open a browser).
fn by_script(person: &PopupRoute) -> PopupRoute {
    match person {
        PopupRoute::Browser(url) => PopupRoute::Refused { url: url.clone(), why: crate::rendered_links::Why::Gesture },
        other => other.clone(),
    }
}

#[test]
fn a_new_window_request_is_routed_by_the_one_table() {
    let rows = popup_rows();
    assert!(rows.len() >= 18, "the table lost rows: {}", rows.len());
    let set = reported_rows(&rows);
    let mut opened = 0;
    for (url, _, person) in rows {
        assert_eq!(popup_route(&url, Some(&set), Activation::Person), person, "popup_route({url:?}, Person)");
        assert_eq!(popup_route(&url, Some(&set), Activation::Script), by_script(&person), "popup_route({url:?}, Script)");
        opened += usize::from(matches!(person, PopupRoute::Browser(_)));
    }
    assert!(opened >= 6, "the table lost the rows a click opens: {opened}");
}

/// THE ROW'S PROBE: a reported link, asked for with no click, is refused; the person's click on
/// the same link opens it. Mutation: open on the set alone → red.
#[test]
fn a_reported_link_opens_on_the_persons_click_and_never_on_a_scripts() {
    let probe = "https://example.invalid/?data=walk-1";
    let mut set = crate::rendered_links::Rendered::default();
    set.report("s1", &[probe.to_string()]).expect("report");
    assert_eq!(
        popup_route(probe, Some(&set), Activation::Script),
        PopupRoute::Refused { url: probe.to_string(), why: crate::rendered_links::Why::Gesture }
    );
    assert_eq!(popup_route(probe, Some(&set), Activation::Person), PopupRoute::Browser(probe.to_string()));
    // The shell's own constant links need no report, and no script opens them either.
    let own = crate::rendered_links::OWN_LINKS[0];
    assert_eq!(popup_route(own, Some(&set), Activation::Person), PopupRoute::Browser(own.to_string()));
    assert_eq!(
        popup_route(own, Some(&set), Activation::Script),
        PopupRoute::Refused { url: own.to_string(), why: crate::rendered_links::Why::Gesture }
    );
}

/// EVERY route answers Deny, and only a routed link is handed off the UI thread, exactly
/// once, whoever asked: a script's request leaves as its refusal. Mutations watched: answer
/// `Allow` → red on every row; hand Ignored off → red on those.
#[test]
fn every_new_window_request_is_denied_and_routed_links_leave_once() {
    use std::cell::RefCell;
    let rows = popup_rows();
    let set = reported_rows(&rows);
    for (url, _, person) in rows {
        for (activation, want) in [(Activation::Person, person.clone()), (Activation::Script, by_script(&person))] {
            let jobs = RefCell::new(Vec::new());
            let response = answer::<tauri::Wry>(&url, Some(&set), activation, |route| jobs.borrow_mut().push(route));
            assert!(matches!(response, tauri::webview::NewWindowResponse::Deny), "{url:?} was not denied");
            let jobs = jobs.into_inner();
            if want == PopupRoute::Ignored {
                assert!(jobs.is_empty(), "{url:?} is ignored and still left the UI thread: {jobs:?}");
            } else {
                assert_eq!(jobs, vec![want], "{url:?} did not leave exactly once under {activation:?}");
            }
        }
    }
}

/// A MARKED LINK IS ASKED ABOUT, NEVER OPENED BY ITS PRESS ALONE: the person's press of a link a
/// surface drew as marked is held for the window's ask, in any spelling of the address; the same
/// address unmarked opens; a script's request is refused for its gesture before anything is held.
/// Mutations: no ask arm → the first rows open; the ask before the gesture → the script row asks;
/// asked by the raw string → the second spelling opens.
#[test]
fn a_marked_link_is_held_for_the_ask_and_an_unmarked_one_opens() {
    use crate::rendered_links::{Rendered, Why};
    let marked = "https://evil.example/login?x=1";
    let plain = "https://shop.example/";
    let mut set = Rendered::default();
    set.report_asking("s1", &[marked.to_string(), plain.to_string()], &[marked.to_string()]).expect("report");
    assert_eq!(popup_route(marked, Some(&set), Activation::Person), PopupRoute::Ask(marked.to_string()));
    let spelled = "HTTPS://EVIL.EXAMPLE/login?x=1";
    assert_eq!(popup_route(spelled, Some(&set), Activation::Person), PopupRoute::Ask(spelled.to_string()));
    assert_eq!(popup_route(plain, Some(&set), Activation::Person), PopupRoute::Browser(plain.to_string()));
    assert_eq!(
        popup_route(marked, Some(&set), Activation::Script),
        PopupRoute::Refused { url: marked.to_string(), why: Why::Gesture }
    );
    // Answered off the UI thread like every routed link, and denied like every request.
    let jobs = std::cell::RefCell::new(Vec::new());
    let response = answer::<tauri::Wry>(marked, Some(&set), Activation::Person, |route| jobs.borrow_mut().push(route));
    assert!(matches!(response, tauri::webview::NewWindowResponse::Deny));
    assert_eq!(jobs.into_inner(), vec![PopupRoute::Ask(marked.to_string())]);
}

/// THE HELD PRESS OPENS ONCE, BY ITS TOKEN, WITHIN ITS TIME, AND A NEWER PRESS REPLACES IT.
/// Mutations: no token check → the wrong token opens; no take → the second answer opens; no clock →
/// the stale answer opens; a queue instead of one slot → the replaced press opens.
#[test]
fn a_held_press_opens_once_by_its_token_within_its_time() {
    let held = LinkAskHeld::default();
    let t0 = Instant::now();
    let token = "0123abcd".repeat(4);
    let url = "https://evil.example/a";
    held.hold(token.clone(), url.to_string(), t0);
    assert!(held.take(&"dcba3210".repeat(4), t0).is_err(), "another token opened the held press");
    assert_eq!(held.take(&token, t0 + LINK_ASK_HOLD), Ok(url.to_string()));
    let again = held.take(&token, t0).expect_err("the held press opened twice");
    assert!(again.starts_with("ohmail: that link is no longer waiting"), "{again}");
    held.hold(token.clone(), url.to_string(), t0);
    assert!(held.take(&token, t0 + LINK_ASK_HOLD + Duration::from_secs(1)).is_err(), "a stale press opened");
    let (first, second) = ("a".repeat(32), "b".repeat(32));
    held.hold(first.clone(), "https://one.example/".to_string(), t0);
    held.hold(second.clone(), "https://two.example/".to_string(), t0);
    assert!(held.take(&first, t0).is_err(), "a replaced press opened");
    assert_eq!(held.take(&second, t0), Ok("https://two.example/".to_string()));
    assert_eq!(LINK_ASK_HOLD, Duration::from_secs(120));
}

/// The refusal a window hears carries why, in the log line's word, so the window can say whose
/// refusal it was; its address is never longer than the window's parser admits, and cut on a
/// character. Mutations: no `why` → the word rows; the opener's word for every refusal → the gate
/// rows; no cut → the bound row.
#[test]
fn a_refusal_payload_says_why_and_is_cut_to_the_gate_bound() {
    use crate::rendered_links::Why;
    for (why, word) in [(Why::Shape, "shape"), (Why::Unrendered, "unrendered"), (Why::Gesture, "gesture"), (Why::Opener, "opener")] {
        assert_eq!(
            refusal_payload("https://example.test/x", why),
            serde_json::json!({ "url": "https://example.test/x", "why": word })
        );
    }
    let long = format!("https://example.test/{}", "é".repeat(EXTERNAL_URL_MAX));
    let payload = refusal_payload(&long, Why::Unrendered);
    let cut = payload["url"].as_str().expect("the payload carries the address");
    assert!(cut.len() <= EXTERNAL_URL_MAX && cut.len() > EXTERNAL_URL_MAX - 2, "cut to {}", cut.len());
    assert!(long.starts_with(cut));
}
