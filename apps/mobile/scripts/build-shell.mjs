#!/usr/bin/env node
/**
 * build-shell.mjs — THE SHELL'S PAGE, from apps/mobile/web/ into apps/mobile/generated/shell/:
 * `index.html`, `shell.js` (and local chunks, addressed relative to the page), `shell.css` when the page
 * imports styles, any file a style names, and `shell.manifest.json`: the page's policy and every
 * file by name and SHA-256. The native module serves only the files the manifest lists, with the
 * policy as a header, and the app's build refuses to package a shell that has no manifest
 * (`plugins/shell-assets.js`).
 *
 * THE DOOR'S PAGE is built beside it: `door.html` and `door.js` (and `door.css`), the second start
 * page, which stands while no mailbox is open. It is a bundle of its own, so nothing of the scoped
 * page's engine or stores is in it; it states the same policy, which the native module sends with
 * every file; and it never carries the bench's door.
 *
 *   node apps/mobile/scripts/build-shell.mjs            the page every build ships, for the ohmail app
 *   node apps/mobile/scripts/build-shell.mjs --app ohcal    the page for the ohcal app
 *   node apps/mobile/scripts/build-shell.mjs --bench    with the emulator bench's door compiled in
 *
 * Each app mounts its own places: the page's `./mounted` is answered by `web/src/mounted.<app>.ts`, and the manifest
 * names the app, so a native build for the other app refuses this page (`plugins/shell-assets.js`).
 *
 * The bundler is the root's pinned esbuild; nothing is fetched. The page's policy has one source,
 * the meta in web/index.html, and the build refuses a page whose policy would let it reach the
 * network, run inline script or frame another page, and a page whose markup carries inline script.
 * A build without --bench refuses a bundle that carries the bench's marker.
 */
import { createRequire } from "node:module";
import { build } from "esbuild";
import { fillOver } from "../../../packages/app/src/text/fill.ts";
import { refuseReadOtherwise, unusedParts } from "./unused-parts.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(HERE, "..");
const WEB = join(MOBILE, "web");
const MESSAGES = join(MOBILE, "..", "..", "packages", "app", "messages");
const CALENDAR = join(MOBILE, "..", "..", "packages", "app", "src", "calendar");
export const SHELL_OUT = join(MOBILE, "generated", "shell");

/** The marker only the bench's door carries; a release bundle that holds it is refused. */
export const BENCH_MARKER = "ohmail-bench-door";

/**
 * The namespaces of the shared catalogue the page carries: the frame's own and the mailbox sentences its connection
 * line borrows. A place registered on the phone adds the namespaces it reads here, in the same change.
 */
const FRAME_NAMESPACES = ["frame", "mailboxes"];
const ACCOUNT_NAMESPACES = [
  "account", "accountOwn", "accountSubscription", "devices", "accountDevices", "invites", "accountInvites",
  "security", "accountSecurity", "stepUp", "passwordChange",
];
const CALENDAR_NAMESPACES = [
  ...FRAME_NAMESPACES, "calendar", "calsettings", "event", "calmail", "relativeTime", "dayPicker", "viewError", "place",
  "week", "day", "month", "year", "agenda", "calsearch", "calsetup", "invitations", "frommail",
  "settings", "settingsMenu", "settingsGeneral", "settingsNotifications", "phoneSettings", ...ACCOUNT_NAMESPACES, "servers",
];
export const PAGE_NAMESPACES = [
  ...FRAME_NAMESPACES, "rail", "cursor", "viewError", "sync", "sendingLine", "place", "relativeTime", "dayPicker", "quickFind",
  "ohbox", "action", "markAll", "reader", "body", "message", "mailBody", "bodyText", "attachments", "icsEvent",
  "attachmentPreview", "aiRefusal", "compose", "draftReply", "sentCopy", "reply", "write",
  "screener", "seed", "screening", "reads", "stream", "news", "receipts", "triage", "later", "parked", "resurface",
  "history", "trash", "tag", "tags", "folder", "drafts", "address", "search", "palette", "shortcuts", "rules",
  "settings", "settingsMenu", "phoneSettings", "about", "away", "calsettings", "phoneRefusal", "onboarding", "providerPicker", "session",
  "settingsGeneral", "settingsNotifications", "settingsScreener", "settingsRules", "settingsTags", "settingsSignatures",
  ...ACCOUNT_NAMESPACES, "settingsAi", "help", "servers",
];
/**
 * The namespaces the door's page carries: the ways in's own and the phone's refusals, and those the one connect form
 * reads on the purpose `standalone` (the provider table's words, the mailboxes' own). A page of the door adds the
 * namespaces it reads here, in the same change.
 */
