/**
 * unused-parts.mjs — WHAT A PAGE USES NO WORD OF STAYS OUT OF IT. A shared package's index names all its parts, and a
 * bundler keeps every file that might do something while it is loaded: the mail page carried the calendar's grids and
 * forms that way. Here the build says which files do; any other file is taken only for a word somebody uses of it. The
 * styles are not touched: each stays, in its order.
 *
 * `test/unused-parts.test.ts` reads every file of these packages and names one that acts while it is loaded and is not here.
 * It reads statements: a value a file makes for itself is trusted to be its own. One maker notes it elsewhere: `lazyView`
 * adds a view to those loaded ahead, and a view whose file nobody uses is never opened.
 */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGES_AT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "packages");

/** The packages whose files are left out when nothing of them is used. */
export const LEAN_PACKAGES = ["ui", "app", "app-logic", "client-engine", "letter-body"];

/** The files that act for others while they are loaded, or that another file loads for that alone. */
export const ACTING = [
  "ui/src/base/index.ts",
  "ui/src/base/Overlays/tip.ts",
  "ui/src/mail/index.ts",
];

const lean = new RegExp(`^(?:${LEAN_PACKAGES.join("|")})/src/.*\\.tsx?$`);

/** True for a file that is taken only when a word of it is used. `path` is absolute. */
export function leftOutUnused(path) {
  if (!path.startsWith(`${PACKAGES_AT}/`)) return false;
  const at = path.slice(PACKAGES_AT.length + 1);
  return lean.test(at) && !ACTING.includes(at);
}

export const unusedParts = {
  name: "unused-parts",
  setup(build) {
    build.onResolve({ filter: /^(?:\.\.?\/|@ohmail\/)/, namespace: "file" }, async (args) => {
      if (args.pluginData === unusedParts || (args.kind !== "import-statement" && args.kind !== "dynamic-import")) return undefined;
      const found = await build.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: unusedParts });
      if (found.errors.length > 0 || found.external || found.namespace !== "file") return undefined;
      return leftOutUnused(found.path) ? { path: found.path, sideEffects: false } : undefined;
    });
  },
};

/**
 * A file answered above reaches esbuild without its package's `"type": "module"`, so the default import of a CommonJS
 * package that sets `__esModule` would mean something else here than on the web. React sets none and the catalogue's reader
 * is imported by its words alone; the build refuses any other CommonJS package these files import, so that it is looked at first.
 */
const READ_ALIKE = /(?:^|\/)node_modules\/(?:react|react-dom|use-intl)\//;
export function refuseReadOtherwise(metafile) {
  for (const [file, { imports }] of Object.entries(metafile.inputs)) {
    if (!leftOutUnused(resolve(file))) continue;
    for (const { path } of imports) {
      if (metafile.inputs[path]?.format === "cjs" && !READ_ALIKE.test(path)) {
        throw new Error(`unused-parts: ${file} imports ${path}, a CommonJS file: check its default import, then name it in READ_ALIKE`);
      }
    }
  }
}
