import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
/* The namespace lists themselves, so the marker contract below reads the build config
   rather than a copy of it — the drift this file exists to catch. */
import viteConfig, { WINDOW_ONLY_NAMESPACES } from "../vite.config";
import { cspFor, withWindowCsp } from "../src/window-csp";
import { publicPath } from "../../../test/support/public-root.mjs";

/**
 * The Tauri shell's security posture, asserted.
 *
 * Everything ohmail Desktop promises — no network, no filesystem, no commands,
 * no remote origin — lives in four declarative files that nothing else in the
 * repository reads. A silent edit to any of them would keep every other test
 * green while the app quietly grew a capability, so they are checked here in
 * the suite that runs on every push.
 *
 * These are content assertions on config, not behaviour tests. The behaviour
 * lives in two places, and neither of them is here: `scripts/smoke.mjs` runs the
 * built bundle, and `cargo test --features local-engine` starts real processes
 * to prove the engine's lifecycle. What this file adds is the thing neither of
 * those can see — that the shipped build is compiled without any of it.
 */

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(APP, rel), "utf8");
/** One namespace out of the English catalogue — for assertions on copy the window now reads. */
const catalogue = (ns: string): Record<string, string> =>
  (JSON.parse(fs.readFileSync(path.join(APP, "../webapp/messages/en.json"), "utf8")) as
    Record<string, Record<string, string>>)[ns]!;
const readJson = (rel: string) => JSON.parse(read(rel)) as Record<string, never>;

/**
 * Rust source with its PROSE removed, so a capability census reads code rather than comments.
 *
 * This file's modules are commented at length, and those comments name the very things the
 * censuses below ban — a header explaining why two `#[tauri::command(async)]` handlers can overlap
 * is documentation, not a command declaration. Reading the raw file made one census red for a doc
 * comment and taught nobody anything.
 *
 * Block comments go whole; a line whose first non-space characters are `//` goes whole, which
 * covers `///` and `//!` too. A comment TRAILING code on a shared line is deliberately left in
 * place: removing it would need a scanner that understands Rust string literals, and leaving it
 * can only make a census fail on a mention — conservative, and the direction to fail in.
 */
