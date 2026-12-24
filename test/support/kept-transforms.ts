/**
 * KEEPS WHAT VITE MADE OF EACH SOURCE FILE BETWEEN TWO TEST RUNS of this checkout.
 *
 * vitest turns every TypeScript module a test reaches into JavaScript again on each run. A test of the mounted
 * web app reaches about 1,800, so a run of one such file spent most of its time there and half a second on the test.
 *
 * What is made of a module depends on four things, and an entry is used only when all four are as they were:
 * its text; the settings and versions (`settingsOf`); where its imports land (`neighbours`: a file that comes to
 * stand beside an imported one can take its place); and whether a jsdom or a node test asks. Anything that is not
 * plainly a source file goes the usual way, and so does everything in CI, in watch mode and with
 * `OHMAIL_KEEP_TRANSFORMS=0`.
 *
 * The entries stand in `node_modules/.cache/ohmail-transforms`, one folder for each state of the settings. A folder
 * nobody used for two days leaves, and an entry nobody asked for in a week.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { Vite } from "vitest/node";

type Made = NonNullable<Awaited<ReturnType<Vite.ViteDevServer["ssrTransform"]>>>;
type Kept = Pick<Made, "code" | "map" | "deps" | "dynamicDeps"> & { beside: string };

const DAY_MS = 24 * 3_600_000;
/** What vite writes where it names all files of a pattern: `import.meta.glob`, or a name put together in an `import()` or `new URL()`. */
const LISTS_FILES = "/* #__PURE__ */ Object.assign({";
const digest = (parts: readonly string[]): string => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex");
};
const textOf = (path: string): string => {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
};

/** Everything but the module itself that decides what is made of it: vite's settings, the installed versions. */
function settingsOf(server: Vite.ViteDevServer): string {
  const { root, mode, define, env, resolve, esbuild, plugins, configFile, configFileDependencies } = server.config;
  const inWords = (_: string, value: unknown) => (value instanceof RegExp || typeof value === "function" ? String(value) : value);
  const tracked = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
    "*package.json", "*tsconfig*.json", "patches"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0");
  const installed = ["node_modules/.package-lock.json", "apps/desktop/node_modules/.package-lock.json"];
  const read = [configFile ?? "", ...configFileDependencies].map((path) => relative(root, path));
  return digest([
    process.version, process.env.NODE_ENV ?? "", root, mode,
    JSON.stringify([define, env, resolve, esbuild, plugins.map((plugin) => plugin.name)], inWords),
    ...[...new Set([...read, ...tracked, ...installed])].filter(Boolean).sort()
      .flatMap((path) => [path, textOf(join(root, path))]),
  ]);
}

/** The names that stand where a module's imports land: `./a` lands on another file once `a.tsx` joins `a/index.ts`. */
function neighbours(root: string, imports: readonly string[], listed = new Map<string, string[]>()): string {
  const named = (folder: string, stem: string): string => {
    if (!listed.has(folder)) {
      try { listed.set(folder, readdirSync(folder).sort()); } catch { listed.set(folder, []); }
    }
    return listed.get(folder)!.filter((name) => name === stem || name.startsWith(`${stem}.`)).join(",");
  };
  return imports.filter((url) => url.startsWith("/") && !url.startsWith("/@") && !url.includes("/node_modules/")).map((url) => {
    const file = join(root, url.split("?")[0]!);
    const stem = basename(file).replace(/\.[^.]*$/, "");
    const folder = dirname(file);
    return `${named(folder, stem)}|${stem === "index" ? named(dirname(folder), basename(folder)) : ""}`;
  }).join("\n");
}

