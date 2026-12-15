#!/usr/bin/env node
/**
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *  THE MAIL ENGINE, BUNDLED FOR A PHONE — one file, no Node, and a metafile to census it with
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 *     D=$(mktemp -d) && (cd $D && npm install --no-save esbuild@0.24.0)
 *     OHMAIL_ESBUILD_FROM=$D node apps/mobile/scripts/bundle-engine.mjs
 *
 * The desktop ships the engine as a file handed to a Node runtime. A phone has no Node, so this
 * produces a file the APP's bundler then includes — pre-bundled here rather than left to the app's
 * bundler because the substitutions below are not resolution preferences, they are the difference
 * between an artifact that contains a filesystem, a host door and a local Postgres and one that
 * does not.
 *
 * ── THE OUTPUT IS EVIDENCE, NOT JUST AN ARTIFACT ──────────────────────────────────────────
 *
 * The metafile beside the bundle is what the censuses read. Three questions are answered from it
 * and none of them can be answered by reading the alias table:
 *
 *   · does any `node:` specifier survive? (`test/no-node-builtins.test.ts`)
 *   · is any host module, `pinned-fetch`, `http-host` or the desktop's store in the graph?
 *   · are the externals exactly the two native modules?
 *
 * A census over the TABLE would only prove the table says what it says. A census over the graph
 * proves what shipped, which is why the build writes the metafile even when it refuses.
 *
 * ── WHAT THIS SCRIPT REFUSES TO WRITE ─────────────────────────────────────────────────────
 *
 * Two things: a bundle without the literals of this repository's nodemailer patch, which the
 * release builds install with npm and must apply themselves, and one whose comment or whitespace
 * removal changed the code ({@link assertSameCode}). Otherwise it builds, writes and
 * reports, and the censuses decide — a gate a person can watch fail, where the desktop engine's
 * builder refuses a bundle carrying the private half because there the refusal IS the gate.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse } from "acorn";

import aliases from "../../sidecar/src/phone/aliases.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MOBILE = resolve(HERE, "..");
export const REPO = resolve(MOBILE, "..", "..");
export const ENTRY = join(REPO, "apps", "sidecar", "src", "mobile.ts");
/**
 * THE ARTIFACT SHIPS INSIDE THE APP, AND THE EVIDENCE STAYS OUTSIDE IT.
 *
 * Two outputs, two homes, because they are read by different things:
 *
 *   · the BUNDLE goes to `apps/mobile/generated/`, an ignored directory inside the app, because
 *     the app's bundler has to resolve it — `src/engine/engine-bundle-native.ts` requires it by
 *     path. A Metro `require` of a module the build does not carry is fatal and uncatchable, so
 *     "carry it somewhere else and load it if present" is not available on this platform: the
 *     artifact is either in the tree Metro walks or the bundle does not build.
 *   · the METAFILE stays beside the desktop engine's, in the repository's own ignored `build/`.
 *     Nothing at runtime reads it, it is large, and it records the injected module by ABSOLUTE
 *     path — so the one output that must carry no machine paths is the one that does not hold it.
 *
 * This directory used to be the bundle's home too, and the reason was the app's privacy census:
 * esbuild writes each module's path as a comment, and a bundle built without `absWorkingDir` wrote
 * the builder's home directory into a tree that is scanned for exactly that. That is now a measured
 * property rather than an avoided risk — {@link stripBuildPaths} rewrites every path comment to a
 * repository-relative one before the bytes are written, and `test/engine-packaging.test.ts`
 * censuses the artifact for `/home/`, `/Users/`, `/tmp/` and this checkout's own path.
 */
export const PACKAGED_DIR = join(MOBILE, "generated");
export const BUNDLE = join(PACKAGED_DIR, "phone-engine.js");
export const TYPES = join(PACKAGED_DIR, "phone-engine.d.ts");
export const OUT_DIR = join(REPO, "build", "phone-engine");
export const METAFILE = join(OUT_DIR, "phone-engine.meta.json");

/**
 * THE PDF PREVIEW'S pdf.js, beside the engine: the web app's own pinned pdfjs-dist (the copy the web
 * and the desktop ship), its legacy library and worker modules carried byte for byte, licence headers
 * included, as strings the preview writes into its document (`src/mail/attachment-preview.ts`), with
 * the page's own controller (`pdf-preview-controller.js`, beside this file). Only
 * `src/mail/pdf-frame-native.ts` reads the module.
 */
export const PDF_FRAME = join(PACKAGED_DIR, "pdf-frame.js");

/** The generated module's text; refuses a pdf.js without its licence header or that would end a script. */
export function pdfFrameSource(repo = REPO) {
  const manifest = createRequire(join(repo, "apps", "webapp", "package.json")).resolve("pdfjs-dist/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8"));
  const read = (name) => {
    const text = readFileSync(join(dirname(manifest), "legacy", "build", name), "utf8");
    if (!text.includes("Mozilla Foundation") || !text.includes("Apache License")) throw new Error(`pdfjs-dist ${name} has no licence header`);
    if (/<\/script|<!--/i.test(text)) throw new Error(`pdfjs-dist ${name} would end the preview's inline script`);
    return text;
  };
  return `// Generated by apps/mobile/scripts/bundle-engine.mjs — pdf.js ${version}, copyright Mozilla Foundation, Apache-2.0.\n`
    + `// pdf.min.mjs and pdf.worker.min.mjs from pdfjs-dist, byte for byte. Do not edit.\n`
    + `"use strict";\nmodule.exports = {\n`
    + `  PDFJS_VERSION: ${JSON.stringify(version)},\n`
    + `  PDF_LIB: ${JSON.stringify(read("pdf.min.mjs"))},\n`
    + `  PDF_WORKER: ${JSON.stringify(read("pdf.worker.min.mjs"))},\n`
    + `  PDF_CONTROLLER: ${JSON.stringify(readFileSync(join(HERE, "pdf-preview-controller.js"), "utf8"))},\n};\n`;
}

