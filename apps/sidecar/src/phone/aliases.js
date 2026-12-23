/**
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *  THE ONE ALIAS TABLE — what the mail engine's imports resolve to when it is built for a phone
 * ══════════════════════════════════════════════════════════════════════════════════════════
 *
 * ONE consumer reads it: the script that builds the phone bundle. The censuses over that bundle
 * read the BUILT ARTIFACT instead, which is the whole point — a census over this table would only
 * prove the table says what it says.
 *
 * ── AND THE APP'S BUNDLER NEEDS NOTHING FROM IT, WHICH WAS MEASURED RATHER THAN PLANNED ───
 *
 * The design this implements expected a second copy of the table in the phone app's Metro config,
 * so the app's own resolver would answer the same names the same way. It does not need one: the
 * engine is PRE-BUNDLED here with every specifier resolved, and the artifact leaves exactly TWO
 * requires behind — `react-native-tcp-socket` and `react-native-quick-crypto`, both ordinary
 * packages that Metro resolves without help. The census asserts that count, which is what keeps it
 * true; a third external would be a native dependency nobody decided to add, and the census names
 * it rather than a bundler quietly failing to find it on a device.
 *
 * So there is one table and one reader, and the drift this file was written to prevent cannot
 * happen because there is nothing to drift from.
 *
 * ── IT LIVES HERE, BESIDE THE SUBSTITUTES IT NAMES, AND NOT IN THE PHONE APP ──────────────
 *
 * It was written at the app's root first, and that app's own privacy census refused it: the table
 * has to name a workspace package by its scope, and the scan forbids that string anywhere under
 * `apps/mobile` — because a phone app naming the server workspace is the beginning of depending on
 * it. The refusal was right, and the answer is not an exemption: this table describes how the
 * ENGINE is bundled, the engine is this package's, and the modules it substitutes are the files
 * next to it. The app's Metro config reads it from here.
 *
 * A table with two copies is a table that disagrees with itself, and the failure it produces is the
 * worst-shaped one available: a bundle that builds, ships, and reaches `require('fs')` at load on a
 * device. That is a listed risk of this whole design ("a Metro alias missing ⇒ `require('fs')` at
 * load"), and one file is the answer to it.
 *
 *
 * ── WHY THE TABLE IS LOAD-BEARING FOR A SAFETY PROPERTY, NOT JUST FOR A BUILD ─────────────
 *
 * The phone must not be a host and must not touch our servers with a person's mail. Some of what
 * enforces that is composition, and some of it is this table: the desktop's host door, its
 * same-network door and its local Postgres are not merely unused in the phone's build, they are
 * SUBSTITUTED, so the artifact does not contain them. That makes an entry going missing here a
 * privacy question and not a packaging one — which is why `engine-aliases.test.ts` asserts every
 * row resolves to a file that exists, that every substituted module is real in the desktop's graph
 * (a row naming nothing would silently substitute nothing), and why the metafile census is a
 * separate check over the built artifact rather than a reading of this file.
 */
/* ESM, because this package is `"type": "module"`. Its one reader is an ESM script. */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PHONE = path.dirname(fileURLToPath(import.meta.url));  // apps/sidecar/src/phone
const REPO = path.resolve(PHONE, "..", "..", "..", "..");
const MOBILE = path.join(REPO, "apps", "mobile");
const SHIMS = path.join(MOBILE, "src", "engine", "shims");

const requireFromCore = createRequire(path.join(REPO, "packages", "core", "package.json"));
const coreParser = requireFromCore.resolve("htmlparser2");
const htmlEntityTable = path.join(
  path.dirname(createRequire(coreParser).resolve("entities/decode")),
  "generated",
  "decode-data-html.js",
);

/** `readable-stream`'s own promise surface — `stream/promises` has no separate package. */
const READABLE_STREAM_PROMISES = "readable-stream/lib/stream/promises.js";