export const DOOR_NAMESPACES = ["phoneDoor", "phoneRefusal", "servers", "providerPicker", "mailboxes"];
/** The module the build makes of the page's sentences from the catalogue's place files; it answers web/src's `./catalogue`. */
const CATALOGUE_MODULE = "ohmail-shell:catalogue";

/** A page's sentences in both languages, each namespace read from the place file that holds it. */
export function pageCatalogue(messages = MESSAGES, namespaces = PAGE_NAMESPACES) {
  const places = JSON.parse(readFileSync(join(messages, "places.json"), "utf8"));
  const out = { en: {}, de: {} };
  for (const ns of namespaces) {
    const place = Object.keys(places).find((p) => places[p].includes(ns));
    if (!place) throw new Error(`build-shell: the namespace "${ns}" is in no place of places.json`);
    for (const lang of ["en", "de"]) {
      const file = JSON.parse(readFileSync(join(messages, `${place}.${lang}.json`), "utf8"));
      if (typeof file[ns] !== "object") throw new Error(`build-shell: ${place}.${lang}.json holds no "${ns}"`);
      if (ns === "action") {
        for (const label of [
          "title", "empty", "list.label", "row.done", "step.up", "step.down",
          "verb.done", "verb.notAction", "verb.toOhbox", "key.done", "key.notAction", "key.toOhbox",
          "report.done", "report.undo", "report.failed", "report.returned",
        ]) {
          const word = label.split(".").reduce((part, name) => part?.[name], file[ns]);
          if (typeof word !== "string" || !word.trim()) throw new Error(`build-shell: missing action.${label} in ${lang}`);
        }
      }
      out[lang][ns] = file[ns];
    }
  }
  return { en: out.en, de: fillOver(out.en, out.de) };
}

/** The apps a page can be built for; each has its `web/src/mounted.<app>.ts`. */
export const SHELL_APPS = ["ohmail", "ohcal"];

/** Answers the page's `./mounted` with the places of the app the page is built for. */
function mountedOf(app) {
  if (!SHELL_APPS.includes(app)) throw new Error(`build-shell: --app is "${app}": it is ${SHELL_APPS.join(" or ")}`);
  return {
    name: "shell-mounted",
    setup(b) {
      b.onResolve({ filter: /^\.\/mounted$/ }, (args) =>
        args.resolveDir === join(WEB, "src") ? { path: join(WEB, "src", `mounted.${app}.ts`) } : undefined);
      // ohcal keeps no letters, so the reader of what organizers write about a meeting has nothing to read there.
      if (app === "ohcal")
        b.onResolve({ filter: /^\.\/use-later-letters\.js$/ }, (args) =>
          args.resolveDir === CALENDAR ? { path: join(WEB, "src", "no-letters.ts") } : undefined);
    },
  };
}

