#!/usr/bin/env node
/**
 * Bundle `harness.tsx` into `build/send-frames/` (ignored; a bundle carries absolute paths).
 *
 *   node apps/webapp/test/send-frames/build-harness.mjs [--out <dir>]   → prints the html path
 *
 * The list-view rig's shape: esbuild, `next-intl` as `use-intl`, the app's stylesheets bundled beside the script.
 * The bundle is a module (the shell's door awaits at its top), so the page is served, not opened as a file:
 * `shoot.mjs` serves it on a local port for as long as it runs.
 */
import { build } from "esbuild";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../..");
const argOut = process.argv.indexOf("--out");
const out = resolve(repo, argOut >= 0 ? process.argv[argOut + 1] : "build/send-frames");
const useIntl = resolve(repo, "apps/desktop/node_modules/use-intl");
const requireFromDesktop = createRequire(resolve(repo, "apps/desktop/package.json"));
if (!existsSync(useIntl)) {
  console.error(`build-harness: ${useIntl} is absent: install the workspace's dependencies first`);
  process.exit(2);
}
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [resolve(here, "harness.tsx")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  sourcemap: "inline",
  outfile: resolve(out, "harness.js"),
  alias: {
    "next-intl": resolve(here, "../editor-feel/intl-shim.mjs"),
    "use-intl": useIntl,
    "use-intl/core": requireFromDesktop.resolve("use-intl/core"),
    // One React for the whole page: use-intl is the desktop install's and would bring that install's copy.
    react: resolve(repo, "node_modules/react"),
    "react-dom": resolve(repo, "node_modules/react-dom"),
  },
  banner: { js: "window.process = window.process || { env: {} };" },
  define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
  loader: {
    ".json": "json",
    ".css": "css",
    ".woff2": "file",
    ".woff": "file",
    ".svg": "file",
    ".png": "file",
    ".webp": "file",
  },
  logLevel: "warning",
});

writeFileSync(
  resolve(out, "index.html"),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>send frames</title>
<link rel="stylesheet" href="./harness.css">
<style>html, body, #app { height: 100%; margin: 0; }</style></head>
<body><div id="app"></div><script type="module" src="./harness.js"></script></body></html>
`,
);
console.log(resolve(out, "index.html"));