/**
 * NODE BUILTINS, by bare specifier. Both spellings of each — `fs` and `node:fs` — because the
 * engine's own code writes the prefixed form and its dependencies write the bare one, and a table
 * covering one of them leaves the other resolving to a builtin that is not there.
 *
 * The value is either a PACKAGE (resolved by the bundler from the app's own dependencies) or an
 * absolute path into `src/engine/shims`. Nothing here is a bare `false` or an empty module: a
 * silently empty builtin is how a library gets an object with no methods and fails later, with a
 * stack that names neither the module nor this table.
 */
const NODE_MODULES = {
  // ── PROVIDED, and these are the ones the engine genuinely uses ────────────────────────────
  crypto: "react-native-quick-crypto",
  /* THE POLYFILL, WRAPPED — see `shims/buffer.js`. The package has no `base64url`, which sealing a
     mailbox credential writes, and one of its members answers a WRONG LENGTH for that name rather
     than refusing. The shim requires the package by its own `buffer/` spelling, which this table
     does not match (rule 2 is the bare name, exactly), so there is still exactly one copy of it in
     the artifact — asserted by the bundle census. */
  buffer: path.join(SHIMS, "buffer.js"),
  events: "events",
  util: "util",
  stream: "readable-stream",
  "stream/promises": READABLE_STREAM_PROMISES,
  string_decoder: "string_decoder",
  net: path.join(SHIMS, "net.js"),
  tls: path.join(SHIMS, "tls.js"),
  url: path.join(SHIMS, "url.js"),
  /* Names only, no disk: the mail splitter asks it for the type of an attachment that names none. */
  path: path.join(SHIMS, "node-path.js"),
  /* THE INJECTED GLOBAL'S OWN OBJECT. Unaliased, readable-stream's explicit `process/` import bundled
     `process@0.11.10/browser.js`, whose `nextTick` is a 0 ms timer: ~17 serial timer turns per
     message parsed, most of a phone's first sync. `process/` is its row in PACKAGE_ALIASES. */
  process: path.join(SHIMS, "process.js"),

  // ── REFUSED, each for a reason its own file states ────────────────────────────────────────
  zlib: path.join(SHIMS, "zlib.js"),
  dns: path.join(SHIMS, "dns.js"),
  "dns/promises": path.join(SHIMS, "dns.js"),
  fs: path.join(SHIMS, "node-fs.js"),
  "fs/promises": path.join(SHIMS, "node-fs.js"),
  os: path.join(SHIMS, "node-os.js"),
  http: path.join(SHIMS, "node-http.js"),
  https: path.join(SHIMS, "node-https.js"),
  child_process: path.join(SHIMS, "node-child_process.js"),
  /* `perf_hooks` is reached ONLY by the Postgres wire driver, which has no business in this bundle
     at all — see the census's named exception. Refused rather than provided, so that if the driver
     ever does execute here it fails at the line that needed a server's timing rather than quietly
     measuring nothing. */
  perf_hooks: path.join(SHIMS, "node-perf_hooks.js"),
};