/** The two local, manifest-verified language files are emitted separately. */
function catalogueOf(folder, namespaces, out, page) {
  const messages = pageCatalogue(MESSAGES, namespaces);
  function emit(locale) {
    const source = `export default ${JSON.stringify(messages[locale])};`;
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
    const file = `${page}-${locale}-${hash}.js`;
    writeFileSync(join(out, file), source);
    return `./${file}`;
  }
  const refusal = (m) => page === "door" ? m.phoneRefusal.unknown : m.viewError.title;
  const recovery = { en: refusal(messages.en), de: refusal(messages.de) };
  const en = emit("en");
  const de = emit("de");
  return {
    name: "shell-catalogue",
    setup(b) {
      b.onResolve({ filter: /^\.\/catalogue$/ }, (args) =>
        args.resolveDir === folder ? { path: CATALOGUE_MODULE, namespace: "shell-catalogue" } : undefined);
      b.onResolve({ filter: /.*/, namespace: "shell-catalogue" }, ({ path }) =>
        path === en || path === de ? { path, external: true } : undefined);
      b.onLoad({ filter: /.*/, namespace: "shell-catalogue" }, () => ({
        contents: `export const recovery = ${JSON.stringify(recovery)};
        export default async function load(locale) {
          return (await (locale === "de" ? import("${de}") : import("${en}"))).default;
        }`,
        loader: "js",
      }));
    },
  };
}

/** What the page's policy must say, directive by directive, for the build to ship it. */
const REQUIRED = {
  "default-src": "'self'",
  "script-src": "'self'",
  "connect-src": "'none'",
  "worker-src": "'none'",
  "frame-src": "'none'",
  "object-src": "'none'",
  "base-uri": "'none'",
  "form-action": "'none'",
};

/** The page's policy as web/index.html states it, held to {@link REQUIRED}. */
export function policyOf(html) {
  const metas = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*>/gi)];
  if (metas.length !== 1) throw new Error(`build-shell: the page states its policy ${metas.length} times; it must state it once`);
  const policy = metas[0][1].trim();
  const directives = new Map(
    policy.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
      const [name, ...values] = d.split(/\s+/);
      return [name.toLowerCase(), values.join(" ")];
    }),
  );
  for (const [name, value] of Object.entries(REQUIRED)) {
    if (directives.get(name) !== value) {
      throw new Error(`build-shell: the page's policy must say "${name} ${value}", and it says "${name} ${directives.get(name) ?? "(nothing)"}"`);
    }
  }
  return policy;
}

/** Inline script in the markup: every <script> must name a file. */
function refuseInlineScript(html) {
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\bsrc="[^"]+"/.test(m[1]) || m[2].trim() !== "") throw new Error("build-shell: the page carries inline script");
  }
  if (/\son[a-z]+\s*=/i.test(html)) throw new Error("build-shell: the page carries an inline handler");
}

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * ONE TABLE OF HTML CHARACTERS A PAGE. The parser brings its own version of `entities`, our two readers of a stored line another,
 * and each carries the whole table: some 38 KB twice at every start. Both decode a text the same (`shell-page-build.test.ts`), so
 * the page takes the parser's for all.
 */
const oneEntityTable = {
  name: "one-entity-table",
  setup(build) {
    const parser = dirname(createRequire(import.meta.url).resolve("parse5"));
    build.onResolve({ filter: /^entities\/decode$/ }, (args) =>
      args.pluginData === oneEntityTable ? undefined : build.resolve(args.path, { kind: args.kind, resolveDir: parser, pluginData: oneEntityTable }));
  },
};

/**
 * One page: its bundle (a chunk of its own, never shared with the other page's), its stylesheet when it imports
 * styles, and its markup with no inline script. Answers what went into the bundle, by path from the repository's root.
 */