const rustCode = (rs: string): string =>
  rs
    .replace(/\/\*[\s\S]*?\*\//g, "\n")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");

/**
 * EVERY SPELLING OF A RESTART a census must count: the method (`app.restart()`,
 * `request_restart()`), Tauri's public process function (`tauri::process::restart(&env)`, or
 * `process::restart` after a `use`, or a bare `restart(` once a `use` brings it in by name or by
 * glob), and the method named as a path (`AppHandle::restart(&app)`, `AppHandle::<R>::request_restart`,
 * `<AppHandle<R>>::restart`) — called or handed on as a value.
 */
const RESTART_SPELLINGS: readonly RegExp[] = [
  /\.(?:request_)?restart\(\)/g,
  /\bprocess::restart\b/g,
  /\bAppHandle(?:::<[^>]*>)?::(?:request_)?restart\b/g,
  /<\s*(?:tauri::)?AppHandle(?:<[^<>]*>)?\s*>::(?:request_)?restart\b/g,
];
/** A `use` that brings `name` from `process` into scope, by name, in a group, or by glob. */
const usesFromProcess = (code: string, name: string): boolean =>
  new RegExp(`\\buse\\s+[\\w:]*\\bprocess::(?:\\*|${name}\\b|\\{[^}]*(?:\\*|\\b${name}\\b)[^}]*\\})`).test(code);
/** `name(` called bare: not a method, not a path's last segment, not part of a longer word. */
const bareCalls = (code: string, name: string): string[] => code.match(new RegExp(`(?<![\\w.:])${name}\\(`, "g")) ?? [];
/** A `use` line names a function and calls nothing, so the spellings are read with the uses out. */
const withoutUses = (code: string): string => code.replace(/\buse\s+[^;]*;/g, "");
const restartsIn = (code: string): string[] => [
  ...RESTART_SPELLINGS.flatMap((re) => withoutUses(code).match(re) ?? []),
  ...(usesFromProcess(code, "restart") ? bareCalls(code, "restart") : []),
];
/** Every install CALL: on Windows an install is a restart too, so each one is counted, as a method
 *  or as the path `Update::install`. */
const installsIn = (code: string): string[] => code.match(/\.install\(|\bUpdate(?:::<[^>]*>)?::install\b/g) ?? [];
/** Every exit the app asks for: the method, or `AppHandle::exit` named as a path. */
const exitsIn = (code: string): string[] => code.match(/\.exit\(|\bAppHandle(?:::<[^>]*>)?::exit\b|<\s*(?:tauri::)?AppHandle(?:<[^<>]*>)?\s*>::exit\b/g) ?? [];
/** Every process exit: `process::exit(`, or a bare `exit(` once a `use` brings it in. */
const processExitsIn = (code: string): string[] => [
  ...(code.match(/\bprocess::exit\(/g) ?? []),
  ...(usesFromProcess(code, "exit") ? bareCalls(code, "exit") : []),
];
/** Every non-test `.rs` under `root` as code, subdirectories included, keyed by relative path. */
const rustSources = (root: string): Record<string, string> =>
  Object.fromEntries(
    (fs.readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".rs") && !f.endsWith("_tests.rs"))
      .map((f) => [f, rustCode(fs.readFileSync(path.join(root, f), "utf8"))]),
  );

/** "a b; c d" → { a: ["b"], c: ["d"] } */
function directives(csp: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of csp.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

describe("tauri.conf.json", () => {
  const conf = readJson("src-tauri/tauri.conf.json") as never as {
    productName: string;
    version: string;
    identifier: string;
    build: { frontendDist: string };
    app: {
      withGlobalTauri: boolean;
      windows: { label: string; minWidth: number; dragDropEnabled?: boolean; visible?: boolean; create?: boolean }[];
      security: {
        csp: string;
        freezePrototype: boolean;
        dangerousDisableAssetCspModification: boolean;
        assetProtocol: { enable: boolean; scope: string[] };
      };
    };
    bundle: {
      icon: string[];
      windows: { webviewInstallMode: { type: string }; nsis: { installMode: string } };
    };
  };

  /* A HIDDEN WINDOW IS ONLY AS GOOD AS WHAT SHOWS IT. The window is created hidden so no frame
     of the toolkit's own surface reaches the screen; without the show path that is an app with
     no window at all, so the three halves are asserted together. */
  it("creates the main window hidden, and every build has a way to show it", () => {
    const main = conf.app.windows.find((w) => w.label === "main");
    expect(main?.visible).toBe(false);
    // From the one `setup`, where the config window exists: after `build()` it does not yet, and a
    // show there found nothing and left the app invisible (measured on the guest).
    expect(read("src-tauri/src/menu.rs")).toMatch(/\.setup\([\s\S]*crate::launch_window::prepare\(app\);\s*Ok\(\(\)\)/);
    const rust = read("src-tauri/src/main.rs");
    expect(rust).not.toMatch(/launch_window::prepare/);
    expect(rust).toMatch(/#\[cfg\(not\(feature = "local-engine"\)\)\]\s*\{\s*builder = launch_window::attach\(builder\);/);
    expect(read("src-tauri/src/launch_window.rs")).toMatch(/arm_fallback\(launch, FALLBACK,/);
    expect(read("src/main.tsx")).toMatch(/if \(!secondary\) \{\s+reportWindowReady\(\);/);
  });

  /* ONE MAIN WINDOW, BUILT IN THE ONE SETUP AND GATED ONCE IT EXISTS — a link leaves only as the
     webview's own new-window request on the person's click (`link_gate.rs`). Mutations watched
     red: `create: false` dropped (Tauri builds a second `main` and the launch refuses); the build
     moved below `renderer_recovery::arm` (the watch arms before the window exists); tauri's
     `window.open` door attached beyond macOS (every request routed twice); the gate armed before
     `build()` (no window to arm). */
  it("builds the main window in the setup, first, locked, and arms the gesture gate after it", () => {
    const main = conf.app.windows.find((w) => w.label === "main");
    expect(main?.create, "Tauri would build the main window a second time").toBe(false);
    const menu = rustCode(read("src-tauri/src/menu.rs"));
    expect(menu).toMatch(/\.setup\(\|app\| \{\s*build_main_window\(app\)\?;\s*crate::renderer_recovery::arm\(app\.handle\(\)\);/);
    const build = menu.slice(menu.indexOf("fn build_main_window"));
    // Born inside the navigation lock (`navigation.rs`), with no door: the window stays on the
    // app's own pages and a refused address goes nowhere.
    expect(build).toMatch(
      /crate::navigation::lock\(\s*tauri::WebviewWindowBuilder::from_config\(app\.handle\(\), config\)\?,\s*app\.config\(\),\s*\);/,
    );
    expect(build).toMatch(
      /#\[cfg\(all\(feature = "local-engine", target_os = "macos"\)\)\]\s*let builder = \{\s*let builder = builder\.on_new_window\(crate::engine::on_new_window\(app\.handle\(\)\.clone\(\)\)\);/,
    );
    expect(build).toMatch(
      /builder\.build\(\)\?;\s*#\[cfg\(feature = "local-engine"\)\]\s*crate::link_gate::arm\(app\.handle\(\)\);\s*#\[cfg\(all\(feature = "local-engine", target_os = "linux"\)\)\]\s*crate::dropped_files::arm\(app\.handle\(\)\);\s*Ok\(\(\)\)/,
    );
  });

  it("is ohmail, at the release version, under its own identifier", () => {
    expect(conf.productName).toBe("ohmail");
    // Bare — and now bare EVERYWHERE, not only here. The `-preview` suffix used
    // to hang off package.json and Info.plist to mark "this build cannot update
    // itself yet"; this build ships the auto-updater, so the suffix is retired
    // and the whole product is `0.5.0`. "Beta" is the channel name, never a
    // semver suffix. The MSI bundler rejects a pre-release identifier anyway,
    // and this number reaches the installer filenames (`ohmail_0.5.0_amd64.deb`).
    //
    // 0.5.0 rather than another 0.4.0: 0.4.0 shipped as an interface-only
    // preview, and reusing the number would leave the two sets of checksums
    // ambiguous about which artifact they describe. A version is how a
    // downloader names what they have.
    //
    // THIS LINE IS A TWELFTH STATING PLACE, and the count moves whenever a
    // stating place joins: it read ELEVENTH until apps/mobile/README.md's About
    // row joined the census below, and TENTH before apps/mobile/app.json joined.
    // Found the expensive way at the 0.13.0 bump: the files were edited, the
    // census went red here, and the number a release moves is one more than a
    // checklist nobody has re-counted. It is kept as a literal rather than read
    // from the file it is asserting — an assertion that reads its own subject
    // asserts nothing — so it MUST be bumped by hand with the rest. Every
    // release.
    expect(conf.version).toBe("2.2.60");
    expect(conf.identifier).toBe("io.ohmail.desktop");
  });

  // The version is written in five places and, now that `-preview` is retired,
  // in ONE spelling: bare in tauri.conf.json, Cargo.toml, Cargo.lock,
  // package.json, and Info.plist's CFBundleShortVersionString. A release bumps
  // them together by hand; bumping four of five is the easy mistake, and it
  // ships an installer whose filename disagrees with the tag it was cut from. So
  // the NUMBER is asserted to be one number, whatever it is — this test does not
  // care which version, only that nothing was left behind.
  it("carries one version number, one spelling, everywhere", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(APP, "package.json"), "utf8")) as {
      version: string;
    };
    const cargo = fs.readFileSync(path.resolve(APP, "src-tauri/Cargo.toml"), "utf8");
    const lock = fs.readFileSync(path.resolve(APP, "src-tauri/Cargo.lock"), "utf8");
    const plist = fs.readFileSync(
      publicPath("Resources/Info.plist"),
      "utf8",
    );
    const shortVersion = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(
      plist,
    )?.[1];

    /* THE RETIRED `-preview` SUFFIX IS A CLAIM, NOT DECORATION. It used to mark
     * "this build cannot update itself"; the auto-updater now ships, so the
     * suffix is gone and every place carries the bare number. Re-adding
     * `-preview` to any of these — or dropping the bare number out of step —
     * has to fail here and be argued, exactly as dropping the suffix did. */
    expect(pkg.version).toBe(conf.version);
    // Info.plist belongs to the macOS packaging, but the two apps ship one
    // release: its short-version string must be the same bare number.
    expect(shortVersion).toBe(conf.version);
    // The crate the installers are built from, and the lockfile the mirror
    // publishes so a stranger can reproduce them.
    expect(cargo).toContain(`\nversion = "${conf.version}"\n`);
    expect(lock).toContain(`name = "ohmail"\nversion = "${conf.version}"\n`);
  });

  /**
   * THE PLACES A STRANGER READS THE VERSION, WHICH THE CENSUS ABOVE DOES NOT OPEN.
   *
   * The test above covers the five MACHINE-READABLE statements — the ones a build reads. It does
   * not open the five places a PERSON reads, and those are the ones a download lands on: the two
   * sentences in this app's README that spell the number out, the download badge at the top of the
   * public README, the changelog's own heading and link references, and the About row in
   * apps/mobile/README.md. A release that bumps the five and leaves any of these behind ships an
   * installer whose filename disagrees with the page offering it, and the suite that exists to stop
   * exactly that reports green.
   *
   * This was found by review during the 0.12.2 release: the comment above claims the census
   * prevents a partial bump, and for four of nine stating places it did not. The claim is the thing
   * under test, so the test is widened rather than the comment softened.
   *
   * The changelog is asserted only to CONTAIN a section for the current version — a changelog is
   * append-only history, so every earlier version legitimately appears in it, and pinning the
   * newest heading by position would fail the moment an Unreleased section grows.
   */
  it("states the same version everywhere a person reads it", () => {
    const v = conf.version;
    const read = (rel: string) => fs.readFileSync(path.resolve(APP, rel), "utf8");
    const appReadme = read("README.md");
    const pubReadme = fs.readFileSync(publicPath("README.md"), "utf8");
    const changelog = fs.readFileSync(publicPath("CHANGELOG.md"), "utf8");

    /* The desktop README states the number twice, and ONLY these two sentences are statements —
     * a bare `x.y.z` anywhere else in that file is illustration, not a claim about this build
     * (the CFBundleVersion passage argues about a hypothetical `0.8.0` bundle being read as a
     * downgrade, and that number must not move with the release). So each stating sentence is
     * matched by its own words and the captured number compared, rather than sweeping the file
     * for semvers — which is what this assertion did in its first draft, and it went red on that
     * very passage. Matching the sentence also means deleting one fails here rather than passing
     * vacuously. */
    const statements: [string, RegExp][] = [
      ["the \"every place it is written\" sentence",
        /The version is \*\*`(\d+\.\d+\.\d+)`\*\*, bare, in every place it is written/],
      ["the CFBundleShortVersionString sentence",
        /`CFBundleShortVersionString` is `(\d+\.\d+\.\d+)` and is what the app/],
    ];
    for (const [what, re] of statements) {
      const found = re.exec(appReadme)?.[1];
      expect(found, `apps/desktop/README.md no longer carries ${what}`).toBeTruthy();
      expect(found, `apps/desktop/README.md states ${found} in ${what}`).toBe(v);
    }

    // The download badge is what the public README offers people; a stale one advertises the
    // previous release from a page whose link resolves to this one.
    const badge = /img\.shields\.io\/badge\/download-v([^-]+)-/.exec(pubReadme)?.[1];
    expect(badge, "the public README has no download badge to check").toBeTruthy();
    expect(badge).toBe(v);

    // The changelog needs a section for this release and a link reference that resolves to its
    // tag; the Unreleased comparison has to start from this release, not the one before it.
    expect(changelog, `no changelog section for ${v} — the dated heading is written at the release freeze, so this case is red from the version bump until the changelog is folded. Do not add the heading early: the Flathub metainfo is derived from it.`).toContain(`## [${v}] — `);
    expect(changelog, `no changelog link reference for ${v} — the dated heading is written at the release freeze, so this case is red from the version bump until the changelog is folded. Do not add the heading early: the Flathub metainfo is derived from it.`)
      .toContain(`[${v}]: https://github.com/trafficflowhq/ohmail/releases/tag/v${v}`);
    expect(changelog, "the Unreleased comparison does not start at this release")
      .toContain(`[Unreleased]: https://github.com/trafficflowhq/ohmail/compare/v${v}...HEAD`);

    /* THE PHONE'S OWN STATING PLACE, which nothing moved and nothing read.
     *
     * apps/mobile/README.md's route table spells out what the Settings About block renders —
     * `Version <expo.version> (<build number>)`, the string `copy.buildVersionWithCode` builds. It
     * is not in the version census the bump script walks, so it stayed on the previous release
     * while every other site moved, and the 0.15.0 bump only caught it because a person read the
     * file. A stating place whose correctness is luck is the shape this census exists to remove.
     *
     * The number it must agree with is the one THE ARTIFACT CARRIES — apps/mobile/app.json, which
     * `Constants.expoConfig` reads at runtime — and not this app's version. The two platforms are
     * deliberately allowed to differ in the PATCH component (0.14.2 shipped no phone payload, so
     * expo.version stayed at 0.14.1 while the desktop moved), and an assertion of equality with
     * `conf.version` would refuse that legitimate release. What is not allowed is a different
     * FEATURE release, which is the same rule the "at or behind the workspace" test below states
     * for the desktop — so major.minor is compared and the patch is not.
     *
     * The build number is asserted across all three places it is written, because Android's
     * `versionCode` is an integer, iOS's `buildNumber` a string, and the README states one figure:
     * a pair that has drifted makes the README true of one platform and false of the other. */
    const mobileReadme = read("../mobile/README.md");
    const mobile = JSON.parse(read("../mobile/app.json")) as {
      expo: { version: string; ios: { buildNumber: string }; android: { versionCode: number } };
    };
    const about = /`Version (\d+\.\d+\.\d+) \((\d+)\)`/.exec(mobileReadme);
    expect(about, "apps/mobile/README.md no longer states `Version x.y.z (n)` for the About block")
      .toBeTruthy();
    const [, mobileVersion, mobileBuild] = about!;
    expect(mobileVersion, `apps/mobile/README.md states ${mobileVersion}, which the artifact does not carry`)
      .toBe(mobile.expo.version);
    expect(mobileBuild, "the README's build number is not app.json's android.versionCode")
      .toBe(String(mobile.expo.android.versionCode));
    expect(mobile.expo.ios.buildNumber, "ios.buildNumber and android.versionCode disagree, so the README is true of one platform only")
      .toBe(String(mobile.expo.android.versionCode));
    const feature = (n: string) => n.split(".").slice(0, 2).join(".");
    expect(feature(mobileVersion), "the phone and the desktop are on different feature releases")
      .toBe(feature(v));
  });

  /**
   * THE DESKTOP MAY LAG THE WEB, BUT ONLY WITHIN THE SAME FEATURE RELEASE.
   *
   * The web app deploys continuously and the installers are cut by hand, so the two numbers are
   * genuinely allowed to differ for a while: the workspace can be at `0.7.1` while the shipped
   * `.dmg` is still `0.7.0`, and forcing them equal would mean re-cutting five files and three
   * installers for every web fix.
   *
   * What is NOT allowed is either of the two ways that freedom turns into a lie:
   *
   *  · **The desktop ahead of the workspace.** An installer whose version is a release the
   *    source tree has not reached names something that does not exist.
   *  · **A different feature release.** `0.7.x` against `0.8.x` means the two are no longer the
   *    same product at different patch levels, and a bug report citing "0.7.0" could be about
   *    either. The patch component is where the drift is allowed to live and nowhere else.
   *
   * The comparison is on the ROOT manifest, which is the one place the release number is stated
   * for the whole workspace — the same file the web build inlines for its About pane, so the
   * number a person reads there and the number this test compares against cannot diverge.
   */
  it("is at or behind the workspace release, within the same feature version", () => {
    const root = JSON.parse(
      fs.readFileSync(path.resolve(APP, "../../package.json"), "utf8"),
    ) as { version?: string };
    expect(root.version, "the root package.json states no release version").toBeTruthy();

    const parse = (v: string): [number, number, number] => {
      const parts = v.split(".").map((n) => Number(n));
      expect(parts, `unparseable version ${v}`).toHaveLength(3);
      for (const n of parts) expect(Number.isInteger(n), `unparseable version ${v}`).toBe(true);
      return parts as [number, number, number];
    };

    const [wMajor, wMinor, wPatch] = parse(root.version!);
    const [dMajor, dMinor, dPatch] = parse(conf.version);

    expect(`${dMajor}.${dMinor}`, "desktop and workspace are on different feature releases")
      .toBe(`${wMajor}.${wMinor}`);
    expect(dPatch, "the desktop is ahead of the workspace release").toBeLessThanOrEqual(wPatch);
  });

  /**
   * ONE IDENTIFIER FOR ONE APP, AND IT USED TO BE TWO.
   *
   * This config carried `io.ohmail.desktop.tauri` — a suffix that existed to keep two builds of
   * one product distinguishable to LaunchServices while both could be installed. The cost of that
   * suffix turned out to be larger than the problem it solved, because the identifier is not only
   * a name:
   *
   *  · it is where the app's data directory goes. `app_data_dir()` resolves through it, so the
   *    suffixed build addressed a DIFFERENT directory from the macOS client's — meaning a user
   *    with mail in one would find an empty mailbox in the other, and closing that gap would need
   *    a migration written, tested and kept for ever;
   *  · it is what an update replaces. An installer that hands over to another build of the same
   *    app has to be the same app, and two identifiers are two apps.
   *
   * So the two agree, deliberately. They are one product with one install, and the local checks
   * that used to depend on running both at once are not worth a permanent fork in every path the
   * app touches.
   */
  it("keeps the previous client's bundle identifier, because it is the same install", () => {
    const plist = fs.readFileSync(
      publicPath("Resources/Info.plist"),
      "utf8",
    );
    const macOsId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
    expect(macOsId).toBe("io.ohmail.desktop");
    expect(conf.identifier).toBe(macOsId);
    // …and specifically not the suffixed form, so re-adding the fork has to be argued here.
    expect(conf.identifier).not.toMatch(/\.tauri$/);
  });

  it("embeds a local bundle — never a URL", () => {
    expect(conf.build.frontendDist).toBe("../dist");
    expect(JSON.stringify(conf.build)).not.toMatch(/https?:\/\/(?!localhost)/);
  });

  it("locks the CSP down to the bundle, with no connections at all", () => {
    const d = directives(conf.app.security.csp);
    expect(d["default-src"]).toEqual(["'self'"]);
    expect(d["script-src"]).toEqual(["'self'"]);
    expect(d["connect-src"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["frame-src"]).toEqual(["'self'"]);
    // One worker, pdf.js's, a file of the bundle (`src/window-pdfjs.ts`), so a PDF previews in
    // the window as on the web. `'self'` alone: no blob:, no data:, no scheme. The worker reaches
    // nothing because the shell answers its script with `default-src 'none'` (`navigation.rs`).
    expect(d["worker-src"]).toEqual(["'self'"]);
    expect(d["base-uri"]).toEqual(["'none'"]);
    expect(d["form-action"]).toEqual(["'none'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    // img-src allows data: for the inline SVG/avatar art and blob: for the attachment
    // preview; nothing remote. The blob: entry is the named consumer, not a loosening:
    // `AttachmentPreview` renders a ready image as `<img src={objectUrl}>`, where the URL is
    // minted (engine.ts) from the engine's own retained, type-downgraded Blob — and without
    // blob: here the webview refused the render, so a PNG preview on the desktop was the
    // overlay's header over an empty stage (owner-reported). The widening admits pixels the
    // app already holds and nothing else: a blob: URL is this document's own memory (no
    // request leaves — connect-src gains nothing), an <img> executes nothing (SVG script does
    // not run in one, and the engine types an SVG blob as octet-stream regardless), and the
    // browser client has shipped the same three sources from day one
    // (security-headers.ts: "img-src 'self' data: blob:"), as does the host door
    // (host-static.ts HOST_CLIENT_CSP). The desktop window was the one surface that lagged.
    // The preview scheme, in its two spellings (Windows serves a webview scheme as
    // http://<scheme>.localhost): a previewed image the shell staged on disk, served by token
    // (`attachment_preview.rs`), so its bytes never cross the command channel as a JSON array.
    // It is the one http origin in the policy. WebView2 answers it from the shell's handler; on
    // Linux and macOS nothing builds that URL, and no sender data reaches an app-document image.
    expect(d["img-src"]).toEqual(["'self'", "data:", "blob:", "attachment-preview:", "http://attachment-preview.localhost"]);
    expect(conf.app.security.csp.replace(" http://attachment-preview.localhost;", ";")).not.toMatch(/https?:/);
    expect(conf.app.security.csp).not.toMatch(/\*/);
  });

  it("admits blob: for images and for NOTHING else — the preview's widening stays minimal", () => {
    // The regression this pins is directional: the fix for the blank image preview must never
    // creep into a directive where blob: means a document, a script or a worker — those are
    // the execution shapes `AttachmentPreview`'s header forbids, and the frame and worker origin limits /
    // `object-src 'none'` / `worker-src 'self'` above are load-bearing for it.
    const d = directives(conf.app.security.csp);
    for (const [directive, sources] of Object.entries(d)) {
      if (directive === "img-src") continue;
      expect(sources, `${directive} admits blob:`).not.toContain("blob:");
      // …and the preview scheme the same way: a staged attachment is a picture, never a
      // document, a connection, a script or a frame.
      expect(sources.join(" "), `${directive} admits the preview scheme`).not.toMatch(/attachment-preview/);
    }
  });

  it("keeps the escape hatches shut", () => {
    expect(conf.app.withGlobalTauri).toBe(false);
    expect(conf.app.security.freezePrototype).toBe(true);
    expect(conf.app.security.dangerousDisableAssetCspModification).toBe(false);
    expect(conf.app.security.assetProtocol.enable).toBe(false);
    expect(conf.app.security.assetProtocol.scope).toEqual([]);
  });

  it("declares one window that stays clean to 390px", () => {
    expect(conf.app.windows).toHaveLength(1);
    expect(conf.app.windows[0]!.label).toBe("main");
    expect(conf.app.windows[0]!.minWidth).toBe(390);
  });

  it("hands drag-and-drop to the web page, not to Tauri's native handler", () => {
    // ABSENT KEY ⇒ DANGEROUS DEFAULT. `dragDropEnabled` defaults to TRUE
    // (tauri-utils config.rs: `#[serde(default = "default_true")] pub
    // drag_drop_enabled`), and true is the setting that BREAKS the app. With it
    // on, Tauri installs a native drag handler whose callback returns `true`
    // unconditionally (tauri-runtime-wry lib.rs, in `with_drag_drop_handler`),
    // and that return value is "I consumed this drag":
    //
    //   · macOS/WKWebView — wry's `draggingEntered:`/`performDragOperation:`
    //     overrides only fall through to `super` when the callback returns
    //     false. Returning true means the OS default never runs, so the page
    //     never receives `dragenter`/`dragover`/`drop`.
    //   · Windows/WebView2 — wry installs an IDropTarget and calls
    //     `SetAllowExternalDrop(false)`, which blocks HTML5 file drops outright.
    //     Tauri's own doc comment on the field says as much: "Disabling it is
    //     required to use HTML5 drag and drop on the frontend on Windows."
    //
    // Two shipping gestures are plain HTML5 drag-and-drop and die with it:
    // dropping a file from the desktop onto an open compose, and dragging a
    // recipient chip between the To/Cc/Bcc rows. (Dragging a list row onto the
    // rail survives either way — it is built on pointer events for exactly this
    // reason.) Nothing in this app listens for Tauri's drag events, so there is
    // no second consumer to lose by turning the native handler off.
    //
    // The key is therefore asserted PRESENT and false. Deleting the line is not
    // a no-op that a diff makes obvious; it is a silent return to the broken
    // default, which is why absence fails here rather than being tolerated.
    expect(conf.app.windows[0]!.dragDropEnabled).toBe(false);
  });

  it("builds Windows installers that never download the WebView2 runtime", () => {
    // Tauri's DEFAULT is downloadBootstrapper: a WiX custom action running
    // `powershell … Invoke-WebRequest https://go.microsoft.com/fwlink/…` in the
    // .msi, and NSISdl::download in the -setup.exe. Both fire at install time
    // on a machine without WebView2 — which would make "it cannot reach the
    // network" false of the thing a stranger actually downloads. The key is
    // easy to lose in a config merge and impossible to see in a diff of the
    // built installer, so it is asserted here as well as in the mirror's CI.
    expect(conf.bundle.windows.webviewInstallMode).toEqual({ type: "skip" });
    // The one bundled mode that also does not download is offlineInstaller,
    // and it costs 127 MB. If someone ever wants it, this line is the
    // conversation.
    expect(conf.bundle.windows.nsis.installMode).toBe("currentUser");
  });

  it("ships the oh. icon family", () => {
    expect(conf.bundle.icon).toContain("icons/icon.ico");
    expect(conf.bundle.icon).toContain("icons/icon.icns");
    for (const rel of conf.bundle.icon) {
      expect(fs.existsSync(path.join(APP, "src-tauri", rel))).toBe(true);
    }
  });
});

describe("capabilities", () => {
  /**
   * TWO FILES NOW, AND THE POINT IS WHAT EACH ONE MAY DO — ASSERTED TOGETHER.
   *
   * A file in `capabilities/` is compiled into EVERY build, so anything written here is carried by
   * the published preview too. There used to be exactly one, `main.json`, granting nothing. The
   * auto-updater adds a SECOND, `updater.json`, and this test would have gone red on
   * `toEqual(["main.json"])` — a deliberate break, rewritten here rather than made to pass:
   *
   *  · `main.json` still grants the MAIN window nothing. `"permissions": []`. This is the empty-grant
   *    lock, and it is the first thing checked — the whole updater design exists to keep it true.
   *  · `updater.json` grants the transient `updater` window EXACTLY one permission,
   *    `core:event:allow-listen`, so it can HEAR the `updater://progress` event and do nothing else.
   *    No `allow-emit` (it cannot make the shell hear anything), no other `core:` permission, no
   *    command. It is scoped to the `updater` window and touches no other.
   *
   * The engine build's runtime grant (`LOCAL_ENGINE_CAPABILITY` in `engine.rs`) is separate and
   * unchanged — it lives in a module the preview does not compile.
   */
  it("grant the main window nothing and the updater window only event-listen", () => {
    const files = fs.readdirSync(path.join(APP, "src-tauri/capabilities")).sort();
    // Exactly these two — a THIRD capability file appearing must fail here until someone decides
    // which window it is for and what it may do.
    expect(files).toEqual(["main.json", "updater.json"]);

    // The main window: still empty. The lock the whole Rust-side updater exists to preserve.
    const main = readJson("src-tauri/capabilities/main.json") as never as {
      windows: string[];
      permissions: unknown[];
    };
    expect(main.windows).toEqual(["main"]);
    expect(main.permissions).toEqual([]);

    // The updater window: exactly one receive-only event permission, and nothing else.
    const updater = readJson("src-tauri/capabilities/updater.json") as never as {
      windows: string[];
      permissions: string[];
    };
    expect(updater.windows).toEqual(["updater"]);
    expect(updater.permissions).toEqual(["core:event:allow-listen"]);
    // Spelled out as well as compared, so a reworded set still has to face each claim: it may
    // listen, it may NOT emit, and it gains no other core API (filesystem, shell, window, updater).
    expect(updater.permissions).toContain("core:event:allow-listen");
    expect(updater.permissions).not.toContain("core:event:allow-emit");
    for (const p of updater.permissions) {
      expect(p).toBe("core:event:allow-listen");
    }
  });
});

describe("the Rust side", () => {
  const main = read("src-tauri/src/main.rs");
  const cargo = read("src-tauri/Cargo.toml");

  it("hand-rolls no command, no socket, no process in the always-compiled file", () => {
    // main.rs is compiled into every build, so what it does NOT contain is a
    // property of the shipped binary. It registers no webview command, and it
    // opens no socket and no process itself — the updater's one network request
    // goes through `tauri-plugin-updater` (see "the auto-updater" below), not
    // through a client hand-rolled here.
    expect(main).not.toMatch(/invoke_handler/);
    expect(main).not.toMatch(/std::(fs|net|process)/);
    expect(main).not.toMatch(/reqwest|hyper|tokio::net/);
  });

  it("depends on tauri plus exactly six plugins, only two of which ship, defaults minus compression", () => {
    expect(cargo).toMatch(/^tauri = \{ version = "2", default-features = false, features = \[$/m);
    // Uncompressed embedding is what makes `strings <installer> | grep http`
    // a real audit rather than a look at a brotli blob.
    expect(cargo).not.toMatch(/"compression"/);
    // The plugins are an ALLOW-LIST, not "none": a SIXTH `tauri-plugin-` appearing must fail
    // this until someone decides it belongs. Scanned over the runtime `[dependencies]` only —
    // `[dev-dependencies]` never ship in the binary.
    const depsStart = cargo.indexOf("[dependencies]");
    const devStart = cargo.indexOf("[dev-dependencies]");
    const runtime = cargo.slice(depsStart, devStart >= 0 ? devStart : undefined);
    const plugins = [...runtime.matchAll(/^(tauri-plugin-[a-z-]+)\b/gm)].map((m) => m[1]).sort();
    expect(plugins).toEqual([
      // Start-at-login, for host mode's always-on role — reached only through the shell's own
      // autostart commands, and enabled only by `local-engine`, like the keystore.
      "tauri-plugin-autostart",
      // `ohmail://`, and the two halves it needs: one registers the scheme and delivers an
      // activation, the other makes that activation reach the copy of the app that is already
      // running instead of launching a second one holding the link.
      "tauri-plugin-deep-link",
      "tauri-plugin-dialog",
      "tauri-plugin-notification",
      "tauri-plugin-single-instance",
      "tauri-plugin-updater",
    ]);
    /* AND FOUR OF THEM ARE NOT IN THE PUBLISHED PREVIEW. The notification centre is reached only
       from the engine build's `notify` command, the two scheme plugins only from a sign-in the
       preview does not have, and the autostart registration only from host mode — all four are
       optional and enabled by `local-engine`. Asserting the plugin list alone would have let an
       unconditional dependency in under a name that looks the same in a diff, which for the
       scheme plugins would mean the preview REGISTERING `ohmail://` on a machine and then
       answering nothing on it — and for autostart, the preview being able to register itself to
       start with somebody's computer. */
    expect(cargo).toMatch(/^tauri-plugin-notification = \{ version = "2", optional = true \}$/m);
    expect(cargo).toMatch(/^tauri-plugin-deep-link = \{ version = "2", optional = true \}$/m);
    expect(cargo).toMatch(/^tauri-plugin-autostart = \{ version = "2", optional = true \}$/m);
    expect(cargo).toMatch(
      /^tauri-plugin-single-instance = \{ version = "2", features = \["deep-link"\], optional = true \}$/m,
    );
    expect(runtime, "tauri-plugin-dialog must stay unconditional — it ships in every build")
      .toMatch(/^tauri-plugin-dialog = "2"$/m);
    /* THE UPDATER SHIPS IN EVERY BUILD TOO, at 2.12 or later (its Windows install answers an
       installer that did not start) and with the feature set 2.10.1 shipped: `system-proxy`, on
       by default since 2.11.0, would route the update request through the system's proxy. */
    expect(runtime, "tauri-plugin-updater must stay unconditional, at 2.12, with the pinned features")
      .toMatch(/^tauri-plugin-updater = \{ version = "2\.12", default-features = false, features = \["rustls-tls", "zip"\] \}$/m);
    // No HAND-ROLLED HTTP client is declared. `tauri-plugin-updater` pulls
    // `reqwest` in transitively — that is the one HTTP client in the binary, and
    // it is reached only from `updater.rs` — but nothing here declares one.
    // Line-anchored so the header comment naming reqwest/hyper does not trip it.
    expect(cargo).not.toMatch(/^(reqwest|hyper|ureq|curl)\b/m);
  });

  /**
   * EVERY .rs FILE IS NAMED HERE, AND THAT IS THE POINT.
   *
   * The rules below are per-file, so a rule is only worth what the file list is worth: a
   * `src/spawn.rs` added tomorrow would be governed by nothing, and every assertion in this
   * describe would stay green while the shell grew a capability. Adding a file therefore fails
   * this test until somebody decides which rules it lives under.
   */
  it("contains exactly the native modules listed here", () => {
    const files = fs.readdirSync(path.join(APP, "src-tauri/src")).sort();
    expect(files).toEqual([
      // THE CALENDAR'S ALERTS, SET AHEAD: one account's alerts as the window hands them over, read
      // closed (numbers, ids, a label of three forms; a member too many refuses the set), kept in a
      // book that is asked again at each alert's minute whether the mailbox served is still the one
      // the set was made under, and worded by the shell. ALWAYS compiled and Tauri-free: it opens,
      // spawns, reads and sends nothing; the command that fills the book and the thread that shows
      // an alert are `engine.rs`'s, under `local-engine`. Its tests read the window's two tables of
      // cases and its catalogue.
      "alerts.rs",
      "alerts_tests.rs",
      // HOW MANY ALLOCATOR ARENAS THIS APP'S PROCESSES MAY HAVE. glibc gives a contending
      // thread its own 64 MiB arena and the webview's process runs dozens of threads; five of
      // them held a quarter of the renderer on the measured guest. The cap is an environment
      // variable because the process that holds that memory is a CHILD, and it is written as the
      // first statement of `main` because writing the environment of a threaded process is a
      // race. Linux only: no other platform reads it.
      "allocator_arenas.rs",
      "allocator_arenas_tests.rs",
      // EVERY FILE THE UPDATE FLOW WRITES: a verified release staged beside the AppImage, the
      // record naming it, and Settings' install policy — each through a `.part`, an fsync and a
      // rename, the image replaced by one rename and never written in place. ALWAYS compiled: every
      // build's AppImage press replaces by rename. `updater.rs` still writes nothing itself.
      "appimage_stage.rs",
      "appimage_stage_tests.rs",
      // ATK key listeners, under gtk_text_dpi's rules: Linux only, ALWAYS compiled, not feature-gated.
      "atk_key_listeners.rs",
      "atk_key_listeners_tests.rs",
      // THE IN-APP PREVIEW'S BYTES, KEPT OUT OF THE WINDOW'S SCRIPT: the staged-image table, the
      // `attachment-preview` scheme that serves it by token (main window, GET, four raster types,
      // real parent == the staging folder), and the two commands. Compiled only under
      // `local-engine`; its reach is pinned in "the preview's reach" below.
      "attachment_preview.rs",
      "attachment_preview_tests.rs",
      // Opening calendar files as proposals adds one local reader for an OS-delivered file.
      "calendar_file.rs",
      // The calendar-file tests were split out of the reader into their own Rust module.
      "calendar_file_tests.rs",
      // Which door this install came in by, and the environment each one composes. Compiled only
      // under `local-engine`, like `engine.rs` — asserted below, because a feature-off shell
      // configures nothing and must carry no way to.
      "config.rs",
      "config_tests.rs",
      // The OS's default mail app: a read of the current handler and a request that takes each
      // platform's own sanctioned path (macOS consent dialog, the Windows Settings page, Linux
      // xdg-settings) — never a registry write; the module states the rule and its tests pin
      // the argv tables and the closed vocabulary. Compiled only under `local-engine`.
      "default_mail.rs",
      "default_mail_tests.rs",
      // FILES DROPPED ON THE WINDOW FROM ANOTHER PROGRAM: the webview's own `drag-data-received` and
      // `drag-drop`, read and paired and never handled, hold a drop only from another program (a
      // page's own drag has this webview as its source); the window takes it once within ten
      // seconds with no argument and reads each file in 1 MiB chunks by the take's token. Each file
      // is opened once, read-only and non-blocking, and only a regular file up to the send ceiling
      // is read; no command names a path and its one log line carries counts. Compiled only under
      // `local-engine`; only Linux arms it.
      "dropped_files.rs",
      "dropped_files_tests.rs",
      "engine.rs",
      "engine_tests.rs",
      // WHO DRAWS THE FRAME — the app, or the compositor. On a tiling Wayland compositor the
      // compositor owns every window's geometry and draws its own border, so ohmail draws
      // neither a title bar nor a menu bar there; everywhere else nothing changes. ALWAYS
      // compiled, unlike most of the list: the answer decides whether this binary builds a menu
      // bar at all, which is not a feature-gated question. Pure and Tauri-free — the decision is
      // a value its tests drive against a real Omarchy session's environment and this project's
      // own GNOME one, and `menu.rs` performs it from the binary's single `setup`.
      "frame.rs",
      "frame_tests.rs",
      // GTK'S TEXT DPI, PINNED AT 96 IN BOTH DIRECTIONS (issue #14): the policy as a pure function,
      // applied from `main` once GTK is up and before the first web context, so the desktop's
      // text-scaling-factor never reaches WebKit's canvas. Linux only; the monitor's scale is not
      // touched. Reads and writes one GTK setting and nothing else.
      "gtk_text_dpi.rs",
      "gtk_text_dpi_tests.rs",
      // Host mode: publishing the engine's loopback door to the user's own tailnet — the
      // setting, the tailscale invocations (serve, never funnel — mutation-pinned in its own
      // tests), the tray and close-to-hide lifecycle, start-at-login. Compiled only under
      // `local-engine`, asserted below; its own boundary rules are the "host mode's reach"
      // test in this file.
      "host.rs",
      "host_tests.rs",
      // WHAT A RESTART HANDS THE NEW COPY. ALWAYS compiled: the update's restart and the renderer's
      // relaunch both mark the descriptors this launch was handed close-on-exec first, so the new
      // AppImage does not keep the old one's keep-alive. It reads `/proc/self/fd`, calls `fcntl`
      // on descriptors it already holds, and opens, writes and spawns nothing; its tests spawn.
      "inherited_fds.rs",
      "inherited_fds_tests.rs",
      // HOW EACH WEB PROCESS ENDED, AND WHAT OTHER CODE SAID. Compiled only under `local-engine`,
      // real on Linux only. It holds a pidfd per web process and reads its exit with `WNOWAIT`
      // (never reaping, signalling or tracing it), and points fd 2 at `stderr.log` beside the log,
      // while the shell's own lines, the browser and a restart keep the launch's stderr.
      "last_words.rs",
      "last_words_tests.rs",
      // THE WINDOW OPENS HIDDEN AND IS SHOWN ON ITS OWN CANVAS. ALWAYS compiled: every build opens
      // the same hidden window, and a build without a way to show it is an invisible app. The
      // engine build shows it on the page's report, the preview on the document's load, and both
      // at a bound. It writes one file, the kept canvas, under the app's own data directory.
      "launch_window.rs",
      "launch_window_tests.rs",
      // THE ENGINE'S MENU OVER A LETTER: whether a right-click the page did not answer was inside a
      // letter's frame, which runs no script, and the point the page then opens its own menu at. It
      // emits one event and keeps one bool per window. Compiled only under `local-engine`.
      "letter_menu.rs",
      "letter_menu_tests.rs",
      // THE GESTURE GATE: each engine's new-window hook, which opens a link only on a click or a key
      // press the webview itself counted as the person's — WebKitGTK's `is_user_gesture`,
      // WebView2's `IsUserInitiated`, and on macOS a navigation delegate in front of wry's that
      // answers a new window with the live `javaScriptCanOpenWindowsAutomatically` (off) and
      // forwards every other selector. It spawns nothing itself: every request ends at the
      // engine's one door and is denied. Compiled only under `local-engine`, like `engine.rs`.
      "link_gate.rs",
      "link_gate_macos.rs",
      "link_gate_tests.rs",
      "main.rs",
      // THE MAIN WINDOW, built with its remembered place (window_bounds.rs).
      "main_window.rs",
      // The menu bar — the one piece of interface this process draws, and the ONLY file that may
      // install one: a menu goes in through `Builder::setup`, and a second `setup` on the same
      // builder replaces the first with nothing failing to say so. It is always compiled; its
      // navigation submenu is not, because only the engine build's window may hear the event.
      "menu.rs",
      "menu_tests.rs",
      // EVERY WINDOW STAYS ON THE APP'S OWN PAGES. ALWAYS compiled: every build opens windows, and
      // `navigation::lock` is the one way any of them is built, which its tests hold every builder
      // in the crate to. One predicate admits the app's own origin in this platform's spelling, the
      // message frame's `about:srcdoc` and, in a debug build only, `devUrl`. It opens and spawns
      // nothing itself: a refusal is one line through the shell's existing sinks and goes nowhere
      // else, on every platform. Every file the app serves that is not a page is answered with
      // `default-src 'none'`, which binds pdf.js's worker.
      "navigation.rs",
      "navigation_tests.rs",
      // THE NOTICE THE WINDOW HANDS THE SHELL, READ CLOSED, AND THE WORDS THE SHELL SHOWS FOR IT.
      // ALWAYS compiled (unused in the preview, which has no command that reads it) and Tauri-free:
      // a kind with its count or closed word, refused whole on anything else, and the title and the
      // body written from `words.rs`'s table. It opens, spawns and reads nothing at run time; its one
      // reader is the engine build's `notify` in `engine.rs`. Its tests read the window's table of
      // dropped characters and the window's catalogue.
      "notice.rs",
      "notice_tests.rs",
      // The Omarchy theme feed (§3c): `omarchy_core.rs` is the Tauri-free machinery — detection,
      // the raw read, the quiet-debounced watch — kept std+serde_json only so a standalone
      // harness can compile and run it against a real Omarchy install (this repo's machine has
      // no Rust toolchain); `omarchy.rs` is the thin Tauri layer: the read-only `omarchy_theme`
      // command, the `omarchy:theme` event, and the watch thread. Both compiled only under
      // `local-engine`, like `engine.rs`.
      "omarchy.rs",
      "omarchy_core.rs",
      "omarchy_core_tests.rs",
      // THE LINUX OPENER'S ROUTES: the desktop portal's OpenURI over the session bus (one private
      // connection per open, never starting a portal that is not running), then `xdg-open`, then
      // `gio open`, each judged by the shell's opener verdict. Only http(s) reaches a route, the
      // address is one argument or one D-Bus string, and its one log line carries no address.
      // Compiled only under `local-engine` on Linux; its tests drive a fake portal and stand-ins.
      "open_routes.rs",
      "open_routes_tests.rs",
      // A pairing that does not finish, undone by the window or by the next launch: the tests of
      // the one restore, declared under `host.rs` and compiled with it, under `local-engine`.
      "pairing_undo_tests.rs",
      // GENERATED, and the only file here nobody edits. The renderer ceiling `vitals.rs` reports
      // against, written out of the project's one budget table — it was a literal in `vitals.rs`
      // while two gates read a different number, so the log line a person sees and the line a gate
      // reddens on were not the same. It declares a constant and nothing else: no capability, no
      // syscall, no Tauri. Gated with `vitals.rs`, its only reader, so the preview carries neither.
      "perf_budgets.rs",
      // THE LINKS ON SCREEN: the bounded per-surface list of http(s) links the window's renderers
      // report, the shell's own constant links, and the one predicate the new-window door asks
      // before it opens anything. The `rendered_links_batch` command keeps a list and opens nothing; a
      // refusal is one log line with the host's class. Compiled only under `local-engine`, like
      // `engine.rs`, whose door is its only reader.
      "rendered_links.rs",
      "rendered_links_tests.rs",
      // A WEB PROCESS THAT DIES IS RELOADED ONCE, THEN OFFERED A RELAUNCH. ALWAYS compiled: every
      // build opens the same window, and a dead renderer left as a frame is an app that looks open
      // and answers nothing. It listens to the webview's own termination signal, loads the page's
      // own address again, and asks through the dialog plugin the updater already carries.
      "renderer_recovery.rs",
      "renderer_recovery_tests.rs",
      // OPENED AGAIN WHILE IT STILL CLOSES: what a second start handed to the closing copy, and the one
      // start of the next copy as its last act. ALWAYS compiled; of Tauri it asks only where this app lies.
      "reopen.rs",
      "reopen_tests.rs",
      // WHICH LANGUAGE THE SHELL SPEAKS. ALWAYS compiled: the window's choice, kept for the next
      // launch in one file under the app's own data directory and read once, right after the
      // runtime is built. Only the engine build has `set_shell_language`; the preview speaks English.
      // Secondary product windows can only load the bundled app and share the serving engine.
      "secondary_window.rs",
      "shell_language.rs",
      "shell_language_tests.rs",
      // THE APP OWNS ITS SCALE. ALWAYS compiled: on Linux it holds `gtk_text_dpi`'s pin from a
      // `notify::gtk-xft-dpi` handler, so a live change of the desktop's text scale never reaches
      // the canvas either, and every build applies the kept Text size as the main window's zoom.
      // It writes one file, the kept size, under the app's own data directory; `set_text_size`
      // is engine-build only.
      "text_scale.rs",
      "text_scale_tests.rs",
      // A RUN THAT VANISHED IS LOGGED ON THE NEXT START. ALWAYS compiled: a GTK or WebKit crash
      // leaves no line of its own. It writes, reads and removes one marker file under the app's own
      // data directory, and its line carries an age and a pid, never a path. On Linux it quits on a
      // session's end (SIGTERM, SIGHUP) through `updater::quit`.
      "unclean_exit.rs",
      "unclean_exit_tests.rs",
      "updater.rs",
      "updater_tests.rs",
      // THE RELEASED APP OR A NIGHTLY PREVIEW OF THE NEXT VERSION. ALWAYS compiled, and it touches
      // nothing: two identifiers, whether the `preview` feature is on, and the one pure check
      // `main` asks before it builds anything, that the bundler's identifier and that feature name
      // the same variant.
      "variant.rs",
      "variant_tests.rs",
      // WHAT THE RENDERER COSTS. `engine_vitals` measures the sidecar, which is the process that
      // behaved correctly; the webview was never measured, and that is where a 4.1 GB session
      // went while ohmail's own telemetry stayed flat. Reports every webview process's RSS every
      // five minutes in the engine's own log shape — `/proc` on Linux, libproc on macOS, the
      // toolhelp snapshot on Windows — one `renderer_memory_high` line per crossing of the
      // budget, and on Linux raises the children's `oom_score_adj` so the kernel reclaims THIS
      // app rather than a neighbour. It also composes the `ui_vitals` line the window reports.
      // Compiled only under `local-engine` (it writes to that log); Tauri-free otherwise, and its
      // tests drive fixture process tables rather than the real one, so every platform's rule is
      // watched on every platform's CI.
      "vitals.rs",
      "vitals_tests.rs",
      // WHEN WEBKITGTK GIVES MEMORY BACK, for the whole process: the pressure thresholds, asked
      // for once at the top of `main`, and never a kill threshold. The per-window cache-model ask
      // that used to live here never took effect and, measured applied, saved nothing, so it went.
      // ALWAYS compiled: the preview's process takes the same pressure settings.
      "webview_budget.rs",
      "webview_budget_tests.rs",
      // THE WINDOW'S CSP PER PLATFORM, as Tauri's own config merge reads it: test-only, declared
      // from `main.rs`, it reads the config files and compiles nothing into the binary.
      // THE WINDOW'S PLACE ACROSS QUITS: the last size and position, clamped to the screens present at start.
      "window_bounds.rs",
      "window_bounds_tests.rs",
      "window_csp_tests.rs",
      "window_outbox_locks.rs",
      // THE SHELL'S OWN WORDS: the menu, tray, update item and dialogs and the relaunch question,
      // in English and German, as one table and its pure selectors. ALWAYS compiled and Tauri-free:
      // it opens, spawns and reads nothing at run time; its tests read the window's catalogue.
      "words.rs",
      "words_tests.rs",
    ]);
  });

  /**
   * THE ALLOCATOR CAP IS THE ENGINE CHILD'S, AND IT NEVER TOUCHES THE PROCESS THAT SETS IT.
   *
   * Capping glibc's arenas in the WEBVIEW's process was measured to be a redistribution and not a
   * saving: the per-thread arenas fell by 81 MB and the brk heap rose by 88 MB, with the process's
   * own RSS unmoved. So the cap goes on the command that spawns the engine and nowhere else. A
   * `set_var` in `main` would be the shape that was refuted — it reaches the webview's process too,
   * which pays the contention and gets nothing back — and nothing about it would show in a log.
   */
  it("caps the engine's allocator arenas on the child, never on this process", () => {
    const main = read("src-tauri/src/main.rs");
    expect(main, "the cap must not be set process-wide").not.toMatch(/MALLOC_ARENA_MAX/);
    expect(main, "the threshold must not be set process-wide").not.toMatch(/MALLOC_MMAP_THRESHOLD_/);
    expect(main, "main must not call a process-wide arena setter").not.toMatch(
      /allocator_arenas::apply\(\)/,
    );
    const engine = read("src-tauri/src/engine.rs");
    const call = engine.indexOf("allocator_arenas::apply_to_engine(&mut command)");
    expect(call, "engine.rs must put the cap on the command it spawns").toBeGreaterThan(-1);
    expect(call, "the Node options must come before the engine script").toBeLessThan(
      engine.indexOf(".args(&launch.args)"),
    );
    expect(call, "the cap must be on the command BEFORE it is spawned").toBeLessThan(
      engine.indexOf("let mut child = match command.spawn()"),
    );
    // And the module that owns it sets nothing in this process, whatever the value becomes.
    expect(read("src-tauri/src/allocator_arenas.rs")).not.toMatch(/env::set_var/);
  });

  /**
   * THE MEMORY-PRESSURE HINT IS SET BEFORE THE FIRST WEB CONTEXT, WHICH IS THE ONLY TIME IT IS
   * READ. WebKitGTK takes it process-globally and reads it when the first context is created —
   * and wry creates that context while the runtime is built, so a call after `.build(...)` sets
   * a value nothing will ever look at again. It cannot be told apart from a value that was
   * applied, which is why this is asserted rather than left to the reader of one line.
   */
  it("hints the memory pressure before the runtime builds a web context", () => {
    const src = read("src-tauri/src/main.rs");
    const call = src.indexOf("webview_budget::apply_process_pressure();");
    expect(call, "main.rs must set the process-global pressure hint").toBeGreaterThan(-1);
    expect(call, "the hint must be set before the runtime is built").toBeLessThan(
      src.indexOf("tauri::generate_context!()"),
    );
    // The pressure hint starts GTK. Select shared buffers before it unless explicitly overridden.
    expect(src.slice(src.indexOf("fn main()"), call)).toMatch(
      /#\[cfg\(target_os = "linux"\)\]\s*if std::env::var_os\("WEBKIT_DMABUF_RENDERER_FORCE_SHM"\)\.is_none\(\)\s*\{\s*std::env::set_var\("WEBKIT_DMABUF_RENDERER_FORCE_SHM", "1"\);\s*\}/,
    );
    // And the kill threshold is never asked for: a mail window that vanishes to save memory is
    // a worse outcome than the memory it saved.
    expect(read("src-tauri/src/webview_budget.rs")).not.toMatch(/set_kill_threshold/);
  });

  /**
   * NOTHING MAY TAKE THE CAP BACK OFF THE COMMAND IT WAS PUT ON.
   *
   * The engine's launch composes an unset list and an env list, and the shell applies them in that
   * order before the cap goes on. Two silent ways to lose it: the variable joining the per-config
   * unset list beside the IMAP ones, or the spawn clearing the environment wholesale. Neither
   * fails a build or shows in a log — the engine would simply go on holding arenas nobody was
   * looking at, which is the state this whole lever exists to be able to change.
   */
  it("does not take the allocator cap back off the engine's command", () => {
    expect(read("src-tauri/src/engine.rs")).not.toMatch(/\benv_clear\(/);
    for (const file of ["src-tauri/src/config.rs", "src-tauri/src/host.rs"]) {
      expect(read(file), file).not.toMatch(/MALLOC_ARENA_MAX|MALLOC_MMAP_THRESHOLD_/);
    }
  });

  /**
   * ONE OWNER FOR THE MENU BAR, AND ONE FOR THE COMMAND TABLE.
   *
   * Both `Builder::setup` and `Builder::invoke_handler` REPLACE what was there rather than adding
   * to it, so a second caller of either silently deletes the first — a menu that never appears, or
   * every command in the app failing to resolve. Neither shows up as a compile error and neither
   * shows up in a diff of the file that lost. `on_menu_event` is the one that genuinely appends,
   * which is why the updater still handles its own item from its own module.
   */
  it("installs one menu and registers one command table", () => {
    const files = ["main.rs", "menu.rs", "updater.rs", "engine.rs"].map((f) =>
      read(`src-tauri/src/${f}`),
    );
    const count = (needle: RegExp) =>
      files.reduce((n, src) => n + [...src.matchAll(needle)].length, 0);
    expect(count(/\.setup\(/g), "more than one Builder::setup — one of them is being discarded")
      .toBe(1);
    expect(count(/\.invoke_handler\(/g), "more than one invoke_handler — one table is being discarded")
      .toBe(1);
    expect(count(/app\.set_menu\(/g), "more than one file installs a menu bar").toBe(1);
    // …and the ones that survive are the ones intended to.
    expect(read("src-tauri/src/menu.rs")).toMatch(/app\.set_menu\(/);
    expect(read("src-tauri/src/engine.rs")).toMatch(/\.invoke_handler\(/);
  });

  /**
   * The published shell has no engine to spawn, so it carries no way to spawn one.
   *
   * `local-engine` is what compiles `engine.rs` into the binary, and it is off. That is the
   * difference between an artifact that cannot start a process and one that merely does not —
   * and it is what keeps the README's "Verify it yourself" section true of the executable a
   * stranger downloads rather than of a branch that happened not to be taken.
   */
  it("compiles the engine's lifecycle out of the default build", () => {
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod engine;/);
    // `config.rs` is behind the same gate and for the same reason: the preview configures nothing,
    // so it must carry no way to compose an engine's environment or write a settings file.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod config;/);
    // `host.rs` too: the preview has no engine to publish, so it must carry no tailscale
    // invocation, no tray, and no start-at-login registration — a capability compiled out, not
    // a branch not taken.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod host;/);
    // `vitals.rs` behind the same gate: it reads the process table and RAISES `oom_score_adj` on
    // this app's webview children. Both are capabilities, and the preview — which has no engine
    // and no mailbox to grow — must carry neither. It also writes to the engine's own log, which
    // is the other reason it cannot be compiled without it.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod vitals;/);
    // `perf_budgets.rs` behind the same gate as its only reader. It is a generated constant and no
    // capability at all, so the reason is narrower: compiled without `vitals.rs` it would be dead
    // code in the published preview, and a module nothing can reach is a module that should not be
    // in the binary a stranger downloads.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod perf_budgets;/);
    // `attachment_preview.rs` too: a scheme that serves files the shell staged, and the preview
    // has no engine to stage them with.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod attachment_preview;/);
    // `rendered_links.rs` too: the list the door that opens an address reads, and the preview
    // opens no address at all.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod rendered_links;/);
    // …and `link_gate.rs`, each engine's hook into that door: the preview arms nothing.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod link_gate;/);
    // …and `open_routes.rs`, the Linux opener's routes: the preview opens nothing.
    expect(main).toMatch(/#\[cfg\(all\(feature = "local-engine", target_os = "linux"\)\)\]\s*\nmod open_routes;/);
    // …and `dropped_files.rs`: the preview has no compose to take a dropped file into.
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod dropped_files;/);
    // `default` exists and is empty. A missing `[features]` block would also match "not
    // enabled", and would be a different fact.
    expect(cargo).toMatch(/^default = \[\]$/m);
    // serde_json dropped OUT of the feature: `tauri::generate_context!` embeds the
    // updater's `plugins` config as a `serde_json::Value`, so the crate references
    // serde_json in every build now and it is a direct, non-optional dependency.
    // It compiles nothing new — tauri already pulls it — so the graph is unchanged.
    /* THE FEATURE LIST IS READ OFF THE `local-engine = [...]` LITERAL RATHER THAN MATCHED AS ONE
       LINE. It outgrew a readable line when the URL scheme landed, and a whole-literal regex has
       to be retyped from the diff every time an entry moves. What matters is the SET: an optional
       dependency added to `[dependencies]` and not enabled here is a crate the local build cannot
       use, and one added here without `optional = true` is a crate the PREVIEW links against. */
    const feature = /^local-engine = \[([\s\S]*?)^\]$/m.exec(cargo)?.[1] ?? "";
    const enabled = [...feature.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort();
    expect(enabled, "the local-engine feature list has stopped matching this reader").toEqual([
      "dep:getrandom",
      "dep:keyring",
      // macOS registers the calendar notification callbacks through its native backend.
      "dep:mac-notification-sys",
      // The calendar submits synchronously through the plugin's existing backend while the
      // engine still owns the active mailbox and schedule.
      "dep:notify-rust",
      // Start-at-login, driven only from host mode's arming ceremony and the shell's own
      // autostart commands. Optional for the reason the keystore is: the preview must carry no
      // way to register itself to start with anybody's computer.
      "dep:tauri-plugin-autostart",
      // The `ohmail://` scheme handler, and the "one copy of this app" rule that makes an
      // activation reach the copy already running rather than launching a second one. Optional for
      // the reason the keystore is: the preview has no account to sign in to, so a build that
      // registered the scheme would be claiming a machine-wide namespace it cannot answer.
      "dep:tauri-plugin-deep-link",
      "dep:tauri-plugin-notification",
      "dep:tauri-plugin-single-instance",
      // The desktop portal's OpenURI, the Linux opener's first route (`open_routes.rs`): Linux's
      // own table, already in this build's graph through the single-instance plugin.
      "dep:zbus",
      // The tray icon — host mode's window into an app whose window is closed. A TAURI feature
      // rather than a dependency, listed here so the preview neither draws a tray nor carries
      // the capability to.
      "tauri/tray-icon",
    ]);
    // A direct backend must remain optional and activated only here. Inspect other features too,
    // so a second activation in the preview cannot pass the engine's positive inventory.
    expect(cargo.match(/^notify-rust\s*=.*$/gm)).toEqual(['notify-rust = { version = "4.18", optional = true }']);
    const allFeatures = /^\[features\]([\s\S]*?)(?=^\[)/m.exec(cargo)?.[1] ?? "";
    expect(allFeatures.match(/"(?:dep:)?notify-rust(?:\??\/[^"]+)?"/g)).toEqual(['"dep:notify-rust"']);
    expect(cargo.match(/^mac-notification-sys\s*=.*$/gm)).toEqual([
      'mac-notification-sys = { version = "0.6.15", optional = true }',
    ]);
    const macDependencies = /^\[target\.'cfg\(target_os = "macos"\)'\.dependencies\]\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(cargo)?.[1];
    expect(macDependencies).toContain('mac-notification-sys = { version = "0.6.15", optional = true }');
    expect(allFeatures.match(/"(?:dep:)?mac-notification-sys(?:\??\/[^"]+)?"/g)).toEqual([
      '"dep:mac-notification-sys"',
    ]);
    expect(cargo).toMatch(/^serde_json = "1"$/m);
    // The keystore dependencies stay optional: the preview has no business being
    // linked against the OS keystore at all — it stores nothing, so it needs
    // nowhere to store it. Enabled only by `local-engine`, which is off.
    expect(cargo).toMatch(/^keyring = \{ version = "4", optional = true \}$/m);
    expect(cargo).toMatch(/^getrandom = \{ version = "0.3", optional = true \}$/m);
  });


  /**
   * THE PREVIEW'S REACH, COUNTED. The scheme is a file-read door, so what it may touch is pinned:
   * a staged file is opened once, on a path this module minted under `attachment_dir`, where by its
   * real path it must sit directly in the staging folder; whatever is shown, read or saved comes out
   * of that handle, never by a name again; removals only of its own staged files; no write, no
   * listing, no rename; the URL's path is a token compared with the table and never joined to a path.
   */
  it("the preview's reach is its own staged files, by token", () => {
    const rs = read("src-tauri/src/attachment_preview.rs");
    const code = rs.replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/fs::read\(|read_to_string/);
    // The one open is of the CANONICAL path just checked, not the table's spelling of it, and it is made at the staging.
    expect(code.match(/\bFile::open\(/g)).toEqual(["File::open("]);
    expect(code).toMatch(/if real != fs::canonicalize\(root\)\?\.join\([^\n]+\) \{\s*return Err\([^\n]+\);\s*\}\s*let file = fs::File::open\(&real\)\?;/);
    expect(code.match(/HeldFile::open\(/g)).toEqual(["HeldFile::open("]);
    expect(code).toMatch(/let held = HeldFile::open\(root, &staged, size\)/);
    // Every read of the handle asks first whether the file is still as it was opened.
    expect(code).toMatch(/if now\.len\(\) != self\.size \|\| now\.modified\(\)\.ok\(\) != self\.written \{\s*return Err\([^\n]+\);\s*\}\s*file\.seek\(SeekFrom::Start\(0\)\)\?;\s*how\(&file\)/);
    expect(code.match(/\.take\(/g)).toEqual([".take("]);
    expect(code).not.toMatch(/fs::write|fs::rename|remove_dir|create_dir|OpenOptions/);
    // One listing: the launch sweep, of the folder it is handed, taking only `<32 hex>.part` files.
    expect(code.match(/fs::read_dir\(/g)).toEqual(["fs::read_dir("]);
    expect(code).toMatch(/pub\(crate\) fn sweep_staged\(root: &Path\) \{\s*let Ok\(entries\) = fs::read_dir\(root\)/);
    expect(code).toMatch(/fn sweep_at_launch\(shell: &Shell\) \{\s*if let Ok\(root\) = attachment_dir\(shell\) \{\s*sweep_staged\(&root\);/);
    expect(read("src-tauri/src/engine.rs")).toMatch(/crate::attachment_preview::sweep_at_launch\(&shell\);\s*app\.manage\(shell\);/);
    expect(code.match(/fs::remove_file\(/g)?.length).toBe(6);
    expect(code).toMatch(/fn release_window\(&self, window: &str\) \{\s*self\.release_matching\(\|staged\| staged\.owner\.window == window\)/);
    // The part is staged under a path this module minted in the shell's own folder, and removed where it is not held.
    expect(code).toMatch(/sweep_attachments\(root, ATTACHMENT_KEEP\);\s*let staged = staging_path\(root\)[\s\S]{0,60}?;\s*let size = match stage_attachment\(engine, &staged, attachment_id\) \{\s*Ok\(size\) => size,\s*Err\(err\) => \{\s*let _ = fs::remove_file\(&staged\);/);
    expect(code).toMatch(/let root = attachment_dir\(&shell\)\.map_err\(serde_json::Value::String\)\?;/);
    // The served label and method are the request's own.
    expect(code).toMatch(/let label = ctx\.webview_label\(\)\.to_string\(\);\s*let method = request\.method\(\)\.as_str\(\)\.to_string\(\);\s*let path = request\.uri\(\)\.path\(\)\.to_string\(\);/);
    expect(code).toMatch(/let owner = PreviewWindow \{ window: label\.clone\(\), generation \};/);
    expect(code).toMatch(/answer\(&previews, &owner, &method, &path\)/);
    expect(code).toMatch(/with_attachment_window\(&label, \|current, live\|\s*\{\s*\(live == generation && Arc::ptr_eq\(current, &engine\)\)/);
    // The token is 16 bytes from the OS source, hex; the text cap is the measured 2 MiB.
    expect(code).toMatch(/fn token\(\) -> Result<String, String> \{\s*let mut raw = \[0u8; 16\];\s*getrandom::fill\(&mut raw\)/);
    expect(code).toMatch(/pub\(crate\) const TEXT_PREVIEW_MAX_BYTES: u64 = 2 \* 1024 \* 1024;/);
    // The window's eviction bound sits under the shell's backstop, so the shell never evicts a
    // URL the window still shows.
    const kept = Number(/const PREVIEWS_KEPT: usize = (\d+);/.exec(code)?.[1]);
    const windowKept = Number(/export const STAGED_PREVIEWS_KEPT = (\d+);/.exec(fs.readFileSync(path.resolve(APP, "../../packages/client-engine/src/engine/attachment-items.ts"), "utf8"))?.[1]);
    expect(windowKept).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(windowKept);
    expect(code).toMatch(/const PREVIEW_BYTES_KEPT: u64 = 512 \* 1024 \* 1024;/);
    expect(windowKept * 40 * 1024 * 1024).toBeLessThanOrEqual(512 * 1024 * 1024);
    // And the exit removes every staged file.
    expect(read("src-tauri/src/main.rs")).toMatch(
      /if matches!\(&_event, tauri::RunEvent::Exit\) \{\s*use tauri::Manager;\s*if let Some\(previews\) = _app\.try_state::<attachment_preview::Previews>\(\) \{\s*previews\.release_all\(\);/,
    );
    expect(code).toMatch(/token\.len\(\) != 32 \|\| !token\.bytes\(\)\.all\(/);
    expect(code).toMatch(/let \(file, mime\) = previews\.find\(owner, token\)\?;\s*file\.whole\(\)/);
    expect(code).toMatch(/find\(\|s\| s\.token == token && s\.owner == \*owner\)/);
    expect(code).toMatch(/if owner\.window != "main" && crate::secondary_window::session\(&owner\.window\)\.is_none\(\) \{\s*return refused\(StatusCode::FORBIDDEN\);/);
    expect(read("src-tauri/src/engine.rs")).toMatch(/if label == "main" \|\| crate::secondary_window::session\(label\) == Some\(generation\)/);
    expect(code).toMatch(/const IMAGE_TYPES: \[&str; 4\] = \["image\/png", "image\/jpeg", "image\/gif", "image\/webp"\];/);
    // The folder is the shell's own, composed from its data directory and a constant.
    expect(code).toMatch(/let root = attachment_dir\(&shell\)\.map_err\(serde_json::Value::String\)\?;/);
    expect(read("src-tauri/src/engine.rs")).toMatch(
      /pub\(crate\) fn attachment_dir\(shell: &Shell\) -> Result<PathBuf, String> \{\s*attachment_root\(shell\.paths\.app_data\.as_deref\(\)\)\s*\}/,
    );
    // And the scheme is registered once, with this handler.
    expect(read("src-tauri/src/engine.rs")).toMatch(
      /\.register_asynchronous_uri_scheme_protocol\(\s*crate::attachment_preview::PREVIEW_SCHEME,\s*crate::attachment_preview::serve::<R>,\s*\)/,
    );
    expect(code).toMatch(/pub\(crate\) const PREVIEW_SCHEME: &str = "attachment-preview";/);
  });

  it("opens only a native calendar selection and hands bounded text to the main window", () => {
    const calendar = read("src-tauri/src/calendar_file.rs").split("#[cfg(test)]")[0]!;
    expect(main).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*mod calendar_file;/);
    const engine = read("src-tauri/src/engine.rs");
    const drops = read("src-tauri/src/dropped_files.rs");
    const nativeSources = fs.readdirSync(path.join(APP, "src-tauri/src")).filter((file) => file.endsWith(".rs"));
    const selections = nativeSources.flatMap((file) =>
      [...rustCode(read(`src-tauri/src/${file}`)).matchAll(/\bcalendar_file::(announce_paths?|settle_startup)\b/g)]
        .map((call) => `${file} ${call[1]}`),
    );
    expect(selections.sort()).toEqual([
      "dropped_files.rs announce_paths", "engine.rs announce_path", "main.rs announce_paths", "main.rs settle_startup",
    ]);
    expect(main).toMatch(/RunEvent::Opened \{ urls \}[^}]*for url in urls[^}]*url\.scheme\(\) == "file"[^}]*url\.to_file_path\(\)/);
    expect(engine).toMatch(/single_instance::init\(\|app, argv, _cwd\| \{\s*use tauri::Manager;\s*if crate::reopen::REOPEN\.keep\(argv\.iter\(\)\.skip\(1\)\) \{\s*return;\s*\}\s*for raw in argv\.iter\(\)\.skip\(1\) \{\s*crate::calendar_file::announce_path\(app, raw\)/);
    expect(calendar).toContain("calendar_paths(std::env::args().skip(1))");
    expect(drops).toMatch(/let paths = pairing\.borrow_mut\(\)\.dropped\(\);\s*crate::calendar_file::announce_paths\(&app, &paths\)/);
    expect(calendar.match(/#\[tauri::command\]/g)).toHaveLength(1);
    expect(calendar).toMatch(/fn calendar_file_claim\(pending: tauri::State<'_, Pending>\) -> Option<String> \{\s*claim\(&pending\)\s*\}/);
    expect(read("src/native.ts")).toContain("shell.invoke(CALENDAR_FILE_CLAIM_COMMAND)");
    expect(calendar).toContain("const MAX_BYTES: u64 = 512 * 1024;");
    expect(calendar).toContain('Some("ics" | "ical")');
    expect(calendar).toMatch(/if !is_calendar_path\(path\) \{\s*return None;/);
    expect(calendar.match(/\bfs::\w+/g)?.sort()).toEqual(["fs::OpenOptions", "fs::OpenOptionsExt", "fs::OpenOptionsExt"]);
    expect(calendar.match(/\.open\(([^)]*)\)/g)).toEqual([".open(path)"]);
    expect(calendar.match(/options\.\w+\(/g)).toEqual([
      "options.read(", "options.custom_flags(", "options.custom_flags(", "options.open(",
    ]);
    expect(calendar).toContain("options.read(true);");
    expect(calendar).toContain("libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY");
    expect(calendar).toContain("options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);");
    expect(calendar).toContain("let meta = file.metadata().ok()?;");
    expect(calendar).toContain("if !meta.is_file()");
    expect(calendar).toContain("file.take(MAX_BYTES + 1).read_to_end(&mut bytes)");
    expect(calendar).toContain('app.emit_to("main", EVENT,');
  });

  /**
   * THE WINDOW'S GRANT IS A PROPERTY OF THE BUILD, NOT OF A PERMISSION LIST.
   *
   * The local build gives the webview four commands — that is the bridge and the door picker, and
   * it is the point of the feature. What must stay true of the PUBLISHED build is that it has
   * none of them: no command is registered, and nothing exists for a capability to reference. Both
   * halves are checked, because either one alone can be true while the other is not.
   *
   * `build.rs` is the harder half and the more important one: a command that is not declared there
   * has no `allow-…` permission for any capability to name, so it is not possible to grant what was
   * never declared. It is conditional on the same feature.
   *
   * ── AND THE HALF THAT ONLY FAILS AT RUNTIME ─────────────────────────────────────────────────
   *
   * The two lists have to hold the SAME four names. A command registered by `generate_handler!`
   * but absent from `build.rs` compiles perfectly and then panics on launch, because the capability
   * naming its `allow-…` permission cannot be resolved — so neither `cargo check` nor `cargo test`
   * can see it. The set equality below is the only thing that does.
   */
  /* The count in this name has been wrong once already — it read "twenty-three" at twenty-four.
     The ASSERTION is the set equality against `COMMANDS` below and never a literal, so the name
     says what the case is about instead of carrying a number that drifts. */
  it("declares and registers exactly its own commands, only in the local build", () => {
    const build = read("src-tauri/build.rs");
    const engine = read("src-tauri/src/engine.rs");
    // Host mode's, the default-mail and the Omarchy commands are DEFINED in their own modules;
    // registration and the grant stay in engine.rs (the one invoke_handler, the one capability),
    // so the per-command sweep below reads all four.
    const hostModule = read("src-tauri/src/host.rs");
    const defaultMailModule = read("src-tauri/src/default_mail.rs");
    const omarchyModule = read("src-tauri/src/omarchy.rs");
    // The two update commands are defined in `updater.rs`, which is always compiled; only their
    // registration and their grant are feature-gated, like every other command here.
    const updaterModule = read("src-tauri/src/updater.rs");
    // The launch window's report is defined beside the show gate it opens.
    const launchModule = read("src-tauri/src/launch_window.rs");
    // …and Settings → Text size beside the GTK pin it completes.
    const textScaleModule = read("src-tauri/src/text_scale.rs");
    // …and the shell's language beside the file it keeps.
    const shellLanguageModule = read("src-tauri/src/shell_language.rs");
    // …and the preview's two beside the scheme they feed.
    const previewModule = read("src-tauri/src/attachment_preview.rs");
    // …and the links on screen beside the predicate that reads them.
    const renderedLinksModule = read("src-tauri/src/rendered_links.rs");
    // …and the dropped files' two beside the drop watch that holds them.
    const droppedFilesModule = read("src-tauri/src/dropped_files.rs");
    const calendarFileModule = read("src-tauri/src/calendar_file.rs");
    const secondaryWindowModule = read("src-tauri/src/secondary_window.rs");
    const outboxLocksModule = read("src-tauri/src/window_outbox_locks.rs");
    // …and the page's word about its own selection beside the menu over a letter that reads it.
    const letterMenuModule = read("src-tauri/src/letter_menu.rs");
    const COMMANDS = [
      "open_secondary_window",
      "close_secondary_window",
      "title_secondary_window",
      "window_outbox_lock",
      "engine_status",
      "engine_request",
      "engine_configure",
      // A pairing started from a door settles its provisional switch — kept, or the replaced door
      // put back. Neither takes an argument: the shell's own record names the replaced door.
      "engine_switch_commit",
      "engine_switch_restore",
      "engine_logout",
      // The failure card's one recovery press: remove the engine's own stale data-directory lock
      // and start it again. No path and no argument — the shell resolves the lock from its own
      // plan — and it refuses outright unless the shell has already given up on the engine, so a
      // press can never unlink a live engine's lock.
      "engine_unlock_retry",
      // Its sibling for a store the engine could not open: the store moves aside (kept) and the
      // engine starts again. Pressed, never aimed, and refused until the shell has given up.
      "engine_start_over",
      // …and the card's Try again for every other class: the given-up engine starts again and
      // nothing is removed. Refused until the shell has given up, like the two above.
      "engine_retry",
      // The paired door's first step on an install that has no engine to ask: the shell starts one
      // for the CANDIDATE door, in a directory of its own, asks it the same `/cloud/probe` a
      // running engine would answer, and removes that directory. It takes the origin and the pin
      // from the link and no token — the token is single-use and is spent at the redeem, over
      // `engine_request`. Nothing is configured by it.
      "host_candidate_probe",
      // The two the WINDOW drives rather than the shell — a notice in the operating system's
      // notification centre, and the count on the dock icon.
      "notify",
      // The calendar's alerts set ahead: one account's alerts as a set the shell reads closed
      // (numbers, ids, a label of three forms), replaced whole; an empty set clears and the answer
      // lists the ids held. Taken only under the mailbox the shell serves, asked again at each
      // alert's minute, worded by the shell (`alerts.rs`). It names no text to show, no path, no
      // address and no sound, and brings no plugin permission with it.
      "alerts_set",
      "set_badge",
      // The window's own performance numbers into the engine's log — startup marks, the open,
      // switch and search percentiles, long frames, and what the client engine's derivation
      // costs. It is the one command whose ARGUMENT is free-form JSON, and the reason that is
      // safe is that the shell never forwards it: `vitals.rs` reads a fixed list of names, takes
      // a number or nothing from each, and composes the line itself, so a subject or an address
      // is not something this path can carry.
      "ui_vitals",
      // Settings → About's diagnostic file. A read of the platform's names and the log's newest
      // lines (no argument), and a save that takes TEXT and writes it beside the log only if it
      // is the builder's own JSON, under a name the shell picks. It sends nothing anywhere.
      "diagnostic_facts",
      "diagnostic_save",
      // The one place the window may reach the web, and it may not name it: the command takes a
      // KEY and the shell's own table decides which ohmail.app page that is. A URL argument would
      // mean anything that got a string into the page could open an arbitrary address in the
      // user's real browser.
      "open_link",
      // The links the surfaces draw, reported by the window's renderers as they draw them, in
      // batches: a list the shell keeps, bounded, and opens nothing for (`rendered_links.rs`). No
      // command takes an address to open: a link leaves only as the webview's own new-window
      // request on the person's click (`link_gate.rs`). `open_external` did, with no click, and is
      // gone; it and a sibling were once granted without being declared here, which aborted the
      // process at launch — 0.9.7 shipped that way, so the set equality below is the guard that
      // was missing.
      "rendered_links_batch",
      // The window's Open on a press the shell held because the link's label names another site:
      // it takes the token the shell handed out with the ask and no address, and the shell opens
      // the one link it holds, once, within two minutes of the press (`engine.rs`, `link:ask`).
      "link_ask_open",
      // One attachment, by id, saved into the PERSON'S Downloads folder, which is what a button
      // that says Download has always promised. The shell picks the folder, sanitises the name,
      // and numbers a collision rather than overwriting anything already there. (`open_attachment`,
      // which wrote bytes the window chose and launched them, is gone.)
      "save_attachment",
      // One file by id: the shell stages the part in its own folder, holds it for this window and
      // answers a token, with an address on its preview scheme for an image or the text under a
      // cap — never a path. The read answers the bytes of a file held under such a token, and the
      // release removes it (`attachment_preview.rs`).
      "stage_attachment_preview",
      "read_attachment_preview",
      "release_attachment_preview",
      // Opening a calendar file lets the main window claim the text already held by the shell.
      "calendar_file_claim",
      // A file manager's drop, which WebKitGTK gives the page no files for: the take takes no
      // argument (the shell saw the drop itself, only from another program, and holds it ten
      // seconds), and the chunk takes the take's token and the file's place — never a path.
      "dropped_files_take",
      "dropped_file_chunk",
      // HOST MODE — all of it through the shell's own commands, none of it through a plugin's
      // permissions. The window reads a typed state, probes the tailnet, arms and disarms (the
      // serve invocation is composed from constants in host.rs and pinned by its tests to
      // serve-never-funnel), toggles start-at-login, and opens Tailscale's download page — one
      // more CONSTANT address the shell owns, still no URL argument anywhere.
      "host_state",
      "tailscale_status",
      "tailscale_serve_arm",
      "tailscale_serve_disarm",
      "autostart_get",
      "autostart_set",
      "open_tailscale_download",
      // A mailto: activation, TAKEN rather than pushed — the shell holds the link and the window
      // claims it exactly once, which is what makes the click that STARTS the app deliverable
      // (an event emitted before the page's scripts run is an event nobody hears).
      "mailto_claim",
      // The OS's default mail app: a read in a closed three-word vocabulary, and a request that
      // takes each platform's own sanctioned path — macOS's consent dialog, the Windows Settings
      // page (one more CONSTANT address the shell owns), xdg-settings on Linux — and never a
      // registry write. `default_mail.rs` states the rule; its tests pin the argv tables.
      "default_mail_status",
      "default_mail_request",
      // The desktop's own theme, raw — the pull half of the Omarchy feed (§3c). Read-only, no
      // argument, no path the window may name: on an Omarchy system the shell answers the active
      // theme's colors.toml, shell.toml and the system's font/gap facts VERBATIM, everywhere
      // else `None`. The push half is the `omarchy:theme` event over the one listen grant the
      // window already holds; `omarchy.rs` carries the reasoning.
      "omarchy_theme",
      // …and why the window kept its look when that theme did not map: a reason CODE the shell
      // checks against its own closed list (`omarchy_core.rs`), adding the theme's name itself.
      "omarchy_theme_refused",
      // THE APP'S OWN UPDATE, from Settings. Two commands that name nothing: a read of the
      // update flow's state (installed version, stage, what the last check found and when), and
      // a press that does exactly what picking the menu item does — `updater.rs` routes both
      // through the same `Flow` the bar reads, so the pane can never offer a press the bar has
      // disabled. They exist because the menu bar is not drawn on every desktop (`frame.rs`),
      // and an update item that lives only in a bar is then no update interface at all. The
      // feed, the minisign verification, the version guard and the install stay in the shell:
      // the window may ask for a check and may not name a feed, see a payload or install
      // anything.
      "update_state",
      "update_press",
      // …and the THIRD, which is the difference between a check and an interruption. A press is
      // a person asking, and this shell answers a person out loud: a press that finds nothing
      // says "ohmail is up to date" in a dialog, a press that cannot reach the feed says so with
      // a Try-again, and a press that finds a release opens the progress window. All three are
      // right for somebody who just pressed a button; all three are wrong once a day forever, and
      // routing the window's daily cadence through the press would have put a modal over
      // somebody's mail every twenty-four hours for as long as the app stayed open and current.
      // `update_poll` is the LAUNCH check's own path — `check(app, false)` — and is silent unless
      // it finds something. It names nothing and takes no argument either.
      "update_poll",
      // …and two that take one bool each and can only DELAY an install, never cause one: Settings'
      // "Install updates automatically" (a ready release goes in at the next quit or launch, or
      // waits for a press), and the window's word that a send waits, which holds every install for
      // at most two minutes unless renewed. Neither names a feed, a version or a path.
      "update_set_auto",
      "update_hold",
      // The window's word that its open editors are written after a quit or close asked: no
      // argument, and it can only let a leave already under way go before its bound.
      "leave_saved",
      // The page's report that its first frame is composed, carrying that frame's canvas as one
      // `#rrggbb` string the shell parses strictly. The window is created hidden; this paints it
      // that colour and shows it. `launch_window.rs` has the measurement.
      "window_ready",
      // Settings → Text size: one of five percentages, made the main window's zoom and kept for
      // the next launch. `text_scale.rs` refuses any other number.
      "set_text_size",
      // The shell's own words' language: "en" or "de" exactly, kept for the next launch in one
      // file the shell names. `shell_language.rs` refuses any other text and answers one bool.
      "set_shell_language",
      // Whether the page's own document holds selected text: one bool, which the shell reads only so
      // a right-click on that text keeps the system's Copy while one inside a letter's frame, which
      // runs no script, gets the page's own menu (`letter_menu.rs`).
      "page_selection",
    ];

    expect(build).toMatch(/CARGO_FEATURE_LOCAL_ENGINE/);
    /* THE NAMES ARE READ OFF THE `WINDOW_COMMANDS` CONST, NOT MATCHED BY SHAPE.
       This used to scan build.rs for `"engine_…"` literals, which is a filter and not a census:
       the two commands added with the native chrome are not named `engine_*`, so a pattern like
       that would have declared the set equal while silently ignoring both — and a command missing
       from build.rs has no `allow-…` permission for the capability to reference, which panics on
       launch and is invisible to `cargo check` and `cargo test` alike.

       The list moved out of the `.commands(&[…])` call into a const, because the RUNTIME half now
       reads it too: build.rs bakes it in as `OHMAIL_WINDOW_COMMANDS` so `engine.rs` can compare a
       grant against what was actually declared before tauri is handed it. So the census reads the
       const — and asserts BOTH of its consumers still take it, or this test would go on reading a
       list the build had stopped using. */
    expect(build, "build.rs no longer declares its commands from WINDOW_COMMANDS")
      .toMatch(/\.commands\(WINDOW_COMMANDS\)/);
    expect(build, "WINDOW_COMMANDS is no longer baked in for the runtime check")
      .toMatch(/OHMAIL_WINDOW_COMMANDS=/);
    const list = /const WINDOW_COMMANDS: &\[&str\] = &\[([^\]]*)\]/s.exec(build)?.[1] ?? "";
    const declared = [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
    expect(declared.length, "build.rs declares no commands at all — the harness found nothing")
      .toBe(COMMANDS.length);
    expect(declared.sort(), "build.rs declares a different set from the one below").toEqual(
      [...COMMANDS].sort(),
    );

    for (const command of COMMANDS) {
      // Defined, registered, and granted — the three places a name has to appear, and the ones a
      // half-added command is missing from. Definitions live in engine.rs, host.rs,
      // default_mail.rs or omarchy.rs; the registration and the grant are engine.rs's alone (one
      // invoke_handler, one capability).
      // `[<(]` because several are generic over the runtime: a command taking an `AppHandle`
      // has to name the runtime it belongs to, or the handler cannot be built for one.
      expect(
        engine + hostModule + defaultMailModule + omarchyModule + updaterModule + launchModule + textScaleModule + previewModule +
          renderedLinksModule + droppedFilesModule + calendarFileModule + shellLanguageModule + secondaryWindowModule + outboxLocksModule +
          letterMenuModule,
        `${command} is not defined`,
      ).toMatch(new RegExp(`fn ${command}[<(]`));
      expect(engine, `${command} is not registered`).toMatch(
        new RegExp(`generate_handler!\\[[^\\]]*${command}`, "s"),
      );
      expect(engine, `${command} is not granted`).toContain(
        `allow-${command.replace(/_/g, "-")}`,
      );
    }

    const request = engine.slice(engine.indexOf("fn engine_request<"));
    expect(request.indexOf("window_engine_request_allowed(window.label(), &method, &url)")).toBeGreaterThan(0);
    expect(request.indexOf("window_engine_request_allowed(window.label(), &method, &url)"))
      .toBeLessThan(request.indexOf("engine.request_async(EngineRequest"));

    // The window names a key, a sign-in challenge or an approval request. The two
    // Settings handoff arguments identify the configured server and confirmed account.
    // The native shell validates both before opening the server's page.
    expect(engine).toMatch(
      /fn open_link\(\s*shell: tauri::State<'_, Arc<Shell>>,\s*key: String,\s*challenge: Option<String>,\s*request: Option<String>,\s*expected_server: Option<String>,\s*expected_account: Option<String>,\s*\) -> Result<\(\), String> \{/,
    );
    expect(engine).toContain("let origin = server_settings_origin(shell.paths.config().as_ref(), server, pane).ok_or_else(moved)?;");
    expect(engine).toContain("let target = server_settings_target(&origin, account, response)?;");
    expect(engine).toMatch(/fn is_request_id\(value: &str\) -> bool/);
    expect(engine).toMatch(/fn open_target\(key: &str, challenge: Option<&str>, request: Option<&str>\)/);
    expect(engine).not.toMatch(/fn open_link\([^)]*url/);
    // The window's value never becomes the address: `open_link` resolves through the table.
    expect(engine).toMatch(/fn link_url_for\(key: &str, challenge: Option<&str>\)/);

    /* THE ONE RUNTIME PERMISSION, AND ONLY THE ONE. The window may HEAR the shell's events —
       which is how a chosen menu item reaches the frontend's navigation — and has no matching
       `allow-emit`, so it cannot make the shell hear anything. Granting the pair is the easy
       thing to write and would have handed the page a way to fire the app's own events. */
    expect(engine).toContain("core:event:allow-listen");
    expect(engine).not.toContain("core:event:allow-emit");
    /* And no OTHER core permission crept in beside it. A capability is a list somebody edits,
       and `core:` is the prefix that grants the runtime's own APIs — the filesystem, the shell,
       the window, the updater — none of which this window has any business reaching. */
    const capabilities = [...engine.matchAll(/const (\w+_CAPABILITY): &str = r#"([\s\S]*?)"#;/g)];
    expect(capabilities.map((match) => match[1])).toEqual([
      "LOCAL_ENGINE_CAPABILITY", "SECONDARY_PRODUCT_CAPABILITY", "READING_WRITING_CAPABILITY",
    ]);
    for (const [, name, contents] of capabilities) {
      const capability = JSON.parse(contents!) as { windows: string[]; permissions: string[] };
      expect(capability.permissions.filter((permission) => permission.startsWith("core:")), name)
        .toEqual(["core:event:allow-listen"]);
      if (name === "LOCAL_ENGINE_CAPABILITY") {
        expect(capability.windows).toEqual(["main"]);
      } else {
        expect(capability.permissions).not.toContain("allow-window-ready");
        expect(capability.permissions).not.toContain("allow-update-poll");
        expect(capability.permissions).not.toContain("allow-mailto-claim");
        expect(capability.permissions).not.toContain("allow-calendar-file-claim");
      }
    }

    // Nothing in `main.rs`, still. The registration is a call into `engine.rs`, which the default
    // build does not compile — so "the published shell registers no commands" stays a fact about a
    // file that is ALWAYS compiled rather than about a branch inside one.
    expect(main).not.toMatch(/invoke_handler/);
    expect(main).not.toMatch(/#\[tauri::command/);

    // Everything that reaches the webview or the keystore lives in `engine.rs` (with the settings
    // it composes from in `config.rs`), and both are modules the default build does not compile —
    // `#[cfg(feature = "local-engine")]` on each is asserted just below, and that is the whole
    // gate. Naming the files this way is what makes the check meaningful: it is a statement about
    // WHERE the capability lives, and the file list test above fails if another .rs file appears
    // to hold it instead.
    expect(engine).toMatch(/keyring::Entry::new/);
    expect(main).not.toMatch(/keyring|getrandom/);
    // The settings module reaches neither the keystore nor the webview: it composes an environment
    // and reads and writes one file, which is the whole of it.
    //
    // NARROWED 2026-09-01 FROM PROSE TO CODE, with both new consumers named rather than the
    // assertion dropped. It had been RED since the change that gave each settings write its own
    // staging file, and for neither of the capabilities it exists to ban: `std::process` caught
    // the `std::process::id()` that makes the staging name unique per process, and
    // `tauri::command` caught a DOC COMMENT quoting `#[tauri::command(async)]` while explaining
    // why two of those writes can overlap. A pid is not a spawn and quoting an attribute is not
    // declaring one — but a guard that fails for a reason it does not care about is a guard on
    // its way to being deleted, so the fix is a SHARPER pattern, not a shorter one.
    //
    // ── AND SHARPER MEANS THE IDIOMS, NOT JUST THE FULLY QUALIFIED SPELLING ──────────────────
    //
    // The first attempt at that narrowing banned the literals `std::process::Command` and
    // `#[tauri::command`, which a review took thirty seconds to walk around: `use
    // std::process::{Command, id};` then `Command::new(…)`, or `use tauri::command;` then
    // `#[command]`, are ordinary Rust and matched neither. A capability guard that only sees one
    // way of writing the capability is worse than none, because it reports green.
    //
    // So the comments are removed first — which is what the false hits were — and the check is on
    // the NAMESPACE rather than on the spelling of the call.
    //
    // ── THE NAMESPACE, BECAUSE CHASING SPELLINGS DOES NOT CONVERGE ───────────────────────────
    //
    // Banning `process::Command` and `#[tauri::command` was walked around by a second review in
    // one line each: `use tauri as runtime; #[runtime::command]`, and `use std::process as p;
    // p::Command::new(…)`. Both legal Rust, both green. Chasing the next spelling loses that race
    // for ever, because Rust can rename anything on the way in.
    //
    // What it cannot rename is something it never imported. `config.rs` imports `std::ffi`,
    // `std::fs`, `std::path`, `std::io` and two `std::os::unix` traits — nothing else — so the
    // invariant is stated directly: this module brings NEITHER namespace into scope, and its one
    // legitimate touch of `std::process` is the fully qualified `std::process::id()` naming a
    // staging file. Every alias and every glob has to pass through a `use`.
    //
    // ── AND THE WHOLE STATEMENT, BECAUSE A PREFIX IS STILL A SPELLING ────────────────────────
    //
    // Anchoring that ban to `use std::process` was walked around a THIRD time, by a third review:
    // `use std::{process::{Command}};` puts a brace where the pattern wanted a colon. Rust's use
    // trees nest arbitrarily, so no prefix pattern finishes this. What does finish it is that
    // whatever a module imports must appear, textually, somewhere inside a `use … ;` — so the
    // statement is taken WHOLE and the two namespaces are banned from appearing anywhere in it.
    // Nesting, grouping, globs, aliases and leading colons all fall to the same line.
    //
    // Deliberately stricter than the invariant's letter: a future `use std::process::id;` would
    // fail here too, and should — the module's one touch of that namespace stays qualified, which
    // is what makes this check possible to state in one sentence.
    const config = rustCode(read("src-tauri/src/config.rs"));
    expect(config).not.toMatch(/keyring|getrandom/);
    const imports = config.match(/\buse\b[^;]*;/g) ?? [];
    expect(imports.length, "config.rs has imports to check").toBeGreaterThan(0);
    for (const statement of imports) {
      const flat = statement.replace(/\s+/g, " ");
      expect(flat, "config.rs must not import the framework").not.toMatch(/\btauri\b/);
      expect(flat, "config.rs must not import the process namespace").not.toMatch(/\bprocess\b/);
    }
    // And the fully qualified spellings, which need no import at all: a spawn, and a command
    // declared through any path — `#[command]`, `#[tauri::command]`, `#[runtime::command]`.
    expect(config).not.toMatch(/\bprocess\s*::\s*Command\b/);
    expect(config).not.toMatch(/#\s*\[\s*(?:::)?(?:\w+\s*::\s*)*command\b/);
  });

  /**
   * THE TWO HALVES OF THE NAMED-PLACE TABLE SAY THE SAME THING.
   *
   * `open_link` is safe because the window names a KEY and the SHELL owns the addresses. That
   * splits one list across two languages, and the two ways it can drift are both invisible to the
   * checks that exist:
   *
   *  · a key in `WEB_PLACES` with no row in `LINKS` compiles on both sides and is a button that
   *    does nothing — `open_link` answers "not a place this app opens" and the caller shows its
   *    fallback sentence about a browser that would not open, which is a wrong explanation;
   *  · `const LINKS: [(&str, &str); N]` with the wrong N is a Rust compile error, and this repo
   *    has no Rust toolchain outside CI — so it would be found by a release build rather than by
   *    the person who added the row.
   *
   * `engine_tests.rs` asserts what the table MEANS (ours, TLS, no query it did not choose); this
   * asserts that the table and the window agree on what is in it. Source-level for the reason the
   * command census above is: the wiring between two languages has no single place to run.
   */
  it("every place the window can name has a row in the shell's link table", () => {
    const engine = read("src-tauri/src/engine.rs");
    const native = read("src/native.ts");

    const places = [
      ...(/export const WEB_PLACES = \[([\s\S]*?)\] as const;/.exec(native)?.[1] ?? "")
        .matchAll(/"([a-z-]+)"/g),
    ].map((m) => m[1]!);
    const table = /const LINKS: \[\(&str, &str\); (\d+)\] = \[([\s\S]*?)\n\];/.exec(engine);
    expect(table, "the LINKS declaration has stopped matching — this check is looking at nothing")
      .not.toBeNull();
    const rows = [...table![2]!.matchAll(/\(\s*"([a-z-]+)",\s*"([^"]+)"\)/g)].map((m) => ({
      key: m[1]!,
      url: m[2]!,
    }));

    // The harness looked at something. Both sides derive from source, and both derivations are
    // empty-safe — two empty lists agree with each other.
    expect(places.length).toBeGreaterThan(4);
    expect(rows.length).toBe(places.length);
    expect(rows.map((r) => r.key).sort()).toEqual([...places].sort());

    // The declared array length IS the number of rows. Wrong here, and the Rust half does not
    // compile — which nothing local would tell whoever wrote it.
    expect(Number(table![1]), "LINKS declares a length its rows do not fill").toBe(rows.length);

    // And the window still names no address itself: that is the claim the artifact scan rests on.
    expect(native).not.toMatch(/https?:\/\//);
    for (const r of rows) expect(r.url.startsWith("https://ohmail.app/"), r.key).toBe(true);
  });

  /**
   * THE URL SCHEMES BELONG TO THE ENGINE BUILD AND TO NOTHING ELSE.
   *
   * Registering a URL scheme is a claim on a machine-wide namespace: from that moment every
   * `ohmail://…` on the computer — from a mail body, a chat message, a web page — is delivered to
   * whichever program registered it. A feature-off shell has no account, no sign-in and no
   * engine, so a binary built that way must take no name and answer nothing on one, on machines
   * that may also have the real app installed.
   *
   * TWO schemes now, and the second is not ours: `mailto` is the shared, standard name every mail
   * client claims — claiming it is what makes this app a CANDIDATE for the OS's default-mail
   * choice (macOS's picker, the Windows Default-apps page via the installer's Capabilities keys,
   * the .desktop MimeType on Linux), and the deep-link config is ALSO the runtime delivery filter:
   * the plugin only forwards activations whose scheme is configured, so a mailto absent from this
   * list is a mailto the window never hears about.
   *
   * The split is DECLARATIVE and therefore checkable without a Rust toolchain: the schemes are in
   * the engine build's config overlay and must not be in the base config, and both plugins that
   * implement them are compiled only under `local-engine`.
   */
  it("registers its URL schemes in the engine build only", () => {
    const base = readJson("src-tauri/tauri.conf.json") as never as {
      plugins?: Record<string, unknown>;
    };
    const overlay = readJson("src-tauri/tauri.engine.conf.json") as never as {
      plugins?: { "deep-link"?: { desktop?: { schemes?: string[] } } };
    };

    // The base config claims nothing. Asserted on the KEY rather than on the whole `plugins`
    // object, because the updater's entry legitimately lives there and must stay.
    expect(Object.keys(base.plugins ?? {})).toEqual(["updater"]);

    // The engine build claims exactly two schemes: the product's own name, and the mail scheme
    // it is a candidate handler for.
    expect(overlay.plugins?.["deep-link"]?.desktop?.schemes).toEqual(["ohmail", "mailto"]);

    /* AND THE HANDLING IS BEHIND THE SAME FEATURE. `engine.rs` is a module the feature-off shell
       does not compile, so both plugin registrations being in it is what makes the split a
       property of the binary rather than of a config file somebody could copy. `main.rs` is
       compiled into every build and must name neither. */
    const engine = read("src-tauri/src/engine.rs");
    expect(engine).toMatch(/tauri_plugin_deep_link::init\(\)/);
    expect(engine).toMatch(/tauri_plugin_single_instance::init\(/);
    expect(main).not.toMatch(/deep_link|single_instance/);

    /* SINGLE INSTANCE FIRST, and this is an ordering the compiler cannot check. That plugin is
       what decides a second copy of the app should hand over its arguments and exit; registered
       after another plugin, the exit happens after that plugin has already set something up — a
       second copy of a mail client briefly touching the engine's data directory on its way out. */
    expect(
      engine.indexOf("tauri_plugin_single_instance::init("),
      "the single-instance plugin must be registered before every other plugin",
    ).toBeLessThan(engine.indexOf("tauri_plugin_deep_link::init()"));
    expect(engine.indexOf("tauri_plugin_single_instance::init("))
      .toBeLessThan(engine.indexOf("tauri_plugin_notification::init()"));
  });

  /**
   * THE EVENT NAME IS WRITTEN DOWN IN TWO LANGUAGES, like the menu's two and the link table.
   *
   * A Rust binary and a TypeScript bundle share no artifact to import a constant from, so the name
   * of the channel a handoff code arrives on exists twice. Drift is silent in the worst possible
   * way: the shell emits, nothing is listening, and the app simply never comes forward signed in —
   * which is indistinguishable from a scheme that was never registered, from a browser that did
   * not fire the link, and from a code the account refused.
   */
  it("the shell and the window agree on the channel a handoff code arrives on", () => {
    const engine = read("src-tauri/src/engine.rs");
    const native = read("src/native.ts");
    const rust = /pub const LINK_CODE_EVENT: &str = "([^"]+)";/.exec(engine)?.[1];
    const js = /export const LINK_CODE_EVENT = "([^"]+)";/.exec(native)?.[1];
    expect(rust, "LINK_CODE_EVENT has stopped matching in engine.rs").toBeDefined();
    expect(js, "LINK_CODE_EVENT has stopped matching in native.ts").toBeDefined();
    expect(js).toBe(rust);

    // It is a THIRD channel, not one of the menu's two. A code and a route name are different
    // kinds of value, and the frontend validates each on its own terms.
    const menuEvents = [
      /export const MENU_NAVIGATE_EVENT = "([^"]+)";/.exec(native)?.[1],
      /export const MENU_COMMAND_EVENT = "([^"]+)";/.exec(native)?.[1],
    ];
    expect(menuEvents).not.toContain(js);

    /* THE CODE IS NEVER LOGGED BY THE SHELL. It is worth a session for two minutes and a log file
       outlives that by a great deal, so the line that records an activation says only that one
       happened. Asserted as "no `log_line` in this module interpolates the code binding". */
    expect(engine).not.toMatch(/log_line\(format_args!\([^)]*\{code\}/);
  });

  /**
   * THE MAILTO CHANNEL'S TWO LANGUAGES AGREE, the rule the test above states for the handoff code
   * — with the extra half the claim model adds: the event is a POKE and the LINK travels over the
   * claiming command, so the command name has to agree too, or the window is poked toward a claim
   * that resolves to nothing.
   */
  it("the shell and the window agree on the mailto channel, and the shell never logs the link", () => {
    const engine = read("src-tauri/src/engine.rs");
    const native = read("src/native.ts");
    const rust = /pub const MAILTO_EVENT: &str = "([^"]+)";/.exec(engine)?.[1];
    const js = /export const MAILTO_EVENT = "([^"]+)";/.exec(native)?.[1];
    expect(rust, "MAILTO_EVENT has stopped matching in engine.rs").toBeDefined();
    expect(js, "MAILTO_EVENT has stopped matching in native.ts").toBeDefined();
    expect(js).toBe(rust);
    // A fourth channel: not the menu's two, not the handoff code's.
    for (const other of ["MENU_NAVIGATE_EVENT", "MENU_COMMAND_EVENT", "LINK_CODE_EVENT"]) {
      expect(new RegExp(`export const ${other} = "([^"]+)";`).exec(native)?.[1]).not.toBe(js);
    }
    // The claiming command exists under the same name on both sides.
    expect(engine).toMatch(/fn mailto_claim[<(]/);
    expect(native).toContain('const MAILTO_CLAIM_COMMAND = "mailto_claim";');
    // And the shell never logs the link: who somebody writes to is theirs. The handler binds the
    // held link as `link`; no log line may interpolate it.
    expect(engine).not.toMatch(/log_line\(format_args!\([^)]*\{link\}/);
  });

  /**
   * THE DEFAULT-MAIL IDENTITIES ARE THE REGISTERED ONES — the three spellings the OS knows this
   * app by, held together across the four files that state them, because each pair drifting is a
   * detector that answers "not default" forever with nothing on screen able to say why.
   *
   * And the WINDOWS RULE, as bytes: the request arm may open the Settings page and may not write
   * the choice. `UserChoice` is hashed against programmatic defaulting; an app that fought that
   * would deserve the distrust. The installer hook REGISTERS (ProgId + Capabilities +
   * RegisteredApplications — the capability model, in HKCU) and equally never touches UserChoice.
   */
  it("detects default-mail against the identities the installers register, and never writes the choice", () => {
    const defaultMail = read("src-tauri/src/default_mail.rs");
    const hooks = read("src-tauri/windows/hooks.nsh");
    const conf = readJson("src-tauri/tauri.conf.json") as never as { identifier: string };
    const overlay = readJson("src-tauri/tauri.engine.conf.json") as never as {
      bundle?: { windows?: { nsis?: { installerHooks?: string } } };
    };

    // macOS: the bundle id Launch Services answers with is the one tauri.conf.json declares.
    const bundleId = /const MACOS_BUNDLE_ID: &str = "([^"]+)";/.exec(defaultMail)?.[1];
    expect(bundleId, "MACOS_BUNDLE_ID has stopped matching").toBe(conf.identifier);

    // Windows: the ProgId the detector compares against is the one the installer hook registers,
    // and the hook is actually wired into the NSIS build.
    const progId = /const WINDOWS_PROG_ID: &str = "([^"]+)";/.exec(defaultMail)?.[1];
    expect(progId, "WINDOWS_PROG_ID has stopped matching").toBeDefined();
    expect(hooks).toContain(`Software\\Classes\\${progId}`);
    expect(hooks).toContain(`"mailto" "${progId}"`);
    expect(hooks).toContain("Software\\RegisteredApplications");
    expect(overlay.bundle?.windows?.nsis?.installerHooks).toBe("./windows/hooks.nsh");

    // Neither the module nor the hook touches UserChoice's value: the module's ONE reg.exe argv
    // table is the query (asserted as "exactly one reg args function, and it is the query"), no
    // registry API is called directly, and the hook never names UserChoice at all. (`"set"` does
    // appear in the module — it is Linux's `xdg-settings set`, the platform's own sanctioned
    // write, which is exactly the boundary the module states.)
    const regArgFns = [...defaultMail.matchAll(/fn (reg_[a-z_]*args)\(/g)].map((m) => m[1]);
    expect(regArgFns).toEqual(["reg_query_args"]);
    expect(defaultMail).toContain('"query".into()');
    expect(defaultMail).not.toMatch(/RegSetValue|RegCreateKey|windows_registry/);
    // Mentions in prose are fine (the header EXPLAINS UserChoice); a registry VERB naming it is not.
    expect(hooks).not.toMatch(/(WriteRegStr|WriteRegDWORD|DeleteRegKey|DeleteRegValue)[^\n]*UserChoice/);

    // Linux: the desktop entry the detector and the setter name is the bundler's own
    // `{product_name}.desktop`.
    const desktopId = /const LINUX_DESKTOP_ID: &str = "([^"]+)";/.exec(defaultMail)?.[1];
    expect(desktopId).toBe("ohmail.desktop");
  });

  /**
   * THE KEY AN EARLIER VERSION STORED IS COPIED, NEVER MOVED.
   *
   * A machine that has run the previous macOS client already has this install's key, under that
   * client's own coordinates. The shell adopts it rather than minting a fresh one — a fresh key
   * would leave the mailbox password sealed months ago unreadable, with nothing on screen able to
   * say why.
   *
   * The DELETE is the half that has to be asserted rather than reasoned about: the older app may
   * still be installed and still needs that item, so a migration that tidied up after itself would
   * break an app somebody may open five minutes later. The ordering and the fallbacks are proven in
   * Rust (`cargo test --features local-engine`); what this adds is that no delete exists to be
   * called in the first place.
   */
  it("adopts an earlier version's key and never removes it", () => {
    /*
     * THE COORDINATES ARE LITERALS HERE BECAUSE THE SOURCE THEY WERE READ FROM IS GONE.
     *
     * This used to read `defaultService` and `defaultAccount` out of the macOS client's own
     * `KeychainKeyStore.swift`, so the two sides could not drift. That client is retired and its
     * directory is deleted, which changes what "the other side" means: the coordinates are no
     * longer a shared constant between two live programs, they are the fixed, historical address
     * of an item sitting in the Keychain of every machine that ever ran the old app.
     *
     * A fixed address is exactly what must NOT be re-derived. `io.ohmail.desktop` / `kek.v1` are
     * spelled out below, and the point of asserting them is that they can never be "tidied up" to
     * match a newer naming scheme: change either string and the shell mints a fresh key, leaving
     * every mailbox password sealed by the old one unreadable, with nothing on screen able to say
     * why. The literals ARE the contract now; the Swift file was only ever a copy of it.
     */
    const engine = read("src-tauri/src/engine.rs");
    expect(engine).toMatch(/LEGACY_KEYSTORE_SERVICE: &str = "io\.ohmail\.desktop"/);
    expect(engine).toMatch(/LEGACY_KEYSTORE_ENTRY: &str = "kek\.v1"/);
    // Nothing in this module can delete a keystore item.
    expect(engine).not.toMatch(/delete_credential|delete_password/);
  });

  /**
   * The engine's lifecycle owns a child process on a private pipe, one item in the keystore, one
   * file it writes, and two paths it reads the existence of.
   *
   * It opens no socket. `std::fs` USED TO BE FORBIDDEN OUTRIGHT HERE, and the allow-list below is
   * what replaced that; a ban that has to be relaxed is worth nothing, so each entry names the
   * capability it stands for and anything else fails — a `read_to_string`, a `remove_file`, a
   * `copy` appearing in this module is new and has to be argued rather than absorbed.
   *
   * ── `fs::metadata` IS THE NEWEST ENTRY, AND IT RETIRED A CLAIM THIS TEST USED TO MAKE ──────
   *
   * The claim was that the module does not PROBE the filesystem at all: whether the engine existed
   * was answered by trying to start it and reading `NotFound` back, which is one syscall instead of
   * two and cannot go stale between the check and the spawn.
   *
   * **That answer stopped being available when the spawn stopped being the engine.** The engine is
   * a Node program, and the shell now resolves a Node runtime and spawns `<node> <engine>` — the
   * only launch shape that works on Windows, which has no shebang mechanism. So what gets spawned
   * is the runtime, and the runtime is there; a missing engine would come back as a module error
   * and a non-zero exit, i.e. as a crash loop against a build that is behaving exactly as intended.
   * Choosing a runtime has the same shape: "runnable, not merely present" is not a question a spawn
   * can answer, because a file without the execute bit fails with a permission error rather than
   * `NotFound` — a different sentence for the same absence.
   *
   * So the probe is real, and it is bounded rather than hidden: ONE call, in one function
   * (`look`), which reports whether a path is a regular file and whether it is executable, and
   * which every branch of `plan_with` is driven through in the Rust suite. It reads no contents and
   * it opens nothing.
   */
  it("touches the filesystem to write its log, its key file, and to look at two paths", () => {
    const engine = read("src-tauri/src/engine.rs");
    const allowed = new Set([
      "fs::create_dir_all", // the log directory, on first run — and the data directory, for the key file
      "fs::rename", // rotation: one generation kept
      "fs::metadata", // `look`: is the engine there, and is the runtime runnable
      "fs::Metadata", // …and its type, in the one helper that reads the mode
      "fs::PermissionsExt", // the execute bit, on Unix — and the key file's own mode
      /* ── THE KEY FILE'S FIVE, AND THE CONSUMER THEY WERE ADDED FOR ─────────────────────────
       * The per-install key is mirrored to a file beside the app's data, because an ad-hoc
       * signed build is refused its own keystore item as soon as its binary changes and the
       * stored mailbox password would be orphaned on every update. That mirror is the ONLY new
       * consumer of the filesystem in this module, and these are the calls it needs:
       * one open that creates the file with its mode already set, one write, one re-tightening
       * of an existing file's mode, and one read back. Anything beyond them still fails. */
      "fs::OpenOptions", // create the key file
      "fs::OpenOptionsExt", // …with `0600` at creation, never write-then-chmod
      "fs::set_permissions", // re-tighten a file an earlier run or a backup tool widened
      "fs::Permissions", // …the mode handed to it
      "fs::read_to_string", // read the key back — the one read in this module
      /* ── THE STAGING DIRECTORY'S THREE ───────────────────────────────────────────────────────
       * One `read_dir` and two removals for the sweep that keeps `<app_data>/opened` from growing
       * without bound (the save's staging files, and the holders the retired `open_attachment`
       * left there). The removals are the entries this list would have been most wrong to absorb
       * quietly, so what they may reach is asserted below. */
      "fs::create_dir", // the start over's set-aside directory (`set_store_aside`), never `_all`
      "fs::read_dir", // the sweep, over that directory and nothing else
      "fs::remove_file", // …a swept file
      "fs::remove_dir_all", // …or the holder it sat in
      /* ── THE DIAGNOSTIC FILE'S ONE WRITE, AND THE CONSUMER IT WAS ADDED FOR ─────────────────
       * Settings → About writes one file a person sends by hand, beside `engine.log`. One write
       * to a sibling and one rename onto the constant name, in the LOG's own directory; and the
       * log's tail is read back for the window's builder through one `File::open`. Each is
       * counted and its path pinned below, so neither can be pointed anywhere else. */
      "fs::write", // the diagnostic file's sibling, renamed into place
    ]);
    const used = [...engine.matchAll(/\bfs::(\w+)/g)].map((m) => `fs::${m[1]}`);
    // The harness bites only if it found something to classify.
    expect(used.length).toBeGreaterThan(0);
    for (const call of used) {
      expect(allowed, `engine.rs reaches the filesystem through ${call}`).toContain(call);
    }
    // The path is the platform's, not this file's invention — and it is a LOG directory, so
    // nothing here can be pointed at the mail mirror or the user's home by editing a string.
    expect(engine).toMatch(/app_log_dir\(\)/);
    // The one file it opens, and the cap that bounds it.
    expect(engine).toMatch(/LOG_FILE_NAME: &str = "engine\.log"/);
    expect(engine).toMatch(/LOG_MAX_BYTES: u64 = 5 \* 1024 \* 1024/);

    // THE PROBE IS ONE FUNCTION AND IT ONLY ASKS ABOUT THE PATH ITSELF. `metadata` appears exactly
    // once; a second call site is a second place the module could learn something about the disk,
    // which is the widening this entry exists to make visible rather than the one call it permits.
    expect(engine.match(/fs::metadata/g)).toHaveLength(1);
    expect(engine).toMatch(/pub fn look\(path: &Path\) -> Found/);
    // `look` classifies and never reads. The module's ONE read is the key file's own read-back,
    // so the ban is narrowed to a count rather than dropped: a second `read_to_string`, a
    // `File::open` or a directory listing is a new capability and fails here as it always did.
    expect(engine.match(/fs::read_to_string/g)).toHaveLength(1);
    expect(engine).not.toMatch(/fs::File::open/);
    /* THE LOG'S TAIL, THE LOCK'S RECORD AND A PID'S START TIME ARE THE THREE READS. The tail:
       one `File::open` inside the tail reader, whose one caller hands it the path the log was opened
       at. The lock: one inside `read_lock`, which the unlock press calls twice — to judge the holder,
       and to check the file is still the one judged before removing it — on the plan's lock path
       only. The start time: one inside the witness's `start_ticks_of`, the kernel's own
       `/proc/<pid>/stat` for a pid and nothing else, which backs a free witness on Linux. */
    expect(engine.match(/\bFile::open\(/g)).toHaveLength(3);
    /* THE SAVE OPENS NO FILE BY A NAME: what this window holds was opened when it was staged
       (`attachment_preview.rs`), and the copy into Downloads reads that handle. No window value names a path. */
    expect(engine).toMatch(/fn copy_staged\(mut staged: &File, bytes: u64, file: &mut File\) -> io::Result<\(\)> \{\s*let copied = io::copy\(&mut staged, file\)\?;\s*if copied == bytes \{/);
    expect(engine).toMatch(/let held = previews\.held\(window, generation, attachment_id\)[\s\S]{0,300}?held\.read\(\|staged\| copy_staged\(staged, held\.size, file\)\)/);
    expect(engine.match(/copy_staged\(/g)).toHaveLength(2);
    /* ONE REMOVAL IS A DOWNLOAD'S OWN FAILED COPY: the file `create_new` made a moment before
       in the same arm, removed when its fill or flush failed, never any other name. */
    expect(engine).toMatch(/match options\.open\(&path\) \{\s*Ok\(mut file\) => \{\s*let written = fill\(&mut file\)[\s\S]{0,900}?drop\(file\);\s*let _ = fs::remove_file\(&path\);/);
    /* THE WINDOW CANNOT NAME A FILE FOR THE ENGINE TO WRITE: the save's target header is dropped
       from every window request at the one command that forwards them. */
    const status = engine.split("fn engine_status<R:")[1]?.split("/// Choose a door")[0] ?? "";
    expect(status).toContain("crate::secondary_window::session(window.label())");
    expect(status).toContain('{"state": "stopped", "mode": null, "windowSessionEnded": true}');
    expect(status).toMatch(/if bound\.is_some\(\) && engine\.is_none\(\) \{\s*return expired\(\);/);
    expect(status).toMatch(/shell\.calendar_engine\(session\)\.is_none_or\(\|current\| !Arc::ptr_eq\(&current, &engine\)\)/);
    expect(read("src/DesktopGate.tsx")).toMatch(/if \(serving\?\.windowSessionEnded\)/);
    const request = /^async fn engine_request<R: tauri::Runtime>\([\s\S]+?^\}/m.exec(engine)?.[0] ?? "";
    const command = request.replace(/^\s*\/\/.*$/gm, "");
    expect(command).toMatch(
      /let body = window_request_body\(body, body_text, body64\)\?;\s*let headers = window_headers\(headers\);/,
    );
    expect(command).toMatch(/let session = bound_session\.or\(expected_calendar_session\);\s*let engine = match session \{\s*Some\(session\) => shell\.calendar_engine\(session\)\.ok_or\("the calendar session changed"\)\?,\s*None => shell\.engine\(\),\s*\};/);
    expect(command).toMatch(/let answer = engine\.request_async\(EngineRequest \{ method, url, headers, body \}\)\.await\?;/);
    expect(command.match(/\.request(?:_async)?\(/g)).toHaveLength(1);
    expect(engine).toMatch(
      /fn window_headers\(headers: Vec<\(String, String\)>\) -> Vec<\(String, String\)> \{\s*headers\s*\.into_iter\(\)\s*\.filter\(\|\(name, _\)\| !name\.trim\(\)\.eq_ignore_ascii_case\(ATTACHMENT_FILE_TARGET_HEADER\)\)\s*\.collect\(\)\s*\}/,
    );
    expect(engine).toMatch(/pub\(super\) fn start_ticks_of\(pid: u32\) -> Option<u64> \{[\s\S]{0,140}?File::open\(format!\("\/proc\/\{pid\}\/stat"\)\)/);
    expect(engine).toMatch(/fn tail_lines\(path: &Path, max_bytes: u64\) -> Vec<String> \{[\s\S]{0,120}?File::open\(path\)/);
    expect(engine).toMatch(/fn read_lock\(lock: &Path\) -> io::Result<Option<HeldLock>> \{\s*let mut file = match File::open\(lock\)/);
    expect(engine.match(/read_lock\(lock\)/g)).toHaveLength(2);
    expect(engine.match(/diagnostic_tail\(&path, DIAGNOSTIC_TAIL_LINES, DIAGNOSTIC_TAIL_BYTES\)/g)).toHaveLength(1);
    expect(engine).toMatch(/let lines = open_log_path\(\)\s*\.map\(\|path\| diagnostic_tail\(/);
    /* …and the diagnostic file's one write, beside the log under the constant name. */
    expect(engine.match(/fs::write\(/g)).toHaveLength(1);
    expect(engine).toMatch(/fs::write\(&partial, text\.as_bytes\(\)\)/);
    expect(engine).toMatch(/let partial = dir\.join\(format!\("\{DIAGNOSTIC_FILE_NAME\}\.partial"\)\);/);
    expect(engine).toMatch(/let dir = open_log_path\(\)\s*\.and_then\(\|path\| path\.parent\(\)\.map\(Path::to_path_buf\)\)/);
    // Four renames: the log's rotation, the diagnostic file's publish, and the start over's two
    // (a stuck store and its cursor set aside, never deleted). A fifth is a new place it moves files.
    expect(engine.match(/fs::rename\(/g)).toHaveLength(4);
    expect(engine).toMatch(/fs::rename\(&from, target\.join\(name\)\)\?;\s*\}\s*\}\s*fs::rename\(&store, target\.join\(STORE_DIR_NAME\)\)\?;/);

    /* ── THE DIRECTORY LISTING AND THE TWO REMOVALS ARE COUNTED, NOT BANNED ────────────────
     * `read_dir` used to be forbidden outright on this line, beside `File::open`. It is here now
     * because opened attachments accumulate and something has to take them away, and the ban is
     * NARROWED TO A COUNT rather than dropped — the same move this file already made for
     * `read_to_string`. One listing and one of each removal: a second listing is a second place
     * this module can learn what is on the disk, and a second removal is a second place it can
     * take something off it.
     *
     * WHAT THEY MAY REACH IS THE POINT, and a count alone would not say it, so the sweep's own
     * signature is asserted: it takes the root it is given and iterates that one directory's
     * entries. Its only caller passes `attachment_root(...)`, which is composed from the app's own
     * data directory and a constant — so there is no path from a value in the window to a file
     * this module can delete. Change the sweep to take a caller-supplied path, or point it
     * anywhere but `attachment_root`, and this goes red. */
    /* THE SECOND `remove_dir_all` IS THE CANDIDATE WALK'S TEARDOWN, and the pin moved with the
     * reason rather than being raised to make a run green. The paired door's first step starts an
     * engine for a CANDIDATE — an address somebody pasted, unproven — in a directory of its own,
     * and removing that directory is how a refused candidate is undone. It is held to exactly the
     * standard the sweep is: the path is composed from the app's own data directory and a CONSTANT
     * name in `config.rs`, never from anything the window said, and the removal names that one
     * variable. A candidate directory derived from the origin, the pin, or any other value off the
     * wire would put a window-supplied component into a path this module deletes. A door switch
     * discards through the same slot (`clear_candidate_slot`): `config.rs` moves a pairing's own
     * directory, or the copy it set aside, into it by rename, and this one removal empties it. */
    /* THE SECOND `remove_file` IS THE FAILURE CARD'S "UNLOCK AND RETRY", and the pin moved with
     * the reason: a data-directory lock whose owner the engine cannot judge (a torn record after
     * a power cut, a live pid it cannot tell from a second engine) refuses every later start. The
     * removal is held to the sweep's own standard — the path is the PLAN's data directory joined
     * with the sidecar's constant lock name, never a value from the window — and the shell having
     * given up on its OWN engine says nothing about the holder: after a restart it is the previous
     * copy's engine, still running. So a running pid keeps its lock, and the file is read again
     * and compared before it goes. Each fact is asserted below beside the count. */
    expect(engine.match(/fs::read_dir/g)).toHaveLength(1);
    expect(engine.match(/fs::remove_file/g)).toHaveLength(3);
    expect(engine.match(/fs::remove_dir_all/g)).toHaveLength(2);
    expect(engine).toMatch(
      /let lock = dir\.join\("sidecar\.lock"\);\s*let witness = witness::read\(&dir\);\s*remove_unheld_lock\(&lock, process_is_running, &witness\)/,
    );
    expect(engine.match(/remove_unheld_lock\(&lock, process_is_running, &witness\)/g)).toHaveLength(1);
    expect(engine.match(/fs::remove_file\(lock\)/g)).toHaveLength(1);
    /* THE WITNESS DECIDES FIRST, and the pid's rule is what is left: a held witness keeps the lock,
     * a free one removes a record its engine wrote while holding it unless that record's pid still
     * names its engine (the belt), and any other record is judged by its pid as before. */
    expect(engine).toMatch(
      /fn remove_unheld_lock\(lock: &Path, running: impl Fn\(u32\) -> bool, witness: &witness::Reading\) -> Result<\(\), String> \{[\s\S]*?witness::Reading::Held => return Err\(format!\("\{UNLOCK_HELD\}\{ITS_ENGINE_STILL_RUNS\}"\)\),[\s\S]*?served\.iter\(\)\.find\(\|entry\| entry\.hash == hash\)[\s\S]*?Some\(served\) => \{\s*if witness::still_that_engine\(&judged\.bytes, served\) \{\s*return Err\(format!\("\{UNLOCK_HELD\}\{ITS_ENGINE_STILL_RUNS\}"\)\);[\s\S]*?None => \{\s*if let Some\(pid\) = lock_pid\(&judged\.bytes\) \{\s*if running\(pid\) \{[\s\S]*?Some\(now\) if now == judged => \{\}[\s\S]*?fs::remove_file\(lock\)/,
    );
    /* THE WITNESS'S OWN REACH: one file, beside the lock, in the plan's data directory. Its three
     * opens name that file only, its one read of the lock record is the plan's `sidecar.lock`, its
     * one write is the served list into its own file, its one other read is a pid's start time,
     * and it removes and renames nothing. */
    const witnessModule = /\nmod witness \{([\s\S]*?)\n\}\n/.exec(engine)?.[1] ?? "";
    expect(witnessModule, "the witness module was not found").toContain('pub(super) const FILE: &str = "engine.hold";');
    expect(witnessModule.match(/\.open\(/g)).toHaveLength(3);
    expect(witnessModule.match(/\.open\((?:path|dir\.join\(FILE\))\)/g)).toHaveLength(3);
    expect(witnessModule).toMatch(/let path = dir\.join\(FILE\);/);
    expect(witnessModule.match(/read_lock\(/g)).toEqual(['read_lock(']);
    expect(witnessModule).toMatch(/read_lock\(&dir\.join\("sidecar\.lock"\)\)/);
    expect(witnessModule.match(/write_all\(/g)).toEqual(["write_all("]);
    expect(witnessModule).toMatch(/file\.write_all\(kept\.as_bytes\(\)\)/);
    expect(witnessModule).not.toMatch(/\bfs::(?!OpenOptionsExt\b)|remove|rename/);
    expect(witnessModule.match(/File::open\(/g)).toEqual(["File::open("]);
    // The witness is taken where the engine is spawned, and its directory is the plan's.
    // Showing the last mail list shares the plan directory with the compile cache.
    expect(engine).toMatch(/let data_dir = plan_data_dir\(&launch\);\s*if let Some\(dir\) = &data_dir \{[^}]*command\.env\("NODE_COMPILE_CACHE", dir\.join\("node-compile-cache"\)\);\s*\}\s*(?:\/\/[^\n]*\n\s*)*let held = data_dir\.and_then\(\|dir\| witness::take\(&dir\)/);
    expect(engine).toMatch(/if !matches!\(self\.engine\(\)\.state\(\), EngineState::Failed \{ \.\. \}\) \{/);
    expect(engine).toMatch(/let dir = config::candidate_data_dir\(root\);/);
    expect(engine.match(/fs::remove_dir_all\(&dir\)/g)).toHaveLength(1);
    const configRs = read("src-tauri/src/config.rs");
    expect(configRs).toMatch(/const CANDIDATE_DIR_NAME: &str = "engine-candidate";/);
    expect(configRs).toMatch(
      /pub fn candidate_data_dir\(root: &Path\) -> PathBuf \{\s*root\.join\(CANDIDATE_DIR_NAME\)\s*\}/,
    );
    expect(engine).toMatch(/fn sweep_attachments\(root: &Path, keep: Duration\)/);
    expect(engine).toMatch(/let Ok\(entries\) = fs::read_dir\(root\)/);
    // No caller here: a save copies what is staged already. The one caller is `attachment_preview.rs`, on
    // `attachment_dir`, pinned in "the preview's reach".
    expect(engine.match(/sweep_attachments\(/g)).toEqual(["sweep_attachments("]);
    expect(engine).toMatch(/const ATTACHMENT_DIR: &str = "opened"/);
    expect(engine).toMatch(/let root = dir\.join\(ATTACHMENT_DIR\)/);

    // The retired open's holder directory is gone with it: this module creates no directory there.
    expect(engine).not.toMatch(/fs::create_dir\(&holder\)/);

    /* The staged attachment is somebody's mail: private on the directory, for the same reason the
     * key file is. */
    expect(engine).toMatch(/Permissions::from_mode\(0o700\)/);

    /* ── THE KEY FILE IS PRIVATE AT CREATION, NOT PRIVATE SHORTLY AFTERWARDS ───────────────
     * A key written world-readable and chmoded a moment later has already leaked to anything
     * watching the directory, and the window is exactly as long as a backup daemon needs. The
     * mode is asserted at BOTH places it is set: on the open that creates the file, and on the
     * re-tightening that covers a file an earlier run left behind. Losing either one is a
     * silent downgrade of the only thing protecting the key once the keystore has refused. */
    expect(engine).toMatch(/options\.mode\(0o600\)/);
    expect(engine).toMatch(/Permissions::from_mode\(0o600\)/);
    // …and the key file is the only path this module composes under the data directory.
    expect(engine).toMatch(/KEYSTORE_FILE: &str = /);

    /* ── ONE WRITER OF THE KEY FILE, BEHIND THE RESOLVER'S ONE DOOR ────────────────────────
     * `write_key_file` is defined once and called once, as the `write_file` door `install_key_in`
     * hands `resolve_install_key`, so which store keeps a key is decided in one function. A second
     * caller would be a second decision. The file is read and written by exactly two joins. */
    expect(engine.match(/\bwrite_key_file\(/g)).toHaveLength(2);
    expect(engine).toMatch(/write_file: &\|key\| write_key_file\(app_data, key\)/);
    expect(engine.match(/\.join\(KEYSTORE_FILE\)/g)).toHaveLength(2);
    // The launch line names the store that served the key (`key source file | platform:… | env`).
    expect(engine).toMatch(/log_line\(format_args!\("key source \{from\}"\)\)/);
  });

  /**
   * THE SETTINGS MODULE IS THE ONLY OTHER FILE THAT TOUCHES DISK, AND ITS LIST IS ITS OWN.
   *
   * The same guard, applied where the second filesystem capability actually landed rather than
   * relaxed where the first one lives. `config.rs` writes and removes exactly two things — the
   * settings file, and the cloud door's sealed session on a sign-out — and every call it uses is
   * named here. A `copy`, a `read_dir` or a `remove_dir_all` appearing in it is a new capability
   * and has to be argued rather than absorbed; `remove_dir_all` in particular is the one that would
   * delete somebody's frozen mirror, which this app's door-switch rule says never happens.
   *
   * `fs::read` is the one addition since, argued rather than absorbed: the operator CA's record
   * binds the file to one server by its digest, so the module reads that file's BYTES. It reads
   * and never writes it, and the removal half of this list is unchanged.
   */
  it("keeps the settings module's filesystem reach to its declared operations", () => {
    const config = read("src-tauri/src/config.rs");
    const allowed = new Set([
      "fs::create_dir_all", // the app's data directory, on first run
      "fs::read_to_string", // the settings file
      "fs::metadata", // creation time of this store, for the last mail list at startup
      "fs::read", // the operator CA's bytes, digested into the record that binds it to one server
      "fs::write", // named only in `write_private`'s prose now — see the assertion below
      "fs::set_permissions", // 0600 on it
      "fs::Permissions", // the mode it is set to
      "fs::PermissionsExt", // and the Unix trait that spells the mode
      "fs::remove_file", // the settings file, the cloud door's sealed session, a failed staging file
      // ── The atomic replacement, which is four calls and not one ───────────────────────────
      "fs::OpenOptions", // the staging file, created rather than truncated over the target
      "fs::OpenOptionsExt", // the Unix trait that lets that create be 0600 from its first byte
      "fs::File", // the parent directory, opened only to fsync the rename
      "fs::rename", // the publish step, never a torn file — and a pairing's directory, moved whole
      "fs::read_dir", // a deleted account's directory, listed so an operator authority stays in it
    ]);
    // Showing the last mail list ties a saved viewport to the current store and account.
    expect(config.match(/fs::metadata\([^;]+/g)).toEqual(['fs::metadata(dir.join("pgdata")).ok()?.created().ok()?']);
    const startupList = /pub fn startup_list_key\([^]*?^\}/m.exec(config)![0];
    expect(startupList).toContain("let dir = data_dir(root, config.mode());");
    expect([...startupList.matchAll(/dir\.join\(([^)]+)\)/g)].map((m) => m[1])).toEqual([
      '"store-generation.json"', '"pgdata"', "CLOUD_SESSION_SEAL", '"cloud-session-refused.json"', "MIRROR_OWNER_FILE",
    ]);
    const used = [...config.matchAll(/\bfs::(\w+)/g)].map((m) => `fs::${m[1]}`);
    expect(used.length).toBeGreaterThan(0);
    for (const call of used) {
      expect(allowed, `config.rs reaches the filesystem through ${call}`).toContain(call);
    }
    // No recursive removal exists here; a deleted account's copy leaves through the slot too.
    expect(config).not.toMatch(/remove_dir/);
    // A pairing's switch adds no call: its record is written and removed like the settings file,
    // and what it discards is MOVED into the candidate slot, which `engine.rs` empties.
    expect(config.match(/fs::rename\(dir, candidate_data_dir\(root\)\)/g)).toHaveLength(1);

    /* ── AND THE SETTINGS FILE IS NEVER TRUNCATED IN PLACE ──────────────────────────────────
     * `fs::write` opens its target `O_TRUNC`, so for the width of that write the file is empty
     * or partial — and `read` treats a file that does not parse as `None`, which is an install
     * that has forgotten which door it came in by while its mailbox and sealed credential sit
     * intact behind it. Every write in this module goes through `write_private`, which stages
     * beside the target and renames over it. The name may still appear in PROSE (the header of
     * `write_private` is largely about why it is not used), so this pins the CALL: `fs::write(`
     * with an open parenthesis is the invocation, and there must be none.
     *
     * This is the guard that keeps the fix from being undone by a later "simplification". */
    expect(config, "config.rs truncates a settings file in place again").not.toMatch(/fs::write\(/);
  });

  /**
   * HOST MODE'S REACH IS THE TAILSCALE CLI AND NOTHING ELSE.
   *
   * `host.rs` is the second file in this shell that starts a foreign process, so its boundary is
   * written down the way the filesystem ones are. What it may do: run ONE binary — the Tailscale
   * CLI it discovered — with arguments composed from constants (`serve_arm_args` and friends,
   * whose serve-never-funnel and loopback-literal pins are cargo tests, shown red by mutation).
   * What it may not do: touch the filesystem (its one setting goes through `config.rs`, the
   * settings module, which keeps that guard meaningful), open a socket, or compose a URL from
   * anything the window sent — its one opener call is a constant this test pins.
   */
  it("keeps host mode's reach to one spawned CLI and one constant download page", () => {
    const hostModule = read("src-tauri/src/host.rs");
    // One spawn site. The tests' fake runner is injected, so it does not appear here.
    expect(hostModule.match(/Command::new/g)).toHaveLength(1);
    // No disk and no sockets of its own.
    expect(hostModule).not.toMatch(/\bfs::/);
    expect(hostModule).not.toMatch(/std::net|TcpStream|TcpListener|reqwest|hyper/);
    // The one address it can open is the vendor's download page, spelled once as a constant and
    // passed to the same opener every external link goes through.
    expect(hostModule).toContain(
      'pub const TAILSCALE_DOWNLOAD_URL: &str = "https://tailscale.com/download";',
    );
    expect(hostModule).toMatch(/spawn_opener\(TAILSCALE_DOWNLOAD_URL\)/);
    // And the module is compiled only where the engine is — asserted with the other cfg gates —
    // so none of this exists in the artifact the preview README describes.
  });

  /**
   * The engine's lifecycle owns a child process on a private pipe.
   *
   * It opens no socket. That absence is the whole of what the shell claims about itself, and it
   * has to hold in the file that does the most.
   *
   * `invoke_handler` USED TO BE ON THIS LIST and is deliberately not any more. It was a true
   * statement about a shell that had no engine to talk to; the local build now registers exactly
   * two commands, and pretending otherwise would mean either a false comment or a guard nobody can
   * satisfy. What replaced it is stricter about the thing that actually matters — see
   * "declares and registers its two commands only in the local build", which checks that every
   * command, every capability grant and every keystore call sits behind the feature gate, so the
   * PUBLISHED binary still contains none of them.
   */
  it("spawns a child and nothing else — no sockets", () => {
    const engine = read("src-tauri/src/engine.rs");
    expect(engine).not.toMatch(/std::net/);
    expect(engine).not.toMatch(/reqwest|hyper|ureq|curl|TcpStream|TcpListener|UnixStream/);
    // All three streams are pipes. stdin above all: the write end must belong to this process
    // alone, because closing it is how the engine is asked to leave — and because the kernel
    // closing it when this process dies is what stops an orphaned engine holding an IMAP
    // connection open. An inherited or null stdin silently removes both.
    expect(engine).toMatch(/\.stdin\(Stdio::piped\(\)\)/);
    expect(engine).toMatch(/\.stdout\(Stdio::piped\(\)\)/);
    expect(engine).toMatch(/\.stderr\(Stdio::piped\(\)\)/);
  });
});

describe("the auto-updater", () => {
  const conf = readJson("src-tauri/tauri.conf.json") as never as {
    version: string;
    plugins?: {
      updater?: { endpoints?: string[]; pubkey?: string; windows?: { installMode?: string } };
    };
  };
  const updater = read("src-tauri/src/updater.rs");

  it("points at exactly one pinned HTTPS feed — the project's own releases", () => {
    const endpoints = conf.plugins?.updater?.endpoints ?? [];
    expect(endpoints).toHaveLength(1);
    const url = endpoints[0]!;
    expect(url.startsWith("https://")).toBe(true);
    expect(url).toBe(
      "https://github.com/trafficflowhq/ohmail/releases/latest/download/latest.json",
    );
    // One literal endpoint — no template host, no wildcard.
    expect(url).not.toMatch(/\{\{|\*/);
  });

  /**
   * THE PUBKEY IS THE WHOLE SECURITY OF THE UPDATER, so its presence is asserted
   * two ways: here (a valid, decodable minisign public key ships in the config)
   * and in build.rs (an empty pubkey fails the build — the packaging gate). The
   * negative control below drives the SAME predicate over an emptied and an
   * absent pubkey, so "a build that trusts an unsigned feed" cannot pass.
   */
  const pubkeyIsValid = (c: typeof conf): boolean => {
    const key = c.plugins?.updater?.pubkey;
    if (typeof key !== "string" || key.length < 40) return false;
    let text: string;
    try {
      text = Buffer.from(key, "base64").toString("utf8");
    } catch {
      return false;
    }
    // tauri wraps the minisign public-key FILE as base64; the inner text names
    // it and carries the `RW…` key line.
    return /minisign public key/.test(text) && /\nRW/.test(text);
  };

  it("ships a valid minisign public key to verify every payload against", () => {
    expect(pubkeyIsValid(conf)).toBe(true);
  });

  it("rejects a missing or empty pubkey — the negative control for the packaging gate", () => {
    const emptied = {
      ...conf,
      plugins: { updater: { ...conf.plugins!.updater!, pubkey: "" } },
    };
    expect(pubkeyIsValid(emptied)).toBe(false);

    const absent = { ...conf, plugins: { updater: { ...conf.plugins!.updater! } } };
    delete (absent.plugins.updater as { pubkey?: string }).pubkey;
    expect(pubkeyIsValid(absent)).toBe(false);
  });

  /**
   * THE PERSON'S SETTING GATES THE INSTALL, AND THE DOWNLOAD IS NOT THE INSTALL.
   *
   * `Update::download` streams the payload and minisign-verifies it (the plugin's, untouched), and
   * the install is a SEPARATE call: at the app's quit or, for an AppImage staged beside itself, at
   * the next launch while Settings' "Install updates automatically" is on (the default), and on a
   * press only while it is off. `download_and_install`, which fused the two, is gone. Held bytes
   * are TAKEN, and a staged release is read back and verified again before any use
   * (`updater_tests.rs` drives each arm).
   *
   * The preview's dialog is non-blocking (`show`, not `blocking_show`): the answer arrives on a
   * callback instead of a parked thread, so the app stays usable with the question on screen.
   */
  it("the setting gates the INSTALL, a held release is taken and verified again, and nothing blocks", () => {
    const manualOffer = /if !user_initiated && !asks_natively\(\) && policy\(&app\) == Policy::Ask \{([^}]+)\}/.exec(updater);
    expect(manualOffer?.[1]).toMatch(/Signal::Available\(version\)[\s\S]*return;/);
    expect(updater.slice(manualOffer!.index + manualOffer![0].length)).toMatch(
      /Signal::Offered\(version.clone\(\)\)[\s\S]*let fetched = update\s*\.download\(/,
    );

    // The two calls are separate, and the fused one is not used.
    expect(updater).toMatch(/\.download\(/);
    expect(updater).toMatch(/fenced\(fence, \|\| waiting\.payload\.install\(&bytes\)\)/);
    expect(updater).not.toMatch(/download_and_install/);
    // A retry after an installer that did not start fetches through the plugin's `download`, which
    // verifies the signature before it returns a byte; the bytes the installer was handed are not
    // kept, and a staged release is read back through the check that verifies it again.
    expect(updater).toMatch(/fn fetch\(&self, on_chunk: impl FnMut\(usize, Option<u64>\)\) -> Result<Vec<u8>, Self::Error> \{\s*tauri::async_runtime::block_on\(self\.0\.download\(on_chunk,/);
    expect(updater).toMatch(/let kept = match std::mem::replace\(&mut waiting\.held, Held::Nothing\) \{\s*Held::Memory\(bytes\) => Some\(bytes\),\s*Held::Staged => waiting\.payload\.read_staged\(\)\.ok\(\),/);

    // Non-blocking, both for the question and for every notice. Matched as a CALL, so the
    // module's own note about why it does not use the blocking form does not stand in for the
    // fact — a comment is the claim under test, never evidence for it.
    expect(updater).not.toMatch(/\.blocking_show\(/);
    expect(updater).toMatch(/\.show\(move \|now\| \{/);

    /* ASKED ONCE. `prompt_ready` returns early unless the flow still owes the question, and
       `Flow::should_prompt` is false the moment "Later" is answered. Both halves are named,
       because either alone can be true while the other is not — a gate nothing calls, or a call
       with no gate. The boundary table lives in Rust (`updater_tests.rs`), where the transitions
       are driven and each one has been watched go red under a mutated implementation. */
    expect(updater).toMatch(/if !lock\(&state\.flow\)\.should_prompt\(\) \{\s*return;/);
    expect(updater).toMatch(/Signal::Deferred\)? =>? \{?\s*self\.deferred = true;/);

    // And this file writes nothing itself: a release is held in memory, or staged beside the
    // AppImage by `appimage_stage.rs`, whose every write is a `.part` renamed into place.
    //
    // Matched as CALLS and not as the bare word `write`, which is the same rule the blocking-show
    // assertion above already follows. The word spelling fired on the prose in `signed_release`
    // ("whoever can write the feed", "a feed writer cannot forge") — a guard that goes red when a
    // security comment explains who the attacker is teaches people to delete the comment. Every
    // API that could put these bytes on disk is still named, and one that is not can be added; the
    // list is the assertion, and it must stay exhaustive rather than convenient.
    expect(updater).toMatch(/held: Held,/);
    expect(updater).not.toMatch(/File::create|fs::write|tempfile|OpenOptions|\.write(_all)?\(|write!\(/);
  });

  /**
   * THE MENU ITEM IS THE WHOLE AFFORDANCE, AND ITS TEXT MOVES.
   *
   * There is no update banner in the mail window and there cannot be one: a banner needs a button,
   * a button needs a command, and a command is the exact permission the webview is refused. So the
   * item reports the flow — "Checking for Updates…", "Downloading ohmail 0.9.2…", "Restart to
   * Install 0.9.2" — and `updater.rs` owns every one of those sentences while `menu.rs` owns only
   * where the item sits.
   */
  it("triggers from the native menu and the launch check, never the webview", () => {
    expect(updater).toMatch(/CHECK_FOR_UPDATES_ID/);
    expect(updater).toMatch(/on_menu_event/);
    // The ITEM is built by `menu.rs`, which owns the whole bar; this module owns its id, its text
    // and the handler. All three halves are asserted, because any one alone can be true while the
    // others are not — an id nothing builds a menu item for is a command with no trigger at all.
    const menu = read("src-tauri/src/menu.rs");
    expect(menu).toMatch(/updater::CHECK_FOR_UPDATES_ID/);
    expect(menu).toMatch(/updater::idle_label\(w\)/);
    expect(menu).toMatch(/updater::adopt_menu_item\(app, check_item/);
    // The sentences are `words.rs`'s, in the language the run speaks; the flow picks which.
    const words = read("src-tauri/src/words.rs");
    expect(updater).toMatch(/pub fn idle_label\(w: &Words\) -> &'static str \{\s*w\.update_check\s*\}/);
    expect(words).toMatch(/update_check: "Check for Updates…"/);
    // The item says what is happening rather than one fixed word, which is the only quiet surface
    // this design leaves for "an update is waiting".
    expect(words).toMatch(/update_checking: "Checking for Updates…"/);
    expect(words).toMatch(/update_downloading: "Downloading ohmail \{version\}…"/);
    expect(words).toMatch(/update_restart: "Restart to Install \{version\}"/);

    /* THE SECOND TRIGGER, and it is not the webview either: one check shortly after launch, from
       `main.rs`. An updater whose only trigger is a menu item is an updater nobody runs. It is the
       same code path with `user_initiated = false`, which is the whole of the difference — it
       opens no window and says nothing unless it finds something. */
    expect(updater).toMatch(/pub fn on_launch/);
    expect(updater).toMatch(/check\(app\.clone\(\), false\)/);
    expect(read("src-tauri/src/main.rs")).toMatch(/updater::on_launch\(app\.handle\(\)\)/);

    /* THE THIRD TRIGGER IS SETTINGS, AND IT IS THE NARROWEST OF THE THREE.
     *
     * This assertion used to read `expect(engineCode).not.toMatch(/updater/)` — engine.rs may not
     * name the updater at all. That was the right rule while the bar was the only surface, and it
     * stopped being right when the bar stopped always existing: on a tiling Wayland compositor the
     * app draws no menu bar (`frame.rs`), so the one place a person could ask whether their mail
     * client is current was gone. It is REWRITTEN rather than deleted, because the property it
     * protected is still the important one and is unchanged: the webview is granted no UPDATER
     * PLUGIN permission, and engine.rs contains no part of the update flow.
     *
     * What engine.rs may now name is exactly five commands — the two the settings pane calls, the
     * silent check the window's daily cadence asks for, and the two that take one bool and can only
     * DELAY an install (Settings' install switch, the window's "a send waits") — and the count is
     * asserted, not just their presence: a sixth mention is a verb somebody added without
     * re-deciding this.
     *
     * IT WAS TWO, and the third was argued in rather than appended. `update_poll` exists because
     * a press is a person asking and this shell answers a person out loud: a press that finds
     * nothing raises a dialog saying so. Routing the daily cadence through `update_press` would
     * therefore have put a modal over somebody's mail every twenty-four hours for as long as the
     * app stayed open and current. The new command is `check(app, false)` — the LAUNCH check's
     * own path, silent unless it finds something — and it widens nothing else: it takes no
     * argument, names no feed, and `may_start_check` refuses it in every stage where a payload is
     * already waiting, so it can no more install than the press can.
     *
     * COMMENTS ARE STRIPPED FIRST, and that is a narrowing rather than a softening. The claim is
     * about what engine.rs COMPILES, and a raw text match cannot tell that from a sentence. It
     * stopped being able to when the launch-abort fix documented why a failed grant must not be
     * fatal, which cannot be explained without the words "before `updater::on_launch` ever ran":
     * the file whose CODE may not name the updater is exactly the file whose PROSE has to. */
    const engineCode = read("src-tauri/src/engine.rs")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const named = [...engineCode.matchAll(/updater/g)];
    expect(named, "engine.rs names the updater somewhere new — re-decide this rule").toHaveLength(12);
    expect(engineCode).toMatch(/crate::updater::update_state/);
    expect(engineCode).toMatch(/crate::updater::update_press/);
    expect(engineCode).toMatch(/crate::updater::update_poll/);
    expect(engineCode).toMatch(/crate::updater::update_set_auto/);
    expect(engineCode).toMatch(/crate::updater::update_hold/);
    expect(engineCode).toMatch(/crate::updater::leave_saved/);
    /* AND THE INSTALL FENCE, WHICH IS NOT THE FLOW. The close and every restart are engine.rs's,
       and none may end the process while an install writes the app, so this file reads the fence
       (its type, the app's one fence, a restart's wait) and asks for its exit through the
       updater's one door, saying so in the window. Six mentions, each named: nothing here
       checks, fetches, verifies or installs. A restart that did not happen after the person
       closed the app answers so (`Resume::Quitting`), and the updater ends the app itself. */
    const fence = engineCode.match(/crate::updater::\w+/g) ?? [];
    expect(fence.filter((name) => !/(?:update_(?:state|press|poll|set_auto|hold)|leave_saved)$/.test(name)).sort()).toEqual([
      "crate::updater::FENCE",
      "crate::updater::InstallFence",
      "crate::updater::after_install",
      "crate::updater::after_install",
      "crate::updater::quit",
      "crate::updater::say_a_quit_waits",
    ]);
    // And none of the flow, nor the plugin, nor a permission on it.
    for (const forbidden of [
      "tauri_plugin_updater",
      "UpdaterExt",
      "allow-updater",
      "pubkey",
      "minisign",
      "install_and_restart",
      "should_install",
    ]) {
      expect(engineCode, `engine.rs reaches into the updater: ${forbidden}`).not.toContain(forbidden);
    }

    // The window and menu share the native flow. The only window input is the intended action.
    expect(updater).toMatch(/pub fn update_press<R: Runtime>\(app: AppHandle<R>, restart: bool\) \{\s*pressed\(app, if restart \{ Press::Restart \} else \{ Press::Check \}\);/);
    expect(updater).toMatch(/MenuPick::Press\(action\) => pressed\(app, action\)/);
    expect(updater).toMatch(/Press::Check => check\(app, true\)/);
    expect(updater).toMatch(/Press::Restart => \{[^}]*restart_if_ready\(app\);/);
    const restart = /fn restart_if_ready<R: Runtime>([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(restart).toMatch(/press_now\(&flow, state.hold.held\(Instant::now\(\)\)\)/);
    expect(restart).toMatch(/if what == Press::Restart \{\s*start_install\(app\)/);
    expect(updater).toMatch(/pub fn update_state<R: Runtime>\(app: AppHandle<R>\)/);
  });

  /**
   * THE SETTINGS PANE IS TOLD THE TRUTH, INCLUDING THE UNCOMFORTABLE ONE.
   *
   * `Stage` collapses two facts: a client that is up to date and a client that REFUSED an update
   * whose version it could not confirm are both `Idle`, because from the flow's side nothing is
   * being installed either way. A pane has room to tell them apart and must, since the refusal is
   * the shape of this that would be OUR fault — a release signed without its version stops every
   * client, and "up to date" is precisely the report that makes nobody look.
   *
   * The distinction lives in `CheckResult`, which is a pure value its own tests drive across every
   * state. What those tests cannot reach without a windowing system is the WIRING — which sink
   * records which result — so it is asserted here, at the four call sites, by source.
   */
  it("records what each outcome of a check actually was", () => {
    // The two that share a stage, recorded as different facts.
    expect(updater).toMatch(
      /fn unverifiable_offer<R: Runtime>\([^)]*\) \{\s*record\(app, CheckResult::Refused, None\);/,
    );
    expect(updater).toMatch(
      /fn nothing_to_offer<R: Runtime>\([^)]*\) \{\s*record\(app, CheckResult::UpToDate, None\);/,
    );
    expect(updater).toMatch(
      /fn failed<R: Runtime>\([^)]*\) \{\s*record\(app, CheckResult::Failed, None\);/,
    );
    // …and the fourth, where a check ends by finding something.
    expect(updater).toMatch(/record\(&app, CheckResult::Offered, Some\(&version\)\);\s*signal\(&app, Signal::Offered/);

    /* ONE TRANSITION, ONE ANNOUNCEMENT. `record` deliberately does not emit — every call site is
       followed by the `signal` for the same moment, so no window can catch the pair half-applied
       and no transition emits twice. */
    expect(updater).toMatch(/fn record<R: Runtime>\(app: &AppHandle<R>, result: CheckResult, offered: Option<&str>\) \{/);
    const recordBody = /fn record<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(recordBody, "the record helper was not found — the assertion below would be vacuous")
      .toContain("state.last");
    expect(recordBody, "record announces on its own — the following signal then emits twice")
      .not.toContain("relabel");
    /* IT DOES WRITE THE LINE, THOUGH, and here for the reason the four assertions above exist:
       these call sites ARE the ends of a check, so a fifth end cannot be added without passing
       through this one function. A log call at each of the four instead would be four places for
       one of them to be forgotten. */
    expect(recordBody, "a completed check leaves no line behind")
      .toContain("log_offer(result.as_str(), offered, install_kind())");

    /* AND ONE PLACE THAT TELLS BOTH SURFACES. The bar and the pane are relabelled from the same
       call, because the failure mode of two calls is a pane saying "up to date" while the bar
       says "restart to install". */
    const relabel = /fn relabel<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(relabel, "the relabel helper was not found").toContain("set_text");
    expect(relabel, "the window is not told when the flow moves").toContain("STATE_EVENT");
    /* AND THE WRITE RUNS ON THE THREAD THAT DRAWS. Tauri's menu setters wait for that thread when
       called from any other, and a background relabel holding the item's lock there deadlocked
       against a relabel on that thread. The whole write is handed over, setters included, and the
       hand-over posts rather than waits; `updater_tests.rs` drives it against a double of Tauri. */
    expect(rustCode(relabel), "the relabel's write does not go to the thread that draws").toMatch(
      /^\s*let at = app\.clone\(\);\s*on_the_drawing_thread\(app, move \|\| \{/,
    );
    expect(relabel.indexOf("set_text"), "a setter runs before the hand-over").toBeGreaterThan(relabel.indexOf("on_the_drawing_thread("));
    expect(updater).toMatch(
      /pub\(crate\) fn on_the_drawing_thread\(drawing: &impl DrawingThread, write: impl FnOnce\(\) \+ Send \+ 'static\) \{\s*drawing\.post\(Box::new\(write\)\);\s*\}/,
    );
    expect(updater).toMatch(
      /impl<R: Runtime> DrawingThread for AppHandle<R> \{\s*fn post\(&self, write: Box<dyn FnOnce\(\) \+ Send \+ 'static>\) \{[^}]*let _ = self\.run_on_main_thread\(write\);\s*\}\s*\}/,
    );

    /* THE THREE NAMES ARE WRITTEN DOWN TWICE, in two languages that share no artifact to import
       one from — the same arrangement `menu.rs`/`native.ts` and the progress window already have.
       A drift here is not a crash: the pane listens for an event nothing emits and invokes a
       command nothing registers, and simply never appears. */
    const window = read("src/update.ts");
    expect(updater).toMatch(/pub const STATE_EVENT: &str = "updater:\/\/state";/);
    expect(window).toMatch(/UPDATE_STATE_EVENT = "updater:\/\/state"/);
    expect(window).toMatch(/STATE_COMMAND = "update_state"/);
    expect(window).toMatch(/PRESS_COMMAND = "update_press"/);
    // …and the window's own vocabulary matches the shell's wire names for the last result.
    for (const result of ["upToDate", "refused", "failed", "offered"]) {
      expect(updater, `the shell does not answer ${result}`).toContain(`"${result}"`);
      expect(window, `the window does not know ${result}`).toContain(`"${result}"`);
    }

    /* THE PANE AND THE DIALOG SAY THE SAME THING ABOUT A REFUSAL, and this is a claim pin rather
       than a style rule. The shell's dialog and the settings row report ONE event — an update
       exists whose version this client could not confirm — and a person can meet both in the same
       minute. Two wordings of one fact is how one of them ends up softer than the other, and the
       softer one here would be the sentence that stops anybody looking into a release we signed
       wrong. Asserted on the two claims, not on the whole string: the dialog is a sentence and the
       row is a description, and they may differ in shape. */
    const copy = (JSON.parse(read("../webapp/messages/en.json")) as {
      update: Record<string, string>;
    }).update;
    expect(copy.refused, "the refusal copy no longer says nothing was installed")
      .toContain("nothing was installed");
    expect(copy.refused, "the refusal copy no longer says the installed version is untouched")
      .toContain("The version you have is unchanged");
    /* Rust line-continuations are unwrapped before matching: the dialog's sentence is split
       across source lines with a trailing backslash, and asserting on the wrapped form would make
       this test a hostage to where somebody re-flowed a comment. */
    const spoken = read("src-tauri/src/words.rs").replace(/\\\s*\n\s*/g, "");
    expect(spoken, "the dialog no longer says nothing was installed")
      .toContain("so nothing was installed");
    expect(spoken, "the dialog no longer says the installed version is untouched")
      .toContain("The version you have is unchanged.");
    // …and neither may claim currency, which is the whole point of the distinction.
    expect(copy.refused).not.toMatch(/up to date|newest release/i);
    expect(spoken).not.toMatch(/up to date[^"]*could not confirm/i);
  });

  /**
   * NO DEAD ENDS, AND NO DEVELOPER SENTENCES IN A USER'S DIALOG.
   *
   * Every failure used to be a single-button alert carrying the library's own error text —
   * "The update check failed: error sending request for url (…)" — which is a string a person can
   * neither read nor act on, behind a button that does nothing. A failure now says one plain
   * sentence, offers "Try again", and only appears at all when the user asked for the check.
   */
  it("answers a failure with a plain sentence and a retry, not an alert", () => {
    const words = read("src-tauri/src/words.rs");
    expect(words).toMatch(/failed_retry: "Try again"/);
    expect(updater).toMatch(/\.update_failed\(failure\)/);
    expect(updater).toMatch(/check\(retry, true\)/);
    // The sentences are the module's own, and no formatted error is interpolated into any of them.
    expect(words).toMatch(/ohmail could not fetch the update\./);
    expect(updater).not.toMatch(/\{e\}/);
    // A check nobody asked for fails silently — an unrequested error box over somebody's mail is
    // the interruption this flow exists to remove.
    expect(updater).toMatch(/fn failed<R: Runtime>\(app: &AppHandle<R>, user_initiated: bool\)/);
    expect(updater).toMatch(/if user_initiated \{\s*say_it_failed/);
  });

  /**
   * AN INSTALL THIS APP CANNOT REPLACE IS NEVER ASKED ABOUT — the wiring, which no unit test can
   * reach.
   *
   * `InstallKind`, `classify` and `menu_text` are pure and `updater_tests.rs` drives every kind
   * through them. What those tests cannot see is WHERE the gate sits, and the whole fix is that it
   * sits at the one door: `check` is what the launch check, the settings press, the daily poll and
   * the failure dialog's Try-again all call, so one refusal there covers all four. A gate added to
   * three of them instead would leave the fourth fetching a release it cannot install.
   */
  it("gates the feed at the one door every check goes through", () => {
    const body = /fn check<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(body, "the check helper was not found — every assertion below would be vacuous")
      .toContain("may_start_check");
    const gate = /if !install_kind\(\)\.self_applies\(\) \{([\s\S]*?)\n    \}/.exec(body)?.[1] ?? "";
    expect(gate, "the install-kind gate was not found — the assertions below would be vacuous")
      .toBeTruthy();
    expect(gate, "the feed is reached on an install that cannot apply the payload")
      .toContain("return;");
    /* …and it SAYS SO rather than returning silently. A `.deb` that never asked a feed and a
       check that asked and found nothing are different facts, and both used to be invisible. */
    expect(gate, "the refusal leaves no line behind")
      .toContain('log_offer("installKind", None, install_kind())');
    /* …and it runs BEFORE the flow is moved. Asserted against the line that moves it
       (`Signal::CheckStarted`) rather than against the flow's own guard, because a gate placed
       between those two is still ahead of `may_start_check` and already wrong: the stage would go
       to `Checking`, the bar would relabel to "Checking for Updates…", and the refusal would then
       return and leave it there for the life of the window. */
    expect(body, "the check-started signal was not found in this body")
      .toContain("Signal::CheckStarted");
    expect(body.indexOf("self_applies"), "the gate runs after the flow has already moved")
      .toBeLessThan(body.indexOf("Signal::CheckStarted"));

    // The four callers, all of them through `check` and none of them reaching the plugin itself.
    expect(updater).toMatch(/pub fn on_launch<R: Runtime>[^}]*check\(app\.clone\(\), false\)/);
    expect(updater).toMatch(/pub fn update_poll<R: Runtime>[^}]*check\(app, false\)/);
    expect(updater).toMatch(/Press::Check => check\(app, true\)/);
    expect(updater).toMatch(/check\(retry, true\)/);
    // One updater built in the module: the flow's own run, behind the gate, with our hook.
    expect([...updater.matchAll(/app\.updater_builder\(\)/g)]).toHaveLength(1);
    expect([...updater.matchAll(/app\.updater\(\)/g)]).toHaveLength(0);

    /* THE BAR AND THE PANE READ THE SAME INSTALL, AND THE SAME HOLD. `relabel` is the one place
       both surfaces are written, so the kind and a waiting send are folded in there rather than at
       each of them — the failure mode of two readers is a pane saying "updates come from your
       package manager" beside a bar offering to check, or a bar offering Restart while a send waits. */
    const relabel = /fn relabel<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(relabel, "the relabel helper was not found").toContain("set_text");
    expect(relabel).toContain("menu_text_in(kind, &flow, standing.held, crate::shell_language::words())");
    expect(relabel).toMatch(/told\(&flow, last, kind, standing\)/);
    expect(updater).toMatch(/fn told\(flow: &Flow, last: Option<Check>, kind: InstallKind, standing: Standing\) -> serde_json::Value \{\s*let mut told = report_with\(flow, last, env!\("CARGO_PKG_VERSION"\), kind, standing\);/);
  });

  /**
   * THE KIND'S NAMES ARE WRITTEN DOWN TWICE, in two languages that share no artifact to import
   * one from — the arrangement the event names and the check results already have. A drift is not
   * a crash here either: the window reads a name it does not know, degrades it to "unknown", and
   * quietly shows a packaged install the sentences of a self-updating one.
   */
  it("names every install kind the same way in the shell and in the window", () => {
    const window = read("src/update.ts");
    const kinds = [
      "appimage",
      "deb",
      "rpm",
      "linuxPackage",
      "flatpak",
      "windowsSetup",
      "macBundle",
      "macAppStore",
      "preview",
      "unpackaged",
    ];
    for (const kind of kinds) {
      expect(updater, `the shell does not answer ${kind}`).toContain(`"${kind}"`);
      expect(window, `the window does not know ${kind}`).toContain(`"${kind}"`);
    }
    // Both lists are CLOSED: neither side may carry a name the other has never heard of. The
    // count is not spelled here — it moves with the kinds and a figure in a comment would rot.
    const shellNames = [...updater.matchAll(/InstallKind::\w+ => "(\w+)"/g)].map((m) => m[1]);
    expect(shellNames.sort()).toEqual([...kinds].sort());
    const windowList = /export const INSTALL_KINDS = \[([\s\S]*?)\] as const;/.exec(window)?.[1];
    expect(windowList, "the window's list was not found").toBeTruthy();
    const windowNames = [...(windowList ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
    // The window carries one more: "unknown", for a shell that named a kind it has never heard of.
    expect(windowNames.sort()).toEqual([...kinds, "unknown"].sort());
    expect(updater, "the report does not carry the install kind").toContain('"installKind"');
  });

  it("reaches the network only through the plugin — no hand-rolled socket", () => {
    // updater.rs is ALLOWED to reach the network (that is its job), but only via
    // tauri-plugin-updater; it must not open a raw socket or a second HTTP client.
    expect(updater).toMatch(/tauri_plugin_updater/);
    expect(updater).not.toMatch(/reqwest|hyper|ureq|curl|TcpStream|TcpListener|UnixStream/);
    expect(updater).not.toMatch(/std::(net|process)/);
    /* FOUR DISK READS, AND EACH ONE IS NAMED BY ITS ARGUMENT. `install_kind` stats
       `/.flatpak-info` for a sandboxed install, stats `$APPIMAGE` for a file there is something to
       replace, reads `/proc/self/mountinfo` for what is mounted where, and stats the running
       executable for the device it is served from — the last two being how a mounted AppImage is
       told from a copy under a directory somebody named `.mount_something`. Those are the only
       filesystem calls this module makes: an updater writing files outside the plugin would be
       applying an update by hand, with none of the verification that lives there. Asserted as the
       WHOLE list rather than as an allowance, so a fifth read cannot slip in beside them. */
    const disk = [...updater.matchAll(/std::fs::[a-z_]+/g)].map((m) => m[0]);
    expect(disk).toEqual([
      "std::fs::metadata",
      "std::fs::read_to_string",
      "std::fs::metadata",
      "std::fs::metadata",
    ]);
    expect(updater).toMatch(/std::fs::metadata\("\/proc\/self\/exe"\)/);
    expect(updater).toMatch(/std::fs::read_to_string\("\/proc\/self\/mountinfo"\)/);
    expect(updater).toMatch(/std::fs::metadata\(image\)/);
    expect(updater).toMatch(/std::fs::metadata\("\/\.flatpak-info"\)/);
  });

  /**
   * THE RESTARTED COPY GETS NONE OF THIS LAUNCH'S DESCRIPTORS. The AppImage runtime hands the app
   * its keep-alive pipe without close-on-exec, and a restart that spawned the new image with it
   * kept the replaced image mounted until the new app quit. `inherited_fds_tests.rs` reads a
   * child's descriptor table; this holds both restarts to the CALL before the spawn.
   */
  it("withholds the launch's descriptors before either restart spawns the new copy", () => {
    const code = (src: string) => src.replace(/^\s*\/\/.*$/gm, "");
    const withhold = "crate::inherited_fds::withhold_from_the_restart();";
    /* The press's restart and the launch's are one function, which the press reaches from its
       install and the launch from its staged release. */
    expect(code(/fn install_and_restart<R: Runtime>[\s\S]*?\n\}\n/.exec(updater)?.[0] ?? ""))
      .toContain('Attempt::Installed => restart_into_the_new_copy(app, "press"),');
    const install = code(/fn restart_into_the_new_copy<R: Runtime>[\s\S]*?\n\}\n/.exec(updater)?.[0] ?? "");
    expect(install, "restart_into_the_new_copy was not found").toContain("app.restart();");
    expect(install.indexOf(withhold)).toBeGreaterThan(-1);
    expect(install.indexOf(withhold)).toBeLessThan(install.indexOf("app.restart();"));
    const relaunch =
      /\.show_with_result\(move \|result\| \{[\s\S]*?\}/.exec(code(read("src-tauri/src/renderer_recovery.rs")))?.[0] ?? "";
    expect(relaunch, "the relaunch answer was not found").toContain("answer.request_restart();");
    // The log tells a relaunch that never came up from a quit: the answer, then the restart.
    expect(relaunch.indexOf("emit(&answered_line(&result));")).toBeGreaterThan(-1);
    expect(relaunch.indexOf("emit(&answered_line(&result));")).toBeLessThan(relaunch.indexOf("after_the_engine("));
    expect(relaunch.indexOf("emit(RELAUNCH_RESTARTING);")).toBeGreaterThan(relaunch.indexOf(withhold));
    expect(relaunch.indexOf("emit(RELAUNCH_RESTARTING);")).toBeLessThan(relaunch.indexOf("answer.request_restart();"));
    expect(relaunch.indexOf(withhold)).toBeGreaterThan(-1);
    expect(relaunch.indexOf(withhold)).toBeLessThan(relaunch.indexOf("answer.request_restart();"));

    /* AND THE ENGINE HAS LEFT BEFORE EITHER. Tauri's restart starts the new copy and exits; nothing
       stopped the engine or waited for it, so the new one met a lock a leaving engine held, or ran
       beside one that would not leave on one saved session. Both restarts run inside the door,
       the door stops the engine before it calls them, and no third restart exists to bypass it. */
    expect(install.indexOf("after_the_engine(app, || {")).toBeGreaterThan(-1);
    expect(install.indexOf("after_the_engine(app, || {")).toBeLessThan(install.indexOf(withhold));
    expect(relaunch.indexOf("crate::updater::after_the_engine(&answer, || {")).toBeGreaterThan(-1);
    expect(relaunch.indexOf("crate::updater::after_the_engine(&answer, || {")).toBeLessThan(relaunch.indexOf(withhold));
    /* Windows' install is its restart, so there the engine leaves before the installer starts: in
       the hook the plugin runs between preparing the installer and starting it, which replaces the
       plugin's default (`cleanup_before_exit`, which hides the windows a failed start returns to).
       The updater is built only through that builder, the hook stops the engine through the
       restart's own stop, and the install runs inside the fence on every platform. */
    expect(updater).toMatch(/app\.updater_builder\(\)\.on_before_exit\(move \|\| hook\.run\(\)\)\.build\(\)/);
    expect(rustCode(updater)).not.toMatch(/\.updater\(\)/);
    expect(updater).toMatch(/pub\(crate\) fn run\(&self\) \{\s*self\.ran\.store\(true, Ordering::SeqCst\);\s*let left = self\.door\.stop\(\);/);
    expect(updater).toMatch(/fn stop\(&self\) -> bool \{\s*self\.0\.stop_for_restart\(\)\s*\}/);
    expect(updater).toMatch(/let Some\(installed\) = fenced\(fence, \|\| waiting\.payload\.install\(&bytes\)\) else \{/);
    expect(updater).toMatch(
      /pub\(crate\) fn after_the_engine<R: Runtime, T>\(app: &AppHandle<R>, then: impl FnOnce\(\) -> T\) -> T \{\s*#\[cfg\(feature = "local-engine"\)\]\s*\{\s*crate::engine::after_the_engine\(app, &FENCE, then\)\s*\}\s*#\[cfg\(not\(feature = "local-engine"\)\)\]\s*\{\s*let _ = app;\s*after_install\(&FENCE, then\)/,
    );
    const engineSrc = read("src-tauri/src/engine.rs");
    // THE INSTALL FIRST, THEN THE ENGINE, THEN THE NEW COPY: a restart's exit can be held nowhere
    // later, so the restart door itself waits for an install still writing.
    expect(engineSrc).toMatch(/pub fn restart_after<T>\(shell: &Arc<Shell>, fence: &InstallFence, then: impl FnOnce\(\) -> T\) -> T \{\s*crate::updater::after_install\(fence, \|\| \{[\s\S]*?shell\.stop_for_restart\(\);[\s\S]*?then\(\)\s*\}\)\s*\}/);
    expect(updater).toMatch(/pub\(crate\) fn after_install<T>\(fence: &InstallFence, then: impl FnOnce\(\) -> T\) -> T \{\s*fence\.wait\(\);\s*then\(\)\s*\}/);
    expect(engineSrc).toMatch(/pub fn stop_for_restart\(self: &Arc<Shell>\) -> bool \{\s*self\.begin_stop\(Leaving::Restart\);\s*self\.finish_stop\(SHUTDOWN_BOUND\)\s*\}/);
    // The menu and the Settings press no longer install on the thread that draws.
    expect(updater).not.toMatch(/Press::Restart => install_and_restart\(/);
    /* NO THIRD RESTART AND NO THIRD INSTALL, in any spelling, in any module of the tree: the two
       restarts above, and the one install (on Windows itself a restart): `attempt`'s call inside
       the fence, and the plugin's own `install` it reaches through the `Payload` seam. */
    const sources = rustSources(path.join(APP, "src-tauri/src"));
    const restarts = Object.entries(sources).flatMap(([f, src]) => restartsIn(src).map((r) => `${f}: ${r}`));
    expect(restarts.sort(), "a restart outside the two that run through the engine's door").toEqual([
      "renderer_recovery.rs: .request_restart()",
      "updater.rs: .restart()",
    ]);
    const installs = Object.entries(sources).flatMap(([f, src]) => installsIn(src).map(() => f));
    expect(installs, "an install outside the two arms that run inside the fence").toEqual([
      "updater.rs",
      "updater.rs",
    ]);
    // The fused download-and-install is refused in every module, not only in updater.rs.
    const fused = Object.entries(sources).filter(([, src]) => /\bdownload_and_install\b/.test(src)).map(([f]) => f);
    expect(fused, "download_and_install, an install outside the fence").toEqual([]);
  });

  /**
   * THE CENSUS ABOVE SEES WHAT IT CLAIMS TO. Each planted spelling is one restart, a mention in a
   * comment is none, an install is counted, and a module in a subdirectory is read — each of these
   * was a spelling the earlier census let through.
   */
  it("counts every planted spelling of a restart, every install, in every module", () => {
    const planted = [
      "app.restart();",
      "answer.request_restart();",
      "tauri::process::restart(&app.env());",
      "process::restart(&env);",
      "AppHandle::restart(&app);",
      "tauri::AppHandle::<R>::request_restart(&app);",
      "let go = AppHandle::restart;",
      "<AppHandle<R>>::restart(&app);",
      "<tauri::AppHandle<R>>::request_restart(&app);",
    ];
    for (const line of planted) {
      expect(restartsIn(rustCode(`fn f() {\n    ${line}\n}\n`)), line).toHaveLength(1);
    }
    // A `use` that brings the process function in, by name, in a group or by glob, makes a bare call one.
    for (const use of ["use tauri::process::restart;", "use tauri::process::{restart, current_binary};", "use tauri::process::*;"]) {
      expect(restartsIn(rustCode(`${use}\nfn f(env: &Env) {\n    restart(env);\n}\n`)), use).toHaveLength(1);
    }
    expect(restartsIn(rustCode("fn f() {\n    restart(env);\n    shell.try_restart(x);\n}\n")), "a bare restart( with no use").toEqual([]);
    // Installs as a path, exits as a path, and process exits under a `use`.
    expect(installsIn(rustCode("fn f() {\n    Update::install(&update, &bytes);\n}\n"))).toHaveLength(1);
    for (const line of ["app.exit(0);", "AppHandle::exit(&app, 0);", "tauri::AppHandle::<R>::exit(&app, 0);", "<AppHandle<R>>::exit(&app, 0);"]) {
      expect(exitsIn(rustCode(`fn f() {\n    ${line}\n}\n`)), line).toHaveLength(1);
    }
    for (const use of ["use std::process::exit;", "use std::process::{exit, Command};", "use std::process::*;"]) {
      expect(processExitsIn(rustCode(`${use}\nfn f() {\n    exit(0);\n}\n`)), use).toHaveLength(1);
    }
    expect(processExitsIn(rustCode("use std::process::Command;\nfn f() {\n    exit(0);\n    std::process::exit(1);\n}\n"))).toEqual(["process::exit("]);
    expect(restartsIn(rustCode("// app.restart()\n/* tauri::process::restart(&env) */\nfn f() {}\n"))).toEqual([]);
    expect(installsIn(rustCode("fn f() {\n    payload.update.install(&payload.bytes);\n}\n"))).toHaveLength(1);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ohmail-restart-census-"));
    try {
      fs.mkdirSync(path.join(dir, "door"));
      fs.writeFileSync(path.join(dir, "main.rs"), "fn main() {}\n");
      fs.writeFileSync(path.join(dir, "door", "mod.rs"), "fn f(app: AppHandle) {\n    app.restart();\n}\n");
      fs.writeFileSync(path.join(dir, "door", "door_tests.rs"), "fn t(app: AppHandle) {\n    app.restart();\n}\n");
      const found = Object.entries(rustSources(dir)).flatMap(([f, src]) => restartsIn(src).map(() => f));
      expect(found, "a module in a subdirectory was not read").toEqual([path.join("door", "mod.rs")]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * EVERY EXIT THE APP ASKS FOR PASSES THE INSTALL FENCE. An exit during the AppImage install left
   * an image that would not start; `updater_tests.rs` and `engine_tests.rs` drive each door against
   * a stub install parked mid-write. What they cannot see is that no exit goes around the doors.
   */
  it("asks for every exit through the install fence", () => {
    const sources = rustSources(path.join(APP, "src-tauri/src"));
    const exits = Object.entries(sources).flatMap(([f, src]) => exitsIn(src).map(() => f));
    expect(exits, "an exit asked for outside updater::quit").toEqual(["updater.rs"]);
    expect(updater).toMatch(
      /pub fn quit<R: Runtime>\(app: &AppHandle<R>, code: i32\) \{\s*let leaving = app\.clone\(\);\s*quit_with\(&FENCE, \|\| say_a_quit_waits\(app\), move \|\| leaving\.exit\(code\)\);/,
    );
    /* The window's sentence is the quit's report alone and never relabels the menu item: a quit
       moves no stage, so the item has nothing new to say. */
    const say = /pub\(crate\) fn say_a_quit_waits<R: Runtime>[\s\S]*?\n\}\n/.exec(updater)?.[0] ?? "";
    expect(say, "say_a_quit_waits was not found").not.toBe("");
    expect(say, "the quit's sentence does not send the window its report").toContain("app.emit(STATE_EVENT, report)");
    expect(rustCode(say), "the quit's sentence relabels the menu item on the thread that draws").not.toMatch(/relabel\(|set_text|lock\(&state\.item\)/);
    const quitWith = /pub\(crate\) fn quit_with\([\s\S]*?\n\}\n/.exec(updater)?.[0] ?? "";
    expect(quitWith, "quit_with was not found").toMatch(/if !fence\.must_wait\(\) \{\s*return exit\(\);\s*\}/);
    // The doors: the tray (once the window saved) and the close's last step.
    expect(read("src-tauri/src/host.rs")).toMatch(/TRAY_QUIT_ID => \{\s*let leaving = app\.clone\(\);\s*crate::updater::leave_saving\(app, move \|\| crate::updater::quit\(&leaving, 0\)\);/);
    const engineSrc = read("src-tauri/src/engine.rs");
    expect(engineSrc).toMatch(/self\.leave_with\(\s*&crate::updater::FENCE,[\s\S]*?move \|\| crate::updater::quit\(&leaving, 0\),\s*\);/);
    // The close reads the fence before it hides the window.
    const leave = /pub\(crate\) fn leave_with\([\s\S]*?\n    \}\n/.exec(engineSrc)?.[0] ?? "";
    expect(leave.indexOf("fence.must_wait()"), "leave_with was not found").toBeGreaterThan(-1);
    expect(leave.indexOf("fence.must_wait()")).toBeLessThan(leave.indexOf("hide();"));
    // The install holds the fence for its own call.
    expect(updater).toMatch(
      /fn fenced<T>\(fence: &InstallFence, install: impl FnOnce\(\) -> T\) -> Option<T> \{\s*let _writing = fence\.begin_install\(\)\?;\s*Some\(install\(\)\)/,
    );
    // An exit Tauri raises is held and the last event closes the fence, in EVERY build: the
    // handler sits ahead of the engine's cfg, so the preview's close is held too.
    const main = read("src-tauri/src/main.rs");
    const handler = /let on_event = move[\s\S]*?#\[cfg\(feature = "local-engine"\)\]/.exec(main)?.[0] ?? "";
    expect(handler).toMatch(/tauri::RunEvent::ExitRequested \{ code, api, \.\. \} => \{\s*updater::on_exit_requested\(_app, \*code, api\)/);
    expect(handler).toMatch(/tauri::RunEvent::Exit => updater::at_exit\(\),/);
    /* The handler and the last event as `updater_tests.rs` drives them: the handler is `hold_the_exit`
       on the app's fence with Tauri's own prevent, and outside a test the last event closes that fence. */
    expect(updater).toMatch(/pub fn on_exit_requested<R: Runtime>\(app: &AppHandle<R>, code: Option<i32>, api: &tauri::ExitRequestApi\) \{\s*hold_the_exit\(&FENCE, code, api, \|code\| quit\(app, code\)\);\s*\}/);
    expect(updater).toMatch(/impl PreventsExit for tauri::ExitRequestApi \{\s*fn prevent_exit\(&self\) \{\s*tauri::ExitRequestApi::prevent_exit\(self\);\s*\}\s*\}/);
    expect(updater).toMatch(/fn exit_fence\(\) -> &'static InstallFence \{\s*#\[cfg\(test\)\]\s*\{[^}]*\{[^}]*\}\s*\}\s*&FENCE\s*\}/);
    // After the loop, one exit: `leave_the_process`, which the last event's close came before.
    const processExits = Object.entries(sources).flatMap(([f, src]) => processExitsIn(src).map(() => f));
    expect(processExits).toEqual(["engine.rs"]);
  });

  /**
   * THE FEED CONTRACT IS FROZEN, AND THE UX REWRITE DID NOT TOUCH IT.
   *
   * Every already-installed copy of the app parses the same `latest.json` and applies the same
   * two refusals, so the shape of the feed, the signature check and the downgrade gate are not
   * this module's to reinterpret — a client in the field cannot be updated out of a mistake made
   * in any of the three. What changed above is the ORDER and the NUMBER of the things a person is
   * shown. What is asserted here is that the three load-bearing parts are the same as they were:
   *
   *  · one pinned HTTPS endpoint and tauri's own feed schema (asserted at the top of this block);
   *  · verification, which happens inside `Update::download` and is the plugin's — this module
   *    never sees an unverified byte, because `download` returns bytes or an error and nothing
   *    else, and `install` is only ever handed what `download` returned;
   *  · `should_offer`, byte for byte the strictly-newer comparison it has always been, applied to
   *    the exact version about to be installed, with an unparseable version on either side failing
   *    CLOSED rather than falling through.
   */
  it("refuses a downgrade in the version gate the install path calls", () => {
    // should_offer is strictly-newer; the gate returns early when it is false. The exhaustive
    // boundary table lives in updater_tests.rs (Rust).
    expect(updater).toMatch(/pub fn should_offer\(/);
    expect(updater).toMatch(/candidate > installed/);

    /* THE CANDIDATE COMES OUT OF THE SIGNATURE, NOT OUT OF THE FEED. `latest.json` is unsigned,
       so comparing the version it ADVERTISES answers a question the attacker wrote: point the
       feed at an old release's genuine artifact, claim 99.0.0, and every byte verifies while the
       machine is downgraded to a build with published vulnerabilities. `signed_release` reads the
       version out of the payload's minisign TRUSTED COMMENT — signed material, covered by the
       global signature — and `should_install` compares that. Both halves are pinned: reading the
       trusted comment specifically (the untrusted one is not covered and would prove nothing), and
       the ordering being applied to the signed version. */
    expect(updater).toMatch(/pub fn should_install\(/);
    expect(updater).toMatch(/strip_prefix\("trusted comment: "\)/);
    expect(updater).not.toMatch(/strip_prefix\("untrusted comment: "\)/);

    /* AND IT IS READ BY POSITION. Only lines 1-3 of a minisign signature are signed; line 0,
       the untrusted comment, is covered by nothing. A scan for the first line beginning
       `trusted comment: ` therefore reads a line anyone may rewrite — writing that prefix into
       line 0 leaves a genuine old release's signature verifying while the guard reports the
       forged version. That was this guard's shape when it was first written, and it undid the
       whole fix. The positional read is pinned here as well as in Rust, because `find_map` over
       lines is the natural thing to write and it is the wrong thing. */
    expect(updater).toMatch(/let mut lines = text\.lines\(\);/);
    expect(updater).toMatch(/let comment = lines\.next\(\)\?\.strip_prefix\("trusted comment: "\)\?;/);
    expect(updater).not.toMatch(/find_map\(\|line\| line\.strip_prefix\("trusted comment/);
    expect(updater).toMatch(/advertised != signed\.version \|\| !should_offer\(&installed, &signed\.version\)/);

    /* FAILS CLOSED, in all four ways it can refuse: either version unparseable, no signed version
       at all, the advertised version disagreeing with the signed one, or the signed one not being
       newer. Each is a `?` or an early `return None` in `should_install`, and the call site turns
       `None` into "nothing to offer" with a `let … else`. A refactor that gave that `else` an
       install path would be the whole updater's security gone, so the closed shape is pinned
       rather than described. */
    expect(updater).toMatch(/let installed = semver::Version::parse\(installed\)\.ok\(\)\?;/);
    expect(updater).toMatch(/let advertised = semver::Version::parse\(advertised\)\.ok\(\)\?;/);
    expect(updater).toMatch(/let signed = signed_release\(signature_b64\)\?;/);
    expect(updater).toMatch(
      /let Some\(offered\) = should_install\(\s*&update\.current_version,\s*&update\.version,\s*&update\.signature,\s*EXPECTED_ASSET,\s*\) else \{/,
    );

    /* AND A REFUSAL IS NOT REPORTED AS "UP TO DATE" UNLESS IT IS ONE. Of the four reasons
       `should_install` refuses, only "not newer" means there is nothing to install. For the other
       three an update exists and this client has declined it, so telling somebody they are up to
       date is a false sentence — and it is exactly the report that would hide a release signed
       without its version, which stops every client at once and produces no complaint. */
    expect(updater).toMatch(
      /return if refusal_is_unverifiable\(&update\.version, &update\.signature, EXPECTED_ASSET\) \{\s*unverifiable_offer\(&app, dialogs\)\s*\} else \{\s*nothing_to_offer\(&app, dialogs\)\s*\};/,
    );
    expect(updater).toMatch(/pub fn refusal_is_unverifiable\(/);
    // The refusal's sentence is `words.rs`'s, in the run's language, and only it is said there.
    expect(updater).toMatch(/fn unverifiable_offer<R: Runtime>[^}]*\.update_unverified\(\)/);
    expect(read("src-tauri/src/words.rs").replace(/\\\s*\n\s*/g, ""))
      .toMatch(/could not confirm which version the available update is/);

    /* AND THE PAYLOAD IS THE ONE FOR THIS BUILD. Which platform key a feed maps to which url is
       unsigned exactly as the version was, so `linux-x86_64` can be pointed at the genuine,
       genuinely-signed `linux-aarch64` AppImage of the same release: versions agree, everything
       verifies, and the installer then writes an ELF the machine cannot execute over the running
       one with no backup kept. Not a downgrade — every install on one architecture bricked by
       editing one file. The signed name carries the asset, so the check is a comparison, and the
       four names are pinned against the release by `the_expected_asset_names_match_the_release`. */
    expect(updater).toMatch(/if signed\.asset != expected_asset \{\s*return None;/);
    expect(updater).toMatch(/EXPECTED_ASSET: &str = "ohmail-windows-setup\.exe"/);
    expect(updater).toMatch(/EXPECTED_ASSET: &str = "ohmail\.app\.tar\.gz"/);
    expect(updater).toMatch(/EXPECTED_ASSET: &str = "ohmail-linux-x86_64\.AppImage"/);
    expect(updater).toMatch(/EXPECTED_ASSET: &str = "ohmail-linux-aarch64\.AppImage"/);

    // Verification is the plugin's and is reached the same way it always was: the ONLY bytes this
    // module can install are the ones `download` returned, at the check or at a retry's fetch.
    expect(updater).toMatch(/let bytes = match fetched \{/);
    expect(updater).toMatch(/fenced\(fence, \|\| waiting\.payload\.install\(&bytes\)\)/);

    /* AND A REFUSED VERSION IS NOT AN ERROR REPORT. It used to raise a dialog reading "Ignoring
       offered version 0.9.0: it is not newer than the installed 0.9.1", which is a sentence about
       the release pipeline shown to somebody who cannot do anything about it — and which fired on
       every check for as long as a feed stayed wrong. The refusal itself is unchanged; only who
       hears about it is. */
    expect(updater).not.toMatch(/Ignoring offered version/);
  });

  it("renders download progress in a dedicated window, hearing one event and nothing else", () => {
    // The Rust side accumulates and emits — not the discarded callbacks it used to have.
    expect(updater).toMatch(/PROGRESS_EVENT: &str = "updater:\/\/progress"/);
    expect(updater).toMatch(/PROGRESS_WINDOW_LABEL: &str = "updater"/);
    expect(updater).toMatch(/\.emit\(\s*PROGRESS_EVENT/);
    expect(updater).toMatch(/downloaded \+= chunk_len as u64/);
    // The callbacks are no longer thrown away.
    expect(updater).not.toMatch(/download_and_install\(\|_downloaded, _total\| \{\}/);
    // The window loads the bundled page, and there is exactly one — no second webview window
    // is opened anywhere in this module.
    expect(updater).toMatch(/WebviewUrl::App\("updater\.html"\.into\(\)\)/);
    expect(updater.match(/WebviewWindowBuilder::new/g)).toHaveLength(1);
    // Only a user-initiated check in the interface preview can open it, without taking focus.
    expect(updater).toMatch(
      /let progress = if dialogs \{ show_progress_window\(&app\) \} else \{ None \};/,
    );
    expect(updater).toMatch(/let dialogs = user_initiated && asks_natively\(\);/);
    expect(updater).toMatch(/fn asks_natively\(\) -> bool \{\s*!cfg!\(feature = "local-engine"\)/);
    expect(updater).toMatch(/signal\(&app, Signal::DownloadProgress \{ downloaded, total \}\)/);
    expect(updater).toMatch(/\.focused\(false\)/);

    // The page listens for the SAME event by name, over the runtime's own event plugin, and never
    // emits — the asymmetry the capability grant enforces. (That the page reaches nothing — no
    // network API, no URL, an external same-origin script, `connect-src 'none'` — is asserted
    // against the emitted strings themselves in `updater-window.test.ts`.)
    const page = read("src/updater-window.ts");
    expect(page).toMatch(/PROGRESS_EVENT = "updater:\/\/progress"/);
    expect(page).toMatch(/PROGRESS_WINDOW_LABEL = "updater"/);
    expect(page).toMatch(/plugin:event\|listen/);

    // The two files are emitted into the bundle by vite, not left in a `public/` folder the publish
    // payload would never ship.
    const viteConfig = read("vite.config.ts");
    expect(viteConfig).toMatch(/emitFile\(\{ type: "asset", fileName: "updater\.html"/);
    expect(viteConfig).toMatch(/emitFile\(\{ type: "asset", fileName: "updater\.js"/);
  });

  /**
   * THE UPDATER WRITES DOWN WHAT IT CHECKED AND DECIDED — three lines, and the wiring for them.
   *
   * This module logged nothing at all, so answering "which feed did this install reach, and what
   * did it do about it" meant reading the one compiled endpoint out of the binary and watching
   * the process's sockets. `updater_tests.rs` drives the lines themselves; what it cannot reach
   * is where the calls sit, because `run` and the install's helpers hold an `AppHandle`. Asserted
   * here, at each site, by source — the arrangement the check-result wiring above already has.
   */
  it("writes what it checked and what it decided, and nothing that identifies anybody", () => {
    // THE THREE EVENTS, spelled once each. A rename that reached only the test is a log nobody
    // greps for, so the names are read out of the shell.
    for (const event of ["updater_check", "updater_offer", "updater_verdict"]) {
      expect([...updater.matchAll(new RegExp(`"${event}"`, "g"))], event).toHaveLength(1);
    }

    // The check event names the running version. The pinned feed stays in the plugin config.
    expect(updater).toMatch(/log_check\(env!\("CARGO_PKG_VERSION"\)\)/);
    expect(updater).toMatch(/emit\(line\("updater_check", &\[\("version", installed\)\]\)\)/);
    expect(updater).not.toContain('"endpoint"');
    expect(updater, "the module restates an address instead of reading the config")
      .not.toMatch(/"https?:\/\//);

    /* THE VERDICT, AT BOTH ENDS OF THE ONE PLACE ANYTHING IS INSTALLED plus the deferral. A
       verdict logged only on success would make a failed install look like an install that never
       happened, which is the one reading a log must not leave open. */
    const install = /fn install_and_restart<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(install).toMatch(/log_verdict\(Verdict::Failed, Some\(error_class\(&format!\("\{err:\?\}"\)\)\)\)/);
    // The success line is the shared restart's, where the press and the launch both say it…
    const restart = /fn restart_into_the_new_copy<R: Runtime>[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(restart, "the restart helper was not found").toContain("app.restart()");
    expect(restart).toContain('log_verdict_with(Verdict::Installed, None, &[("at", at)])');
    // …and the line is written BEFORE the restart, or the build that wrote it is already gone.
    expect(restart.indexOf("log_verdict_with(Verdict::Installed"))
      .toBeLessThan(restart.indexOf("app.restart()"));
    expect(updater).toMatch(/log_verdict\(Verdict::Deferred, None\);\s*signal\(&deferrer, Signal::Deferred\)/);

    /* NOTHING IDENTIFYING GOES IN. A failure is a CLASS — the leading identifier of the error's
       `Debug` — because the rest of that rendering is a path, a url or an OS message, and this
       log is a file a person may hand over. `error_class` is the whole of that rule and
       `updater_tests.rs` drives it over the shape an install failure actually produces. */
    const klass = /pub fn error_class[^{]*\{([\s\S]*?)\n\}/.exec(updater)?.[1] ?? "";
    expect(klass, "the error-class reader was not found").toContain("is_alphanumeric");
    expect(updater, "the error's own text reaches the log")
      .not.toMatch(/log_verdict\([^)]*\{err\}/);

    /* AND IT GOES WHERE THE ENGINE'S OWN LINES GO. The engine build tees into `engine.log`
       beside them; the preview has no log file, so stderr is the whole of it — `frame::note`'s
       split, for `frame::note`'s reason. */
    expect(updater).toMatch(/#\[cfg\(feature = "local-engine"\)\]\nfn write_line/);
    expect(updater).toMatch(/crate::engine::log_json_line\(line\)/);
    expect(updater).toMatch(/#\[cfg\(not\(feature = "local-engine"\)\)\]\nfn write_line/);
    expect(updater).toMatch(/crate::frame::note_line\(line\)/);
    const engineSink = /pub\(crate\) fn log_json_line[^{]*\{([\s\S]*?)\n\}/.exec(
      read("src-tauri/src/engine.rs"),
    )?.[1] ?? "";
    expect(engineSink, "the engine's verbatim sink was not found").toContain("tee_to_log");
    expect(engineSink, "a prefix would stop the updater's JSON lines parsing")
      .not.toContain("ohmail engine:");
    /* BOTH SINKS ARE SOMEBODY ELSE'S, which is what keeps the never-written-down assertion above
       a closed list: the file holding a verified payload in memory calls no write API at all. */
    const previewSink = /pub fn note_line[^{]*\{([\s\S]*?)\n\}/.exec(
      read("src-tauri/src/frame.rs"),
    )?.[1] ?? "";
    expect(previewSink, "the preview's verbatim sink was not found").toContain("write_all");
    expect(previewSink, "a prefix would stop the updater's JSON lines parsing")
      .not.toContain("ohmail:");
  });
});

describe("the menu bar", () => {
  /**
   * THE MENU NAVIGATES BY EMITTING, NOT BY DRIVING THE PAGE.
   *
   * A chosen item emits one event carrying a view id, and the frontend calls the same navigation
   * function its rail and its keyboard call. The alternative — the shell setting the window's
   * location — would be a second implementation of routing, written in a language that cannot see
   * the client's own rules about where a view lives, and it would go wrong silently the first
   * time a route changed shape.
   */
  it("navigates by emitting a view id, and grants the window no way to emit back", () => {
    const menu = read("src-tauri/src/menu.rs");
    expect(menu).toMatch(/MENU_NAVIGATE_EVENT: &str = "menu:navigate"/);
    expect(menu).toMatch(/app\.emit_to\(menu_window\(app\), MENU_NAVIGATE_EVENT, view\)/);
    expect(menu).toMatch(/app\.emit_to\(menu_window\(app\), MENU_COMMAND_EVENT, command\)/);
    expect(menu).toMatch(/eligible && window\.is_focused\(\)\.unwrap_or\(false\)/);
    expect(menu).toMatch(/label == "main" \|\| label\.starts_with\("secondary-mail-"\) \|\| label\.starts_with\("secondary-cal-"\)/);
    // No script evaluation and no window location: the shell says where, never how.
    expect(menu).not.toMatch(/eval_script|set_url|window\.location/);

    // The frontend listens for the SAME name and refuses a payload it does not recognise.
    const native = read("src/native.ts");
    expect(native).toMatch(/MENU_NAVIGATE_EVENT = "menu:navigate"/);
    expect(native).toMatch(/target: windowEventTarget\(\)/);
    expect(native).toMatch(/metadata\?\.currentWindow\?\.label/);
    expect(read("src/update.ts")).toMatch(/onShellAsk[\s\S]*target: windowEventTarget\(\)/);
    expect(native).toMatch(/plugin:event\|listen/);
    expect(native).not.toMatch(/plugin:event\|emit/);

    /* THE VIEWS, THE SAME SEVEN, IN THE SAME ORDER, IN BOTH LANGUAGES. There is no artifact a
       Rust binary and a TypeScript bundle can share one list from, so the two are written down
       twice and compared here — the only place that can see both. Drift is otherwise silent:
       the item emits a name the window does not recognise and simply does nothing. */
    const inRust = [...menu.matchAll(/\("([a-z]+)", crate::words::EN\.view_[a-z]+, "CmdOrCtrl\+\d"\)/g)].map((m) => m[1]);
    const inTs = /MENU_VIEWS = \[([^\]]*)\]/.exec(native)?.[1] ?? "";
    const listed = [...inTs.matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    expect(inRust.length, "no view rows found in menu.rs — the harness matched nothing").toBe(7);
    expect(listed).toEqual(inRust);
  });

  /**
   * THE NAVIGATION SUBMENU IS IN THE ENGINE BUILD ONLY, AND THE EDIT MENU IS IN BOTH.
   *
   * They are gated differently on purpose. A View item is only useful to a window that is allowed
   * to hear the event, and the preview's window is allowed nothing — five items that do nothing is
   * worse than no menu. The Edit items are the platform's own and reach the webview through the
   * operating system rather than through a permission, so the preview gets them too; without them
   * ⌘C does not work on a Mac, in either build.
   */
  it("gates the View submenu on the feature and never the Edit one", () => {
    const menu = read("src-tauri/src/menu.rs");
    const views = menu.indexOf("pub const VIEWS");
    expect(views).toBeGreaterThan(0);
    expect(menu.slice(0, views)).toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*$/m);
    // Hide and its neighbours are available on Windows and macOS. Only GTK omits them.
    const group = /#\[cfg\(not\(target_os = "linux"\)\)\]\s*let app_menu = app_menu([^;]+);/.exec(rustCode(menu))?.[1] ?? "";
    for (const item of ["Hide", "HideOthers", "ShowAll"]) {
      expect(group).toContain(`os_item(app, OsItem::${item}, w.os_item(OsItem::${item}))?`);
    }
    // The platform's editing items are built unconditionally, each as the platform's own item.
    const edit = /SubmenuBuilder::new\(app, w\.menu_edit\)([\s\S]*?)\.build\(\)\?/.exec(menu)?.[1] ?? "";
    for (const item of ["Undo", "Redo", "Cut", "Copy", "Paste", "SelectAll"]) {
      expect(edit, `the Edit menu has no ${item}`).toContain(`os_item(app, OsItem::${item}, w.os_item(OsItem::${item}))?`);
    }
    expect(edit).not.toMatch(/cfg\(feature/);
  });

  /**
   * …AND ON SOME DESKTOPS THERE IS NO BAR TO GATE ANYTHING IN.
   *
   * On a tiling Wayland compositor the compositor owns every window's frame: it draws its own
   * border, moves and resizes by key, and no window there has a title bar. This app drew one
   * anyway, with the menu bar under it — two frames and a row of buttons the compositor already
   * provides — so on those sessions it now builds neither.
   *
   * The rule is `frame.rs`, whose own tests drive the truth table (a real Omarchy session's
   * environment, this project's GNOME one, X11, the override, every compositor in the table).
   * What is asserted HERE is the WIRING those tests cannot reach without a windowing system:
   * that the decision is consulted, that both halves of it are performed, and that it happens in
   * the one `setup` this binary has.
   */
  it("hands the frame to the compositor where the compositor owns it — and nowhere else", () => {
    const menu = read("src-tauri/src/menu.rs");

    // ONE decision, both halves. A menu bar built under a title bar the app is about to drop is
    // chrome hanging off nothing, so the two questions come from one value.
    expect(menu).toMatch(/let frame = crate::frame::decide_from_env\(\);/);
    expect(menu).toMatch(/if !frame\.decorations\(\) \{\s*undecorate\(app\.handle\(\)\);/);
    expect(menu).toMatch(/if frame\.menu_bar\(\) \{\s*install\(app\.handle\(\)\)\?;/);

    /* IT MUST BE INSIDE THIS FILE'S `setup`, and that is not tidiness: a menu is installed from
       `Builder::setup`, a second `setup` REPLACES the first with nothing failing to say so, and
       this is the only one in the binary (asserted by count elsewhere in this file). A frame
       decision made anywhere else would have to bring a second `setup` with it. */
    const setup = /\.setup\(\|app\| \{([\s\S]*?)\n\s*\}\)/.exec(menu)?.[1] ?? "";
    expect(setup, "menu.rs's setup closure was not found — the assertions below would be vacuous")
      .toContain("install(app.handle())");
    expect(setup).toContain("crate::frame::decide_from_env()");

    // The decorations come off BEFORE a menu would have been built, so the window is never asked
    // to lay out a bar it is about to lose.
    expect(menu.indexOf("undecorate(app.handle())")).toBeLessThan(
      menu.indexOf("install(app.handle())?"),
    );

    /* EVERY WINDOW, not `"main"` by name. The updater's progress window is created later and on
       demand, and a lone decorated 420x210 window appearing on a tiling desktop mid-download is
       the same defect in a smaller rectangle. */
    expect(menu).toMatch(/for \(_, window\) in app\.webview_windows\(\)/);
    expect(menu).toMatch(/window\.set_decorations\(false\)/);
    expect(read("src-tauri/src/updater.rs"))
      .toMatch(/\.decorations\(crate::frame::decide_from_env\(\)\.decorations\(\)\)/);

    /* THE MODULE IS ALWAYS COMPILED. Whether this binary builds a menu bar at all is not a
       feature-gated question — the interface preview draws a window on the same desktops. */
    const mainRs = read("src-tauri/src/main.rs");
    expect(mainRs).toMatch(/^mod frame;$/m);
    expect(mainRs, "the frame module is behind a feature — the preview build would keep both frames")
      .not.toMatch(/#\[cfg\(feature = "local-engine"\)\]\s*\nmod frame;/);

    /* AND IT IS THE COMPOSITOR THAT DECIDES, NOT THE DISTRIBUTION. Omarchy is the system this was
       reported from and is easy to detect — `ID=omarchy` in os-release, an `omarchy` binary, a
       staged theme under `~/.local/state/omarchy` (which `omarchy_core.rs` reads, for a different
       question). None of it is the right test: keyed on the distribution the fix would miss every
       Hyprland user on plain Arch, Fedora or NixOS, and would strip the title bar from somebody
       running GNOME on Omarchy. `frame.rs` reads the session's own desktop name and the
       compositor's own socket, and nothing else. */
    const frame = read("src-tauri/src/frame.rs")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/[!/]?.*$/gm, "");
    for (const distro of ["os-release", "OMARCHY_PATH", "ID=omarchy", "/usr/bin/omarchy", ".local/state"]) {
      expect(frame, `frame.rs keys the frame on the distribution: ${distro}`).not.toContain(distro);
    }
    // The two variables the specification defines for this, and nothing invented.
    expect(frame).toContain("XDG_CURRENT_DESKTOP");
    expect(frame).toContain("XDG_SESSION_TYPE");

    /* THE ESCAPE HATCH, both directions — the same discipline the Linux launcher's
       `OHMAIL_SYSTEM_WEBKIT` follows. A detection rule about somebody else's desktop must never
       be the only answer. */
    expect(frame).toMatch(/pub const OVERRIDE: &str = "OHMAIL_DECORATIONS";/);
    expect(frame).toMatch(/=> return Frame::AppDraws,/);
    expect(frame).toMatch(/=> return Frame::CompositorOwns,/);
  });
});

describe("the UI bundle's build config", () => {
  const vite = read("vite.config.ts");

  /**
   * THE SAMPLE WORLD IS ALIASED OUT OF BOTH ARTIFACTS — the no-demo rule, at the module graph.
   *
   * The shared shell keeps a demo arm for the landing page. Only the web's demo page hands it
   * the invented mail, so nothing a desktop build takes imports `FixturesAdapter`; an import
   * that came back would put the whole fixtures corpus in the bundle. So the module also
   * resolves to a refusing stub, unconditionally: the window bundle and the served host client
   * alike. The SYNC client, by contrast, is aliased in NEITHER — both remaining artifacts are
   * engine-bearing and construct the real `HttpAdapter` (a stub once stood in for it in the
   * published tree and blanked the window the moment a mailbox served; `scan-artifact.mjs`
   * still asserts its refusal sentence absent from every bundle).
   */
  it("aliases the sample world out of the module graph, and the sync client out of nothing", () => {
    expect(vite).toMatch(/adapters\\\/fixtures-adapter\\\.js\$\/,\s*replacement: r\("\.\/src\/no-fixtures-adapter\.ts"\)/);
    // Unconditional: not inside any spread, so neither artifact can re-grow the corpus.
    expect(vite).not.toMatch(/\?\s*\[\][\s\S]{0,120}fixtures-adapter/);
    // …and the stub it points at refuses rather than degrades.
    expect(read("src/no-fixtures-adapter.ts")).toMatch(/constructor\(\) \{\s*\n\s*throw new Error\(/);
    // The sync client resolves REAL, everywhere: no alias ENTRY touches its path (prose may
    // still explain the history), and the retired stub file is gone rather than dormant.
    expect(vite).not.toMatch(/find:[^\n]*http-adapter/);
    expect(fs.existsSync(path.join(APP, "src/no-http-adapter.ts"))).toBe(false);
  });

  /**
   * THE ALIAS THAT MAKES THIS DIRECTORY BUILD WHAT THE INSTALLER SHIPS.
   *
   * Every released binary is built against the stub: this alias replaces the Cloud API client
   * in BOTH artifacts, so no installer carries a way to reach a server it has no account on.
   * (The real module publishes beside this repository's web application — what the alias
   * decides is what the BINARIES contain, not what the source tree shows.) The two modules
   * stopped agreeing once, the moment the real one reached for `app/session-refresh.ts`, whose
   * `POST /auth/refresh` put an `X-CSRF-Token` into a preview that nobody can install.
   * `scan-artifact.mjs` read that header correctly and failed on bytes that ship nowhere.
   *
   * TWO THINGS ARE ASSERTED AND THE SECOND IS THE ONE THAT WILL BE GOT WRONG. The alias has to
   * exist, and it has to be UNCONDITIONAL — a conditional spread around it would re-diverge one
   * artifact in silence. The alias list holds NO conditional spread at all any more (the one
   * that existed carried the retired preview's sync-client stub), and that absence is asserted
   * too, so a future arm cannot quietly reintroduce a per-artifact module identity.
   */
  it("aliases the Cloud API client out of BOTH artifacts, unconditionally", () => {
    const ALIAS = /\{ find: \/\^\(\?:\.\*\\\/\)\?api-client\$\/, replacement: r\("\.\/src\/no-api-client\.ts"\) \}/;
    expect(vite, "the api-client alias is missing from vite.config.ts").toMatch(ALIAS);

    // No conditional spread anywhere in the alias list: every module resolves to the same file
    // in every artifact, which is what makes the scans' identity questions answerable at all.
    const aliasList = /alias: \[([\s\S]*?)\n    \],/.exec(vite)?.[1] ?? "";
    expect(aliasList, "the alias list was not found — this guard is not reading it").toContain("no-api-client");
    expect(aliasList, "a conditional spread is back in the alias list — a module now has a " +
      "per-artifact identity, which is the shape that shipped a blank window").not.toMatch(/\.\.\.\(/);

    // The stub refuses rather than degrades, and answers the question every caller asks first.
    const stub = read("src/no-api-client.ts");
    expect(stub).toMatch(/throw new Error\(UNAVAILABLE\)/);
    expect(stub).toMatch(/export const apiConfigured/);
  });

  /**
   * TWO ARTIFACTS FROM ONE DIRECTORY, AND ONE FLAG THAT DECIDES WHICH.
   *
   * The WINDOW bundle is the default arm — the app, over the bridge — and the HOST CLIENT is the
   * served phone bundle. A third arm used to be the default (the fixtures-only preview, retired
   * under the no-demo rule) and must not quietly return: `build-ui.mjs` refuses a bare
   * invocation, the config derives the window arm from the ONE remaining variable, and the
   * `__OHMAIL_LOCAL_ENGINE__` define is gone with its last consumer — a window entry that no
   * longer branches, because there is nothing to branch to.
   */
  it("builds its two artifacts from one flag", () => {
    expect(vite).toMatch(/const LOCAL_ENGINE = process\.env\.OHMAIL_HOST_CLIENT !== "1"/);
    // The retired define stays retired: a knob nothing reads looks load-bearing and is not.
    // (Prose may name it; a DEFINE key may not.)
    expect(vite).not.toMatch(/__OHMAIL_LOCAL_ENGINE__:/);

    const main = read("src/main.tsx");
    expect(main).not.toMatch(/__OHMAIL_LOCAL_ENGINE__/);
    // The window entry installs the offline guard unconditionally: `invoke` is not `fetch`, so
    // the bridge does not need the network APIs back.
    expect(main).toMatch(/installOfflineGuard\(\)/);
    // …and the boot check runs only where there is a shell to check against, `readShell`'s rule.
    expect(main).toContain("const initialStatus = bridgeAvailable() ? connectLocalEngine() : undefined;");
    expect(main).toContain('console.warn("ohmail: no local engine");');
    expect(main).not.toContain("String(failure)");
    expect(read("src/doors.ts")).toMatch(/function readShell\([^)]*\)[^{]*\{\s*if \(!bridgeAvailable\(\)\) return \{ kind: "none" \};/);

    // A bare build names no artifact and is refused — the retired preview was the default, and a
    // stale caller should learn that rather than get the window bundle under an old name.
    const buildUi = read("scripts/build-ui.mjs");
    expect(buildUi).toMatch(/if \(!engine && !hostClient\) \{/);
    expect(buildUi).toMatch(/retired/);
  });

  /**
   * The stylesheets the tokens package exports (the design's tokens, its motion and its typefaces, which the kit's base
   * door imports, and today's) are found by the alias table alone on that install: each subpath, by the first alias
   * that takes it, reaches the file the package's exports name, never a longer subpath's prefix.
   */
  it("takes every stylesheet the tokens package exports, by the alias table, to the file its exports name", () => {
    const tokens = path.resolve(APP, "../../packages/tokens");
    const exported = JSON.parse(fs.readFileSync(path.join(tokens, "package.json"), "utf8")).exports as Record<string, unknown>;
    const sheets = Object.entries(exported).filter(([key, to]) => key.endsWith(".css") && typeof to === "string") as [string, string][];
    expect(sheets.map(([key]) => key)).toContain("./design/fonts.css");
    const aliases = viteConfig.resolve!.alias as Array<{ find: string | RegExp; replacement: string }>;
    const aliased = (spec: string) => {
      const hit = aliases.find(({ find }) =>
        typeof find === "string" ? spec === find || spec.startsWith(`${find}/`) : find.test(spec));
      return hit && path.resolve(spec.replace(hit.find, hit.replacement));
    };
    expect(Object.fromEntries(sheets.map(([key]) => [key, aliased(`@ohmail/tokens/${key.slice(2)}`)])))
      .toEqual(Object.fromEntries(sheets.map(([key, to]) => [key, path.join(tokens, to)])));
  });

  /**
   * CI typechecks and bundles the window on this directory's install alone, where no workspace
   * link resolves `@trafficflow/*` or `@ohmail/*`: `paths` and the alias table are then the only
   * resolvers. So the window's program is walked here with those links hidden.
   */
  it("resolves every workspace module the window imports through paths and the alias table, to one file", () => {
    for (const file of ["src/DesktopFrame.tsx", "src/DesktopAiAccount.tsx", "../paired-page/src/host.ts"]) {
      expect(read(file), file).not.toMatch(/from ["'][^"']*webapp\/app\/\(product\)\//);
    }
    expect(read("src/DesktopAiAccount.tsx")).not.toMatch(/from ["'][^"']*webapp\//);
    for (const file of ["src/DesktopFrame.tsx", "../paired-page/src/host.ts", "../paired-page/src/HostGate.tsx"]) {
      expect(read(file), file).not.toMatch(/from ["'][^"']*webapp\/app\/shell\/browser-settings/);
    }
    const pairedGate = "../paired-page/src/HostGate.tsx";
    expect(read(pairedGate), pairedGate).not.toMatch(/from ["'][^"']*\bDesktopLocale(?:\.[^"']+)?["']/);
    const settings = path.resolve(APP, "../../packages/app/src/settings");
    const engine = /(?:^|\/)client-engine(?:\/|$)/;
    for (const file of fs.readdirSync(settings, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(file)) continue;
      const source = ts.createSourceFile(file, fs.readFileSync(path.join(settings, file), "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && engine.test(node.moduleSpecifier.text)) {
          const clause = node.importClause;
          const named = clause?.namedBindings;
          expect(clause?.isTypeOnly || (!clause?.name && named && ts.isNamedImports(named) &&
            named.elements.length > 0 && named.elements.every((entry) => entry.isTypeOnly)), file).toBe(true);
        }
        if (ts.isExportDeclaration(node) && node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier) && engine.test(node.moduleSpecifier.text)) {
          const named = node.exportClause;
          expect(node.isTypeOnly || (named && ts.isNamedExports(named) &&
            named.elements.length > 0 && named.elements.every((entry) => entry.isTypeOnly)), file).toBe(true);
        }
        if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
          const imported = node.arguments[0];
          if (imported && ts.isStringLiteral(imported)) expect(imported.text, file).not.toMatch(engine);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    const linked = (p: string) => /[\\/]node_modules[\\/]@(?:trafficflow|ohmail)(?:[\\/]|$)/.test(p);
    const workspace = (spec: string) => /^@(?:trafficflow|ohmail)\//.test(spec);
    const parsed = ts.getParsedCommandLineOfConfigFile(path.join(APP, "tsconfig.json"), {}, {
      ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(String(d.messageText)); },
    })!;
    const host = ts.createCompilerHost(parsed.options);
    host.fileExists = (p) => !linked(p) && ts.sys.fileExists(p);
    host.directoryExists = (p) => !linked(p) && ts.sys.directoryExists!(p);
    // Every import tsc resolves, by importing file: the specifier and the file it reached.
    const imports = new Map<string, Array<[string, string | undefined]>>();
    host.resolveModuleNameLiterals = (literals, containing, redirected, options) => literals.map(({ text }) => {
      const resolved = ts.resolveModuleName(text, containing, options, host, undefined, redirected);
      const file = resolved.resolvedModule?.resolvedFileName;
      const from = path.resolve(containing);
      imports.set(from, [...(imports.get(from) ?? []), [text, file && path.resolve(file)]]);
      return resolved;
    });
    ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, host });
    // tsc compiles every file it reaches; a style sheet is the bundler's alone.
    for (const [from, list] of imports) for (const [spec, file] of list) {
      if (workspace(spec) && !spec.endsWith(".css")) {
        expect(file, `${spec} in ${path.relative(APP, from)}: no entry in tsconfig.json paths`).toBeTruthy();
      }
    }
    // The bundler loads what the two entries reach, taking the first alias whose `find` is the
    // specifier or a path prefix of it (@rollup/plugin-alias); an aliased-away module is not walked.
    const aliases = viteConfig.resolve!.alias as Array<{ find: string | RegExp; replacement: string }>;
    const aliased = (spec: string) => {
      const hit = aliases.find(({ find }) =>
        typeof find === "string" ? spec === find || spec.startsWith(`${find}/`) : find.test(spec));
      return hit && path.resolve(spec.replace(hit.find, hit.replacement));
    };
    const reached = new Set(["src/main.tsx", "../paired-page/src/main.tsx"].map((f) => path.join(APP, f)));
    for (const from of reached) for (const [spec, file] of imports.get(from) ?? []) {
      const target = aliased(spec);
      if (workspace(spec)) {
        expect(target && (target === file || spec.endsWith(".css")) && fs.existsSync(target),
          `${spec} in ${path.relative(APP, from)}: no alias in vite.config.ts`).toBe(true);
      }
      const next = target ?? file;
      if (next && !next.includes(`${path.sep}node_modules${path.sep}`)) reached.add(next);
    }
    expect([...reached], "the walk did not reach the engine")
      .toContain(path.resolve(APP, "../../packages/client-engine/src/index.ts"));
  }, 60_000);

  /**
   * THE BRIDGE REACHES THE SHELL AND NOTHING ELSE.
   *
   * One command, one direction, and no address anywhere in it: a URL in this file would be the
   * first thing in either artifact capable of naming a host. The window's whole reach is the two
   * commands the shell registers, so what this asserts is that the file that uses them uses
   * nothing else.
   */
  it("talks to the shell's commands and opens nothing", () => {
    /* THE HOSTED SESSION'S LIVE TRUTH REACHES THE WINDOW. The engine flips /health to
       signedIn:false when the hosted API definitively refuses to renew the session; a window
       that never re-asked kept serving week-old mail with no sentence anywhere — measured live
       on a paired desktop whose refresh family was revoked. The gate must hold the probe, the
       latch, and the honest sentence with its way back. */
    const gate = read("src/DesktopGate.tsx");
    expect(gate).toMatch(/HOSTED_SESSION_PROBE_MS/);
    // The latch is the engine's own expiry verdict — NEVER bare signedIn:false, which an
    // ordinary pre-auth engine also answers and which is not "you were signed out".
    expect(gate).toMatch(/health\.sessionExpired === true/);
    expect(gate).not.toMatch(/health\.signedIn === false\) setHostedSessionGone/);
    /* THE SENTENCE MOVED INTO THE CATALOGUE, so this follows it rather than being dropped:
       the gate must name the right keys, and those keys must still say the thing. Asserting
       only the key would let the sentence be rewritten into something that does not explain the
       stand-still; asserting only the text would go green on a key nothing reads. Both doors'
       refused session is one card over the mail: Cloud leads with the cause, a paired install
       with the ended pairing and Pair again. */
    expect(gate).toMatch(/signInCause=\{readers\.card\}/);
    expect(gate).toMatch(/DOOR_COPY\.gateUnpaired\(/);
    /* One card for both of the paired door's ends (a session refused over the mail, a pairing that
       never finished): its Pair again is the card's press, and every use hands it the host door and
       the line about the changes still waiting on this computer. */
    expect(gate).toMatch(/onClick=\{onPairAgain\}>\{DOOR_COPY\.gatePairAgain\}/);
    expect(gate.match(/<UnpairedCard host=\{hostLabel\} notice=\{waitingNotice\} onPairAgain=\{\(\) => setOverlay\("host"\)\}/g) ?? []).toHaveLength(2);
    const door = catalogue("desktopDoor");
    expect(door.cloudLeadRevoked).toMatch(/was signed out/);
    expect(door.gateUnpaired).toMatch(/no longer paired/);
    expect(door.gatePairAgain).toBe("Pair again");
    // The way back is the IN-PLACE cloud sign-in, not a door re-pick that reconfigures the
    // engine over the mirror it already has. A door to the person's own server opens that
    // server's sign-in, its address step already done (also in place).
    expect(gate).toMatch(/start=\{ownServer \? "server" : "cloud"\}\s+server=\{ownServer\}\s+cloudAction="signIn"/);

    const bridge = read("src/bridge-fetch.ts");
    expect(bridge).toMatch(/const REQUEST_COMMAND = "engine_request"/);
    expect(bridge).toMatch(/const STATUS_COMMAND = "engine_status"/);
    // No transport of its own — not a socket, not an events stream, and not `fetch`.
    expect(bridge).not.toMatch(/\bnew WebSocket\b|\bnew EventSource\b|\bXMLHttpRequest\b/);
    expect(bridge).not.toMatch(/https?:\/\//);
    // `fetch` appears only as the NAME of the option it satisfies, never as a call.
    expect(bridge).not.toMatch(/(?<![\w.])fetch\s*\(/);
    // The adapter it builds is addressed relative to the engine, so no base URL is composed here.
    // The hosted door's staged upload rides the same bridge, with its own longer deadline.
    expect(bridge).toMatch(/new HttpAdapter\(\{\s*baseUrl: "", fetch: bridgeFetch,\s*syncFailureSink: reportWindowSyncFailure, searchPhasesSink: reportWindowSearchPhases,/);
    expect(bridge).toMatch(/url\.startsWith\(STAGED_UPLOAD_PATH_PREFIX\) \? \{ ms: STAGED_UPLOAD_DEADLINE_MS \}/);
  });

  it("the no-fixtures stub declares every SYMBOL the barrel re-exports from fixtures-adapter", () => {
    /**
     * A STUB THAT STANDS AT A MODULE'S PATH MUST EXPORT THAT MODULE'S NAMES — the lesson two
     * retired sync-client stub tests carried, kept alive on the stub that remains.
     *
     * The sample adapter's entry (`@ohmail/testing/adapter`) re-exports named symbols from
     * `./adapters/fixtures-adapter.js`, and in both desktop artifacts that path resolves to
     * `src/no-fixtures-adapter.ts`. A name
     * the barrel takes and the stub lacks is a `vite build` failure in this directory alone —
     * `tsc` reads no Vite aliases and resolves the real file, so the typecheck stays green while
     * the bundle cannot be built. That exact shape shipped a red public CI once, on the retired
     * stub (`TS2305: Module … has no exported member`), which is why the oracle here is the
     * barrel's own re-export list rather than a remembered set of names.
     *
     * Comments are stripped from the WHOLE block before the split, the ordering the retired test
     * paid to learn: a comma inside a documenting comment once cut the list mid-sentence and
     * dropped a name the loop then never checked. The workspace's shared scanner is not reachable
     * here: this file is PUBLISHED and that module is not.
     */
    const barrel = fs.readFileSync(
      path.resolve(APP, "../../packages/testing/src/adapter.ts"),
      "utf8",
    );
    const block = /export\s*\{([^}]*)\}\s*from\s*"\.\/adapters\/fixtures-adapter\.js";/.exec(barrel);
    expect(block, "could not find the barrel's fixtures-adapter re-export block").not.toBeNull();
    const names = block![1]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .filter((x) => !/^type\s/.test(x)) // type-only re-exports are erased by the bundler
      .filter((x) => /^[A-Za-z_$][\w$]*$/.test(x));
    // The harness bites only if it found something to compare.
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(names).toContain("FixturesAdapter");

    const stub = read("src/no-fixtures-adapter.ts");
    for (const name of names) {
      expect(stub, `no-fixtures-adapter.ts does not export ${name}, which the barrel re-exports`)
        .toMatch(new RegExp(`^export (?:type |const |class |interface |function )?${name}\\b`, "m"));
    }
    // And the class REFUSES at construction: a future arm that somehow reaches the demo branch
    // must fail on its first frame rather than quietly show invented mail as somebody's own.
    expect(stub).toMatch(/export class FixturesAdapter \{\s*\n\s*constructor\(\) \{\s*\n\s*throw new Error\(/);
  });

  it("emits origin-agnostic relative URLs", () => {
    expect(vite).toMatch(/base: "\.\/"/);
  });

  /**
   * THE DESKTOP BUILD SETS THE FLAG THAT KEEPS SYNC RUNNING WHILE THE WINDOW IS HIDDEN.
   *
   * `apps/webapp/app/shell/engine-config.ts`'s `syncsWhileHidden()` reads `NEXT_PUBLIC_DESKTOP`,
   * and this is where a desktop build turns it on. Both artifacts set it — a mail client is a
   * desktop app whether or not it carries the engine — so it is defined at the top level rather
   * than under the `LOCAL_ENGINE` branch. The web build never defines it, which is what keeps a
   * browser tab's hidden-tab-zero-syncs behaviour; the positive gate against a leak lives in the
   * web app's own test suite (grep `syncsWhileHidden`), and this is its desktop half.
   */
  it("declares itself a desktop build, so the shared shell syncs while occluded", () => {
    // The literal define, "1" for both WINDOW artifacts and `undefined` for the HOST CLIENT —
    // which IS a browser tab (a phone page in the background dropping to the slow cadence is
    // the battery-correct behaviour this define exists to disable in a window).
    expect(vite).toMatch(/"process\.env\.NEXT_PUBLIC_DESKTOP": HOST_CLIENT \? "undefined" : JSON\.stringify\("1"\)/);
    // It sits in the `define` block, before `resolve:` — i.e. a build-time constant folded into
    // every module, both window artifacts. It is NOT gated on the LOCAL_ENGINE flag: the preview
    // is a desktop app too, and only the WEB build (which sets this var nowhere) must miss it.
    const defineStart = vite.indexOf("define: {");
    const resolveStart = vite.indexOf("resolve: {");
    expect(defineStart).toBeGreaterThan(0);
    expect(resolveStart).toBeGreaterThan(defineStart);
    const defineBlock = vite.slice(defineStart, resolveStart);
    expect(defineBlock).toMatch(/NEXT_PUBLIC_DESKTOP/);
    expect(defineBlock).not.toMatch(/LOCAL_ENGINE\s*\?/);
  });

  /** The Desktop section comes from the native entry; the shared Settings code knows only its registration. */
  it("hands the desktop pane in as a node, and names none of it in the shared view", () => {
    const frame = read("src/DesktopFrame.tsx");
    const panes = read("../../packages/app/src/mail/panes.ts");
    const menu = read("../../packages/app/src/settings/menu.ts");
    const column = read("../../packages/app/src/settings/PaneColumn.tsx");
    const web = read("../webapp/app/(product)/mailbox/pane-parts.tsx");

    expect(frame).toMatch(/desktop: DesktopInstallPane/);
    expect(frame).toMatch(/return <DesktopSettings \{\.\.\.install\} \/>/);
    expect(frame).toMatch(/browserMailParts\(NATIVE_PANE_PARTS\)/);
    expect(panes).toMatch(/desktop: NONE/);
    expect(panes).toMatch(
      /desktop:\s*parts\.desktop === NONE\s*\? NONE\s*:\s*paneOf\("desktop", \{ Body: parts\.desktop, useSummary: parts\.useDesktopSummary \}\)/,
    );
    expect(web).toMatch(/export const WEB_PANE_PARTS[^=]*= \{\s*\.\.\.NO_PANE_PARTS/);
    expect(web).not.toMatch(/\bdesktop:/);
    expect(menu).toMatch(/if \(pane !== NONE && pane\.listed\(host\)\) listed\.push\(pane\)/);
    expect(column).toMatch(/const \{ Body \} = pane/);
    expect(column).toMatch(/<Body plan=\{plan\}/);

    for (const shared of [panes, menu, column]) {
      expect(shared).not.toMatch(/engine_logout|engineLogout|invoke\(|__TAURI/);
    }
    expect(read("src/DesktopSettings.tsx")).toMatch(/engineLogout/);
  });

  /** The shared suggestion control is fed by a host wire and uses the same sender queue and suggestion overlay. */
  it("hands the Screener's suggest control in, and withholds the hosted one where there is no server", () => {
    const frame = read("src/DesktopFrame.tsx");
    const host = read("src/host-contract.ts");
    const mount = read("../../packages/app/src/mail/ground/ScreenerMount.tsx");
    const live = read("../../packages/app-logic/src/screener/live.ts");
    const tools = read("../../packages/app/src/screener/list/Tools.tsx");

    expect(frame).toMatch(/suggest: cloudSuggestWire/);
    expect(host).toMatch(/suggest: account \? has\.wires\.suggest : NONE/);
    expect(mount).toMatch(/const suggestWire = host\.wires\.suggest/);
    expect(live).toMatch(/!demo && suggestControl && suggestWire !== "none" && suggestWire\.configured\(\)/);
    expect(live).toMatch(/run\.forSenders\(\s*model\.unsuggestedSenders,\s*model\.suggestedSenders,/);
    expect(live).toMatch(/suggestions: suggestWire === "none" && !ownSuggest \? null : run\.suggestions/);
    expect(tools).toMatch(/const \{ suggest, ownSuggest, facts \} = useScreenerBeside\(\)/);
    expect(tools).toMatch(/<Suggest\s+suggest=\{suggest\}/);

    for (const shared of [mount, live, tools]) {
      expect(shared).not.toMatch(/local\/ai|bridgeFetch|__TAURI|anthropic|ollama/i);
    }
    expect(read("src/local-suggest.tsx")).toMatch(/runSuggest/);
    expect(read("src/local-suggest-run.ts")).toMatch(/\/screener\/suggest/);
    expect(mount).toMatch(/const unsuggested = useRecordWhileAlike\(model\.unsuggestedSenders, \[\]\)/);
    expect(mount).toMatch(/ownSuggest\?\.\(\{ senders: unsuggested, absorb \}\)/);
    expect(frame, "the window never hands its own suggestion control to the Screener").toMatch(/\bLocalSuggest\b/);
  });

  it("keeps the document CSP in step with the webview CSP", () => {
    const conf = readJson("src-tauri/tauri.conf.json") as never as {
      app: { security: { csp: string } };
    };
    const meta = /content="([^"]+)"/.exec(
      /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(read("index.html"))![0],
    )![1]!;
    const inDoc = directives(meta);
    const inApp = directives(conf.app.security.csp);

    // Every directive the document declares must say exactly what the header
    // says — a drifted copy is worse than no copy.
    for (const [key, value] of Object.entries(inDoc)) {
      expect([key, value]).toEqual([key, inApp[key]]);
    }
    // …and the header must be at least as strict: `frame-ancestors` is ignored
    // in <meta> by spec, so it lives only there.
    expect(inDoc["frame-ancestors"]).toBeUndefined();
    expect(inApp["frame-ancestors"]).toEqual(["'none'"]);
  });
});

/**
 * THE WINDOW'S POLICY, ONE PER PLATFORM: the base config, the three overlays Tauri merges onto it at
 * build time, and the document meta the build writes — all `cspFor`'s (`src/window-csp.ts`).
 * Tauri's header and the built meta are enforced together, so they must agree.
 * `connect-src` is the one directive that differs, and it names exactly one source: the platform's
 * own spelling of Tauri's in-process command scheme. The spellings are typed here, not read from the
 * code under test. Watched red: `https:` added to one overlay's `connect-src`.
 */
describe("the window's content policy, per platform", () => {
  type Conf = { $schema?: string; app: { security: { csp: string } } };
  const OWN: Record<string, { file: string; source: string }> = {
    linux: { file: "src-tauri/tauri.linux.conf.json", source: "ipc:" },
    darwin: { file: "src-tauri/tauri.macos.conf.json", source: "ipc:" },
    win32: { file: "src-tauri/tauri.windows.conf.json", source: "http://ipc.localhost" },
  };
  const base = (readJson("src-tauri/tauri.conf.json") as never as Conf).app.security.csp;
  const source = read("index.html");
  const metaOf = (html: string): string => {
    const all = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/g)];
    expect(all, "the document carries one CSP meta").toHaveLength(1);
    return all[0]![1]!;
  };
  const withoutConnect = (csp: string) => Object.entries(directives(csp)).filter(([k]) => k !== "connect-src");

  it("keeps the base closed: a build that misses its overlay takes the slow channel, never an open one", () => {
    expect(directives(base)["connect-src"]).toEqual(["'none'"]);
    expect(base).toBe(cspFor(null));
    expect(metaOf(source)).toBe(cspFor(null, "meta"));
  });

  for (const [platform, own] of Object.entries(OWN)) {
    describe(platform, () => {
      const overlay = readJson(own.file) as never as Conf;
      const meta = metaOf(withWindowCsp(source, platform));

      it("its overlay changes the policy and nothing else", () => {
        expect(Object.keys(overlay).sort()).toEqual(["$schema", "app"]);
        expect(overlay.app).toEqual({ security: { csp: cspFor(platform) } });
      });

      it("connect-src names one source, this platform's spelling of the command scheme", () => {
        expect(directives(overlay.app.security.csp)["connect-src"]).toEqual([own.source]);
        expect(directives(meta)["connect-src"]).toEqual([own.source]);
      });

      it("every other directive is the base's, byte for byte, in the overlay and in the built meta", () => {
        expect(overlay.app.security.csp).toBe(base.replace("connect-src 'none';", `connect-src ${own.source};`));
        expect(withoutConnect(overlay.app.security.csp)).toEqual(withoutConnect(base));
        expect(withoutConnect(meta)).toEqual(withoutConnect(base).filter(([k]) => k !== "frame-ancestors"));
      });
    });
  }

  it("the build writes the meta for the platform it runs on, from the boot-stamp plugin", async () => {
    const plugin = [viteConfig.plugins ?? []].flat(3).find(
      (p) => (p as { name?: string } | null)?.name === "ohmail:boot-stamp",
    ) as { transformIndexHtml?: (html: string) => string | Promise<string> } | undefined;
    expect(typeof plugin?.transformIndexHtml).toBe("function");
    expect(metaOf(await plugin!.transformIndexHtml!(source))).toBe(cspFor(process.platform, "meta"));
  });

  /* THE CLAIMS SAY WHAT THE OVERLAYS SAY. The README's policy block is the Linux overlay's policy;
     each document states the one source and names the overlay files; `'none'` is said only where it
     is still true — the base config and the updater's own page. A new `'none'` claim fails here. */
  it("the prose that states the window's policy says what the overlays say", () => {
    const doc = (rel: string) => fs.readFileSync(publicPath(rel), "utf8");
    const block = /\*\*2 · The CSP forbids[^\n]*\n\n```\n([\s\S]*?)\n```/.exec(read("README.md"))?.[1];
    expect(block?.replace(/\n/g, " ")).toBe(cspFor("linux"));
    const said = (text: string) => text.split("connect-src 'none'").length - 1;
    for (const [rel, nones] of [["docs/how-it-works.md", 0], ["SECURITY.md", 1], ["apps/desktop/README.md", 2]] as const) {
      const text = doc(rel);
      expect(text, rel).toMatch(/in-process command scheme/);
      expect(text, rel).toMatch(/tauri\.(?:<os>|linux|macos|windows)\.conf\.json/);
      expect(said(text), `${rel} says connect-src 'none'`).toBe(nones);
    }
  });

  it("refuses a document whose policy is not the closed one, or that carries two", () => {
    expect(() => withWindowCsp(source.replace("connect-src 'none'", "connect-src https:"), "linux")).toThrow(/window-csp/);
    expect(() => withWindowCsp(source.replace("</head>", `${/<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(source)![0]}</head>`), "linux")).toThrow(/window-csp/);
  });
});