/** Non-builtin packages the engine reaches that also have no place on a phone. */
const PACKAGE_ALIASES = {
  "@ohmail/organizer/thread-join-heal": path.join(PHONE, "store-passes.ts"),
  /* A phone has no model, so the two passes that ask one never run. See `phone/model-passes.ts`. */
  "@ohmail/organizer/screener-auto-suggest": path.join(PHONE, "model-passes.ts"),
  "@ohmail/organizer/needs-action-pass": path.join(PHONE, "model-passes.ts"),
  /* readable-stream's spelling of the `process` row above — the package path, not the builtin. */
  "process/": path.join(SHIMS, "process.js"),
  /* `imapflow` requires this at module scope for its proxy connector and calls it only for a
     configured proxy, which nothing here can configure. */
  socks: path.join(SHIMS, "socks.js"),
  /* `imapflow/lib/logger.js` loads the pino factory and CALLS it at module load, whether or not
     logging is on. Written without the call's own syntax on purpose: the publish manifest
     generator reads specifiers with a scanner that does not skip comments, so spelling it out
     here made two packages nothing imports look like declared dependencies. */
  pino: path.join(SHIMS, "pino.js"),
  /* mailparser `require`s nodemailer's address parser by a subpath whose exports map answers
     `import` with an ES module holding only a default export. This bundle lists `import` among its
     conditions, so the require got the module's namespace and every parse threw. The CommonJS
     file, resolved the way Node resolves it from mailparser. */
  "nodemailer/lib/addressparser": createRequire(
    createRequire(path.join(REPO, "packages", "core", "package.json")).resolve("mailparser/package.json"),
  ).resolve("nodemailer/lib/addressparser"),
  /* The attachments service builds a zip for the two download-all routes, and nothing else
     constructs one. The phone's app never asks for either route and the phone relays for nobody,
     so the archiver and its deflate library (about 316 KB) stay out and the shim refuses by name. */
  jszip: path.join(SHIMS, "jszip.js"),
  /* The outbound sanitizer admits fixed style values by exact match with CSS parsing disabled.
     The parser (about 211 KB) stays out. If parsing is enabled, sanitize-html catches the shim's
     error and drops the attribute. */
  postcss: path.join(SHIMS, "postcss.js"),
  /* The sign-in origins check asks about a server's public name; the phone's one configuration is for
     `localhost`, answered before the list of domain endings is needed (about 160 KB). */
  tldts: path.join(SHIMS, "tldts.js"),
};

/**
 * MODULES INSIDE A PACKAGE, substituted only where that package's own file requires them.
 *
 * Keyed by the importer's path inside its package, then by the specifier exactly as that file
 * writes it. A path target is a shim; a bare target is a narrower module of the importer's own
 * copy of the package. nodemailer's entry requires every transport at load and its mailer the DKIM
 * signer; this engine constructs one SMTP transport (`smtpTransportOptions` in the IMAP adapter sets
 * no pool, sendmail, stream, JSON or SES option) and never passes `dkim`. Each shim refuses by name
 * if it is ever constructed. About 64 KB leave the artifact.
 */
const PACKAGE_MODULE_SUBSTITUTES = {
  "nodemailer/lib/nodemailer.js": {
    "./smtp-pool": path.join(SHIMS, "nodemailer-smtp-pool.js"),
    "./sendmail-transport": path.join(SHIMS, "nodemailer-sendmail-transport.js"),
    "./stream-transport": path.join(SHIMS, "nodemailer-stream-transport.js"),
    "./json-transport": path.join(SHIMS, "nodemailer-json-transport.js"),
    "./ses-transport": path.join(SHIMS, "nodemailer-ses-transport.js"),
  },
  /* The providers it knows by a `service` name, an option this engine never sets (about 13 KB). */
  "nodemailer/lib/smtp-transport/index.js": {
    "../well-known": path.join(SHIMS, "mail-providers-by-name.js"),
  },
  "nodemailer/lib/mailer/index.js": {
    "../dkim": path.join(SHIMS, "nodemailer-dkim.js"),
    "../mime-funcs/mime-types": path.join(SHIMS, "nodemailer-mime-types.js"),
  },
  /* libmime's table of file types answers for nodemailer's, which is the same but three rows (about 85 KB). */
  "nodemailer/lib/mime-funcs/index.js": {
    "./mime-types": path.join(SHIMS, "nodemailer-mime-types.js"),
  },
  /* dom-serializer 2 (html-to-text's, inside mailparser) imports three escape functions from
     `entities`, whose index re-exports them from `lib/escape.js`. A require() into that ES graph
     turns tree-shaking off, so the whole package shipped with its decode and encode tables (about
     93 KB). A bare target is resolved from the importer, so this is the SAME copy of entities at
     its narrower exported subpath: the same functions, without the tables nothing here calls. */
  "dom-serializer/lib/esm/index.js": {
    "entities": "entities/lib/escape.js",
  },
  /* Its two tables from Unicode to JIS, which it reads backwards for every letter in ISO-2022-JP or EUC-JP, are
     iconv-lite's EUC-JP rows over again (about 250 KB). The shim builds them from those. */
  "encoding-japanese/src/config.js": {
    "./encoding-table": path.join(SHIMS, "encoding-japanese-table.js"),
  },
  "encoding-japanese/src/encoding-convert.js": {
    "./encoding-table": path.join(SHIMS, "encoding-japanese-table.js"),
  },
  /* mailparser only encodes with `he`, whose name tables the entity trie below holds as well (about 90 KB). */
  "mailparser/lib/mail-parser.js": {
    "he": path.join(SHIMS, "he.mjs"),
  },
  /* sanitize-html takes launder's link check alone; its date cleaners bring a date library (about 11 KB). */
  "launder/index.js": {
    "dayjs": path.join(SHIMS, "dayjs.js"),
  },
  /* Both htmlparser2 versions ship the same HTML entity trie. Keep each decoder's code and
     reuse the table from core's parser, with entry-for-entry parity checked in the bundle test. */
  "entities/dist/esm/decode.js": {
    "./generated/decode-data-html.js": htmlEntityTable,
  },
};