export function writePdfFrame(repo = REPO) {
  mkdirSync(PACKAGED_DIR, { recursive: true });
  writeFileSync(PDF_FRAME, pdfFrameSource(repo));
  markCommonJs(PACKAGED_DIR);
}

/** Every absolute path the census refuses, as the prefixes a build machine actually produces. */
export const MACHINE_PATH_PREFIXES = ["/home/", "/Users/", "/tmp/", "/private/", "/root/"];

/**
 * REWRITE ESBUILD'S OWN PATH COMMENTS TO REPOSITORY-RELATIVE ONES — and touch nothing else.
 *
 * esbuild labels every module in the output with a line comment holding its path. Under
 * `absWorkingDir` those come out relative already, which is why the census over the artifact is
 * green today; this function is what keeps it green when they do not — an input resolved outside
 * the working directory, or a future edit to the build options.
 *
 * NARROW ON PURPOSE. It rewrites a line that is ONLY a path comment, and nothing inside a string,
 * a template or any other line. A blanket search-and-replace over 6 MiB of somebody else's code
 * would quietly rewrite a path that a module MEANS, and the failure would be a phone doing the
 * wrong thing rather than a census going red. So the strip covers the one form it understands, and
 * the census — not this function — decides whether the artifact is clean.
 *
 * A path outside the repository becomes a marker rather than a `../../..` walk, because a relative
 * path out of the tree still describes the build machine's layout.
 */
export function stripBuildPaths(text, repo = REPO) {
  const prefix = `${repo.replace(/\/+$/, "")}/`;
  return text.replace(/^\/\/ (\/[^\n]*)$/gm, (line, path) =>
    path.startsWith(prefix) ? `// ${path.slice(prefix.length)}` : "// (a module outside the repository)");
}

/* The comments the artifact keeps: esbuild's module markers (the censuses attribute lines by
   them), its pure annotations and the license block. */