async function page({ out, name, entry, template, define, plugins, splitting = false }) {
  const result = await build({
    entryPoints: [entry],
    outdir: out,
    entryNames: name,
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    format: "esm",
    platform: "browser",
    // Android starts in no older web view (`OLDEST_WEBVIEW_MAJOR`), and every iPhone the app runs on is newer.
    target: ["chrome120", "safari15"],
    jsx: "automatic",
    // The JSX functions stand under names of this build (web/jsx-runtime.js), which the minifier shortens.
    jsxImportSource: WEB,
    conditions: ["ohmail-source"],
    // Asked for by a CommonJS file, it would come as CommonJS too, with every helper of tslib; its own module form takes two.
    alias: { "intl-messageformat": "intl-messageformat/lib/index.js" },
    define: { "process.env.NODE_ENV": '"production"', ...define },
    loader: { ".woff2": "file", ".png": "file", ".svg": "file", ".webp": "file" },
    assetNames: "assets/[name]-[hash]",
    minify: true,
    // The licence notes of what is bundled ship as a listed file beside the page, which names it: the page reads its program, not them.
    legalComments: "linked",
    // Both pages say they are UTF-8: a letter stands as itself, not as an escape of six signs.
    charset: "utf8",
    splitting,
    sourcemap: false,
    metafile: true,
    logLevel: "warning",
    plugins: [oneEntityTable, ...plugins, unusedParts],
  });
  refuseReadOtherwise(result.metafile);
  const styled = Object.keys(result.metafile.outputs).some((f) => f.endsWith(`${name}.css`));
  const html = template.markup.replace("<!--styles-->", styled ? `<link rel="stylesheet" href="./${name}.css">` : "");
  refuseInlineScript(html);
  writeFileSync(join(out, template.file), html);
  return Object.keys(result.metafile.inputs).map((p) => relative(join(MOBILE, "..", ".."), p).split("\\").join("/"));
}

export async function buildShell({ out = SHELL_OUT, bench = false, app = "ohmail", splitting = false } = {}) {
  const mounted = mountedOf(app);
  const template = readFileSync(join(WEB, "index.html"), "utf8");
  const csp = policyOf(template);
  /* The door's page states the page's own policy, word for word: native sends that one policy with every file. */
  const doorTemplate = readFileSync(join(WEB, "door.html"), "utf8");
  if (policyOf(doorTemplate) !== csp) throw new Error("build-shell: door.html must state the policy index.html states");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const inputs = await page({
    out, splitting, name: "shell", entry: join(WEB, "src", "main.tsx"), template: { file: "index.html", markup: template },
    define: { __OHMAIL_BENCH__: bench ? "true" : "false" },
    plugins: [catalogueOf(join(WEB, "src"), app === "ohmail" ? PAGE_NAMESPACES : CALENDAR_NAMESPACES, out, "shell"), mounted],
  });
  if (!bench && filesUnder(out).some((path) => path.endsWith(".js") && readFileSync(path, "utf8").includes(BENCH_MARKER))) {
    throw new Error("build-shell: the bench's door is in a release page");
  }
  const doorInputs = await page({
    out, name: "door", entry: join(WEB, "src", "door", "main.tsx"), template: { file: "door.html", markup: doorTemplate },
    define: { __OHMAIL_CALENDAR_DOOR__: app === "ohcal" ? "true" : "false" },
    plugins: [catalogueOf(join(WEB, "src", "door"), DOOR_NAMESPACES, out, "door")],
  });
  if (readFileSync(join(out, "door.js"), "utf8").includes(BENCH_MARKER)) throw new Error("build-shell: the bench's door is in the door's page");
  // The page links shell.css. Esbuild also emits a copy per dynamic entry,
  // but the local module loader never requests those copies.
  if (splitting) {
    for (const path of filesUnder(out)) {
      if (dirname(path) === join(out, "chunks") && path.endsWith(".css")) rmSync(path);
    }
  }
  const files = Object.fromEntries(
    filesUnder(out).map((path) => [relative(out, path).split("\\").join("/"), createHash("sha256").update(readFileSync(path)).digest("hex")]),
  );
  const manifest = { app, csp, bench, pages: { shell: "index.html", door: "door.html" }, files };
  writeFileSync(join(out, "shell.manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
  /* What went into each bundle, for whoever builds it to read: the manifest ships, these do not. */
  return { ...manifest, inputs, doorInputs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--app");
  const app = at < 0 ? "ohmail" : process.argv[at + 1];
  const manifest = await buildShell({ bench: process.argv.includes("--bench"), app });
  console.log(`SHELL_BUILT ${Object.keys(manifest.files).length} files into ${relative(process.cwd(), SHELL_OUT) || SHELL_OUT} for ${manifest.app}${manifest.bench ? " (bench)" : ""}`);
}