/**
 * MODULES INSIDE A WORKSPACE PACKAGE, substituted only where that package's own named file imports
 * them — the workspace's twin of {@link PACKAGE_MODULE_SUBSTITUTES}.
 *
 * Keyed by the importer's path in the workspace with its `src/` or `dist/` and its extension
 * dropped, because a workspace with build output bundles a package's compiled copy and a clean
 * clone its `src/*.ts`: one key matches both. Then by the specifier exactly as that file writes
 * it. Each twin refuses by name, or answers what the real module answers on every local install;
 * the phone app's census over the built bundle proves the real modules are not in it.
 */
const WORKSPACE_MODULE_SUBSTITUTES = {
  // Resolve incoming replies on the device without the server's maintenance walks.
  "packages/db/index": { "./thread-maintenance.js": path.join(REPO, "packages/db/src/thread-local.ts") },
  "packages/organizer/html-words-backfill": { "./preview-backfill.js": path.join(PHONE, "store-passes.ts") },
  /* The desktop's local folder mutations are not composed into the embedded phone. */
  "apps/sidecar/engine-local-services": { "./local-folder-ops.js": path.join(PHONE, "folder-ops.ts") },
  /* The Postgres schema markers, read only on the probe's Postgres arm (about 83 KB). */
  "packages/api/routes/health": { "./health-markers.js": path.join(PHONE, "health-markers.ts") },
  /* The Postgres dialect; the phone's one store is branded `sqlite` (about 15 KB). */
  "packages/db/dialect/index": { "./pg.js": path.join(PHONE, "dialect-pg.ts") },
  /* `/events`, which every local composition switches off: the twin answers that refusal. */
  "packages/api/routes/local": { "./events.js": path.join(PHONE, "events.ts") },
  /* The blank repair, which the phone's composition switches off (`blankRepair: "off"` in
     `mobile.ts`): the pass and its one store read, each twin refusing by name (about 11 KB). */
  "packages/organizer/sync": { "./blank-repair.js": path.join(PHONE, "blank-repair.ts") },
  "packages/core/adapters/drizzle-repo": { "./blank-rows.js": path.join(PHONE, "blank-rows.ts") },
  /* The sessions of devices paired with a host; a phone hosts none. The mailbox service keeps the real module for the
     one check it makes there, which is a function of its own. */
  "packages/services/auth": { "./auth/session-lifecycle.js": path.join(PHONE, "session-lifecycle.ts") },
  /* A phone has no model to write a draft and keeps no appointments. See `phone/drafts-and-appointments.ts`. */
  "packages/services/mail": {
    "./drafting-service.js": path.join(PHONE, "drafts-and-appointments.ts"),
    "./schedule-send-pass.js": path.join(PHONE, "drafts-and-appointments.ts"),
  },
  /* A mailbox's erasure, its calendar part: a phone's own store keeps no calendar. */
  "packages/db/mailbox-erasure": { "./calendar/erasure.js": path.join(PHONE, "calendar-erasure.ts") },
};