/** What nobody uses any more leaves; looked at once a day. */
function sweep(store: string): void {
  const older = (path: string, days: number): boolean => Date.now() - statSync(path).mtimeMs > days * DAY_MS;
  const stamp = join(store, "swept");
  try { if (!older(stamp, 1)) return; } catch { /* never swept */ }
  writeFileSync(stamp, "");
  const beside = readdirSync(dirname(store)).map((name) => join(dirname(store), name));
  const entries = readdirSync(store).filter((name) => name.length === 2)
    .flatMap((part) => readdirSync(join(store, part)).map((name) => join(store, part, name)));
  for (const [path, days] of [...beside.map((at) => [at, 2] as const), ...entries.map((at) => [at, 7] as const)]) {
    try { if (older(path, days)) rmSync(path, { recursive: true, force: true }); } catch { /* another run took it */ }
  }
}

export function keptTransforms(on = !process.env.CI && process.env.OHMAIL_KEEP_TRANSFORMS !== "0"): Vite.Plugin {
  let loaded: Map<string, string> | null = null; // the text vite itself read, while the store is in use
  const turn = (file: string, ssr: boolean): string => `${ssr} ${file}`;
  return {
    name: "ohmail:kept-transforms",
    enforce: "pre",
    transform(text, id, options) {
      loaded?.set(turn(id, options?.ssr ?? false), text);
      return null;
    },
    configureServer(server) {
      const { root } = server.config;
      if (!on || server.config.server.watch !== null) return;
      let store: string;
      try {
        store = join(root, "node_modules/.cache/ohmail-transforms", settingsOf(server));
        mkdirSync(store, { recursive: true });
        utimesSync(store, new Date(), new Date());
        sweep(store);
      } catch { return; } // no git, or nowhere to write: the usual way

      const listed = new Map<string, string[]>();
      const read = (file: string): Kept | null => {
        try {
          const kept = JSON.parse(readFileSync(file, "utf8")) as Kept;
          if (kept.beside !== neighbours(root, [...(kept.deps ?? []), ...(kept.dynamicDeps ?? [])], listed)) return null;
          if (Date.now() - statSync(file).mtimeMs > DAY_MS) utimesSync(file, new Date(), new Date());
          return kept;
        } catch { return null; } // not there yet, or half written by a machine that went off
      };
      const write = (file: string, made: Made): void => {
        const { code, map, deps, dynamicDeps } = made;
        const beside = neighbours(root, [...(deps ?? []), ...(dynamicDeps ?? [])], listed);
        const draft = `${file}.${randomUUID()}`;
        try {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(draft, JSON.stringify({ code, map, deps, dynamicDeps, beside } satisfies Kept));
          renameSync(draft, file); // whole or not at all: another run may read it now
        } catch { rmSync(draft, { force: true }); } // a full disk costs the entry, never the run
      };

      const texts = (loaded = new Map<string, string>());
      const transform = server.transformRequest.bind(server);
      const forNode = server.ssrTransform.bind(server);
      // For a jsdom test vitest asks for two steps, one after the other. They are kept as one: the first hands back
      // the end result, and the second knows it by its text.
      const finished = new Map<string, Made>();
      server.transformRequest = async (url, options) => {
        const usual = () => transform(url, options);
        if (!/^[^\0?]+\.([cm]?[jt]sx?|json)$/.test(url) || url.startsWith("/@")) return usual();
        const file = url.startsWith(`${root}/`) ? url : join(root, url);
        const text = textOf(file);
        if (!text) return usual();
        const ssr = options?.ssr ?? false;
        const key = digest([String(ssr), relative(root, file), text]);
        const place = join(store, key.slice(0, 2), key.slice(2));
        let made: Made | null = read(place);
        if (made) {
          await server.moduleGraph.ensureEntryFromUrl(url, ssr); // vitest shows the lines around an error only of a module it finds here
        } else {
          const first = await usual();
          made = first && !ssr ? await forNode(first.code, first.map, url) : first;
          // Not kept: what was made of another text, because the file was edited meanwhile, and what names files that may come or go.
          if (made && texts.get(turn(file, ssr)) === text && !made.code.includes(LISTS_FILES)) write(place, made);
          texts.delete(turn(file, ssr));
        }
        if (made && !ssr) finished.set(made.code, made);
        return made;
      };
      server.ssrTransform = async (code, map, url, original) =>
        finished.get(code) ?? forNode(code, map, url, original);
    },
  };
}