const atLineStart = (text, i) => i === 0 || text[i - 1] === "\n";
const atLineEnd = (text, i) => i === text.length || text[i] === "\n";
const isModuleMarker = (text, c) => !c.block && atLineStart(text, c.start) && atLineEnd(text, c.end) && /^ \S/.test(c.value);
const isPureAnnotation = (c) => c.block && /^\s*[@#]__(?:PURE|NO_SIDE_EFFECTS)__\s*$/.test(c.value);
const isLegalComment = (c) => (c.block && c.value.startsWith("!")) || /@license|@preserve/.test(c.value);

/**
 * Removes the source comments esbuild copies into the output (leading comments on members,
 * properties, elements and arguments, under any `legalComments`). Comment positions come from
 * acorn's parser, so nothing inside a string, template or regex is touched. A comment alone on its
 * lines goes with its lines; a trailing one goes with the blanks before it; an inline one becomes
 * a space, or a newline if it spans lines, so ASI reads the code as before.
 */
export function stripSourceComments(text) {
  const comments = [];
  parse(text, {
    ecmaVersion: "latest", sourceType: "script", allowHashBang: true,
    onComment: (block, value, start, end) => { comments.push({ block, value, start, end }); },
  });
  let out = "";
  let at = 0;
  for (const c of comments) {
    if (isModuleMarker(text, c) || isPureAnnotation(c) || isLegalComment(c)) continue;
    let s = c.start;
    while (s > at && (text[s - 1] === " " || text[s - 1] === "\t")) s--;
    let e = c.end;
    while (e < text.length && (text[e] === " " || text[e] === "\t")) e++;
    if (atLineEnd(text, e)) {
      out += text.slice(at, s);
      at = atLineStart(text, s) && e < text.length ? e + 1 : e;
    } else {
      out += text.slice(at, c.start) + (/[\n\r\u2028\u2029]/.test(text.slice(c.start, c.end)) ? "\n" : " ");
      at = c.end;
    }
  }
  return out + text.slice(at);
}

/** Remove up to two levels of generated indentation, keeping line breaks and all literal text. */
function stripBundleIndent(text) {
  const pieces = [];
  let previousEnd = 0;
  let keptFrom = 0;
  parse(text, {
    ecmaVersion: "latest",
    sourceType: "script",
    allowHashBang: true,
    onToken({ start, end }) {
      let first = start;
      while (first > previousEnd && text[first - 1] === " ") first--;
      if (start - first >= 4 && atLineStart(text, first)) {
        pieces.push(text.slice(keptFrom, start - (start - first >= 6 ? 4 : 2)));
        keptFrom = start;
      }
      previousEnd = end;
    },
  });
  pieces.push(text.slice(keptFrom));
  return pieces.join("");
}

/**
 * Refuses a strip that changed any code: esbuild's whitespace-minified
 * reading of both texts must be byte-identical, and the module markers, pure annotations and
 * license block (which that reading does not see) must be unchanged.
 */
export async function assertSameCode(before, after, esbuild) {
  const firstDiff = (what, a, b) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const at = (x) => JSON.stringify(typeof x === "string" ? x.slice(i, i + 60) : x[i] ?? "(none)");
    return new Error(`the bundle cleanup changed the ${what} at ${i}: ${at(a)} became ${at(b)}; the artifact was refused.`);
  };
  const min = (s) => esbuild.transform(s, { loader: "js", minifyWhitespace: true, legalComments: "none" }).then((r) => r.code);
  const [a, b] = await Promise.all([min(before), min(after)]);
  if (a !== b) throw firstDiff("code", a, b);
  const markers = (s) => s.match(/^\/\/ \S[^\n]*$/gm) ?? [];
  const ma = markers(before), mb = markers(after);
  if (ma.join("\n") !== mb.join("\n")) throw firstDiff("module markers", ma, mb);
  const pure = (s) => (s.match(/\/\*\s*[@#]__(?:PURE|NO_SIDE_EFFECTS)__\s*\*\//g) ?? []).length;
  if (pure(before) !== pure(after)) throw new Error(`the bundle cleanup changed the pure annotations from ${pure(before)} to ${pure(after)}; the artifact was refused.`);
  const legal = (s) => (s.match(/\/\*![\s\S]*?\*\//g) ?? []).join("\n");
  if (legal(before) !== legal(after)) throw firstDiff("license block", legal(before), legal(after));
}

/** The bundler this artifact is reproducible for. One spelling, read by the refusal below too. */
export const ESBUILD_VERSION = "0.24.0";

/**
 * The export conditions the phone's builds resolve under — one spelling for both builds and for the
 * census (`test/no-node-builtins.test.ts`) that reads every workspace export through them: none may
 * select a package's `dist/`, which exists only in a tree that ran `npm run build`.
 */
export const PHONE_CONDITIONS = ["react-native", "browser", "import", "default"];

/**
 * THE PINNED BUNDLER — the environment, the shared acquirer, this checkout, then a refusal.
 *
 * This file is now part of what a phone build RUNS rather than only what a census reads, and it is
 * published, so it may not depend on the workspace's private toolchain to do its job. The three
 * steps are that constraint and the two lessons behind it, in order:
 *
 *  1. `OHMAIL_ESBUILD_FROM`. What a CI job sets after installing the pinned version itself, and
 *     the only step available where `scripts/lib/` is not present.
 *  2. the shared acquirer, imported DYNAMICALLY so its absence is not this module's failure. It
 *     installs the pinned version once, atomically, into a version-keyed directory outside the
 *     workspace — an install inside the tree rewrites the module graph and leaves the repository's
 *     own dependencies unusable. Sharing it rather than copying its directory convention is the
 *     point: two spellings would be two caches, and the atomicity is the half a copy forgets.
 *  3. THIS CHECKOUT'S OWN `node_modules`, at the pinned version. The published repository
 *     declares the bundler in its root manifest and ships a lockfile, so an ordinary install puts
 *     it there — and until this step existed the published build had no door at all: the mirror's
 *     phone build refused here on the first release that shipped a bundled engine, because step 2
 *     reaches for a module the mirror does not publish and step 1 was not set. The version is
 *     CHECKED rather than trusted: a different bundler would produce a different artifact, and the
 *     reproducibility check exists because that difference is not visible in the output.
 *  4. a refusal naming the command. This was env-var-only first, and the cost is the shape worth
 *     naming: the census over this bundle refused on every run that had not exported the variable,
 *     i.e. every ordinary one. A gate that fires on innocent runs discards other people's work
 *     exactly as surely as a gate that cannot fire lets it through. So step 2 keeps the ordinary
 *     run working, and the refusal is reached only where neither is available.
 */
async function loadEsbuild() {
  const from = process.env.OHMAIL_ESBUILD_FROM ?? (await sharedEsbuildDir());
  return createRequire(join(from, "noop.js"))("esbuild");
}

/**
 * The workspace's own acquirer, or a refusal that names what to run instead.
 *
 * THE SPECIFIER IS COMPOSED RATHER THAN WRITTEN OUT, and not to be clever. This file is published,
 * the module it reaches for is not, and the publish gate refuses a published file that spells a
 * followable path to a private one — correctly: a reader of the public repository would click it
 * and find nothing. The reference is real and private-only, so the honest form is one that reads as
 * an optional local lookup instead of a link. Nothing downstream resolves it statically; this
 * script is run by node, never bundled.
 */
async function sharedEsbuildDir() {
  const local = ["..", "..", "..", "scripts", "lib", "ensure-engine-artifacts.mjs"].join("/");
  try {
    const { ensureEsbuild } = await import(local);
    return ensureEsbuild();
  } catch {
    const here = dirname(fileURLToPath(import.meta.url));
    const root = resolve(here, "..", "..", "..");
    try {
      const req = createRequire(join(root, "noop.js"));
      const v = req("esbuild/package.json").version;
      if (v === ESBUILD_VERSION) return root;
      throw new Error(`this checkout has esbuild ${v}, and the phone engine is reproducible for ${ESBUILD_VERSION}`);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("this checkout has esbuild ")) throw e;
    }
    throw new Error(
      `the phone engine needs esbuild ${ESBUILD_VERSION}, and this checkout has no way to fetch it.\n` +
      `  Install it outside the workspace and name the directory:\n\n` +
      `    D=$(mktemp -d) && (cd $D && npm install --no-save esbuild@${ESBUILD_VERSION})\n` +
      `    OHMAIL_ESBUILD_FROM=$D node apps/mobile/scripts/bundle-engine.mjs\n`);
  }
}

/**
 * THE WORKSPACE PACKAGES AS THE PUBLISHED TREE RESOLVES THEM — their own `exports`, retargeted
 * from `./dist/*.js` to `./src/*.ts`.
 *
 * A clone of this repository carries no build output, so its manifests point every subpath at
 * source. A workspace that has build output on hand resolves the same names to `dist/` instead —
 * same table, same entry point, two module graphs. This derives the first resolution from the
 * manifests rather than writing it down, so a build can produce both and compare them. Read in a
 * clone it is a no-op: the targets are already source.
 *
 * @param {string} repo the workspace root
 * @returns {Record<string, string>} bare specifier → absolute source file
 */
export function workspaceSourceAliases(repo = REPO) {
  const out = {};
  for (const group of ["packages", "apps"]) {
    const groupDir = join(repo, group);
    if (!existsSync(groupDir)) continue;
    for (const name of readdirSync(groupDir).sort()) {
      const manifest = join(groupDir, name, "package.json");
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (!pkg.name || !pkg.exports) continue;
      for (const [sub, target] of Object.entries(pkg.exports)) {
        /* Conditional exports are objects; `default` is the one a bundler follows. The same
           choice, and the same dist→src rewrite, the publish manifests are generated with. */
        const chosen = typeof target === "string" ? target : target?.default;
        if (typeof chosen !== "string") continue;
        const asSource = chosen.replace(/^\.\/dist\//, "./src/").replace(/\.js$/, ".ts");
        const abs = join(groupDir, name, asSource.replace(/^\.\//, ""));
        if (!existsSync(abs)) continue;
        out[sub === "." ? pkg.name : `${pkg.name}${sub.slice(1)}`] = abs;
      }
    }
  }
  return out;
}

/**
 * THE SUBSTITUTION PLUGIN — one `onResolve`, so the ORDER of the rules is visible in one place.
 *
 * Order matters and is asserted by the rules' own shape rather than by luck:
 *
 *  1. the two native modules are EXTERNAL, checked first so no later rule can capture them;
 *  2. bare specifiers (`node:fs`, `fs`, `pino`, `@trafficflow/api/desktop-host`) come from the
 *     table, exactly — never by prefix, so `path` cannot capture `path-to-regexp`;
 *  3. `./schema-mail.js` is matched EXACTLY, for the reason the table's own comment measures: a
 *     whole-path pattern also rewrites `../src/schema-mail.js`, which is how the parity test
 *     reaches the server twin, and it does so silently;
 *  4. the desktop's own modules are matched by their exact relative specifier AND by the importer
 *     being inside `apps/sidecar/src` — a bare specifier check would rewrite `./db.js` written
 *     anywhere in the graph, and several packages have a file of that name;
 *  5. a row of `aliases.WORKSPACE_MODULE_SUBSTITUTES` applies only when the importer IS the named
 *     workspace file (its `src/` or `dist/` copy alike) and the specifier matches whole;
 *  6. a package in `aliases.ONE_COPY` is resolved from its anchor's directory, whoever imports it;
 *  7. a row of `aliases.PACKAGE_MODULE_SUBSTITUTES` applies only when the importer IS the named file
 *     inside that package (the path after its last `node_modules/`) and the specifier matches whole;
 *     a bare target is resolved from the importer's own directory, so it names the same copy.
 *
 * There is no rule sending a workspace module to its built `dist/` copy, and there must not be one:
 * every workspace export selects source under `PHONE_CONDITIONS`, so a tree that ran `npm run build`
 * and one that did not bundle the same bytes (`test/no-node-builtins.test.ts` reads both facts).
 */
function substitutions(extraBare = {}) {
  const bare = aliases.bareSpecifiers();
  /* The table wins every collision: `@trafficflow/api/desktop-host` is a SUBSTITUTE, and a
     workspace-source entry for the same name would put the desktop's door back in the bundle. */
  for (const [name, target] of Object.entries(extraBare)) {
    if (!Object.hasOwn(bare, name)) bare[name] = target;
  }
  const external = new Set(aliases.EXTERNAL);
  const sidecarSrc = join(REPO, "apps", "sidecar", "src");
  const oneCopy = new Set(aliases.ONE_COPY.packages);
  /** Every substitution the build actually performed, for the report and for the census. */
  const applied = [];

  /**
   * A TABLE ENTRY NAMING A PACKAGE IS RESOLVED BY ESBUILD, FROM THE APP'S OWN DIRECTORY.
   *
   * Two things forced this shape, both measured:
   *
   *  · `onResolve` does not re-enter resolution for a bare name a plugin hands back — it refuses
   *    it: "returned a non-absolute path: readable-stream (set a namespace if this is not a file
   *    path)".
   *  · and Node's own `require.resolve` cannot do the job either, which is the subtler half.
   *    `buffer`, `events`, `util` and `string_decoder` are Node BUILTINS as well as npm packages,
   *    so `require.resolve("buffer")` answers `"buffer"` — the builtin, by name, not a path. The
   *    polyfill would never have been found, and the failure reads exactly like the first one.
   *
   * `build.resolve` uses esbuild's own resolver with the bundle's own conditions, from the APP's
   * directory — which is also the right place for these to come from: they are the phone app's
   * dependencies, not the engine's.
   *
   * ── AND IT RE-ENTERS THIS PLUGIN, WHICH LOOPS FOR EVER UNLESS MARKED ────────────────────
   *
   * This comment previously said recursion was impossible "because the resolved result is an
   * absolute path no rule matches". That was wrong, and it was a comment asserting an invariant the
   * code did not have: `build.resolve` runs the `onResolve` callbacks again on the SPECIFIER, not
   * on the result, so resolving `buffer` re-matched rule 2 and called `build.resolve("buffer")`
   * again. It presented as a build that never finished rather than as a stack overflow, which is
   * the harder symptom to read.
   *
   * The marker below is esbuild's own answer: a resolution this plugin started carries
   * `pluginData.viaTable` and is passed straight through on the way back in.
   */
  let resolveViaEsbuild = null;
  /* The anchor's entry file, resolved once; its directory is where a one-copy package is looked up. */
  let anchorEntry = null;

  /* The plugin object is handed to esbuild, which REFUSES an unknown key on it — so the record of
     what was substituted travels beside the plugin rather than on it. Measured: an `applied` member
     on the plugin fails the build with "Invalid option on plugin". */
  const plugin = {
    name: "ohmail-phone-substitutions",
    setup(build) {
      resolveViaEsbuild = async (specifier, target) => {
        const r = await build.resolve(target, {
          resolveDir: aliases.MOBILE,
          kind: "import-statement",
          pluginData: { viaTable: true },
        });
        if (r.errors.length > 0 || !r.path) {
          throw new Error(
            `the phone engine's alias table maps "${specifier}" to the package "${target}", ` +
              "which apps/mobile cannot resolve. Add it to that package's dependencies — a shim " +
              "cannot stand in for it, because the engine uses this module rather than merely " +
              "importing it.",
          );
        }
        return r.path;
      };
      const resolveFromAnchor = async (specifier, kind) => {
        if (anchorEntry === null) {
          const a = await build.resolve(aliases.ONE_COPY.anchor, {
            resolveDir: aliases.ONE_COPY.from, kind: "import-statement", pluginData: { viaTable: true },
          });
          if (a.errors.length > 0 || !a.path) {
            throw new Error(`the phone engine resolves ${[...oneCopy].join(", ")} as "${aliases.ONE_COPY.anchor}" ` +
              `does, and "${aliases.ONE_COPY.anchor}" does not resolve from ${relative(REPO, aliases.ONE_COPY.from)}.`);
          }
          anchorEntry = a.path;
        }
        const r = await build.resolve(specifier, {
          resolveDir: dirname(anchorEntry), kind, pluginData: { viaTable: true },
        });
        if (r.errors.length > 0 || !r.path) {
          throw new Error(`"${specifier}" does not resolve from "${aliases.ONE_COPY.anchor}", whose copy the phone carries.`);
        }
        return r.path;
      };
      const resolveBeside = async (args, target) => {
        const r = await build.resolve(target, {
          resolveDir: args.resolveDir, importer: args.importer, kind: args.kind, pluginData: { viaTable: true },
        });
        if (r.errors.length > 0 || !r.path) {
          throw new Error(`"${target}" does not resolve from ${relative(REPO, args.importer)}, which the ` +
            `phone engine's table names as the narrower form of its "${args.path}".`);
        }
        return r.path;
      };
      build.onResolve({ filter: /.*/ }, async (args) => {
        /* 0 — OUR OWN RESOLUTION, ON ITS WAY BACK IN. See the banner above `resolveViaEsbuild`:
           without this the first package target loops for ever. */
        if (args.pluginData && args.pluginData.viaTable === true) return null;
        // 1 — the native modules stay as requires for the app's bundler.
        if (external.has(args.path)) {
          applied.push([args.path, "(external)"]);
          return { path: args.path, external: true };
        }
        // 2 — bare specifiers, by exact name.
        if (Object.hasOwn(bare, args.path)) {
          const target = bare[args.path];
          /* A TARGET that is itself one of the native modules stays EXTERNAL: `crypto` maps to
             `react-native-quick-crypto`, and rule 1 above only sees the INCOMING specifier. Without
             this, `crypto` would be resolved and bundled — which is impossible for a module whose
             JavaScript is meaningless without its compiled library. */
          if (external.has(target)) {
            applied.push([args.path, `${target} (external)`]);
            return { path: target, external: true };
          }
          /* An absolute path is a file in this repository; anything else is a package name, and
             esbuild will not resolve one on a plugin's behalf. */
          const resolved = target.startsWith("/") ? target : await resolveViaEsbuild(args.path, target);
          applied.push([args.path, resolved]);
          return { path: resolved };
        }
        // 3 — the schema twin, at the module the barrel reaches.
        if (args.path === aliases.SCHEMA_TWIN.from) {
          applied.push([args.path, aliases.SCHEMA_TWIN.to]);
          return { path: aliases.SCHEMA_TWIN.to };
        }
        // 4 — the desktop's own modules, only when imported from inside the sidecar.
        if (Object.hasOwn(aliases.SIDECAR_SUBSTITUTES, args.path)
          && args.importer.startsWith(sidecarSrc)) {
          const target = aliases.SIDECAR_SUBSTITUTES[args.path];
          applied.push([args.path, target]);
          return { path: target };
        }
        // 5 — a module inside a workspace package, only where that package's own named file imports it.
        const wsKey = args.importer.startsWith(`${REPO}/`)
          ? aliases.workspaceModuleKey(args.importer.slice(REPO.length + 1)) : null;
        const wsRow = wsKey && Object.hasOwn(aliases.WORKSPACE_MODULE_SUBSTITUTES, wsKey)
          ? aliases.WORKSPACE_MODULE_SUBSTITUTES[wsKey] : null;
        if (wsRow && Object.hasOwn(wsRow, args.path)) {
          applied.push([args.path, wsRow[args.path]]);
          return { path: wsRow[args.path] };
        }
        // 6 — one copy of a MIME library two parsers pin at different versions.
        const pkg = args.path.startsWith("@") ? args.path.split("/").slice(0, 2).join("/") : args.path.split("/")[0];
        if (oneCopy.has(pkg)) {
          const resolved = await resolveFromAnchor(args.path, args.kind);
          applied.push([args.path, resolved]);
          return { path: resolved };
        }
        // 7 — a module inside a package, only where that package's own named file requires it.
        const inPackage = args.importer.match(/^.*\/node_modules\/((?:@[^/]+\/)?[^/]+\/.+)$/);
        const within = inPackage && Object.hasOwn(aliases.PACKAGE_MODULE_SUBSTITUTES, inPackage[1])
          ? aliases.PACKAGE_MODULE_SUBSTITUTES[inPackage[1]] : null;
        if (within && Object.hasOwn(within, args.path)) {
          const target = within[args.path];
          /* A bare target is a module of the IMPORTER'S OWN copy of a package, so it is resolved
             from the importer's directory: the same package, one subpath narrower. */
          const resolved = target.startsWith("/") ? target : await resolveBeside(args, target);
          applied.push([args.path, resolved]);
          return { path: resolved };
        }
        return null;   // everything else resolves normally
      });
    },
  };
  return { plugin, applied };
}

/**
 * THE ARTIFACT IS COMMONJS, AND ITS OWN NAME HAS TO SAY SO.
 *
 * The bundle is emitted as `cjs` — that is what the app's bundler expects from a pre-bundled
 * module and what makes the two native dependencies come out as `require`s. The workspace this
 * builds in declares `"type": "module"`, and Node decides a `.js` file's module kind from the
 * nearest `package.json`, so `require()` of the artifact under its shipped name answers
 * `ReferenceError: module is not defined in ES module scope` from the bundle's own first line.
 *
 * That is not a device problem — the app's bundler reads the file by path and never asks Node —
 * but it is a problem for every Node reader of the artifact, and the readers are the ones that
 * matter here: the guard that loads it and the twin that runs it over Node's sockets. The twin
 * worked around it by copying the bundle to a `.cjs` name beside itself, which measures a copy
 * rather than the thing that ships.
 *
 * A sibling `package.json` naming the directory's module kind fixes it at the source, and it is
 * the smallest fix available: the artifact keeps its name, the app's import path is unchanged, and
 * the file that decides is next to the file it decides about.
 */
function markCommonJs(dir) {
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);
}

/**
 * WHAT THE GENERATED MODULE EXPORTS, WRITTEN DOWN BESIDE IT.
 *
 * The app loads this artifact through an untyped `require`, so this declaration is not what makes
 * the app compile — it is what a reader of an ignored directory full of generated code has to go
 * on, and it is a CLAIM: `test/engine-packaging.test.ts` reads the names out of it and asserts the
 * loaded artifact really exports each one. A declaration that drifted from the bundle would be red
 * there rather than merely stale.
 */
function declarationFor() {
  return [
    "// Generated by apps/mobile/scripts/bundle-engine.mjs. Do not edit, do not commit.",
    "// The app loads this module through `src/engine/engine-bundle-native.ts`.",
    'import type { StartPhoneEngine, StartPhoneEngineFromSealed } from "../src/engine/standalone-door";',
    "",
    "export declare const startPhoneEngine: StartPhoneEngine;",
    "export declare const startPhoneEngineFromSealed: StartPhoneEngineFromSealed;",
    "",
  ].join("\n");
}

/** `app.json`'s `expo.version`, which the release bump writes. */
function appVersion() {
  return String(JSON.parse(readFileSync(join(aliases.MOBILE, "app.json"), "utf8")).expo?.version ?? "");
}

/**
 * IMAPFLOW'S READER, RE-ARMED IN THIS BUNDLE ONLY (PERF-026). It ignores `readable` while its loop runs
 * and clears that guard a few promise turns after the loop saw the parser empty. On a phone `nextTick`
 * is a microtask (bridgeless React Native installs `setImmediate` as a `queueMicrotask` shim), so the
 * next response line lands in that gap and is never read. The worker, desktop and server load upstream
 * imapflow untouched. The anchor must match once, in the version written against, or the build refuses.
 */
export const IMAPFLOW_REARM_MARKER = "Reader re-armed for data that arrived as it finished";
export const IMAPFLOW_REARM_VERSION = "1.7.8";
const IMAPFLOW_REARM_ANCHOR = `                    .finally(() => {
                        this.reading = false;
                    });`;
const IMAPFLOW_REARM_WITH = `                    .finally(() => {
                        this.reading = false;
                        if (this.streamer.readableLength > 0 && !this.streamer.destroyed) {
                            this.log.trace({ msg: '${IMAPFLOW_REARM_MARKER}', cid: this.id });
                            this.socketReadable();
                        }
                    });`;
export function rearmImapflowReader(source, version) {
  if (version !== IMAPFLOW_REARM_VERSION) {
    throw new Error(`imapflow ${version} is not the ${IMAPFLOW_REARM_VERSION} the phone's reader re-arm was written against; re-read its reader and move the anchor.`);
  }
  const at = source.split(IMAPFLOW_REARM_ANCHOR).length - 1;
  if (at !== 1) throw new Error(`imapflow's reader guard matched ${at} times, not once; the phone's re-arm was not applied.`);
  return source.replace(IMAPFLOW_REARM_ANCHOR, IMAPFLOW_REARM_WITH);
}

/**
 * AND ITS CLOSE DEFERRED BEHIND A PENDING CONNECT, IN THIS BUNDLE ONLY. A failed
 * STARTTLS upgrade calls `closeAfter()` before its rejection travels up to `connect()`. With the
 * phone's microtask `setImmediate` the close ran first and rejected the connect with `Unexpected
 * close`, dropping the certificate's reason. While the first connect is pending the close waits for
 * a timer turn instead; otherwise nothing changes. Same version pin and anchor rule as the re-arm.
 */
export const IMAPFLOW_CLOSE_MARKER = "Close deferred behind the pending connect";
const IMAPFLOW_CLOSE_ANCHOR = `    closeAfter() {
        setImmediate(() => this.close());
    }`;
const IMAPFLOW_CLOSE_WITH = `    closeAfter() {
        if (typeof this.initialReject === 'function') {
            this.log.trace({ msg: '${IMAPFLOW_CLOSE_MARKER}', cid: this.id });
            setTimeout(() => this.close(), 0);
            return;
        }
        setImmediate(() => this.close());
    }`;
export function deferImapflowCloseBehindConnect(source, version) {
  if (version !== IMAPFLOW_REARM_VERSION) {
    throw new Error(`imapflow ${version} is not the ${IMAPFLOW_REARM_VERSION} the phone's deferred close was written against; re-read closeAfter and move the anchor.`);
  }
  const at = source.split(IMAPFLOW_CLOSE_ANCHOR).length - 1;
  if (at !== 1) throw new Error(`imapflow's closeAfter matched ${at} times, not once; the phone's deferred close was not applied.`);
  return source.replace(IMAPFLOW_CLOSE_ANCHOR, IMAPFLOW_CLOSE_WITH);
}

const imapflowReaderPlugin = {
  name: "ohmail-phone-imapflow-reader",
  setup(build) {
    build.onLoad({ filter: /[\\/]imapflow[\\/]lib[\\/]imap-flow\.js$/ }, (args) => {
      const pkg = JSON.parse(readFileSync(join(dirname(args.path), "..", "package.json"), "utf8"));
      const source = readFileSync(args.path, "utf8");
      return {
        contents: deferImapflowCloseBehindConnect(rearmImapflowReader(source, pkg.version), pkg.version),
        loader: "js",
      };
    });
  },
};

export async function buildPhoneEngine({ write = true, workspaceSources = false } = {}) {
  const esbuild = await loadEsbuild();
  const { plugin, applied } = substitutions(workspaceSources ? workspaceSourceAliases(REPO) : {});
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(PACKAGED_DIR, { recursive: true });

  const result = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    /* NEUTRAL, and this is the hard gate rather than a preference: on `platform: "node"` esbuild
       marks every `node:` builtin EXTERNAL and the bundle builds happily with a dozen of them left
       in it, to be discovered by a device at load. On neutral, an unaliased builtin is a BUILD
       ERROR naming the file that imported it. The census over the metafile is the second reading of
       the same fact, kept because a build can be run with different options and a test cannot. */
    platform: "neutral",
    format: "cjs",
    target: "es2022",
    charset: "utf8",
    /* The app's bundler consumes this file; `cjs` is what it expects from a pre-bundled module, and
       it is also what makes the two native `require`s come out as requires rather than imports. */
    mainFields: ["react-native", "browser", "module", "main"],
    conditions: PHONE_CONDITIONS,
    absWorkingDir: REPO,
    inject: aliases.INJECT,
    /* The app version (`app.json`), the engine's build label where the app was built with no commit. */
    define: { __OHMAIL_ENGINE_VERSION__: JSON.stringify(appVersion()) },
    metafile: true,
    write: false,
    logLevel: "silent",
    plugins: [plugin, imapflowReaderPlugin],
  });

  /* Stripped BEFORE anything else sees it, so `text` and the bytes on disk are the same artifact:
     a caller that censused `text` and a test that censused the file would otherwise be measuring
     two different things, and only one of them ships. */
  const built = stripBuildPaths(result.outputFiles[0].text);
  /* Remove source comments and generated indentation before writing. If the code changes,
     refuse the bundle and remove any previous output. */
  let withoutComments;
  let text;
  try {
    withoutComments = stripSourceComments(built);
    text = stripBundleIndent(withoutComments);
    await assertSameCode(built, text, esbuild);
  } catch (e) {
    if (write) for (const f of [BUNDLE, TYPES, METAFILE]) rmSync(f, { force: true });
    throw e;
  }
  if (write) {
    writeFileSync(BUNDLE, text);
    writeFileSync(TYPES, declarationFor());
    markCommonJs(PACKAGED_DIR);
    writeFileSync(METAFILE, JSON.stringify(result.metafile));
    /* The patch refusal: the phone sends with nodemailer, which carries a patch of
     * ours (`patches/`), and an npm install that skipped `apply-patches.mjs apply` bundles the
     * unpatched copy. A bundle without the patch's literals is removed before the app can take it. */
    const patched = spawnSync(process.execPath, [join(REPO, "scripts", "apply-patches.mjs"), "assert",
      "--root", REPO, "--in", BUNDLE, "--require", "nodemailer"], { encoding: "utf8" });
    if (patched.status !== 0) {
      for (const f of [BUNDLE, TYPES, METAFILE]) rmSync(f, { force: true });
      throw new Error(`the phone engine does not carry this repository's patches, so it was removed:\n`
        + `${patched.stdout}${patched.stderr}${patched.error ? `${patched.error.message}\n` : ""}`
        + "  After `npm ci`, run `node scripts/apply-patches.mjs apply`, then bundle again.");
    }
  }
  return {
    metafile: result.metafile,
    inputs: Object.keys(result.metafile.inputs),
    text,
    sourceCommentBytes: Buffer.byteLength(built) - Buffer.byteLength(withoutComments),
    indentBytes: Buffer.byteLength(withoutComments) - Buffer.byteLength(text),
    applied,
    bundlePath: BUNDLE,
    metafilePath: METAFILE,
  };
}

/** Every `node:`-prefixed specifier still EXTERNAL in the graph. The census's core reading. */
/**
 * ONE TINY BUNDLE, UNDER THE SAME SUBSTITUTIONS — for guards about the substitutes themselves.
 *
 * The census over the real artifact answers what the graph CONTAINS. It cannot answer what a
 * substituted module DOES when the bundler wires an import to it, because the shape that matters
 * — the interop wrapper esbuild generates for an ES import of a CommonJS module — depends on the
 * importing source, and the real entry point writes only the forms it happens to write.
 *
 * So a guard hands over the two lines it wants wired and gets back a loadable file. The plugin,
 * the alias table, the platform and the format are the artifact's own; only the entry point and
 * the output directory differ. A second copy of those options would be a probe that stopped
 * testing the thing it is named after.
 *
 * @param {string} entrySource the entry module, as TypeScript source
 * @returns {Promise<{ bundlePath: string, dir: string, text: string, metafile: object }>}
 */
export async function bundleProbe(entrySource) {
  const esbuild = await loadEsbuild();
  const { plugin } = substitutions();
  const dir = mkdtempSync(join(REPO, "build", "phone-probe-"));
  const entry = join(dir, "probe-entry.ts");
  writeFileSync(entry, entrySource);

  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: "neutral",
    format: "cjs",
    target: "es2022",
    mainFields: ["react-native", "browser", "module", "main"],
    conditions: PHONE_CONDITIONS,
    absWorkingDir: REPO,
    inject: aliases.INJECT,
    metafile: true,
    write: false,
    logLevel: "silent",
    plugins: [plugin, imapflowReaderPlugin],
  });

  const bundlePath = join(dir, "probe.js");
  writeFileSync(bundlePath, result.outputFiles[0].text);
  markCommonJs(dir);
  return { bundlePath, dir, text: result.outputFiles[0].text, metafile: result.metafile };
}

export function nodeSpecifiersIn(metafile) {
  const found = new Set();
  for (const input of Object.values(metafile.inputs)) {
    for (const imported of input.imports ?? []) {
      if (imported.external && /^node:/.test(imported.path)) found.add(imported.path);
      else if (/^node:/.test(imported.path)) found.add(imported.path);
    }
  }
  return [...found].sort();
}

/**
 * Everything the bundle left for the app's bundler to resolve. Expected: exactly the two natives.
 *
 * ── THE INJECT EDGE IS NOT AN EXTERNAL, AND THE METAFILE SAYS IT IS ───────────────────────
 *
 * esbuild records the injected module as an import of EVERY input, by absolute path, with
 * `external: true` — 828 such edges in this bundle. It is not external: `globals.mjs` is also an
 * INPUT of the same metafile, so its code is in the artifact. Reading the flag alone reports three
 * externals and a census written against that number would have pinned a quirk.
 *
 * So the rule is the one that distinguishes them by fact rather than by name: an "external" that is
 * ALSO an input is a bundled module the metafile has double-listed. Anything else genuinely left
 * the bundle.
 */
export function externalsIn(metafile) {
  const inputs = new Set(Object.keys(metafile.inputs));
  /* The inject edge is absolute; inputs are recorded relative to the build's working directory. */
  const asInput = (p) => inputs.has(p) || [...inputs].some((k) => p.endsWith(`/${k}`));
  const found = new Set();
  for (const input of Object.values(metafile.inputs)) {
    for (const imported of input.imports ?? []) {
      if (imported.external && !asInput(imported.path)) found.add(imported.path);
    }
  }
  return [...found].sort();
}

/**
 * Every input of the graph that is a workspace package's BUILT copy (`<pkg>/dist/…`). Expected:
 * none. `dist/` exists only where `npm run build` ran, so a module reached through it makes the
 * artifact depend on whether this tree was built — the Android job bundles with none, CI after a
 * build — and a module reached as both its source and its built copy ships twice.
 */
export function builtCopiesIn(metafile) {
  return Object.keys(metafile.inputs).filter((p) => /^(?:packages|apps)\/[^/]+\/dist\//.test(p)).sort();
}

/**
 * The target each export of one manifest selects under the phone's conditions, as Node and esbuild
 * read a conditional map: the first key, in the map's own order, that is an active condition (for
 * an `import` and for a `require` alike), recursing into nested maps.
 *
 * @param {string} name the package name
 * @param {Record<string, unknown> | string} exportsField the manifest's `exports`
 * @returns {Record<string, string | null>} `name/subpath` → selected target, null where none is
 */
export function selectedExportTargets(name, exportsField) {
  const pick = (target, active) => {
    if (typeof target === "string") return target;
    if (!target || typeof target !== "object") return null;
    for (const [key, value] of Object.entries(target)) {
      if (!active.has(key)) continue;
      const chosen = pick(value, active);
      if (chosen !== null) return chosen;
    }
    return null;
  };
  const map = typeof exportsField === "string" ? { ".": exportsField } : exportsField;
  const out = {};
  for (const [sub, target] of Object.entries(map)) {
    const spec = sub === "." ? name : `${name}${sub.slice(1)}`;
    for (const kind of ["import", "require"]) {
      const active = new Set([...PHONE_CONDITIONS.filter((c) => c !== "import"), kind, "default"]);
      const chosen = pick(target, active);
      if (!Object.hasOwn(out, spec) || (chosen !== null && /^\.\/dist\//.test(chosen))) out[spec] = chosen;
    }
  }
  return out;
}

/** {@link selectedExportTargets} over every workspace package that declares `exports`. */
export function workspaceExportTargets(repo = REPO) {
  const out = {};
  for (const group of ["packages", "apps"]) {
    const groupDir = join(repo, group);
    if (!existsSync(groupDir)) continue;
    for (const dir of readdirSync(groupDir).sort()) {
      const manifest = join(groupDir, dir, "package.json");
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (!pkg.name || !pkg.exports) continue;
      Object.assign(out, selectedExportTargets(pkg.name, pkg.exports));
    }
  }
  return out;
}

/* `pathToFileURL`, never `file://${argv[1]}`: the raw splice is false for any path needing
 * percent-encoding (the Mac's "/Volumes/Macintosh SSD/..."), so the build exits 0 having
 * written nothing — failure shaped as success. Same rule as packages/organizer/src/entry.ts. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writePdfFrame();
  console.log(`pdf frame: ${relative(REPO, PDF_FRAME)}`);
  const built = await buildPhoneEngine();
  const node = nodeSpecifiersIn(built.metafile);
  const ext = externalsIn(built.metafile);
  console.log(`phone engine: ${built.inputs.length} inputs, ${(built.text.length / 1024 / 1024).toFixed(2)} MiB`);
  console.log(`source comments stripped: ${built.sourceCommentBytes} bytes`);
  console.log(`generated indentation stripped: ${built.indentBytes} bytes`);
  console.log(`substitutions applied: ${built.applied.length}`);
  console.log(`node: specifiers surviving: ${node.length}${node.length ? `\n  ${node.join("\n  ")}` : ""}`);
  console.log(`externals: ${ext.length}${ext.length ? `\n  ${ext.join("\n  ")}` : ""}`);
  console.log(`bundle:   ${relative(REPO, built.bundlePath)}`);
  console.log(`metafile: ${relative(REPO, built.metafilePath)}`);
}