/** The {@link WORKSPACE_MODULE_SUBSTITUTES} key of a file in the workspace, or null outside it. */
function workspaceModuleKey(relativePath) {
  const m = /^((?:packages|apps)\/[^/]+)\/(?:src|dist)\/(.+)\.[cm]?[jt]sx?$/.exec(relativePath);
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * ONE COPY of the MIME libraries both mail parsers pin exactly. When `imapflow` and `mailparser`
 * pin different versions the bundle carries both — two charset tables of ~390 KB each. Every
 * importer resolves these as the ANCHOR does, whose pins are the newer ones, in a pnpm or an npm
 * layout alike. The phone app's `no-node-builtins.test.ts` refuses a second copy, and a carried
 * version below any importer's pin.
 */
const ONE_COPY = {
  anchor: "mailparser",
  from: path.join(REPO, "packages", "core"),
  packages: ["libmime", "@zone-eu/mailsplit", "encoding-japanese"],
};

/**
 * THE DESKTOP'S OWN MODULES, by the specifier written INSIDE `apps/sidecar/src`.
 *
 * Keyed by the literal relative specifier because that is what a resolver sees, and anchored
 * exactly: a looser pattern would rewrite the same name imported from somewhere else. Each value
 * is a file in `apps/sidecar/src/phone`, whose README states the rule they are all held to — a
 * substitute for something CALLED AT BOOT answers, and only an unreachable one refuses.
 */
const SIDECAR_SUBSTITUTES = {
  /* `createSidecar` builds a local AI provider unconditionally, and the real one opens a store
     file through `path.join` at the top of that call — so the engine died during composition on a
     build that does not offer the feature at all. The twin answers the same interface with no disk
     and no network, and substituting it here takes three vendor transports out of the artifact as
     well. See `phone/ai-provider.ts`. */
  "./ai-provider.js": path.join(PHONE, "ai-provider.ts"),
  "./db.js": path.join(PHONE, "db.ts"),
  /* `store-lanes.ts` names the desktop store's two lanes with `AsyncLocalStorage`, and
     `node:async_hooks` is not on a phone — the import is a crash at load. The drain imports
     `inStoreLane` directly (`engine-mailbox-drain.ts`), so the row is needed even though `./db.js` beside it is
     already substituted. See `phone/store-lanes.ts` for why a pass-through is the honest answer
     and not a stub with a hole in it. */
  "./store-lanes.js": path.join(PHONE, "store-lanes.ts"),
  "./host-listener.js": path.join(PHONE, "host-listener.ts"),
  "./host-lan.js": path.join(PHONE, "host-lan.ts"),
  "./host-lan-tls.js": path.join(PHONE, "host-lan-tls.ts"),
  "./host-static.js": path.join(PHONE, "host-static.ts"),
  "./host-pair-routes.js": path.join(PHONE, "host-pair-routes.ts"),
  "./lan-routes.js": path.join(PHONE, "lan-routes.ts"),
  /* The pairing check dials another computer over a pinned TLS handshake (`node:tls`); the phone
     pairs through its own flow, so its engine refuses the route and carries none of that code. */
  "./cloud-probe.js": path.join(PHONE, "cloud-probe.ts"),
  /* A mail server on this computer read for its own certificate (`node:tls`, one unverified
     handshake): the desktop's local door alone; a phone trusts no certificate of its own. */
  "./host-pin-probe.js": path.join(PHONE, "host-pin-probe.ts"),
  /* The desktop's streamed save writes a file the shell named; a phone names none. The route's own
     module, the specifier `engine.ts` writes; `attachment-file.ts` then is in no phone graph. */
  "./attachment-file-route.js": path.join(PHONE, "attachment-file-route.ts"),
  /* The window's queued changes, kept in a file on a computer; a phone's outbox lives in its store. */
  "./window-outbox.js": path.join(PHONE, "window-outbox.ts"),
  /* The copies a desktop's store update keeps in its data folder, and what removes them
     (`node:fs`). A phone's store keeps none there, so its engine removes none. */
  "./store-copies.js": path.join(PHONE, "store-copies.ts"),
};

/**
 * THE SCHEMA TWIN, substituted at the module the BARREL itself reaches.
 *
 * Counted over the engine-closure files that carry a construct the two stores spell differently:
 * thirty-eight import their tables from the `@trafficflow/db` barrel, eight more inside
 * `packages/db/src` import `./schema-mail.js` by relative path, and exactly ONE imports
 * `@trafficflow/db/mail` — a sidecar module this build drops anyway. So swapping that one specifier
 * would substitute the schema for one file in forty and leave every service running the device
 * store's statements against the server's column types.
 *
 * Rewriting `./schema-mail.js`, which `packages/db/src/index.ts` and `schema.ts` both use, serves
 * the twin to all of them without editing a line of any. The specifier is ANCHORED for a measured
 * reason: a whole-path pattern also rewrites `../src/schema-mail.js`, which is how the parity test
 * reaches the SERVER twin — and it substitutes silently, leaving that test comparing the device
 * twin with itself.
 */
const SCHEMA_TWIN = {
  from: "./schema-mail.js",
  to: path.join(REPO, "packages", "db", "src", "schema-mail-sqlite.ts"),
};

/** The route table a paired phone reaches on a HOSTING desktop. Empty here. */
const API_SUBSTITUTES = {
  "@trafficflow/api/desktop-host": path.join(PHONE, "desktop-host.ts"),
};

/**
 * THE TWO NATIVE MODULES THE BUNDLE DOES NOT CONTAIN.
 *
 * Left as `require`s for the app's own bundler to resolve, because they are native: their
 * JavaScript is meaningless without the compiled library beside it. Two, and the census asserts
 * exactly two — a third external is a native dependency nobody decided to add.
 */
const EXTERNAL = ["react-native-tcp-socket", "react-native-quick-crypto"];

/**
 * WHAT THE BUNDLER MUST BIND AS GLOBALS, and the first of the two is not the same problem as the
 * `buffer` alias above.
 *
 * Aliasing the MODULE fixes code that imports it. Mail parsing is full of `Buffer.from` written
 * against the GLOBAL, and the runtime answers `ReferenceError: Property 'Buffer' doesn't exist`
 * from inside a drain — nowhere near anything that names a polyfill. Binding it at bundle time is
 * what makes it independent of load order.
 */
const INJECT = [path.join(SHIMS, "globals.mjs")];

/** Every bare specifier the table answers, in both spellings. */
function bareSpecifiers() {
  const out = {};
  for (const [name, target] of Object.entries(NODE_MODULES)) {
    out[name] = target;
    out[`node:${name}`] = target;
  }
  for (const [name, target] of Object.entries(PACKAGE_ALIASES)) out[name] = target;
  for (const [name, target] of Object.entries(API_SUBSTITUTES)) out[name] = target;
  return out;
}

export {
  MOBILE, REPO, SHIMS, PHONE,
  NODE_MODULES, PACKAGE_ALIASES, PACKAGE_MODULE_SUBSTITUTES, WORKSPACE_MODULE_SUBSTITUTES,
  ONE_COPY, SIDECAR_SUBSTITUTES, API_SUBSTITUTES, SCHEMA_TWIN, EXTERNAL, INJECT, bareSpecifiers,
  workspaceModuleKey,
};
export default {
  MOBILE, REPO, SHIMS, PHONE,
  NODE_MODULES, PACKAGE_ALIASES, PACKAGE_MODULE_SUBSTITUTES, WORKSPACE_MODULE_SUBSTITUTES,
  ONE_COPY, SIDECAR_SUBSTITUTES, API_SUBSTITUTES, SCHEMA_TWIN, EXTERNAL, INJECT, bareSpecifiers,
  workspaceModuleKey,
};
